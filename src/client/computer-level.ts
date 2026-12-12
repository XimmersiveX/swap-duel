import type { RankedMove } from '../logic/bot';
import { forfeiter, type Match, type Mode } from '../logic/modes';

/**
 * How strong the computer plays. It thinks `pace` times its mode's PACE before each move (timed
 * modes; in Take Turns only `top` matters), then plays one of its `top` best moves at random.
 */
export interface Level {
  pace: number;
  top: number;
}

/**
 * The computer's levels, weakest first. The phone finds the player's level by itself and says nothing
 * about it: the computer is just "Computer". Tuned with scripts/computer-levels.ts: in Race and
 * Scramble each level is a clear step (pace counts most); Take Turns is mostly luck, so its levels
 * differ less. The sixth is the computer from before levels (pace 1, top 3), which beat a friend
 * every time; the first plays any move at all.
 */
export const LEVELS: Level[] = [
  { pace: 2.8, top: Infinity },
  { pace: 2.2, top: 12 },
  { pace: 1.8, top: 8 },
  { pace: 1.5, top: 6 },
  { pace: 1.25, top: 4 },
  { pace: 1, top: 3 },
  { pace: 0.85, top: 2 },
  { pace: 0.7, top: 2 },
  { pace: 0.55, top: 1 },
];
/**
 * The computer's ms between moves at pace 1. In Scramble both move on one board, and 2.4 s was far
 * too fast for a person (first playtest).
 */
export const PACE: Record<Mode, number> = { turns: 1400, race: 3200, scramble: 4500 };

/** Ms the computer waits before a move: in Take Turns only how long it seems to think, so the same at every level. */
export const paceMs = (mode: Mode, level: Level) => PACE[mode] * (mode === 'turns' ? 1 : level.pace);

/** Where a new player starts (an index into LEVELS): well below the old computer. */
const START = 3;

/** One of the level's best moves, at random (`rand` in [0, 1)). */
export function pickMove(ranked: RankedMove[], level: Level, rand: () => number): RankedMove | undefined {
  return ranked[Math.floor(rand() * Math.min(level.top, ranked.length))];
}

export interface Result {
  won: boolean | null;
  /** Won or lost by a lot: the loser got at most 60% as far as the winner. */
  big: boolean;
}

/** How a finished match went for the person (seat `person`). */
export function outcome(m: Match, person: 0 | 1): Result {
  const w = m.winner();
  if (w === null) return { won: null, big: false };
  // A match given up is won or lost, never by a lot: the scores say nothing then.
  if (forfeiter(m.log) !== null) return { won: w === person, big: false };
  return { won: w === person, big: m.standing((1 - w) as 0 | 1) <= 0.6 * m.standing(w) };
}

interface Saved {
  level: number;
  games: number;
}
const key = (mode: Mode) => `swap-duel/computer/${mode}`;

/** The level index the computer plays this player at, in this mode. */
export function levelFor(mode: Mode): number {
  return read(mode).level;
}

/**
 * Moves the level after a match: a win up one, a loss down one, a draw nowhere. The first decided
 * match places a new player faster: a big win or loss moves it two.
 */
export function record(mode: Mode, r: Result) {
  if (r.won === null) return;
  const s = read(mode);
  const step = (r.won ? 1 : -1) * (s.games === 0 && r.big ? 2 : 1);
  const level = Math.max(0, Math.min(LEVELS.length - 1, s.level + step));
  try {
    localStorage.setItem(key(mode), JSON.stringify({ level, games: s.games + 1 }));
  } catch {
    // Private mode or full storage: the computer just doesn't remember.
  }
}

function read(mode: Mode): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(key(mode)) ?? 'null') as Saved | null;
    if (s && Number.isInteger(s.level) && s.level >= 0 && s.level < LEVELS.length) return s;
  } catch {
    // A broken entry starts over.
  }
  return { level: START, games: 0 };
}
