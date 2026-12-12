import { Board } from './board';
import { Chain } from './chain';
import { Engine } from './engine';
import { FULL_BOARD, ReplayError, boardHash, clockRunning, higherScore, winnerOf, type Applied, type Match, type MatchClock, type Move, type Step, type Submitted } from './modes';
import { Rng } from './rng';

export interface ScrambleConfig {
  layout: string[];
  colors: number;
  /** After the countdown; when it runs out, the higher score wins. */
  timeLimitMs: number;
  countdownMs: number;
  /** New gems never land in a match (no lucky cascades): `Board.calmRefills`. */
  calmRefills: boolean;
}

/** First guesses, to judge with a person (like Race's were). */
export const SCRAMBLE_DEFAULT: ScrambleConfig = { layout: FULL_BOARD, colors: 5, timeLimitMs: 90_000, countdownMs: 3000, calmRefills: true };

/**
 * Scramble: one shared board, both players move whenever they like. Each scores what their own moves
 * set off; the higher score when the clock runs out wins.
 *
 * On the clock, on the server's time (ADR 0004): both players' moves go into one chain. The server
 * stamps each move with the time since the chain's first move got there (`Move.at`); a move made
 * while the chain still plays joins it at that time, and one made after it has played out starts a
 * new chain (no `at`). A move names the pieces it swaps (`Move.saw`): at its time they must be those
 * pieces, at rest, or it is refused ('moved'). Credit goes to the owner of the pieces (`TurnResult.credit`).
 */
export class ScrambleMatch implements Match {
  readonly mode = 'scramble' as const;
  readonly serverTime = true;
  shared: Board;
  engine: Engine;
  log: Step[] = [];
  readonly clock: MatchClock;
  /** The chain playing now (the last one, until a move after it played out starts the next). */
  private chain: Chain | null = null;
  /** Points from chains before this one. */
  private banked: [number, number] = [0, 0];
  /** On the server: when the chain playing now began, ms after the 'go' (see submit). */
  private chainAt: number | null = null;

  constructor(
    public readonly seed: number,
    public readonly first: 0 | 1 = 0,
    public readonly config: ScrambleConfig = SCRAMBLE_DEFAULT,
  ) {
    this.shared = Board.fromLayout(config.layout, config.colors, new Rng(seed));
    this.shared.calmRefills = config.calmRefills;
    this.engine = new Engine(this.shared);
    this.clock = { countdownMs: config.countdownMs, limitMs: config.timeLimitMs };
  }

  get over() {
    const last = this.log[this.log.length - 1]?.t;
    return last === 'end' || last === 'forfeit';
  }

  /** Each player's points: the chains before, and their credit in the one playing now. */
  get scores(): [number, number] {
    const now = this.chain?.result?.credit ?? [0, 0];
    return [this.banked[0] + now[0], this.banked[1] + now[1]];
  }

  /** The board as the chain playing now leaves it. */
  board(): Board {
    return this.shared;
  }

  canMove(_p: 0 | 1, sinceGo: number | null): boolean {
    return !this.over && clockRunning(this.clock, sinceGo);
  }

  /** When the chain playing now has played out, in ms into it (0 before any). */
  get chainEnd(): number {
    return this.chain?.endAt ?? 0;
  }

  /**
   * Whether a move the server got `at` ms after the chain's first move joins that chain (it still
   * plays then); else it starts a new one, and the server logs it with no `at`.
   */
  joins(at: number | undefined): at is number {
    return at !== undefined && !!this.chain && at <= this.chainEnd;
  }

  /**
   * A player's move, which must say which pieces it swaps (`saw`). On the server `sinceGo` (when it got
   * there) gives its time in the chain playing; a time the phone sent is ignored. Without one (tests),
   * the move's own `at` is taken as the server's.
   */
  submit(p: 0 | 1, move: Move, _seen?: number, sinceGo?: number): Submitted {
    if (!move.saw) return { ok: false, reason: 'invalid' };
    if (sinceGo === undefined) return this.play(p, move);
    const { at: _, ...rest } = move;
    const r = this.play(p, this.chainAt === null ? rest : { ...rest, at: sinceGo - this.chainAt });
    if (r.ok && r.step.t === 'move' && r.step.move.at === undefined) this.chainAt = sinceGo;
    return r;
  }

  /** A logged step: moves replay without `saw` (the server already checked it). */
  apply(step: Step): Applied {
    if (step.t !== 'move') {
      this.log.push(step);
      return {};
    }
    if (step.move.at !== undefined && !this.joins(step.move.at)) throw new ReplayError('scramble: a logged move joins no chain');
    const r = this.play(step.p, step.move);
    if (!r.ok) throw new ReplayError(`scramble: step refused on replay (${r.reason})`);
    return r.applied;
  }

  /** A move at its time (`at`), judged on the pieces it names (`saw`; none on replay). */
  private play(p: 0 | 1, move: Move): Submitted {
    if (this.over) return { ok: false, reason: 'over' };
    if (!this.log.some((s) => s.t === 'go')) return { ok: false, reason: 'not-started' };
    const join = this.joins(move.at);
    const chain = join ? this.chain! : new Chain(this.shared);
    const r = chain.play(this.engine, move.a, move.b, join ? move.at : 0, { p, saw: move.saw });
    if (!r.ok) return r;
    if (!join) {
      // The chain before has played out: its points are banked.
      this.banked = this.scores;
      this.chain = chain;
    }
    const step: Step = { t: 'move', p, move: { a: { ...move.a }, b: { ...move.b }, ...(join ? { at: move.at } : {}) } };
    this.log.push(step);
    return { ok: true, step, applied: { board: p, turn: r.turn } };
  }

  winner(): 0 | 1 | null {
    return this.over ? winnerOf(this.log, this.scores) : null;
  }

  leader(): 0 | 1 | null {
    return higherScore(this.scores);
  }

  standing(p: 0 | 1): number {
    return this.scores[p];
  }

  hash(): string {
    return boardHash(2166136261, this.shared.cells).toString(36) + ':' + this.scores.join(',');
  }
}
