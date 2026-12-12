import { Board, adjacent, isGem, isMoon, isPower, key, looseGem, samePos, setEmber } from './board';
import { findGroups, powerFor, powerSpot } from './match';
import type { BoostKind, EffectKind, FallPath, GameEvent, Phase, Piece, PowerKind, Pos, TurnStats } from './types';
import { emptyStats } from './types';

/** Points, before the cascade multiplier where one applies. */
export const SCORE = {
  matchedGem: 20,
  blastedGem: 30,
  powerMade: 60,
  crateHit: 40,
  crateBroken: 100,
  iceBroken: 80,
  frostBroken: 80,
  moonDown: 200,
  emberOut: 140,
  sunLit: 100,
  bloomed: 60,
};

/** A propeller in the air: it lands (hits its target) once the refill under it has fallen. */
interface Landing {
  key: string;
  target: Pos;
  carry?: EffectKind;
  id: number;
}

export interface Activation {
  id: number;
  effect: EffectKind;
  at: Pos;
  /** For an orb: the colour it clears. */
  color?: number;
  /** For an orb combo: what each gem of the colour becomes before going off. */
  transformTo?: 'rocket' | 'bomb' | 'propeller';
  /** For a propeller combo: the power-up it carries to its target. */
  carry?: EffectKind;
  /** For a propeller: how many targets. */
  count?: number;
}

export interface TurnResult {
  phases: Phase[];
  stats: TurnStats;
  /** Of `stats.score`, what each player's moves set off (a chain with players' moves: ADR 0004). */
  credit?: [number, number];
}

/**
 * What a leftover move turns into at the end of a level, from r in [0, 1): rockets (45%, across or
 * down), bombs (30%), orbs (15%) and now and then a propeller (10%; their flights hold the show up).
 */
export function bonusKind(r: number): PowerKind {
  return r < 0.1 ? 'propeller' : r < 0.325 ? 'rocketH' : r < 0.55 ? 'rocketV' : r < 0.85 ? 'bomb' : 'orb';
}

/** The end-of-level show's rounds at most: power-ups the cascades make go off in the next one. */
export const FINALE_ROUNDS = 8;

/** How often a tray power-up lands beside one already on the board, when it can. */
export const BOOST_NUDGE = 0.5;

/**
 * Resolves one move on a board into phases of events, mutating the board. Everything random comes from
 * the board's rng, so the same board and move always give the same result.
 */
export class Engine {
  private phases: Phase[] = [];
  stats: TurnStats = emptyStats();
  cascade = 0;
  fired = new Set<number>();
  private landings: Landing[] = [];
  /** Colours the player is collecting, so propellers aim for them. */
  goalColors: number[] = [];

  constructor(public board: Board) {}

  /** @internal (the clock) */ begin() {
    this.phases = [];
    this.stats = emptyStats();
    this.cascade = 0;
    this.fired = new Set();
    this.landings = [];
  }

  /** @internal (the clock) */ finish(): TurnResult {
    const result = { phases: this.phases.filter((p) => p.events.length), stats: this.stats };
    this.phases = [];
    return result;
  }

  private phase(): Phase {
    const p: Phase = { events: [] };
    this.phases.push(p);
    return p;
  }

  /** A swap the player made. Returns null for a swap that isn't allowed at all (not adjacent, crate, frozen). */
  swap(a: Pos, b: Pos): TurnResult | null {
    const B = this.board;
    if (!adjacent(a, b) || !B.movable(a.x, a.y) || !B.movable(b.x, b.y)) return null;
    const pa = B.piece(a.x, a.y);
    const pb = B.piece(b.x, b.y);
    if (!pa || !pb) return null;
    this.begin();

    const powerA = isPower(pa);
    const powerB = isPower(pb);
    if (powerA && powerB) {
      this.combo(pa, a, pb, b);
    } else if (powerA || powerB) {
      this.place(a, pb);
      this.place(b, pa);
      this.phase().events.push({ type: 'swap', a, b, aId: pa.id, bId: pb.id });
      const [power, at, gem] = powerA ? [pa, b, pb] : [pb, a, pa];
      this.fire([this.activationFor(power, at, power.kind === 'orb' && isGem(gem) ? gem.color : undefined)]);
    } else {
      const push = B.moonPush(a, b);
      this.place(a, pb);
      this.place(b, pa);
      if (!push && !B.matchesAt(a.x, a.y) && !B.matchesAt(b.x, b.y)) {
        this.place(a, pa);
        this.place(b, pb);
        this.phase().events.push({ type: 'swapBack', a, b, aId: pa.id, bId: pb.id });
        return this.finish();
      }
      this.phase().events.push({ type: 'swap', a, b, aId: pa.id, bId: pb.id });
      this.matchPhase([b, a]);
    }
    this.settle();
    return this.finish();
  }

  /** Whether a swap result was a refused one (the pieces went back). */
  static refused(r: TurnResult) {
    return r.phases.length === 1 && r.phases[0].events[0]?.type === 'swapBack';
  }

  /** A move: a tap on a power-up when a and b are the same cell, otherwise a swap. */
  play(a: Pos, b: Pos): TurnResult | null {
    return samePos(a, b) ? this.tap(a) : this.swap(a, b);
  }

  /** Tapping a power-up sets it off. */
  tap(p: Pos): TurnResult | null {
    const piece = this.board.piece(p.x, p.y);
    if (!isPower(piece)) return null;
    this.begin();
    this.fire([this.activationFor(piece, p)]);
    this.settle();
    return this.finish();
  }

  /**
   * The end-of-level show: n random gems turn into power-ups and all go off, with any already on the
   * board. Power-ups the cascades make go off in turn, round after round (each counted like a fresh
   * move), until none are left or FINALE_ROUNDS have gone.
   */
  finale(n: number): TurnResult {
    this.begin();
    const B = this.board;
    const gems = this.looseGems();
    B.rng.shuffle(gems);
    const ph = this.phase();
    gems.slice(0, n).forEach((at, bonus) => {
      const fromId = B.piece(at.x, at.y)!.id;
      const piece = B.newPiece(bonusKind(B.rng.next()));
      this.place(at, piece);
      ph.events.push({ type: 'transform', at, piece, fromId, bonus });
    });
    for (let round = 0; round < FINALE_ROUNDS; round++) {
      const acts: Activation[] = [];
      B.forEachCell((c, x, y) => {
        if (isPower(c.piece)) acts.push(this.activationFor(c.piece, { x, y }));
      });
      if (!acts.length) break;
      this.cascade = 0;
      const start = this.phases.length;
      this.fire(acts);
      this.phases[start].round = true;
      this.settle();
    }
    return this.finish();
  }

  /**
   * An attack lands (Race): n gems in the top half become one-hit crates, chosen with the board's own
   * rng so every copy of the board picks the same cells. Shuffles if that leaves no move.
   */
  garbage(n: number): TurnResult {
    this.begin();
    const B = this.board;
    const cells: Pos[] = [];
    B.forEachCell((c, x, y) => {
      if (y < Math.ceil(B.h / 2) && looseGem(c)) cells.push({ x, y });
    });
    return this.crates(B.rng.shuffle(cells).slice(0, n));
  }

  /** The gems at `hit` become one-hit crates (garbage, rise); shuffles if that leaves no move. */
  private crates(hit: Pos[]): TurnResult {
    const B = this.board;
    const ids = hit.map((p) => B.piece(p.x, p.y)!.id);
    for (const p of hit) {
      const c = B.cells[p.y][p.x];
      c.piece = null;
      c.crate = 1;
    }
    if (hit.length) this.phase().events.push({ type: 'garbage', cells: hit, ids });
    if (!B.hasValidMove()) this.shuffle();
    return this.finish();
  }

  /**
   * Endless: n crates rise from the floor. Each takes a loose gem that sits on the floor or on a crate
   * or hole (one crate a column at a time, so they stack from the bottom and never wall off a column's
   * refill), chosen with the board's own rng. Shuffles if that leaves no move.
   */
  rise(n: number): TurnResult {
    this.begin();
    const B = this.board;
    const hit: Pos[] = [];
    for (let k = 0; k < n; k++) {
      const cells: Pos[] = [];
      B.forEachCell((c, x, y) => {
        const below = B.cell(x, y + 1);
        if (looseGem(c) && (!below || below.hole || below.crate) && !hit.some((h) => h.x === x)) cells.push({ x, y });
      });
      if (!cells.length) break;
      hit.push(cells[B.rng.int(cells.length)]);
    }
    return this.crates(hit);
  }

  /** Embers that could spread now: each with at least one loose gem beside it. */
  private burning(): Pos[] {
    const B = this.board;
    const out: Pos[] = [];
    B.forEachCell((c, x, y) => {
      if (c.ember && neighbours({ x, y }).some((n) => this.burns(n))) out.push({ x, y });
    });
    return out;
  }

  /**
   * Whether an ember can spread into this cell: only a loose gem (never a power-up, a moon or frost),
   * and in the top two rows only a corner (the top row's two outer cells each side, the second row's
   * outer cell), so embers never wall off the top row where new gems come in.
   */
  private burns(p: Pos): boolean {
    const c = this.board.cell(p.x, p.y);
    return !!c && !c.hole && looseGem(c) && emberRoom(p, this.board.w);
  }

  /** The cells beside p an ember there could spread into. */
  private fuel(p: Pos): Pos[] {
    return neighbours(p).filter((n) => this.burns(n));
  }

  /** The ember that will spread next (chosen with the board's rng), or null if none can. */
  nextEmber(): Pos | null {
    const can = this.burning();
    return can.length ? this.board.rng.pick(can) : null;
  }

  /**
   * The ember at `from` spreads into one of the loose gems beside it (the board's rng picks which).
   * Nothing happens if it is no longer an ember or has no gem beside it. Shuffles if that leaves no move.
   */
  spread(from: Pos): TurnResult {
    this.begin();
    const B = this.board;
    const fuel = B.cell(from.x, from.y)?.ember ? this.fuel(from) : [];
    if (fuel.length) {
      const at = B.rng.pick(fuel);
      const c = B.cells[at.y][at.x];
      const id = c.piece!.id;
      setEmber(c);
      this.phase().events.push({ type: 'spread', from, at, id });
      if (!B.hasValidMove()) this.shuffle();
    }
    return this.finish();
  }

  /**
   * A power-up from the player's tray lands on a random loose gem, half the time (when there is one)
   * beside a power-up already on the board, so the two can be swapped into a combo. A rocket points
   * along its row or column, whichever has more blockers. It only lands: firing it is a move. Null
   * when no gem can take it.
   */
  boost(kind: BoostKind): TurnResult | null {
    const B = this.board;
    const spots = this.looseGems();
    if (!spots.length) return null;
    const at = this.boostSpot(spots);
    this.begin();
    const fromId = B.piece(at.x, at.y)!.id;
    const piece = B.newPiece(kind === 'rocket' ? this.rocketFor(at) : kind);
    this.place(at, piece);
    this.phase().events.push({ type: 'transform', at, piece, fromId });
    return this.finish();
  }

  /** Where a tray power-up lands among these spots: now and then beside a power-up already there. */
  /** @internal (the clock) */ boostSpot(spots: Pos[]): Pos {
    const B = this.board;
    const near = spots.filter((p) => neighbours(p).some((n) => isPower(B.piece(n.x, n.y))));
    const pool = near.length && B.rng.next() < BOOST_NUDGE ? near : spots;
    return pool[B.rng.int(pool.length)];
  }

  /** The rocket that clears more blockers from p: across its row or down its column. */
  /** @internal (the clock) */ rocketFor(p: Pos): PowerKind {
    const B = this.board;
    const blocked = (x: number, y: number) => {
      const c = B.cell(x, y);
      return c && (c.crate || c.ice || c.frost || c.sun === 1) ? 1 : 0;
    };
    let row = 0;
    let col = 0;
    for (let x = 0; x < B.w; x++) row += blocked(x, p.y);
    for (let y = 0; y < B.h; y++) col += blocked(p.x, y);
    return col > row ? 'rocketV' : 'rocketH';
  }

  /** Every gem the player could move, in reading order. */
  private looseGems(): Pos[] {
    const out: Pos[] = [];
    this.board.forEachCell((c, x, y) => {
      if (looseGem(c)) out.push({ x, y });
    });
    return out;
  }

  // --- matching ---------------------------------------------------------------------------------

  /** Clears every match on the board in one phase. Returns whether there were any. */
  private matchPhase(preferred: Pos[]): boolean {
    const groups = findGroups(this.board);
    if (!groups.length) return false;
    this.cascade++;
    this.stats.maxCascade = Math.max(this.stats.maxCascade, this.cascade);
    const ph = this.phase();
    const B = this.board;
    const cleared: Pos[] = [];
    const creates: GameEvent[] = [];
    for (const g of groups) {
      const kind = powerFor(g);
      const spot = kind ? powerSpot(g, kind, preferred) : null;
      for (const c of g.cells) {
        const piece = B.piece(c.x, c.y);
        if (!piece) continue;
        B.cells[c.y][c.x].piece = null;
        ph.events.push({ type: 'clear', id: piece.id, at: c, color: piece.color, kind: piece.kind, toward: spot ?? undefined });
        this.stats.cleared[piece.color]++;
        this.breakFrost(c, ph);
        this.breakIce(c, ph);
        cleared.push(c);
      }
      this.spreadBloom(g.cells, ph);
      let points = g.cells.length * SCORE.matchedGem;
      if (kind && spot) {
        const piece = B.newPiece(kind);
        B.cells[spot.y][spot.x].piece = piece;
        creates.push({ type: 'create', piece, at: spot });
        this.stats.powersMade++;
        points += SCORE.powerMade;
      }
      points *= this.cascade;
      this.stats.score += points;
      ph.events.push({ type: 'score', amount: points, at: centre(g.cells), cascade: this.cascade });
    }
    ph.events.push(...creates);
    // A crate next to a match takes one hit per phase.
    const crates = new Map<number, Pos>();
    for (const c of cleared) {
      for (const n of neighbours(c)) {
        if (B.cell(n.x, n.y)?.crate) crates.set(key(n, B.w), n);
      }
    }
    for (const n of crates.values()) this.hitCrate(n, ph);
    return true;
  }

  /** @internal (the clock) */ breakIce(at: Pos, ph: Phase, delay?: number) {
    const c = this.board.cells[at.y][at.x];
    if (c.ice <= 0) return;
    c.ice--;
    ph.events.push({ type: 'ice', at, layers: c.ice, delay });
    if (c.ice === 0) {
      this.stats.ice++;
      this.stats.score += SCORE.iceBroken;
    }
  }

  /** What a blast does to the floor of a cell it reaches: breaks ice, lights a sun tile. */
  /** @internal (the clock) */ blastFloor(at: Pos, ph: Phase, delay?: number) {
    this.breakIce(at, ph, delay);
    this.lightSun(at, ph, delay);
  }

  /** A power-up's blast reached a dark sun tile: it lights, for good. Matches never do. */
  /** @internal (the clock) */ lightSun(at: Pos, ph: Phase, delay?: number) {
    const c = this.board.cells[at.y][at.x];
    if (c.sun !== 1) return;
    c.sun = 2;
    ph.events.push({ type: 'sun', at, delay });
    this.stats.suns++;
    this.stats.score += SCORE.sunLit;
  }

  /**
   * A match cleared `cells`: if any of them is in bloom, every bare meadow tile among them blooms.
   * Only matches spread it; a blast never does.
   */
  /** @internal (the clock) */ spreadBloom(cells: Pos[], ph: Phase) {
    if (!this.touchesBloom(cells)) return;
    const B = this.board;
    for (const p of cells) {
      const c = B.cells[p.y][p.x];
      if (c.bloom !== 1) continue;
      c.bloom = 2;
      ph.events.push({ type: 'bloom', at: p });
      this.stats.blooms++;
      this.stats.score += SCORE.bloomed;
    }
  }

  /** Whether any of these cells is in bloom (cheap: called for every match, meadow or not). */
  /** @internal (the clock) */ touchesBloom(cells: Pos[]) {
    const B = this.board;
    for (let i = 0; i < cells.length; i++) if (B.cells[cells[i].y][cells[i].x].bloom === 2) return true;
    return false;
  }

  /** A frozen gem was cleared: the frost goes with it. */
  /** @internal (the clock) */ breakFrost(at: Pos, ph: Phase, delay?: number) {
    const c = this.board.cells[at.y][at.x];
    if (c.frost <= 0) return;
    c.frost = 0;
    ph.events.push({ type: 'frost', at, delay });
    this.stats.frost++;
    this.stats.score += SCORE.frostBroken;
  }

  /** @internal (the clock) */ hitCrate(at: Pos, ph: Phase, delay?: number) {
    const c = this.board.cells[at.y][at.x];
    if (c.ember) {
      c.crate = 0;
      c.ember = 0;
      ph.events.push({ type: 'ember', at, delay });
      this.stats.embers++;
      this.stats.score += SCORE.emberOut;
      return;
    }
    c.crate--;
    ph.events.push({ type: 'crate', at, hp: c.crate, delay });
    this.stats.score += SCORE.crateHit;
    if (c.crate === 0) {
      this.stats.crates++;
      this.stats.score += SCORE.crateBroken;
    }
  }

  // --- power-ups --------------------------------------------------------------------------------

  /** @internal (the clock) */ activationFor(piece: Piece, at: Pos, color?: number): Activation {
    this.fired.add(piece.id);
    return { id: piece.id, effect: piece.kind as PowerKind, at, color, count: 1 };
  }

  /** Two power-ups swapped together: a combo at b. */
  private combo(pa: Piece, a: Pos, pb: Piece, b: Pos) {
    const B = this.board;
    this.fired.add(pa.id);
    this.fired.add(pb.id);
    B.cells[a.y][a.x].piece = null;
    B.cells[b.y][b.x].piece = null;
    this.phase().events.push({ type: 'merge', id: pa.id, from: a, to: b });
    this.stats.combos++;
    this.fire([comboActivation(pa, pb, b)]);
  }

  /** Runs activations in waves: anything they set off goes off in the next wave. */
  private fire(first: Activation[]) {
    let wave = first;
    while (wave.length) {
      const ph = this.phase();
      const next: Activation[] = [];
      for (const act of wave) this.run(act, ph, next);
      wave = next;
    }
  }

  private run(act: Activation, ph: Phase, next: Activation[]) {
    const B = this.board;
    const { at } = act;
    const here = B.cell(at.x, at.y);
    if (here?.piece?.id === act.id) here.piece = null;

    if (act.effect === 'orb' || act.effect === 'superOrb') return this.runOrb(act, ph, next);
    if (act.effect === 'propeller') return this.runPropeller(act, ph, next);

    const cells = this.shape(act.effect, at);
    ph.events.push({ type: 'activate', id: act.id, effect: act.effect, at, cells });
    this.hit(at, ph, next, 0);
    for (const c of cells) this.hit(c, ph, next, dist(at, c));
  }

  private runOrb(act: Activation, ph: Phase, next: Activation[]) {
    const B = this.board;
    if (act.effect === 'superOrb') {
      const cells: Pos[] = [];
      B.forEachCell((c, x, y) => {
        if (!c.hole) cells.push({ x, y });
      });
      ph.events.push({ type: 'activate', id: act.id, effect: 'superOrb', at: act.at, cells });
      for (const c of cells) this.hit(c, ph, next, dist(act.at, c));
      return;
    }
    const color = act.color ?? this.commonestColor();
    const cells: Pos[] = [];
    B.forEachCell((c, x, y) => {
      if (isGem(c.piece) && c.piece.color === color) cells.push({ x, y });
    });
    ph.events.push({ type: 'activate', id: act.id, effect: 'orb', at: act.at, cells, color });
    this.hit(act.at, ph, next, 0);
    if (!act.transformTo) {
      cells.forEach((c, i) => this.hit(c, ph, next, 2 + i * 0.35));
      return;
    }
    // Orb combo: every gem of the colour becomes the other power-up, and they all go off next wave.
    for (const c of cells) {
      const kind: PowerKind =
        act.transformTo === 'rocket' ? (B.rng.next() < 0.5 ? 'rocketH' : 'rocketV') : act.transformTo;
      const fromId = B.piece(c.x, c.y)!.id;
      this.breakFrost(c, ph);
      const piece = B.newPiece(kind);
      B.cells[c.y][c.x].piece = piece;
      ph.events.push({ type: 'transform', at: c, piece, fromId });
      next.push(this.activationFor(piece, c));
    }
  }

  private runPropeller(act: Activation, ph: Phase, next: Activation[]) {
    const around = neighbours(act.at).filter((n) => this.board.playable(n.x, n.y));
    const exclude = [act.at, ...around];
    const targets: Pos[] = [];
    for (let i = 0; i < (act.count ?? 1); i++) {
      const t = this.propellerTarget([...exclude, ...targets]);
      if (t) targets.push(t);
    }
    const keys = targets.map((_, i) => `${act.id}:${i}`);
    ph.events.push({ type: 'activate', id: act.id, effect: 'propeller', at: act.at, cells: around, targets, keys });
    this.hit(act.at, ph, next, 0);
    for (const n of around) this.hit(n, ph, next, 1);
    // The propellers take off now and land later, once the board has refilled under them.
    targets.forEach((target, i) => this.landings.push({ key: keys[i], target, carry: act.carry, id: act.id }));
  }

  /** Every propeller in the air comes down: its target is hit (or the power-up it carries goes off). */
  private land() {
    const ph = this.phase();
    const next: Activation[] = [];
    const landings = this.landings;
    this.landings = [];
    const taken: Pos[] = [];
    for (const l of landings) {
      // If the target was cleared while it flew (by a cascade), it picks a new one.
      const c = this.board.cell(l.target.x, l.target.y)!;
      const at = c.crate || c.piece ? l.target : (this.propellerTarget(taken) ?? l.target);
      taken.push(at);
      ph.events.push({ type: 'land', key: l.key, at });
      this.hit(at, ph, next, 0);
      if (l.carry) next.push({ id: -l.id, effect: l.carry, at });
    }
    this.fire(next);
  }

  /** Crates first, then ice, dark sun tiles and frozen gems, then gems of a goal colour, then anything. */
  /** @internal (the clock) */ propellerTarget(exclude: Pos[]): Pos | null {
    const B = this.board;
    const tiers: Pos[][] = [[], [], [], []];
    B.forEachCell((c, x, y) => {
      if (c.hole || exclude.some((e) => samePos(e, { x, y }))) return;
      if (c.crate) tiers[0].push({ x, y });
      else if ((c.ice && c.piece) || c.frost || c.sun === 1) tiers[1].push({ x, y });
      else if (isGem(c.piece) && this.goalColors.includes(c.piece.color)) tiers[2].push({ x, y });
      else if (c.piece && !isMoon(c.piece)) tiers[3].push({ x, y });
    });
    const tier = tiers.find((t) => t.length);
    return tier ? B.rng.pick(tier) : null;
  }

  /** @internal (the clock) */ commonestColor(): number {
    const counts = new Array(6).fill(0);
    this.board.forEachCell((c) => {
      if (isGem(c.piece)) counts[c.piece.color]++;
    });
    let best = 0;
    for (let i = 1; i < counts.length; i++) if (counts[i] > counts[best]) best = i;
    return best;
  }

  /** @internal (the clock) */ shape(effect: EffectKind, at: Pos): Pos[] {
    const B = this.board;
    const out: Pos[] = [];
    const add = (x: number, y: number) => {
      const p = { x, y };
      if (B.playable(x, y) && !samePos(p, at) && !out.some((o) => samePos(o, p))) out.push(p);
    };
    const row = (y: number) => {
      for (let x = 0; x < B.w; x++) add(x, y);
    };
    const col = (x: number) => {
      for (let y = 0; y < B.h; y++) add(x, y);
    };
    const square = (r: number) => {
      for (let y = at.y - r; y <= at.y + r; y++) for (let x = at.x - r; x <= at.x + r; x++) add(x, y);
    };
    switch (effect) {
      case 'rocketH':
        row(at.y);
        break;
      case 'rocketV':
        col(at.x);
        break;
      case 'bomb':
        square(2);
        break;
      case 'bigBomb':
        square(3);
        break;
      case 'cross':
        row(at.y);
        col(at.x);
        break;
      case 'wideCross':
        for (const d of [-1, 0, 1]) {
          row(at.y + d);
          col(at.x + d);
        }
        break;
    }
    return out;
  }

  /** Something hits a cell: a crate takes damage, a gem is cleared, a power-up joins the next wave. */
  private hit(p: Pos, ph: Phase, next: Activation[], delay: number) {
    const B = this.board;
    const c = B.cell(p.x, p.y);
    if (!c || c.hole) return;
    if (c.crate > 0) {
      this.hitCrate(p, ph, delay);
      return;
    }
    const piece = c.piece;
    if (piece) {
      if (piece.kind === 'gem') {
        c.piece = null;
        ph.events.push({ type: 'clear', id: piece.id, at: p, color: piece.color, kind: 'gem', delay });
        this.stats.cleared[piece.color]++;
        this.stats.score += SCORE.blastedGem;
        this.breakFrost(p, ph, delay);
      } else if (isPower(piece) && !this.fired.has(piece.id)) {
        next.push(this.activationFor(piece, p));
      }
    }
    this.blastFloor(p, ph, delay);
  }

  // --- gravity and cascades ---------------------------------------------------------------------

  /** Moons at the bottom of their column leave the board (and what's above falls next). */
  private collectMoons(): boolean {
    const B = this.board;
    let ph: Phase | null = null;
    B.forEachCell((c, x, y) => {
      if (!isMoon(c.piece) || B.playable(x, y + 1)) return;
      ph ??= this.phase();
      ph.events.push({ type: 'moon', id: c.piece.id, at: { x, y } });
      c.piece = null;
      this.stats.moons++;
      this.stats.score += SCORE.moonDown;
    });
    return ph !== null;
  }

  /** Pieces fall and refill, then matches resolve, until the board is still. */
  private settle() {
    for (let guard = 0; guard < 100; guard++) {
      const landed = this.gravity();
      if (this.collectMoons()) continue;
      // Propellers in the air land once the refill under them has fallen, before its matches (waiting
      // for the whole cascade left them hovering), and whatever they set off settles in turn.
      if (this.landings.length) {
        this.land();
        continue;
      }
      if (this.matchPhase(landed)) continue;
      break;
    }
    if (!this.board.hasValidMove()) this.shuffle();
  }

  /**
   * Moves pieces down one cell per tick (sliding diagonally past crates, holes and frozen gems when nothing can
   * fall straight), spawning new gems at the top of each column. Returns where moved pieces landed,
   * lowest first, so cascade power-ups appear where things fell.
   */
  private gravity(): Pos[] {
    const B = this.board;
    const paths = new Map<number, FallPath>();
    const where = new Map<number, Pos>();
    let tick = 0;

    const move = (from: Pos, to: Pos) => {
      const piece = B.cells[from.y][from.x].piece!;
      B.cells[from.y][from.x].piece = null;
      B.cells[to.y][to.x].piece = piece;
      if (!paths.has(piece.id)) paths.set(piece.id, { id: piece.id, start: tick, path: [from] });
      where.set(piece.id, to);
    };

    for (; tick < 200; tick++) {
      const moved = new Set<number>();
      let any = false;
      for (let y = B.h - 2; y >= 0; y--) {
        for (let x = 0; x < B.w; x++) {
          const p = B.piece(x, y);
          if (!p || moved.has(p.id) || !B.movable(x, y)) continue;
          if (B.open(x, y + 1) && !B.piece(x, y + 1)) {
            move({ x, y }, { x, y: y + 1 });
            moved.add(p.id);
            any = true;
          }
        }
      }
      for (let x = 0; x < B.w; x++) {
        const s = B.spawnRow(x);
        if (s < 0 || !B.open(x, s) || B.piece(x, s)) continue;
        const piece = B.randomGem();
        B.cells[s][x].piece = piece;
        paths.set(piece.id, { id: piece.id, start: tick, path: [{ x, y: s - 1 }], spawned: piece });
        where.set(piece.id, { x, y: s });
        moved.add(piece.id);
        any = true;
      }
      if (!any) {
        // Nothing can fall straight down: slide one piece diagonally into a gap under a crate or hole.
        const dirs = tick % 2 ? [1, -1] : [-1, 1];
        outer: for (let y = B.h - 2; y >= 0; y--) {
          for (let x = 0; x < B.w; x++) {
            const p = B.piece(x, y);
            if (!p || moved.has(p.id) || !B.movable(x, y)) continue;
            for (const dx of dirs) {
              const tx = x + dx;
              if (B.open(tx, y + 1) && !B.piece(tx, y + 1) && !this.fedFromAbove(tx, y + 1)) {
                move({ x, y }, { x: tx, y: y + 1 });
                moved.add(p.id);
                any = true;
                break outer;
              }
            }
          }
        }
      }
      if (!any) break;
      for (const path of paths.values()) path.path.push(where.get(path.id)!);
    }

    if (!paths.size) return [];
    if (this.board.calmRefills) this.calm(paths, where);
    // Each path holds one position per tick from its start tick to the end.
    this.phase().events.push({ type: 'fall', paths: [...paths.values()], ticks: tick });
    return [...where.values()].sort((a, b) => b.y - a.y || a.x - b.x);
  }

  /** `Board.calmRefills`: recolours each new gem that landed in a match to one that makes none, if any. */
  private calm(paths: Map<number, FallPath>, where: Map<number, Pos>) {
    const B = this.board;
    for (const { spawned } of paths.values()) {
      if (!spawned) continue;
      const { x, y } = where.get(spawned.id)!;
      B.calmNew(x, y);
    }
  }

  /** Whether an empty cell will be filled by something falling straight down into it. */
  private fedFromAbove(x: number, y: number): boolean {
    const B = this.board;
    for (let yy = y - 1; yy >= 0; yy--) {
      const c = B.cell(x, yy)!;
      if (c.hole || c.crate || c.frost) return false;
      if (c.piece) return true;
    }
    return B.spawnRow(x) >= 0;
  }

  /** No moves left: mix the gems (frozen ones stay put) until there's a move and no ready-made match. */
  /** @internal (the clock) */ shuffle() {
    const B = this.board;
    const spots: Pos[] = [];
    B.forEachCell((c, x, y) => {
      if (looseGem(c)) spots.push({ x, y });
    });
    const pieces = spots.map((s) => B.piece(s.x, s.y)!);
    for (let attempt = 0; attempt < 100; attempt++) {
      const order = B.rng.shuffle([...pieces]);
      spots.forEach((s, i) => (B.cells[s.y][s.x].piece = order[i]));
      if (!findGroups(B).length && B.hasValidMove()) break;
      if (attempt === 99) {
        // Give up mixing (only on tiny or crowded boards): recolour until there's a move and no match.
        for (let tries = 0; tries < 100; tries++) {
          for (const s of spots) B.cells[s.y][s.x].piece!.color = B.rng.int(B.colors);
          if (!findGroups(B).length && B.hasValidMove()) break;
        }
      }
    }
    const moves = spots.map((s) => ({ id: B.piece(s.x, s.y)!.id, to: s }));
    this.phase().events.push({ type: 'shuffle', moves });
  }

  private place(at: Pos, piece: Piece) {
    this.board.cells[at.y][at.x].piece = piece;
  }
}

/** What two power-ups swapped together make, going off at b. */
export function comboActivation(pa: Piece, pb: Piece, b: Pos): Activation {
  const kinds = [pa.kind, pb.kind];
  const has = (k: string) => kinds.some((x) => x.startsWith(k));
  const other = (k: string) => kinds.find((x) => !x.startsWith(k)) as PowerKind;
  const id = pb.id;
  if (has('orb') && kinds[0] === kinds[1]) return { id, effect: 'superOrb', at: b };
  if (has('orb')) {
    const o = other('orb');
    return { id, effect: 'orb', at: b, transformTo: o === 'bomb' ? 'bomb' : o === 'propeller' ? 'propeller' : 'rocket' };
  }
  if (kinds[0] === 'propeller' && kinds[1] === 'propeller') return { id, effect: 'propeller', at: b, count: 3 };
  if (has('propeller')) return { id, effect: 'propeller', at: b, carry: other('propeller'), count: 1 };
  if (has('rocket') && !has('bomb')) return { id, effect: 'cross', at: b };
  if (has('rocket')) return { id, effect: 'wideCross', at: b };
  return { id, effect: 'bigBomb', at: b };
}

/** The four cells beside one (some may be off the board). */
export function neighbours(p: Pos): Pos[] {
  return [
    { x: p.x, y: p.y - 1 },
    { x: p.x + 1, y: p.y },
    { x: p.x, y: p.y + 1 },
    { x: p.x - 1, y: p.y },
  ];
}

export function dist(a: Pos, b: Pos) {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

export function centre(cells: Pos[]): Pos {
  const x = cells.reduce((s, c) => s + c.x, 0) / cells.length;
  const y = cells.reduce((s, c) => s + c.y, 0) / cells.length;
  return { x, y };
}

/** Where an ember may be in the top two rows: the two outer cells each side of the top row, the outer cell of the second. */
const emberRoom = (p: Pos, w: number) => {
  const edge = Math.min(p.x, w - 1 - p.x);
  return p.y === 0 ? edge < 2 : p.y === 1 ? edge < 1 : true;
};
