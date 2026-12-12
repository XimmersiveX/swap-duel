import type { Board } from './board';
import type { TurnResult } from './engine';
import type { Pos } from './types';

/** A move as sent over the network: a swap, or a tap on a power-up when a and b are the same cell. */
export interface Move {
  a: Pos;
  b: Pos;
  /**
   * The ids of the pieces at a and b when the mover chose the move. A mode where both players move on
   * one board at once (Scramble) refuses the move if either piece has moved or gone since; logged
   * steps leave it out.
   */
  saw?: [number, number];
  /**
   * On the clock, the move's time in its chain, ms since the chain's first move; left out for the
   * first move of a new chain. Race (ADR 0003): the mover's phone says it, for the mover's own chain.
   * Scramble (ADR 0004): the server says it, from when the move got there, for the one shared chain.
   */
  at?: number;
}

/** The ids of the pieces a move would swap on `board`, for `Move.saw` (-1 for an empty cell). */
export function sawOf(board: Board, move: Move): [number, number] {
  return [board.piece(move.a.x, move.a.y)?.id ?? -1, board.piece(move.b.x, move.b.y)?.id ?? -1];
}

export type Mode = 'turns' | 'race' | 'scramble';

export const FULL_BOARD = ['........', '........', '........', '........', '........', '........', '........', '........', '........'];

/** A mode with a clock (Race): a countdown before moves count, then a time limit. */
export interface MatchClock {
  countdownMs: number;
  limitMs: number;
}

/** Whether moves count yet, `elapsed` ms after the countdown began. */
export const clockLive = (c: MatchClock, elapsed: number) => elapsed >= c.countdownMs;

/** Whether a timed match's clock is running, `sinceGo` ms after the 'go' step (null before it). */
export const clockRunning = (c: MatchClock, sinceGo: number | null) => sinceGo !== null && clockLive(c, sinceGo);

/** A clock's time left in ms, `sinceGo` ms after the 'go' (all of it before the go; may go below 0). */
export const timeLeft = (c: MatchClock, sinceGo: number | null) =>
  sinceGo === null ? c.limitMs : Math.min(c.limitMs, c.limitMs - (sinceGo - c.countdownMs));

/** Who forfeited the match (left it while it was being played), or null. */
export const forfeiter = (log: Step[]): 0 | 1 | null => {
  const last = log[log.length - 1];
  return last?.t === 'forfeit' ? last.p : null;
};

/** The winner of a match that is over: the one who didn't forfeit, else the higher score. */
export const winnerOf = (log: Step[], scores: [number, number]): 0 | 1 | null => {
  const f = forfeiter(log);
  return f !== null ? ((1 - f) as 0 | 1) : higherScore(scores);
};

/** The player with the higher score, or null for a tie. */
export const higherScore = (s: [number, number]): 0 | 1 | null => (s[0] === s[1] ? null : s[0] > s[1] ? 0 : 1);

/** A clock's time as m:ss, rounded up (so 0:00 shows only once time is up). */
export function fmtClock(ms: number) {
  const s = Math.ceil(Math.max(0, ms) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
export const MODE_NAMES: Record<Mode, string> = { turns: 'Take Turns', race: 'Race', scramble: 'Scramble' };

/**
 * Everything that happens in a match, in the server's order. A match is its mode, seed, who went
 * first, and this log: replaying the log rebuilds it exactly, on the server and on both phones.
 */
export type Step =
  | { t: 'move'; p: 0 | 1; move: Move }
  /**
   * Race: p's chain has played out and counts now. garbage: crates dropped on p's board then (the
   * attacks p's phone had seen).
   */
  | { t: 'rest'; p: 0 | 1; garbage?: number }
  /** Timed modes: the countdown starts. */
  | { t: 'go' }
  /** Timed modes: the clock ran out. */
  | { t: 'end' }
  /** p left the match while it was being played: the other player wins. */
  | { t: 'forfeit'; p: 0 | 1 };

export interface MatchState {
  mode: Mode;
  seed: number;
  first: 0 | 1;
  log: Step[];
}

/** What applying a step did, for the phones to animate. */
export interface Applied {
  /** Whose board changed (a shared board counts as the mover's). */
  board?: 0 | 1;
  garbage?: TurnResult;
  /** A move's result: on the clock, its whole chain's timeline (played from the move's `Move.at`). */
  turn?: TurnResult;
}

export type Submitted =
  | { ok: true; step: Step; applied: Applied }
  /** A swap that makes no match comes with its swap-back phases, for the mover's phone to show. */
  | { ok: false; reason: 'no-match'; turn: TurnResult }
  | { ok: false; reason: 'not-your-turn' | 'over' | 'invalid' | 'not-started' }
  /** A move's time in its chain (`Move.at`) that can't be: before the chain's last move, or after it went quiet. */
  | { ok: false; reason: 'time' }
  /** Scramble: a piece the move swaps has moved or gone since the mover saw it. */
  | { ok: false; reason: 'moved' };

/** One two-player match of any mode. */
export interface Match {
  readonly mode: Mode;
  readonly seed: number;
  readonly first: 0 | 1;
  readonly log: Step[];
  readonly over: boolean;
  readonly scores: [number, number];
  /** Set for timed modes; the server runs it and logs 'go' and 'end'. Any mode may end in a 'forfeit'. */
  readonly clock?: MatchClock;
  /** The board player p plays on (the same board for both in a shared-board mode). */
  board(p: 0 | 1): Board;
  /**
   * Whether p may move now, as far as this copy knows. `sinceGo`: ms since the server's 'go' step on
   * the caller's clock, or null before it (only timed modes look at it).
   */
  canMove(p: 0 | 1, sinceGo: number | null): boolean;
  /** null for a draw, and while playing. */
  winner(): 0 | 1 | null;
  /** Who is ahead now, playing or over (null when level). */
  leader(): 0 | 1 | null;
  /** How far p has got, in the mode's own measure: points, or Race's share of the goals done. */
  standing(p: 0 | 1): number;
  /**
   * A player's move: checked, turned into a step and applied. `seen` (how many server steps the mover
   * had received) is passed by every caller but read by no mode now (Race's attacks go by `rest`'s).
   * `sinceGo`: on the server, ms since the 'go' step when the move got there, for a mode on the
   * server's time (Scramble), which works out the move's `at` from it.
   */
  submit(p: 0 | 1, move: Move, seen: number, sinceGo?: number): Submitted;
  /**
   * Modes where a player's moves join their own chain (Race): whether p has a chain open, and closing
   * it (the step `rest`, with the same `seen` rule as `submit`). A move with no `at` needs none open.
   */
  chainOpen?(p: 0 | 1): boolean;
  rest?(p: 0 | 1, seen: number): Submitted;
  /**
   * Applies a step made elsewhere (the other phone's move, or the server's go/end). `at` is the step's
   * index in the server's log (a phone's own log can differ while its moves are unconfirmed).
   */
  apply(step: Step, at?: number): Applied;
  /** A short fingerprint of everything, so a phone that drifted can be caught. */
  hash(): string;
  /**
   * Set for the mode where both players move on one board at once (Scramble), which the server times
   * (ADR 0004): it works out each move's `Move.at` itself, and a phone plays its own move only when the
   * server's step comes back, never ahead of it.
   */
  readonly serverTime?: true;
}

/** Race: closes p's open chain, if there is one (a chain of the one move just made); null otherwise. */
export function closeChain(m: Match, p: 0 | 1, seen = m.log.length): Submitted | null {
  return m.chainOpen?.(p) ? m.rest!(p, seen) : null;
}

export function snapshot(m: Match): MatchState {
  return { mode: m.mode, seed: m.seed, first: m.first, log: m.log.map((s) => structuredClone(s)) };
}

/** A logged step that doesn't replay on this copy: the copy has drifted from the server's. */
export class ReplayError extends Error {}

/** FNV-1a over a board's cells, used by every mode's hash. */
export function boardHash(h: number, cells: { piece: { kind: string; color: number } | null; crate: number; ice: number; frost?: number }[][]) {
  for (const row of cells) {
    for (const c of row) {
      const v = c.piece ? (c.piece.kind.charCodeAt(0) << 8) ^ (c.piece.color + 1) : c.crate ? 7 : 0;
      h = Math.imul(h ^ v ^ (c.ice << 4) ^ (c.crate << 12) ^ ((c.frost ?? 0) << 16), 16777619);
    }
  }
  return h >>> 0;
}
