import { adjacent, isGem, isMoon, isPower, key, looseGem, movableCell, openCell, samePos } from './board';
import { SCORE, centre, comboActivation, dist, neighbours, type Activation, type Engine, type TurnResult } from './engine';
import { findGroups, findGroupsIn, powerFor, powerSpot } from './match';
import { sawOf } from './modes';
import type { Board } from './board';
import type { BoostKind, GameEvent, Phase, Piece, Pos, TurnStats } from './types';

/**
 * ADR 0002 prototype: a move resolved on a clock. Time is integer ms of the move (rule time, the same
 * on every copy of the board). Each piece falls on its own, pieces at rest match as soon as they are
 * at rest, and power-ups hit cells when their blast reaches them; a propeller lands when it arrives.
 * The result is one phase holding every event in time order, with `times` saying when each starts.
 *
 * The durations are what the screen already draws (BoardView): a rule here is a length of animation there.
 */
export const CLOCK = {
  /** A swap, and two power-ups merging. */
  swap: 150,
  merge: 140,
  /** A cleared gem's cell is empty this long after (the pop; the gems above start falling then). */
  clear: 190,
  /** A gem drawn into a new power-up. */
  gather: 140,
  /** A new power-up appears this long after its match. */
  create: 110,
  /** A power-up going off leaves its cell this long after. */
  popPower: 160,
  /** A rocket's flight, a bomb's ring and an orb's beams, per cell (UNIT on screen). */
  cell: 42,
  /** A power-up that is hit goes off this long after. */
  fuse: 60,
  /** An orb combo's gems become power-ups and go off this long after. */
  transform: 300,
  /** A power-up from the tray is thrown in: it can't be moved (or fall) until it has landed. */
  drop: 600,
  /** A propeller's flight: lift 280 + fly 850 + dive 110 on screen (boardView's `fly` is what is left of this). */
  flight: 1240,
  /** A piece starts falling this long after the cell under it emptied (the column peels off). */
  stagger: 30,
  /** A diagonal step takes this many times a straight one. */
  slide: 1.3,
};

/**
 * A falling piece's arrival at each next cell, in ms, from rest: d = g t^2 / 2 with the screen's
 * GRAVITY of 165 cells/s^2 (110 ms to the first cell, then quicker), held at the last.
 */
/** Which way a stuck piece tries to slide first (by its cell's parity). */
const RIGHT_FIRST = [1, -1] as const;
const LEFT_FIRST = [-1, 1] as const;

const CLOCK_FALL = [110, 46, 35, 29, 26, 24, 21, 20, 19, 18, 17, 16];

interface Mover {
  /** Which fall of this piece (a piece stopped and started again is a new one): its arrivals check it. */
  v: number;
  piece: Piece;
  to: Pos;
  arrive: number;
  step: number;
  path: Pos[];
  times: number[];
  spawned?: Piece;
}

/** What happens at a job's time. Plain data, so a whole simulation can be copied (see Sim.save). */
type JobData =
  | { k: 'input'; i: number }
  | { k: 'free'; cell: number }
  | { k: 'wake'; key: number; cell: number }
  | { k: 'arrive'; id: number; v: number }
  | { k: 'place'; at: Pos; piece: Piece }
  | { k: 'hit'; p: Pos; gen: number; who: Who }
  | { k: 'act'; act: Activation; gen: number; who: Who }
  | { k: 'land'; key: string; target: Pos; act: Activation; gen: number; who: Who }
  | { k: 'unhold'; id: number }
  | { k: 'release'; a: Pos; b: Pos; aId: number; bId: number; act: Activation | null; push: boolean; who: Who };

/**
 * Who set something off (ADR 0004): the player, and which of the chain's moves (`i`, its index in the
 * inputs), so that of two at once the later move wins. Undefined in single player.
 */
type Who = { p: 0 | 1; i: number } | undefined;

/** Per cell (by key), 1 where the piece is settled: see Sim.settledMask. */
type Settled = Uint8Array;

interface Out {
  t: number;
  seq: number;
  e: GameEvent;
}

interface Job {
  t: number;
  /** Moves come first at their time, in the order they were made; then the rest in the order set. */
  order: number;
  seq: number;
  job: JobData;
}

/**
 * Everything a simulation is at one moment (the board and the engine's counts too), copied whole;
 * but of the events, only how many there were (they never change once out: see ChainSaves.out).
 */
export interface ClockSave {
  data: unknown;
  out: number;
}

/**
 * A deep copy of plain data (objects, arrays, Maps, Sets, typed arrays), as structuredClone makes it:
 * an object reached twice is copied once, so pieces shared between the board and the jobs stay shared.
 * A few times quicker than structuredClone, which serializes. Plain data only: a class instance would
 * lose its prototype, and a sparse array's holes come back as undefined.
 */
function deepCopy<T>(v: T, seen = new Map<object, unknown>()): T {
  if (typeof v !== 'object' || v === null) return v;
  const done = seen.get(v);
  if (done !== undefined) return done as T;
  if (Array.isArray(v)) {
    const a: unknown[] = new Array(v.length);
    seen.set(v, a);
    for (let i = 0; i < v.length; i++) {
      const x = v[i];
      a[i] = typeof x === 'object' && x !== null ? deepCopy(x, seen) : x;
    }
    return a as T;
  }
  if (v instanceof Map) {
    const m = new Map();
    seen.set(v, m);
    for (const [k, x] of v) m.set(deepCopy(k, seen), deepCopy(x, seen));
    return m as T;
  }
  if (v instanceof Set) {
    const s = new Set();
    seen.set(v, s);
    for (const x of v) s.add(deepCopy(x, seen));
    return s as T;
  }
  if (ArrayBuffer.isView(v)) {
    const t = (v as unknown as Float64Array).slice();
    seen.set(v, t);
    return t as T;
  }
  const o: Record<string, unknown> = {};
  seen.set(v, o);
  for (const k in v) o[k] = deepCopy((v as Record<string, unknown>)[k], seen);
  return o as T;
}

/** Looks go over the whole board every time, as before the dirty columns (for the test that they agree). */
let fullLooks = false;
/** @internal (tests/clock-looks.test.ts) */
export function setFullLooks(on: boolean) {
  fullLooks = on;
}

class Sim {
  readonly B;
  now = 0;
  private jobs: Job[] = [];
  private seq = 0;
  private out: Out[] = [];
  /** Take a save before each move (for a chain that may grow: see runChain). */
  keep = false;
  /** The chain's moves name their players (ADR 0004): owners and credit are kept. */
  players = false;
  /** The chain's last move was refused: nothing more to play. */
  private stopped = false;
  private movers = new Map<number, Mover>();
  /** Cells emptied by a clear, until the clear has played (by cell key: until when, -1 for none). */
  private blocked: Float64Array;
  /** When each cell last emptied, by cell key (a piece above starts falling `stagger` after). */
  private vacated: Float64Array;
  /** Power-ups hit and about to go off: they stay where they are. */
  private pinned = new Set<number>();
  /** Cascade generation of each piece: one more than the match whose hole it fell into. */
  private gen = new Map<number, number>();
  private colGen: number[];
  /** Who each piece belongs to: whoever swapped it, or made the gap it fell into. */
  private owner = new Map<number, Who>();
  /** When each piece last came to rest or was swapped: of a group, the last to arrive completed it. */
  private restedAt = new Map<number, number>();
  /**
   * Who made the gap at each cell (by cell key): a clear, a blast, a crate breaking, or a piece falling
   * or sliding out, which passes on its own owner. A piece moving into a cell takes its owner from it.
   */
  private gapWho: Who[] = [];
  /** Each player's share of the score so far, and how much of it was handed out (see claim). */
  credit: [number, number] = [0, 0];
  private claimed = 0;
  /** Cells where pieces came to rest just now, lowest first: where cascade power-ups appear. */
  private rested: Pos[] = [];
  preferred: Pos[] = [];
  /** Pieces being swapped, until the swap has played: they neither fall nor match yet. */
  private held = new Set<number>();
  /** Cells a propeller came down on while they were empty: the next piece to arrive there is hit. */
  private mines = new Map<number, { gen: number; who: Who }>();
  /** Propeller targets in the air, so two don't pick the same cell. */
  private flying: Pos[] = [];
  /** Looks due later at a cell (`cell + t * 4096`), so each is scheduled once. */
  private wakes = new Set<number>();
  private versions = 0;
  /**
   * The settled colours of the last look for groups that found none (see matchNow). A pure cache: the
   * same colours always find the same groups, so it is never saved or loaded with the rest.
   */
  private noGroups: Int8Array | null = null;
  /**
   * Columns that may have changed since the last look that found nothing to do (1 = changed). A look
   * (settleNow) only goes over these and, for slides, their neighbours: in any other column it would
   * find what it found last time, nothing, with no effects (a look held back only by time has already
   * scheduled the wake that ends the wait, and the wake marks its column). Kept apart from saves:
   * after a load everything is marked.
   */
  private dirty: Uint8Array;
  /** Each column's settled pieces and their colours as of the last look (see matchNow), by cell key. */
  private settled: Settled;
  private colors: Int8Array;
  /** The board has moons (only a level's layout places them, so none come later). */
  private moons: boolean;
  /** The chain's moves, and which the board took. */
  inputs: ClockInput[] = [];
  taken: boolean[] = [];
  /** A copy of everything taken just before each move is made (see runChain). */
  saves: (ClockSave | undefined)[] = [];

  constructor(readonly E: Engine) {
    this.B = E.board;
    this.colGen = new Array(this.B.w).fill(0);
    this.blocked = new Float64Array(this.B.w * this.B.h).fill(-1);
    this.vacated = new Float64Array(this.B.w * this.B.h).fill(-Infinity);
    this.dirty = new Uint8Array(this.B.w).fill(1);
    this.settled = new Uint8Array(this.B.w * this.B.h);
    this.colors = new Int8Array(this.B.w * this.B.h);
    this.moons = this.B.cells.some((row) => row.some((c) => isMoon(c.piece)));
  }

  /** Column x may have changed (see dirty). */
  private mark(x: number) {
    this.dirty[x] = 1;
  }

  private markAll() {
    this.dirty.fill(1);
  }

  /** Whether a look at column x (or a slide into a neighbour) needs doing: it or a neighbour changed. */
  private near(x: number) {
    const d = this.dirty;
    return d[x] === 1 || (x > 0 && d[x - 1] === 1) || (x + 1 < d.length && d[x + 1] === 1);
  }

  /** The score added since the last claim goes to `who` (to no one in single player). */
  private claim(who: Who) {
    const score = this.E.stats.score;
    if (who) this.credit[who.p] += score - this.claimed;
    this.claimed = score;
  }

  /** Points scored by `who`'s doing. Every score the clock adds goes through here or `take`. */
  private score(points: number, who: Who) {
    this.E.stats.score += points;
    this.claim(who);
  }

  /** Someone made a gap at p (only tracked in a chain with players). */
  private gap(p: Pos, who: Who) {
    if (this.players) this.gapWho[this.k(p)] = who;
  }

  /** A piece moves from `from` into `to`: it belongs to whoever made the gap at `to`, and leaves its own behind. */
  private own(id: number, to: Pos, from?: Pos) {
    if (!this.players) return;
    const who = this.gapWho[this.k(to)];
    this.owner.set(id, who);
    if (from) this.gapWho[this.k(from)] = who;
  }

  at(t: number, job: JobData) {
    if (t < this.now) throw new Error(`clock: a job in the past (${t} < ${this.now} ms)`);
    const j: Job = { t, order: job.k === 'input' ? job.i : Infinity, seq: this.seq++, job };
    const after = (x: Job) => x.t > t || (x.t === t && (x.order > j.order || (x.order === j.order && x.seq > j.seq)));
    let i = this.jobs.length;
    while (i > 0 && after(this.jobs[i - 1])) i--;
    this.jobs.splice(i, 0, j);
  }

  private dispatch(j: JobData) {
    // The jobs that happen most change one column and mark it (see dirty); any other may change any cell.
    if (j.k !== 'free' && j.k !== 'wake' && j.k !== 'arrive') this.markAll();
    switch (j.k) {
      case 'input': {
        if (this.keep && !this.saves[j.i]) this.saves[j.i] = this.save();
        const inp = this.inputs[j.i];
        const who: Who = inp.p === undefined ? undefined : { p: inp.p, i: j.i };
        this.taken[j.i] = inp.boost ? this.dropIn(inp.boost, who) : this.input(inp.a, inp.b, who, inp.saw);
        // The chain's new move refused: the rest would play as it already did.
        if (!this.taken[j.i] && j.i === this.inputs.length - 1) this.stopped = true;
        return;
      }
      case 'free':
        if (this.blocked[j.cell] > this.now) return;
        this.blocked[j.cell] = -1;
        this.vacated[j.cell] = this.now;
        this.mark(j.cell % this.B.w);
        return;
      case 'wake':
        this.wakes.delete(j.key);
        this.mark(j.cell % this.B.w);
        return;
      case 'arrive':
        return this.arrived(j.id, j.v);
      case 'place':
        this.B.cells[j.at.y][j.at.x].piece = j.piece;
        return;
      case 'hit':
        return this.hit(j.p, j.gen, j.who);
      case 'act':
        return this.activate(j.act, j.who, j.gen);
      case 'land':
        return this.land(j.key, j.target, j.act, j.gen, j.who);
      case 'unhold':
        this.held.delete(j.id);
        return;
      case 'release':
        return this.release(j);
    }
  }

  /** Fields that are not the simulation's state. */
  private static readonly FIXED = new Set(['B', 'E', 'saves', 'inputs', 'taken', 'out', 'keep', 'stopped', 'players', 'why', 'noGroups', 'dirty', 'settled', 'colors', 'moons']);

  /** A copy of the whole simulation now, with the board and the engine's counts (one copy, so shared pieces stay shared). */
  save(): ClockSave {
    const sim: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(this)) if (!Sim.FIXED.has(k)) sim[k] = v;
    const { B, E } = this;
    return { out: this.out.length, data: deepCopy({ sim, cells: B.cells, nextId: B.nextId, rng: B.rng.state, stats: E.stats, fired: E.fired, cascade: E.cascade }) };
  }

  /** Puts everything back as a save had it (the board in place), with the events out by then. */
  load(save: ClockSave, out: readonly Out[]) {
    this.out = out.slice(0, save.out);
    const d = deepCopy(save.data) as { sim: Record<string, unknown>; cells: Board['cells']; nextId: number; rng: number; stats: TurnStats; fired: Set<number>; cascade: number };
    Object.assign(this, d.sim);
    this.B.cells = d.cells;
    this.B.nextId = d.nextId;
    this.B.rng.state = d.rng;
    this.E.stats = d.stats;
    this.E.fired = d.fired;
    this.E.cascade = d.cascade;
    this.markAll();
  }

  emit(e: GameEvent, t = this.now) {
    this.out.push({ t, seq: this.out.length, e });
  }

  /** Runs an engine helper that writes to a phase, and emits what it wrote now (without its delays). */
  private take(fn: (ph: Phase) => void, who: Who) {
    const ph: Phase = { events: [] };
    fn(ph);
    for (const e of ph.events) {
      if ('delay' in e) delete e.delay;
      this.emit(e);
    }
    // What the engine's helper scored (ice, frost, crates) is `who`'s.
    this.claim(who);
  }

  private k(p: Pos) {
    return key(p, this.B.w);
  }

  /** Open, empty, and not just cleared: a piece may fall in. */
  private free(x: number, y: number) {
    const B = this.B;
    if (x < 0 || y < 0 || x >= B.w || y >= B.h) return false;
    const c = B.cells[y][x];
    return !c.hole && c.crate === 0 && !c.piece && this.blocked[y * B.w + x] < 0;
  }

  /** Whether the cell (by key) was emptied by a clear that hasn't played yet. */
  private isBlocked(k: number) {
    return this.blocked[k] >= 0;
  }

  block(p: Pos, until: number, who: Who) {
    this.gap(p, who);
    const k = this.k(p);
    this.blocked[k] = Math.max(until, this.blocked[k]);
    this.at(until, { k: 'free', cell: k });
  }


  /** Runs every job to the end; `first` is one taken off the queue at the current time (see runChain). */
  run(first?: JobData) {
    for (let guard = 0; guard < 20000 && !this.stopped; guard++) {
      if (first) {
        this.dispatch(first);
        first = undefined;
      } else {
        this.settleNow();
        const job = this.jobs.shift();
        if (!job) break;
        this.now = job.t;
        this.dispatch(job.job);
      }
      for (let n = 0; this.jobs.length && this.jobs[0].t === this.now && !this.stopped; n++) {
        if (n > 5000) throw new Error(`clock stuck at ${this.now} ms`);
        this.dispatch(this.jobs.shift()!.job);
      }
      if (guard === 19999) throw new Error(`clock never settled (${this.now} ms)`);
    }
  }

  private settleNow() {
    for (let i = 0; i < 50; i++) {
      // Each step marks what it changed (startFalls the columns its falls start and land in, the others
      // every column), so the steps after it look there. Only a pass that did nothing clears the marks.
      if (fullLooks) this.markAll();
      const fell = this.startFalls();
      const matched = this.matchNow();
      const moons = this.collectMoons();
      const mined = this.fireMines();
      if (!fell && !matched && !moons && !mined) {
        this.dirty.fill(0);
        break;
      }
    }
    if (this.rested.length) this.rested = [];
  }

  // --- falling ----------------------------------------------------------------------------------

  private stepMs(step: number) {
    return CLOCK_FALL[Math.min(step, CLOCK_FALL.length - 1)];
  }

  /** Whether a piece may start falling into this cell now; schedules a look later if only the stagger holds it. */
  private ready(x: number, y: number) {
    const k = y * this.B.w + x;
    const t = this.vacated[k] + CLOCK.stagger;
    if (t <= this.now) return true;
    const w = k + t * 4096;
    if (!this.wakes.has(w)) {
      this.wakes.add(w);
      this.at(t, { k: 'wake', key: w, cell: k });
    }
    return false;
  }

  /** The piece at (x, y, inside the board) if it is at rest, free to move, and gravity can move it. */
  private loose(x: number, y: number): Piece | null {
    const c = this.B.cells[y][x];
    const p = c.piece;
    if (!p || !movableCell(c) || this.movers.has(p.id) || this.pinned.has(p.id) || this.held.has(p.id)) return null;
    return p;
  }

  private startFalls(): boolean {
    const B = this.B;
    const near: boolean[] = [];
    let anyNear = false;
    for (let x = 0; x < B.w; x++) {
      near[x] = this.near(x);
      if (near[x]) anyNear = true;
    }
    if (!anyNear) return false;
    let any = false;
    for (let y = B.h - 2; y >= 0; y--) {
      for (let x = 0; x < B.w; x++) {
        if (!near[x] || !this.free(x, y + 1)) continue;
        const p = this.loose(x, y);
        if (p && this.ready(x, y + 1)) {
          this.startMove(p, { x, y }, { x, y: y + 1 });
          any = true;
        }
      }
    }
    for (let x = 0; x < B.w; x++) {
      const s = B.spawnRow(x);
      if (!near[x] || s < 0 || !this.free(x, s) || !this.ready(x, s)) continue;
      const piece = B.randomGem();
      this.startMove(piece, { x, y: s - 1 }, { x, y: s }, piece);
      any = true;
    }
    // Stuck behind a crate, a hole or a frozen gem: slide one cell diagonally into a gap nothing falls into.
    for (let y = B.h - 2; y >= 0; y--) {
      for (let x = 0; x < B.w; x++) {
        // (Nothing to slide into: skip the piece's own checks, which have no effects.)
        if (!near[x] || this.free(x, y + 1) || (!this.free(x - 1, y + 1) && !this.free(x + 1, y + 1))) continue;
        const p = this.loose(x, y);
        if (!p || this.movingBelow(x, y)) continue;
        const dirs = (x + y) % 2 ? RIGHT_FIRST : LEFT_FIRST;
        for (const dx of dirs) {
          const t = { x: x + dx, y: y + 1 };
          if (this.free(t.x, t.y) && !this.fedFromAbove(t.x, t.y) && this.ready(t.x, t.y)) {
            this.startMove(p, { x, y }, t, undefined, CLOCK.slide);
            any = true;
            break;
          }
        }
      }
    }
    return any;
  }

  /** Whether the piece under (x, y) is falling (or the cell is about to empty): this one will follow. */
  private movingBelow(x: number, y: number) {
    const below = this.B.cells[y + 1][x].piece;
    return (below && this.movers.has(below.id)) || this.isBlocked((y + 1) * this.B.w + x);
  }

  private fedFromAbove(x: number, y: number): boolean {
    const B = this.B;
    for (let yy = y - 1; yy >= 0; yy--) {
      const c = B.cells[yy][x];
      if (!movableCell(c)) return false;
      if (c.piece || this.isBlocked(yy * B.w + x)) return true;
    }
    return B.spawnRow(x) >= 0;
  }

  /**
   * A piece starts falling (or sliding) from `from` into `to`: it changes those two columns. A cell it
   * leaves was emptied just now, so nothing can fall into it before its stagger: the looks this pass
   * skips in clean columns would only have scheduled the wake the next look schedules too.
   */
  private startMove(piece: Piece, from: Pos, to: Pos, spawned?: Piece, slow = 1) {
    const B = this.B;
    this.mark(from.x);
    this.mark(to.x);
    if (!spawned) {
      B.cells[from.y][from.x].piece = null;
      this.vacated[this.k(from)] = this.now;
    }
    B.cells[to.y][to.x].piece = piece;
    this.own(piece.id, to, spawned ? undefined : from);
    const arrive = this.now + Math.round(this.stepMs(0) * slow);
    const m: Mover = { v: ++this.versions, piece, to, arrive, step: 1, path: [from, to], times: [this.now, arrive], spawned };
    this.movers.set(piece.id, m);
    this.gen.set(piece.id, this.colGen[to.x]);
    this.at(arrive, { k: 'arrive', id: piece.id, v: m.v });
  }

  private arrived(id: number, v: number) {
    const m = this.movers.get(id);
    if (!m || m.v !== v) return; // cleared or stopped on the way
    const B = this.B;
    const { x, y } = m.to;
    // A fall goes straight down: only this column changes (but for a mine's hit, below).
    this.mark(x);
    const mine = this.mines.get(this.k(m.to));
    if (mine !== undefined) {
      this.markAll();
      // A propeller came down here while it was empty: this piece takes the hit as it arrives.
      this.mines.delete(this.k(m.to));
      this.rest(m);
      this.hit(m.to, mine.gen, mine.who);
      return;
    }
    const below = { x, y: y + 1 };
    if (B.movable(x, y) && this.free(below.x, below.y)) {
      // Falls on, a little quicker each cell.
      if (m.times[m.times.length - 1] < this.now) {
        m.path.push(m.to);
        m.times.push(this.now);
      }
      B.cells[y][x].piece = null;
      this.vacated[this.k(m.to)] = this.now;
      B.cells[below.y][below.x].piece = m.piece;
      this.own(id, below, m.to);
      m.to = below;
      m.arrive = this.now + this.stepMs(m.step++);
      m.path.push(below);
      m.times.push(m.arrive);
      this.gen.set(m.piece.id, this.colGen[x]);
      this.at(m.arrive, { k: 'arrive', id, v });
      return;
    }
    const under = B.piece(below.x, below.y);
    const follow = under && this.movers.get(under.id);
    if (follow) {
      // The piece under it is still falling: look again when it next arrives somewhere.
      m.arrive = Math.max(this.now, follow.arrive);
      this.at(m.arrive, { k: 'arrive', id, v });
      return;
    }
    this.rest(m);
  }

  /** A piece comes to rest where it is (or is stopped there): its fall is written as one segment. */
  private rest(m: Mover) {
    this.movers.delete(m.piece.id);
    if (this.players) this.restedAt.set(m.piece.id, this.now);
    // `Board.calmRefills` (Scramble): a new gem landing in a match takes a colour that makes none.
    if (m.spawned && this.B.calmRefills && m.times[m.times.length - 1] <= this.now) this.B.calmNew(m.to.x, m.to.y);
    this.emit({ type: 'fall', paths: [{ id: m.piece.id, start: 0, path: m.path, times: m.times, spawned: m.spawned }], ticks: 0 }, m.times[0]);
    if (m.times[m.times.length - 1] > this.now) {
      // Stopped on the way (hit): it is there now.
      m.times[m.times.length - 1] = this.now;
      return;
    }
    this.rested.push(m.to);
    this.rested.sort((a, b) => b.y - a.y || a.x - b.x);
  }

  /**
   * A mined cell that got a piece some other way than falling in (a power-up made there, a swap, a
   * drop from the tray): that piece takes the propeller's hit.
   */
  private fireMines(): boolean {
    if (!this.mines.size) return false;
    let any = false;
    for (const [k, { gen, who }] of [...this.mines]) {
      const p = { x: k % this.B.w, y: Math.floor(k / this.B.w) };
      const piece = this.B.piece(p.x, p.y);
      if (!piece || this.movers.has(piece.id)) continue;
      this.mines.delete(k);
      this.hit(p, gen, who);
      any = true;
    }
    if (any) this.markAll();
    return any;
  }

  /** Moons at rest at the bottom of their column leave the board, however they got there (a fall or a swap). */
  private collectMoons(): boolean {
    const B = this.B;
    if (!this.moons || !this.dirty.includes(1)) return false;
    let any = false;
    for (let y = 0; y < B.h; y++) {
      for (let x = 0; x < B.w; x++) {
        if (!this.dirty[x]) continue;
        const c = B.cells[y][x];
        const p = c.piece;
        if (!isMoon(p) || this.movers.has(p.id) || this.held.has(p.id) || B.playable(x, y + 1)) continue;
        c.piece = null;
        this.emit({ type: 'moon', id: p.id, at: { x, y } });
        this.E.stats.moons++;
        const who = this.owner.get(p.id);
        this.score(SCORE.moonDown, who);
        this.block({ x, y }, this.now + CLOCK.clear, who);
        any = true;
      }
    }
    if (any) this.markAll();
    return any;
  }

  // --- matching ---------------------------------------------------------------------------------

  /** Settled: at rest, and on something that won't fall away (a piece at rest that won't either). */
  private settledMask(): Settled {
    const s = new Uint8Array(this.B.w * this.B.h);
    for (let x = 0; x < this.B.w; x++) this.settleColumn(x, s);
    return s;
  }

  /** Writes column x of the settled mask into s (a column depends on nothing outside it). */
  private settleColumn(x: number, s: Settled) {
    const B = this.B;
    const w = B.w;
    for (let y = B.h - 1; y >= 0; y--) {
      const c = B.cells[y][x];
      const p = c.piece;
      const k = y * w + x;
      if (!p || this.movers.has(p.id) || this.held.has(p.id)) s[k] = 0;
      else {
        const under = y + 1 < B.h ? B.cells[y + 1][x] : null;
        if (!movableCell(c) || !under || !openCell(under)) s[k] = 1;
        else s[k] = under.piece ? s[k + w] : 0;
      }
    }
  }

  /** The board as findGroups sees it with only settled pieces (and those at `also`). */
  private settledView(settled = this.settledMask(), also: Pos[] = []) {
    const B = this.B;
    return { w: B.w, h: B.h, gemColor: (x: number, y: number) => (B.inside(x, y) && (settled[y * B.w + x] || also.some((p) => samePos(p, { x, y }))) ? B.gemColor(x, y) : -1) };
  }

  /** Whether a group on this view takes in a or b. */
  private matchesAt(view: ReturnType<Sim['settledView']>, a: Pos, b: Pos) {
    return findGroups(view).some((g) => g.cells.some((c) => samePos(c, a) || samePos(c, b)));
  }

  private matchNow(): boolean {
    const B = this.B;
    const E = this.E;
    // The settled pieces and their colours (-1 elsewhere), all findGroups reads, brought up to date in
    // the columns that changed. Most looks come after a piece only moved on in its fall, and find the
    // same colours as the last look that found no group: no group now either, so the search is skipped
    // (profiled 12-10: it was a quarter of the server's time).
    // (noGroups, when kept, equals the colours outside the changed columns: only a look that did
    // nothing clears the marks, so only the changed columns are compared and copied.)
    const { settled, colors, dirty } = this;
    const none = this.noGroups;
    let changed = false;
    let same = !!none;
    for (let x = 0; x < B.w; x++) {
      if (!dirty[x]) continue;
      changed = true;
      this.settleColumn(x, settled);
      for (let y = 0; y < B.h; y++) {
        const k = y * B.w + x;
        const p = B.cells[y][x].piece;
        colors[k] = settled[k] && isGem(p) ? p.color : -1;
        if (same && none![k] !== colors[k]) same = false;
      }
    }
    // Nothing changed since a look that did nothing: nothing to do now either.
    if (!changed || same) return false;
    const found = findGroupsIn(colors, B.w, B.h);
    if (found.length) this.noGroups = null;
    else if (!none) this.noGroups = colors.slice();
    else for (let x = 0; x < B.w; x++) if (dirty[x]) for (let y = 0; y < B.h; y++) none[y * B.w + x] = colors[y * B.w + x];
    // A group waits while a piece of its colour is still coming into a cell beside it: matched now,
    // it would leave that piece out (a 3 where the board is about to make a 4 or an L).
    // (Into a cell beside it that isn't settled: the first piece in or above it, falling, is what comes.)
    const coming = (c: Pos, color: number) => {
      for (let y = c.y; y >= 0; y--) {
        const cell = B.cells[y][c.x];
        if (cell.hole || cell.crate || cell.frost || settled[y * B.w + c.x]) return false;
        if (cell.piece) return isGem(cell.piece) && cell.piece.color === color;
      }
      return false;
    };
    const groups = found.filter((g) => !g.cells.some((c) => neighbours(c).some((n) => B.inside(n.x, n.y) && coming(n, g.color))));
    if (!groups.length) return false;
    const preferred = this.preferred.length ? this.preferred : this.rested;
    // A player's swap makes a first match, however its pieces got where they are.
    const swapped = this.preferred;
    this.preferred = [];
    const cleared: Pos[] = [];
    for (const g of groups) {
      const who = this.completer(g.cells);
      const fresh = g.cells.some((c) => swapped.some((s) => samePos(s, c)));
      const cascade = fresh ? 1 : 1 + Math.max(0, ...g.cells.map((c) => this.gen.get(B.piece(c.x, c.y)?.id ?? -1) ?? 0));
      E.stats.maxCascade = Math.max(E.stats.maxCascade, cascade);
      const kind = powerFor(g);
      const spot = kind ? powerSpot(g, kind, preferred) : null;
      for (const c of g.cells) {
        const piece = B.piece(c.x, c.y);
        if (!piece) continue;
        B.cells[c.y][c.x].piece = null;
        this.emit({ type: 'clear', id: piece.id, at: c, color: piece.color, kind: piece.kind, toward: spot ?? undefined, cascade });
        E.stats.cleared[piece.color]++;
        this.take((ph) => {
          E.breakFrost(c, ph);
          E.breakIce(c, ph);
        }, who);
        this.colGen[c.x] = cascade;
        cleared.push(c);
        this.block(c, this.now + (spot ? CLOCK.gather : CLOCK.clear), who);
      }
      if (E.touchesBloom(g.cells)) this.take((ph) => E.spreadBloom(g.cells, ph), who);
      let points = g.cells.length * SCORE.matchedGem;
      if (kind && spot) {
        const piece = B.newPiece(kind);
        this.owner.set(piece.id, who);
        this.emit({ type: 'create', piece, at: spot });
        this.block(spot, this.now + CLOCK.create, who);
        this.at(this.now + CLOCK.create, { k: 'place', at: spot, piece });
        E.stats.powersMade++;
        points += SCORE.powerMade;
      }
      points *= cascade;
      this.score(points, who);
      this.emit({ type: 'score', amount: points, at: centre(g.cells), cascade, ...(who && { p: who.p }) });
    }
    // A crate beside two clears is hit once, by the first to clear beside it.
    const crates = new Map<number, { n: Pos; who: Who }>();
    for (const c of cleared) for (const n of neighbours(c)) if (B.cell(n.x, n.y)?.crate && !crates.has(this.k(n))) crates.set(this.k(n), { n, who: this.gapWho[this.k(c)] });
    for (const { n, who } of crates.values()) this.hitCrate(n, who);
    this.markAll();
    return true;
  }

  /**
   * Who completed a group (ADR 0004): the owner of its piece that arrived last; of pieces that arrived
   * together, the one owned by the later move. Pieces no one has moved count for no one.
   */
  private completer(cells: Pos[]): Who {
    if (!this.players) return undefined;
    let best: Who;
    let bestAt = -Infinity;
    for (const c of cells) {
      const id = this.B.piece(c.x, c.y)?.id ?? -1;
      const who = this.owner.get(id);
      if (!who) continue;
      const at = this.restedAt.get(id) ?? -1;
      if (at > bestAt || (at === bestAt && who.i > best!.i)) {
        best = who;
        bestAt = at;
      }
    }
    return best;
  }

  /** A crate takes a hit from `who`: the score is theirs, and so is the gap if it breaks. */
  private hitCrate(p: Pos, who: Who) {
    this.take((ph) => this.E.hitCrate(p, ph), who);
    if (this.B.cells[p.y][p.x].crate === 0) {
      this.vacated[this.k(p)] = this.now;
      this.gap(p, who);
    }
  }

  // --- power-ups --------------------------------------------------------------------------------

  activate(act: Activation, who: Who, gen = 1) {
    const B = this.B;
    const E = this.E;
    const { at } = act;
    const here = B.cell(at.x, at.y);
    this.pinned.delete(act.id);
    if (here?.piece?.id === act.id) {
      here.piece = null;
      this.block(at, this.now + CLOCK.popPower, who);
    }
    this.colGen[at.x] = gen;
    const later = (cells: number, p: Pos) => this.at(this.now + Math.round(cells * CLOCK.cell), { k: 'hit', p, gen, who });

    if (act.effect === 'superOrb') {
      const cells: Pos[] = [];
      B.forEachCell((c, x, y) => {
        if (!c.hole) cells.push({ x, y });
      });
      this.emit({ type: 'activate', id: act.id, effect: 'superOrb', at, cells });
      for (const c of cells) later(dist(at, c), c);
      return;
    }
    if (act.effect === 'orb') {
      const color = act.color ?? E.commonestColor();
      const cells: Pos[] = [];
      B.forEachCell((c, x, y) => {
        if (isGem(c.piece) && c.piece.color === color && !this.movers.has(c.piece.id)) cells.push({ x, y });
      });
      this.emit({ type: 'activate', id: act.id, effect: 'orb', at, cells, color });
      this.hit(at, gen, who);
      if (!act.transformTo) {
        cells.forEach((c, i) => later(2 + i * 0.35, c));
        return;
      }
      for (const c of cells) {
        const kind = act.transformTo === 'rocket' ? (B.rng.next() < 0.5 ? 'rocketH' : 'rocketV') : act.transformTo;
        const fromId = B.piece(c.x, c.y)!.id;
        this.take((ph) => E.breakFrost(c, ph), who);
        const piece = B.newPiece(kind);
        B.cells[c.y][c.x].piece = piece;
        this.emit({ type: 'transform', at: c, piece, fromId });
        const a = E.activationFor(piece, c);
        this.pinned.add(piece.id);
        this.at(this.now + CLOCK.transform, { k: 'act', act: a, gen, who });
      }
      return;
    }
    if (act.effect === 'propeller') {
      const around = neighbours(at).filter((n) => B.playable(n.x, n.y));
      const exclude = [at, ...around, ...this.flying];
      const targets: Pos[] = [];
      for (let i = 0; i < (act.count ?? 1); i++) {
        const t = E.propellerTarget([...exclude, ...targets]);
        if (t) targets.push(t);
      }
      const keys = targets.map((_, i) => `${act.id}:${i}`);
      this.emit({ type: 'activate', id: act.id, effect: 'propeller', at, cells: around, targets, keys });
      this.hit(at, gen, who);
      for (const n of around) later(1, n);
      targets.forEach((target, i) => {
        this.flying.push(target);
        this.at(this.now + CLOCK.flight, { k: 'land', key: keys[i], target, act, gen, who });
      });
      return;
    }
    const cells = E.shape(act.effect, at);
    this.emit({ type: 'activate', id: act.id, effect: act.effect, at, cells });
    this.hit(at, gen, who);
    for (const c of cells) later(dist(at, c), c);
  }

  private land(k: string, at: Pos, act: Activation, gen: number, who: Who) {
    const i = this.flying.findIndex((f) => samePos(f, at));
    if (i >= 0) this.flying.splice(i, 1);
    const c = this.B.cell(at.x, at.y)!;
    this.emit({ type: 'land', key: k, at });
    // Its target was cleared while it flew: the next piece to come into the cell takes the hit.
    if (!c.crate && !c.piece) this.mines.set(this.k(at), { gen, who });
    else this.hit(at, gen, who);
    if (act.carry) this.activate({ id: -act.id, effect: act.carry, at }, who, gen);
  }

  /** Something hits a cell now: a crate takes damage, a gem is cleared, a power-up goes off a moment later. */
  private hit(p: Pos, gen: number, who: Who) {
    const B = this.B;
    const E = this.E;
    const c = B.cell(p.x, p.y);
    if (!c || c.hole) return;
    if (c.crate > 0) return this.hitCrate(p, who);
    const piece = c.piece;
    if (piece) {
      const m = this.movers.get(piece.id);
      if (piece.kind === 'gem') {
        if (m) this.rest(m);
        c.piece = null;
        this.emit({ type: 'clear', id: piece.id, at: p, color: piece.color, kind: 'gem' });
        E.stats.cleared[piece.color]++;
        this.score(SCORE.blastedGem, who);
        this.take((ph) => E.breakFrost(p, ph), who);
        this.colGen[p.x] = gen;
        this.block(p, this.now + CLOCK.clear, who);
      } else if (isPower(piece) && !E.fired.has(piece.id)) {
        if (m) this.rest(m);
        const a = E.activationFor(piece, p);
        this.pinned.add(piece.id);
        this.at(this.now + CLOCK.fuse, { k: 'act', act: a, gen, who });
      }
    }
    this.take((ph) => E.blastFloor(p, ph), who);
  }

  /**
   * A power-up from the tray lands now on a loose gem at rest, half the time (when there is one)
   * beside a power-up, as Engine.boost does. It only lands: firing it is a move. False if no gem can
   * take it.
   */
  dropIn(kind: BoostKind, who: Who): boolean {
    const B = this.B;
    const E = this.E;
    const settled = this.settledMask();
    const spots: Pos[] = [];
    B.forEachCell((c, x, y) => {
      if (looseGem(c) && settled[y * B.w + x]) spots.push({ x, y });
    });
    if (!spots.length) return false;
    const at = E.boostSpot(spots);
    const fromId = B.piece(at.x, at.y)!.id;
    const piece = B.newPiece(kind === 'rocket' ? E.rocketFor(at) : kind);
    B.cells[at.y][at.x].piece = piece;
    this.owner.set(piece.id, who);
    this.emit({ type: 'transform', at, piece, fromId, tray: true });
    this.held.add(piece.id);
    this.at(this.now + CLOCK.drop, { k: 'unhold', id: piece.id });
    return true;
  }

  /** Whether the piece at p can be moved now: at rest on something that stays, not about to go off. */
  private still(p: Pos, settled: Settled) {
    const piece = this.B.piece(p.x, p.y);
    return !!piece && this.B.movable(p.x, p.y) && !!settled[p.y * this.B.w + p.x] && !this.pinned.has(piece.id) && !this.E.fired.has(piece.id);
  }

  /** Why the last move naming its pieces (`saw`) was refused (see ChainResult.why). */
  why?: 'moved' | 'no-match';

  /**
   * A move made now (a tap when a = b). Returns whether the board took it. `saw`: the ids of the
   * pieces the mover saw at a and b; the move is refused unless those are the pieces there, at rest.
   */
  input(a: Pos, b: Pos, who: Who, saw?: [number, number]): boolean {
    const B = this.B;
    const E = this.E;
    const settled = this.settledMask();
    this.why = undefined;
    if (saw) {
      const ids = sawOf(B, { a, b });
      if (ids[0] !== saw[0] || ids[1] !== saw[1] || !this.still(a, settled) || !this.still(b, settled)) {
        this.why = 'moved';
        return false;
      }
    }
    if (samePos(a, b)) {
      const piece = B.piece(a.x, a.y);
      if (!isPower(piece) || !this.still(a, settled)) return false;
      this.activate(E.activationFor(piece, a), who);
      return true;
    }
    if (!adjacent(a, b) || !this.still(a, settled) || !this.still(b, settled)) return false;
    const pa = B.piece(a.x, a.y)!;
    const pb = B.piece(b.x, b.y)!;
    const powerA = isPower(pa);
    const powerB = isPower(pb);
    if (powerA && powerB) {
      E.fired.add(pa.id);
      E.fired.add(pb.id);
      B.cells[a.y][a.x].piece = null;
      B.cells[b.y][b.x].piece = null;
      this.emit({ type: 'merge', id: pa.id, from: a, to: b });
      E.stats.combos++;
      this.block(a, this.now + CLOCK.merge, who);
      this.block(b, this.now + CLOCK.merge, who);
      this.at(this.now + CLOCK.merge, { k: 'act', act: comboActivation(pa, pb, b), gen: 1, who });
      return true;
    }
    const push = B.moonPush(a, b);
    B.cells[a.y][a.x].piece = pb;
    B.cells[b.y][b.x].piece = pa;
    if (!powerA && !powerB && !push) {
      // A plain swap must make a match with pieces at rest (a moon pushed out needs none).
      if (!this.matchesAt(this.settledView(settled, [a, b]), a, b)) {
        B.cells[a.y][a.x].piece = pa;
        B.cells[b.y][b.x].piece = pb;
        if (saw) this.why = 'no-match';
        return false;
      }
    }
    this.emit({ type: 'swap', a, b, aId: pa.id, bId: pb.id });
    this.held.add(pa.id);
    this.held.add(pb.id);
    let act: Activation | null = null;
    if (powerA || powerB) {
      const [power, at, gem] = powerA ? [pa, b, pb] : [pb, a, pa];
      act = E.activationFor(power, at, power.kind === 'orb' && isGem(gem) ? gem.color : undefined);
      this.pinned.add(power.id);
    }
    this.owner.set(pa.id, who);
    this.owner.set(pb.id, who);
    this.at(this.now + CLOCK.swap, { k: 'release', a, b, aId: pa.id, bId: pb.id, act, push, who });
    return true;
  }

  /** A swap has played: a power-up in it goes off, or its match is made (see matchNow). */
  private release(j: Extract<JobData, { k: 'release' }>) {
    const B = this.B;
    const { a, b, aId, bId, act, push, who } = j;
    this.held.delete(aId);
    this.held.delete(bId);
    if (this.players) {
      this.restedAt.set(aId, this.now);
      this.restedAt.set(bId, this.now);
    }
    if (act) return this.activate(act, who);
    // Something hit the line while the swap played: no match is left, so the pieces go back and the
    // move is given back. A moon pushed out needs no match: it stays down, and collectMoons takes it.
    const pb = B.piece(a.x, a.y);
    const pa = B.piece(b.x, b.y);
    if (pa?.id === aId && pb?.id === bId && !push && !this.matchesAt(this.settledView(), a, b)) {
      B.cells[a.y][a.x].piece = pa;
      B.cells[b.y][b.x].piece = pb;
      this.emit({ type: 'swap', a: b, b: a, aId, bId });
      this.refunds++;
      return;
    }
    this.preferred = [b, a];
  }

  /** Moves the board took and then gave back (a swap whose match was gone by the time it played). */
  refunds = 0;

  /** The events as they came out. */
  events(): readonly Out[] {
    return this.out;
  }

  result(): TurnResult {
    const E = this.E;
    // Sorted as a copy: the events as they came out are what a next run carries on from.
    const out = [...this.out].sort((a, b) => a.t - b.t || a.seq - b.seq);
    const timed: Phase = { events: out.map((o) => o.e), times: out.map((o) => o.t) };
    if (!this.B.hasValidMove()) E.shuffle();
    const rest = E.finish();
    return { phases: [timed, ...rest.phases], stats: rest.stats, ...(this.players && { credit: [...this.credit] as [number, number] }) };
  }
}

/**
 * A move made at a time in the chain (ms since the chain's first move): a swap, or a tap when a = b;
 * or a power-up placed from the tray (`boost`, costs no move).
 */
export type ClockInput = ({ t: number; a: Pos; b: Pos; boost?: undefined; saw?: [number, number] } | { t: number; boost: BoostKind; saw?: undefined }) & {
  /** The player who made it, in a chain both players add to (Scramble, ADR 0004): credit goes by it. */
  p?: 0 | 1;
};

/**
 * What a chain of moves did: the whole timeline, which of its moves the board took, and how many it
 * gave back.
 */
export interface ChainResult {
  result: TurnResult;
  taken: boolean[];
  refunds: number;
  /** What a next run of this chain with one more move can carry on from. */
  saves: ChainSaves;
  /**
   * Why the last move was refused, when it named the pieces it swaps (`saw`, Scramble): they weren't
   * there and at rest at its time ('moved'), or they were and the swap made no match then.
   */
  why?: 'moved' | 'no-match';
}

/**
 * The saves a run of a chain took before each of its moves, which moves it took, and its events as
 * they came out (a save keeps only how many there were). Pass one to runChain (empty for a new chain)
 * to have saves taken.
 */
export interface ChainSaves {
  saves: (ClockSave | undefined)[];
  taken: boolean[];
  out: readonly Out[];
}

/**
 * Plays a chain of moves on the clock, each at its time: a move made while the last is still playing
 * joins it (ADR 0002, "move at any time"). Only pieces at rest can be moved. The same inputs always
 * give the same timeline, so a chain is replayed from its start when a move is added, and everything
 * before the new move's time comes out exactly as it played.
 */
export function runChain(E: Engine, inputs: ClockInput[], from?: ChainSaves): ChainResult {
  const sim = new Sim(E);
  sim.inputs = inputs;
  sim.keep = !!from;
  sim.players = inputs.some((i) => i.p !== undefined);
  const n = inputs.length;
  // The chain as it was, with one move added after its last: carry on from just before that last
  // move instead of from the start (the same jobs at the same times, so the same timeline).
  const k = n - 2;
  if (from && k >= 0 && from.saves.length === n - 1 && from.saves[k] && inputs[n - 1].t >= inputs[k].t) {
    sim.saves = from.saves.slice(0, k + 1);
    sim.taken = from.taken.slice(0, k);
    sim.load(from.saves[k]!, from.out);
    sim.at(inputs[n - 1].t, { k: 'input', i: n - 1 });
    sim.run({ k: 'input', i: k });
  } else {
    E.begin();
    inputs.forEach((inp, i) => sim.at(inp.t, { k: 'input', i }));
    sim.run();
  }
  const taken = inputs.map((_, i) => !!sim.taken[i]);
  // A chain with players' moves always says how its score splits (nothing, when it played nothing new).
  const credit = sim.players ? { credit: [0, 0] as [number, number] } : {};
  const saves = { saves: sim.saves, taken, out: sim.events() };
  const first = inputs[0];
  const why = sim.why;
  if (!taken.some(Boolean) && !first.boost && why !== 'moved') {
    // Nothing was taken (the chain's first move made no match): the pieces go back, as on phases.
    const [a, b] = [first.a, first.b];
    const pa = E.board.piece(a.x, a.y);
    const pb = E.board.piece(b.x, b.y);
    const events = pa?.kind === 'gem' && pb?.kind === 'gem' && !samePos(a, b) ? [{ type: 'swapBack' as const, a, b, aId: pa.id, bId: pb.id }] : [];
    return { result: { phases: events.length ? [{ events }] : [], stats: E.finish().stats, ...credit }, taken, refunds: 0, saves, why };
  }
  // The last move refused: the run stopped there, and the timeline is the chain's as it was.
  if (!taken[n - 1]) return { result: { phases: [], stats: E.finish().stats, ...credit }, taken, refunds: sim.refunds, saves, why };
  return { result: sim.result(), taken, refunds: sim.refunds, saves, why };
}

