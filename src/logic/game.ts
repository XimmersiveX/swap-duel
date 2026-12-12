import { Board, isMoon } from './board';
import { Chain } from './chain';
import type { RunStep } from './challenge';
import type { PlayStep } from './resume';
import type { ClockInput } from './clock';
import { ENDLESS_MOVES_MAX, earned, isEndless, stageAt, STAGES } from './endless';
import { Engine, type TurnResult } from './engine';
import type { GoalDef, LevelDef } from './levels';
import { Rng } from './rng';
import { noBoosts } from './shop';
import { emptyStats, type BoostKind, type Pos, type TurnStats } from './types';

export type GoalKind = { type: 'gem'; color: number } | { type: 'crate' } | { type: 'ice' } | { type: 'frost' } | { type: 'moon' } | { type: 'ember' } | { type: 'sun' } | { type: 'bloom' };

/** The turn stat each goal (other than gems) counts. */
const GOAL_STAT = {
  crate: 'crates',
  ice: 'ice',
  frost: 'frost',
  moon: 'moons',
  ember: 'embers',
  sun: 'suns',
  bloom: 'blooms',
} as const satisfies Record<Exclude<GoalKind['type'], 'gem'>, keyof TurnStats>;

export const goalKind = (g: GoalDef): GoalKind => (g.type === 'gem' ? { type: 'gem', color: g.color } : { type: g.type });

export interface Goal {
  kind: GoalKind;
  target: number;
  left: number;
}

export type Status = 'playing' | 'won' | 'lost';

/** Coins: what a good turn earns, and what the level pays at the end. */
export const COINS = {
  powerMade: 1,
  combo: 3,
  /** Per cascade step past the second. */
  bigCascade: 2,
  win: 10,
  perStar: 5,
  /** Price of more moves when you run out, and how many. */
  continueCost: 60,
  continueMoves: 5,
};

/** How many of each tray power-up a level allows. */
export const BOOST_LIMIT = 2;

/** A chain of moves on the clock (see Game.moveAt), with the counts as they were before its first move. */
interface Open {
  chain: Chain;
  score: number;
  coins: number;
  movesLeft: number;
  left: number[];
  /** Endless: the stage the chain began in (its moves earned back go by it). */
  stage: number;
}

export interface Turn extends TurnResult {
  coins: number;
  status: Status;
}

/** One player's level: the board, moves left, goals, score and coins earned. */
export class Game {
  board: Board;
  engine: Engine;
  movesLeft: number;
  score = 0;
  coins = 0;
  /** Whether the player bought more moves. */
  boughtMoves = false;
  /** Tray power-ups placed this level, by kind (at most BOOST_LIMIT each). */
  boosts = noBoosts();
  status: Status = 'playing';
  goals: Goal[];
  /** The ember that spreads after the next move unless that move puts one out (it glows); null if none can. */
  glowing: Pos | null = null;
  /**
   * ADR 0002 prototype, on the clock: the chain of moves still playing (a move made while the last
   * plays joins it), from the board and the counts as they were before its first move.
   */
  private chain: Open | null = null;
  /**
   * Everything the player did on the clock: moves, where each chain closed, power-ups from the tray
   * and moves bought. A level left mid-way is played again from it (src/logic/resume.ts).
   */
  readonly log: PlayStep[] = [];
  /** Called after each step the log gets (the client keeps the level then). */
  onLog: (() => void) | null = null;
  /** The bare level (a challenge): no tray power-ups, no bought moves. */
  readonly bare: boolean;
  /** Endless (src/logic/endless.ts): no goals, moves earned back, played until they run out. */
  readonly endless: boolean;
  /** Endless: the stage the run is in (STAGES), moved on when a chain closes. */
  stage = 0;

  /**
   * The moves on the clock as they were made (and where each chain closed), for a challenge: the
   * run the server plays again from the seed (src/logic/challenge.ts). A bare level has no others.
   */
  get steps(): RunStep[] {
    return this.log.filter((s): s is RunStep => s === 'r' || typeof s[0] === 'number');
  }

  private record(s: PlayStep) {
    this.log.push(s);
    this.onLog?.();
  }

  constructor(
    public level: LevelDef,
    readonly seed: number,
    opts: { bare?: boolean } = {},
  ) {
    this.bare = !!opts.bare;
    this.endless = isEndless(level);
    this.board = Board.fromLayout(level.layout, level.colors, new Rng(seed));
    this.engine = new Engine(this.board);
    this.movesLeft = level.moves;
    this.goals = level.goals.map((g) => {
      const target = g.type === 'gem' ? g.count : this.countOnBoard(g.type);
      return { kind: goalKind(g), target, left: target };
    });
    this.engine.goalColors = this.goals.flatMap((g) => (g.kind.type === 'gem' ? [g.kind.color] : []));
    this.glowing = this.engine.nextEmber();
  }

  private countOnBoard(type: 'crate' | 'ice' | 'frost' | 'moon' | 'ember' | 'sun' | 'bloom') {
    let n = 0;
    this.board.forEachCell((c) => {
      if (type === 'moon' ? isMoon(c.piece) : type === 'crate' ? c.crate && !c.ember : type === 'sun' ? c.sun === 1 : type === 'bloom' ? c.bloom === 1 : c[type]) n++;
    });
    return n;
  }

  swap(a: Pos, b: Pos): Turn | null {
    if (this.status !== 'playing') return null;
    const r = this.engine.swap(a, b);
    if (!r) return null;
    if (Engine.refused(r)) return { ...r, coins: 0, status: this.status };
    return this.spend(r);
  }

  tap(p: Pos): Turn | null {
    if (this.status !== 'playing') return null;
    const r = this.engine.tap(p);
    return r && this.spend(r);
  }

  /**
   * On the clock: a move (a tap when a = b) made `t` ms into the chain still playing, or with t null
   * the first move of a new chain. The chain is replayed from its start with the move added; the turn
   * returned is the whole chain's timeline (everything before t comes out as it already played), with
   * the coins the whole chain earns. Null if the move can't be made (a tap on no power-up, a piece not
   * at rest); a first swap making no match gives the pieces going back, as on phases.
   */
  moveAt(a: Pos, b: Pos, t: number | null): Turn | null {
    if (this.status !== 'playing' || this.movesLeft <= 0) return null;
    return this.chainIn({ t: t ?? 0, a, b }, t);
  }

  /** On the clock: a power-up from the tray placed `t` ms into the chain playing (null: a new one). Costs no move. */
  boostAt(kind: BoostKind, t: number | null): Turn | null {
    if (!this.canBoost(kind)) return null;
    const turn = this.chainIn({ t: t ?? 0, boost: kind }, t);
    if (turn) this.boosts[kind]++;
    return turn;
  }

  /**
   * Whether a move `t` ms into the chain playing could have been made on a phone: not before the
   * chain's last move, nor long after it went quiet (Chain.canJoin). True with no chain playing.
   */
  canJoin(t: number): boolean {
    return !this.chain || this.chain.chain.canJoin(t);
  }

  private chainIn(input: ClockInput, t: number | null): Turn | null {
    if (t === null || !this.chain) {
      const left = this.goals.map((g) => g.left);
      this.chain = { chain: new Chain(this.board), score: this.score, coins: this.coins, movesLeft: this.movesLeft, left, stage: this.stage };
    }
    const c = this.chain;
    const first = !c.chain.inputs.length;
    const { result, taken } = c.chain.add(this.engine, input);
    if (!taken[taken.length - 1]) {
      // Not taken: the board is back where the chain left it; the counts are untouched. A new
      // chain's swap making no match gives the pieces going back.
      if (!first) return null;
      this.chain = null;
      return result.phases.length ? { ...result, coins: 0, status: this.status } : null;
    }
    this.counts(c, result.stats, c.chain.moves);
    this.record(input.boost ? ['b', input.boost, t] : [input.a.x, input.a.y, input.b.x, input.b.y, t]);
    return { ...result, coins: this.coins - c.coins, status: this.status };
  }

  /** The counts: as the chain's start had them, then `moves` more made with these stats. */
  private counts(c: Open, stats: TurnStats, moves: number) {
    this.score = c.score;
    this.coins = c.coins;
    this.goals.forEach((g, i) => (g.left = c.left[i]));
    this.movesLeft = c.movesLeft - moves;
    this.apply(stats);
    this.earn(c.stage, stats);
    this.decide();
  }

  /** Endless: the moves a chain (or on phases, a move) earns back, up to the most a player holds. */
  private earn(stage: number, stats: TurnStats) {
    if (!this.endless) return;
    const n = earned(stage, stats);
    if (n > 0) this.movesLeft = Math.max(this.movesLeft, Math.min(ENDLESS_MOVES_MAX, this.movesLeft + n));
  }

  /** Won once every goal is met (never in endless), lost with no moves left. */
  private decide() {
    if (!this.endless && this.goals.every((g) => g.left === 0)) this.status = 'won';
    else if (this.movesLeft <= 0) this.status = 'lost';
  }

  /**
   * The chain has played out: the next move starts a new one. If the level goes on, the glowing
   * ember spreads once for each move of the chain that put none out (as on phases, where each such
   * move spreads it; counted as its moves less the embers put out): the spreads' phases, or null.
   * Either way the next ember to glow is picked, as after every move on phases (the one glowing may
   * have been put out).
   */
  endChain(): TurnResult | null {
    const c = this.chain;
    this.chain = null;
    if (c) this.record('r');
    if (!c || this.status !== 'playing') return null;
    const r: TurnResult = { phases: [], stats: emptyStats() };
    if (this.endless) this.climb(r);
    const spreads = c.chain.moves - (c.chain.result?.stats.embers ?? 0);
    for (let n = spreads; n > 0 && this.glowing; n--) this.burn(r);
    if (spreads <= 0) this.glowing = this.engine.nextEmber();
    return r.phases.length ? r : null;
  }

  private spend(r: TurnResult): Turn {
    this.movesLeft--;
    const coins = this.apply(r.stats);
    this.earn(this.stage, r.stats);
    this.decide();
    if (this.status === 'playing') {
      this.burn(r);
      if (this.endless) this.climb(r);
    } else this.glowing = null;
    return { ...r, coins, status: this.status };
  }

  /**
   * Endless, after a chain (on phases, a move): the stage the score has reached (its colours from the
   * next refill on), then its crates risen from the floor (their phases join `r`).
   */
  private climb(r: TurnResult) {
    this.stage = Math.max(this.stage, stageAt(this.score));
    const st = STAGES[this.stage];
    this.board.colors = st.colors;
    if (st.crates) r.phases.push(...this.engine.rise(st.crates).phases);
    // (A board crowded past mixing: the run is over rather than stuck.)
    if (!this.board.hasValidMove()) this.status = 'lost';
  }

  /** After a move that put no ember out, the glowing one spreads (its phases join the move's); then the next one is picked. */
  private burn(r: TurnResult) {
    if (this.glowing && r.stats.embers === 0) {
      const s = this.engine.spread(this.glowing);
      if (s.phases.length) {
        r.phases.push(...s.phases);
        const g = this.goals.find((g) => g.kind.type === 'ember');
        if (g) g.left++;
      }
    }
    this.glowing = this.engine.nextEmber();
  }

  /** Counts a turn's stats towards score, goals and coins; returns the coins it earned. */
  private apply(s: TurnStats): number {
    this.score += s.score;
    for (const g of this.goals) {
      const done = g.kind.type === 'gem' ? s.cleared[g.kind.color] : s[GOAL_STAT[g.kind.type]];
      g.left = Math.max(0, g.left - done);
    }
    const coins =
      s.powersMade * COINS.powerMade + s.combos * COINS.combo + Math.max(0, s.maxCascade - 2) * COINS.bigCascade;
    this.coins += coins;
    return coins;
  }

  /** After a win: leftover moves become power-ups (mostly rockets and bombs, few propellers). Pays the win bonus. */
  finale(): Turn {
    // Leftover moves become power-ups; those still on the board go off too (even with no moves left).
    const r = this.engine.finale(Math.min(this.movesLeft, 20));
    this.movesLeft = 0;
    const earned = this.apply(r.stats);
    // Stars after the show's points, so the bonus matches the stars the player sees.
    const bonus = COINS.win + this.stars() * COINS.perStar;
    this.coins += bonus;
    return { ...r, coins: earned + bonus, status: this.status };
  }

  stars(): number {
    const [, two, three] = this.level.stars;
    if (this.status !== 'won') return 0;
    return this.score >= three ? 3 : this.score >= two ? 2 : 1;
  }

  /** A win with no bought moves and no tray power-ups: it pays more tokens. */
  get clean() {
    return !this.boughtMoves && Object.values(this.boosts).every((n) => n === 0);
  }

  canBoost(kind: BoostKind) {
    return !this.bare && this.status === 'playing' && this.boosts[kind] < BOOST_LIMIT;
  }

  /** Places a power-up from the tray on the board; costs no move (firing it does). */
  boost(kind: BoostKind): Turn | null {
    if (!this.canBoost(kind)) return null;
    const r = this.engine.boost(kind);
    if (!r) return null;
    this.boosts[kind]++;
    return { ...r, coins: 0, status: this.status };
  }

  /** Bought more moves after running out. */
  addMoves(n: number) {
    if (this.status !== 'lost' || this.bare) return;
    this.movesLeft += n;
    this.record(['m', n]);
    this.boughtMoves = true;
    this.status = 'playing';
    this.glowing = this.engine.nextEmber();
  }

  /** A move to suggest after the player stalls. */
  hint() {
    return this.board.findValidMove();
  }
}
