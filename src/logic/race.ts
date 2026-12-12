import { Board } from './board';
import { Chain } from './chain';
import { Engine, type TurnResult } from './engine';
import { FULL_BOARD, ReplayError, boardHash, clockRunning, type Applied, type Match, type MatchClock, type Move, type Step, type Submitted } from './modes';
import { Rng } from './rng';
import type { TurnStats } from './types';

export interface RaceConfig {
  layout: string[];
  colors: number;
  /** Gems each player collects; the first to finish wins. */
  goals: { color: number; count: number }[];
  /** After the countdown; when it runs out, the most progress wins. */
  timeLimitMs: number;
  countdownMs: number;
  /** Most crates one move can send. */
  maxAttack: number;
}

export const RACE_DEFAULT: RaceConfig = {
  layout: FULL_BOARD,
  colors: 5,
  goals: [
    { color: 0, count: 30 },
    { color: 3, count: 30 },
  ],
  timeLimitMs: 150_000,
  countdownMs: 3000,
  maxAttack: 6,
};

/** Crates a good move sends to the other board: power-ups, combos and long cascades. */
export function attackFor(s: TurnStats, max: number): number {
  return Math.min(max, s.powersMade + 2 * s.combos + Math.max(0, s.maxCascade - 2));
}

/**
 * Race: each player has their own board (identical at the start) and the same goals; both play at
 * once. The first to finish wins; if the clock runs out, the most progress wins. On the clock (ADR
 * 0003): a move made while the player's chain still plays joins it (`Move.at`), and a chain counts
 * when the player's phone closes it (`rest`): its score, its goal gems, a finish, and the attack it
 * sends, crates for the other board. Attacks land on the victim's board when its own chain closes
 * (its board at rest, so no move is in the way), counting only attacks the victim's phone had seen
 * (`seen`), so the server and the victim's phone always drop the same crates at the same moment,
 * with no rollback.
 */
export class RaceMatch implements Match {
  readonly mode = 'race' as const;
  boards: [Board, Board];
  engines: [Engine, Engine];
  /** Gems still to collect, per player per goal. */
  left: [number[], number[]];
  scores: [number, number] = [0, 0];
  log: Step[] = [];
  readonly clock: MatchClock;
  /** Crates sent to each player, by the log index of the move that sent them. */
  private attacks: { at: number; to: 0 | 1; n: number }[] = [];
  /** Crates already dropped on each board. */
  dropped: [number, number] = [0, 0];
  /** Set once the race is decided: the winner, or null for a draw. */
  private result?: 0 | 1 | null;
  /** Each player's chain still open: its moves count when it closes. */
  private chains: [Chain | null, Chain | null] = [null, null];

  constructor(
    public readonly seed: number,
    public readonly first: 0 | 1 = 0,
    public readonly config: RaceConfig = RACE_DEFAULT,
  ) {
    const board = () => Board.fromLayout(config.layout, config.colors, new Rng(seed));
    this.boards = [board(), board()];
    this.engines = [new Engine(this.boards[0]), new Engine(this.boards[1])];
    for (const e of this.engines) e.goalColors = config.goals.map((g) => g.color);
    this.left = [config.goals.map((g) => g.count), config.goals.map((g) => g.count)];
    this.clock = { countdownMs: config.countdownMs, limitMs: config.timeLimitMs };
  }

  get started() {
    return this.log.some((s) => s.t === 'go');
  }

  get over() {
    return this.result !== undefined;
  }

  canMove(_p: 0 | 1, sinceGo: number | null): boolean {
    return !this.over && clockRunning(this.clock, sinceGo);
  }

  board(p: 0 | 1): Board {
    return this.boards[p];
  }

  /** Crates waiting to drop on p's board, out of the first `seen` steps. */
  due(p: 0 | 1, seen: number): number {
    const sent = this.attacks.filter((a) => a.to === p && a.at < seen).reduce((s, a) => s + a.n, 0);
    return Math.max(0, sent - this.dropped[p]);
  }

  /** Every crate sent to p so far, dropped or not (what p's phone shows as incoming). */
  incoming(p: 0 | 1): number {
    return this.due(p, this.log.length);
  }

  chainOpen(p: 0 | 1): boolean {
    return !!this.chains[p];
  }

  submit(p: 0 | 1, move: Move): Submitted {
    if (this.over) return { ok: false, reason: 'over' };
    if (!this.started) return { ok: false, reason: 'not-started' };
    // A swap the board doesn't take changes nothing and isn't logged.
    const r = this.join(p, move);
    if (!r.ok) return r;
    const step: Step = { t: 'move', p, move: { a: { ...move.a }, b: { ...move.b }, ...(move.at !== undefined ? { at: move.at } : {}) } };
    this.log.push(step);
    return { ok: true, step, applied: { board: p, turn: r.turn } };
  }

  /** p's phone closes p's chain: it counts now, and the crates p's phone had seen coming land. */
  rest(p: 0 | 1, seen: number): Submitted {
    if (this.over) return { ok: false, reason: 'over' };
    if (!this.chains[p]) return { ok: false, reason: 'invalid' };
    const garbage = this.due(p, Math.min(seen, this.log.length));
    const step: Step = { t: 'rest', p, ...(garbage ? { garbage } : {}) };
    const at = this.log.length;
    this.log.push(step);
    return { ok: true, step, applied: this.close(step, at) };
  }

  /** A move on p's board: the first of a new chain (no `at`), or joining the chain open at its time. */
  private join(p: 0 | 1, move: Move): { ok: true; turn: TurnResult } | Exclude<Submitted, { ok: true }> {
    let chain = this.chains[p];
    if (move.at === undefined) {
      if (chain) return { ok: false, reason: 'invalid' };
      chain = new Chain(this.boards[p]);
    } else if (!chain || !chain.canJoin(move.at)) return { ok: false, reason: 'time' };
    const r = chain.play(this.engines[p], move.a, move.b, move.at);
    if (r.ok) this.chains[p] = chain;
    return r;
  }

  /** Closes p's chain: counts it, then drops the crates the rest brought, unless p has finished. */
  private close(step: Extract<Step, { t: 'rest' }>, at: number): Applied {
    const p = step.p;
    this.count(p, at);
    const out: Applied = { board: p };
    if (step.garbage) {
      if (!this.finished(p)) out.garbage = this.engines[p].garbage(step.garbage);
      this.dropped[p] += step.garbage;
    }
    return out;
  }

  /**
   * Counts p's open chain, closed by the step at log index `at`: score, goals, the attack it sends, a
   * finish. Not `this.over`: a phone whose own unconfirmed rest already won here must still count the
   * opponent's steps the server logged before it.
   */
  private count(p: 0 | 1, at: number) {
    const chain = this.chains[p];
    if (!chain) return;
    this.chains[p] = null;
    const s = chain.result!.stats;
    this.scores[p] += s.score;
    this.left[p] = this.left[p].map((n, i) => Math.max(0, n - s.cleared[this.config.goals[i].color]));
    const n = attackFor(s, this.config.maxAttack);
    if (n > 0) this.attacks.push({ at, to: (1 - p) as 0 | 1, n });
    if (this.finished(p)) this.finish(p);
  }

  /** Whether p has collected every goal gem. */
  private finished(p: 0 | 1) {
    return this.left[p].every((n) => n === 0);
  }

  apply(step: Step, at = this.log.length): Applied {
    // `at` is the server's index, so `due` agrees between the server and a phone whose own log still
    // has unconfirmed steps in it.
    this.log.push(step);
    if (step.t === 'go') return {};
    if (step.t === 'end') {
      // A chain still open counts in full (a cascade already falling plays out).
      this.count(0, at);
      this.count(1, at);
      this.finish(this.leader());
      return {};
    }
    if (step.t === 'forfeit') {
      this.finish((1 - step.p) as 0 | 1);
      return {};
    }
    if (step.t === 'rest') {
      if (!this.chains[step.p]) throw new ReplayError('race: rest with no chain open');
      return this.close(step, at);
    }
    // Every logged move worked on the mover's board, and replaying rebuilds that board exactly.
    const r = this.join(step.p, step.move);
    if (!r.ok) throw new ReplayError(`race: step refused on replay (${r.reason})`);
    return { board: step.p, turn: r.turn };
  }

  /** Share of the goals done, 0..1. */
  progress(p: 0 | 1): number {
    const total = this.config.goals.reduce((s, g) => s + g.count, 0);
    return 1 - this.left[p].reduce((s, n) => s + n, 0) / total;
  }

  standing(p: 0 | 1): number {
    return this.progress(p);
  }

  /** Who is ahead: more progress, then more points. */
  leader(): 0 | 1 | null {
    const [a, b] = [this.progress(0), this.progress(1)];
    if (a !== b) return a > b ? 0 : 1;
    if (this.scores[0] !== this.scores[1]) return this.scores[0] > this.scores[1] ? 0 : 1;
    return null;
  }

  private finish(winner: 0 | 1 | null) {
    this.result ??= winner;
  }

  winner(): 0 | 1 | null {
    return this.result ?? null;
  }

  hash(): string {
    let h = 2166136261;
    for (const b of this.boards) h = boardHash(h, b.cells);
    return h.toString(36) + ':' + this.scores.join(',') + ':' + this.dropped.join(',');
  }
}
