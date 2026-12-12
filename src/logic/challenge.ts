import { ENDLESS } from './endless';
import { Game } from './game';
import { LEVELS } from './levels';
import { playLog } from './resume';

/**
 * A level played on the clock, as Game records it for a challenge (`Game.steps`): each move the board
 * took, as it reached `Game.moveAt` ([ax, ay, bx, by, t], t null for the first move of a new chain),
 * and 'r' where a chain closed (`Game.endChain`, when the phone's playback ended). A challenge is the
 * bare level, the same for both players: no tray power-ups, no bought moves.
 */
export type RunStep = [ax: number, ay: number, bx: number, by: number, t: number | null] | 'r';

export interface Run {
  level: number;
  seed: number;
  steps: RunStep[];
}

/** Tries a friend gets at a challenge; their best counts. */
export const CHALLENGE_TRIES = 3;

/** What a run came to. */
export interface RunResult {
  score: number;
  won: boolean;
}

/** The most steps a run may have: the longest level's moves, each with a chain closed after it, and room to spare. */
export const RUN_STEPS_MAX = 120;

/**
 * Plays a run again from its seed, the way the phone played it: the score and whether it won (the
 * end-of-level show included, as on the win card). Null if a step can't be made (a made-up run, or
 * rules that differ from the phone's).
 */
export function replay(run: Run): RunResult | null {
  const level = LEVELS.find((l) => l.id === run.level);
  if (!level || run.steps.length > RUN_STEPS_MAX) return null;
  const g = new Game(level, run.seed, { bare: true });
  if (!playLog(g, run.steps)) return null;
  if (g.status === 'won') g.finale();
  return { score: g.score, won: g.status === 'won' };
}

/**
 * The most steps an endless run may have (a move and a chain closed for each): six times the best
 * bot's run (scripts/endless.ts), and replayed in about 0.4 s, which holds up every match meanwhile.
 */
export const ENDLESS_STEPS_MAX = 1200;

/** An endless run (src/logic/endless.ts) played again from its seed: the score it ended on, or null as for replay. */
export function replayEndless(seed: number, steps: RunStep[]): number | null {
  if (steps.length > ENDLESS_STEPS_MAX) return null;
  const g = new Game(ENDLESS, seed, { bare: true });
  return playLog(g, steps) ? g.score : null;
}

/** Whether `a` beats `b`: a win beats a loss, then the higher score. */
export const beats = (a: RunResult, b: RunResult) => (a.won !== b.won ? a.won : a.score > b.score);

/** Sorts the best first. */
export const byBest = (a: RunResult, b: RunResult) => (beats(a, b) ? -1 : beats(b, a) ? 1 : 0);

/** How `me` did against `other`. */
export const outcome = (me: RunResult, other: RunResult): 'won' | 'lost' | 'tie' => (beats(me, other) ? 'won' : beats(other, me) ? 'lost' : 'tie');
