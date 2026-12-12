import type { BoostKind } from './types';
import { WORLDS, worldLevels, worldOf, type WorldDef } from './levels';

/**
 * Tray power-ups in a world's chest (opened by winning its 6th level), a bigger one in each world; all
 * of a world's stars give an orb.
 */
export const CHESTS: Partial<Record<BoostKind, number>>[] = [
  { propeller: 2, rocket: 1 },
  { rocket: 2, bomb: 1 },
  { bomb: 2, orb: 1 },
  { propeller: 2, bomb: 1, orb: 1 },
  { rocket: 2, bomb: 2, orb: 1 },
  { propeller: 2, rocket: 2, orb: 1 },
];
export const ALL_STARS: Partial<Record<BoostKind, number>> = { orb: 1 };
/** The chest opens when this many of a world's levels are won (its 6th level, the middle). */
export const CHEST_AT = 6;

export interface Reward {
  kind: 'chest' | 'gold';
  world: number;
  boosts: Partial<Record<BoostKind, number>>;
}

/** Rewards already given, by kind: the world indexes. */
export type Claimed = Record<Reward['kind'], number[]>;

/** The level whose win opens a world's chest. */
export const chestLevel = (w: WorldDef) => w.first + CHEST_AT - 1;

/** A world's stars: earned and possible. */
export function worldStars(world: number, stars: Record<number, number>) {
  const levels = worldLevels(WORLDS[world]);
  return { got: levels.reduce((s, l) => s + (stars[l.id] ?? 0), 0), max: levels.length * 3 };
}

/** The rewards these stars have earned that haven't been given yet. */
export function dueRewards(stars: Record<number, number>, claimed: Claimed): Reward[] {
  const out: Reward[] = [];
  WORLDS.forEach((w, i) => {
    if (!claimed.chest.includes(i) && (stars[chestLevel(w)] ?? 0) > 0) out.push({ kind: 'chest', world: i, boosts: CHESTS[i] });
    const { got, max } = worldStars(i, stars);
    if (!claimed.gold.includes(i) && got === max) out.push({ kind: 'gold', world: i, boosts: ALL_STARS });
  });
  return out;
}

/** One way a won level pays a token (the shop's currency). */
export type TokenLine = 'win' | 'clean' | 'stars' | 'hard';

/**
 * The token lines a level offers, one token each, every win, replays too. Easy levels have fewer, so
 * farming them pays little: a world's first 3 levels pay only the win, its next 5 add a clean win (no
 * bought moves), the rest add 3 stars, and its last 3 (the hard ones) add a hard-level bonus that also
 * needs the win to be clean.
 */
export function tokenLines(levelId: number): TokenLine[] {
  const w = WORLDS[worldOf(levelId)];
  const n = levelId - w.first + 1;
  const tier = 1 + Number(n > 3) + Number(n > 8) + Number(n > worldLevels(w).length - 3);
  return TOKEN_LINES.slice(0, tier);
}

const TOKEN_LINES: TokenLine[] = ['win', 'clean', 'stars', 'hard'];

/** A win's token lines, each with whether it was earned, and the total. */
export function tokensFor(levelId: number, stars: number, clean: boolean) {
  const got: Record<TokenLine, boolean> = { win: true, clean, stars: stars === 3, hard: clean };
  const lines = tokenLines(levelId).map((line) => ({ line, got: got[line] }));
  return { lines, total: lines.filter((l) => l.got).length };
}

/** A reward's power-ups as [kind, how many] pairs. */
export const rewardBoosts = (r: Reward) => Object.entries(r.boosts) as [BoostKind, number][];
