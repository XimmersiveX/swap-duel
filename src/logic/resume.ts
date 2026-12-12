import type { RunStep } from './challenge';
import { fnv1a, rulesFingerprint } from './fingerprint';
import { Game } from './game';
import type { LevelDef } from './levels';
import type { BoostKind } from './types';

/**
 * One thing the player did in a level on the clock, as `Game.log` records it: a move or a chain
 * closed (a RunStep), a power-up placed from the tray ['b', kind, t], or moves bought ['m', n].
 */
export type PlayStep = RunStep | ['b', kind: BoostKind, t: number | null] | ['m', n: number];

/** A level being played, kept so the app can go back to it after it was closed. */
export interface LevelInPlay {
  level: number;
  seed: number;
  /** The rules and level it was played by (rulesOf): other rules, or a level changed since, give other boards. */
  rules: string;
  log: PlayStep[];
}

/** The rules a level is played by: the game's (rulesFingerprint, two-player openings) and the level's own definition. */
export function rulesOf(level: LevelDef): string {
  return `${rulesFingerprint()}/${fnv1a(JSON.stringify(level)).toString(36)}`;
}

/**
 * The level as the player left it: played again from its seed, step by step as the phone played it,
 * with the chain that was still playing closed. Null if a step isn't taken (rules that changed).
 */
export function resumeLevel(level: LevelDef, seed: number, log: PlayStep[]): Game | null {
  const g = new Game(level, seed);
  return playLog(g, log) ? g : null;
}

/**
 * Plays steps on `g` as the phone played them, then closes the chain still open. False if one can't
 * be made: a move or power-up the board didn't take, at a time no phone could have, or after the
 * level ended; moves bought while it wasn't lost.
 */
export function playLog(g: Game, log: PlayStep[]): boolean {
  for (const s of log) {
    // (A chain closes after the level ended too: the phone closes the last one as it plays out.)
    if (s === 'r') {
      g.endChain();
      continue;
    }
    if (s[0] === 'm') {
      if (g.status !== 'lost') return false;
      g.addMoves(s[1]);
      continue;
    }
    if (g.status !== 'playing') return false;
    if (s[0] === 'b') {
      if (!g.boostAt(s[1], s[2])) return false;
      continue;
    }
    const [ax, ay, bx, by, t] = s;
    // A time in the chain no phone could have made the move at.
    if (t !== null && !g.canJoin(t)) return false;
    // A first swap that made no match is in no log.
    if (!g.moveAt({ x: ax, y: ay }, { x: bx, y: by }, t)?.phases[0]?.times) return false;
  }
  g.endChain();
  return true;
}
