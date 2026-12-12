import { LEVELS, MOVED_IN_V2, worldOf } from '../logic/levels';
import type { Mode } from '../logic/modes';
import type { Claimed } from '../logic/rewards';
import { noBoosts } from '../logic/shop';
import type { BoostKind } from '../logic/types';
import type { RunStep } from '../logic/challenge';

/** A try at a challenge (`id`) or at the daily board of `day`, with its moves (SaveData.challengeTry). */
export type PendingTry = ({ id: string; day?: never; endless?: never } | { day: string; id?: never; endless?: never } | { endless: number; id?: never; day?: never }) & { steps: RunStep[] };
import type { LevelInPlay } from '../logic/resume';
import { FACE_PARTS, randomKey, type Face, type Me, type Profile } from '../net/protocol';

const KEY = 'swap-duel/save/v1';

export interface SaveData {
  coins: number;
  /** The shop's currency, earned by winning levels (rewards.ts tokensFor). */
  tokens: number;
  /** Tray power-ups held, by kind. */
  boosts: Record<BoostKind, number>;
  /** Highest level that can be played. */
  unlocked: number;
  /** Best stars per level id. */
  stars: Record<number, number>;
  best: Record<number, number>;
  sound: boolean;
  music: boolean;
  vibration: boolean;
  /** Show a possible move after a while without one. */
  hints: boolean;
  /** Shown to the other player in two-player games. */
  name: string;
  /** World chests and all-stars rewards already given. */
  claimed: Claimed;
  /** Which numbering of the levels the ids above are in (see migrate). */
  levels: number;
  /** Who this phone is to the game server (friends): made once, never shown. */
  me: Me;
  /** People this phone has shared a room with, most recent first. */
  friends: Friend[];
  /** The player's face, built from parts (a random one until they make their own). */
  face: Face;
  /** Two-player matches, against anyone (the computer too): what friends see of them. */
  versus: VersusRecord;
  /**
   * The try being played at a challenge or the daily board, or played and not yet sent: which one and
   * the moves so far. An app closed (or offline) mid-try sends what was played once the server can hear it.
   */
  challengeTry?: PendingTry;
  /** The level being played (not a challenge): the app opens back in it after being closed mid-level. */
  levelInPlay?: LevelInPlay;
  /** Challenges to this phone already announced (a toast once each). */
  challengesSeen?: string[];
}

export interface VersusRecord {
  won: number;
  played: number;
  bestRace: number;
  bestScramble: number;
  /** The seeds of the last matches counted, so one seen again (a rejoined room) isn't counted twice. */
  seen?: number[];
}

/** How many counted matches' seeds are kept. */
const SEEN_MAX = 20;

/** Wins and losses against one friend in one mode (draws count in neither). */
export type HeadToHead = Partial<Record<Mode, [won: number, lost: number]>>;

export interface Friend {
  id: string;
  name: string;
  /** When they were last in a room together (ms). */
  last: number;
  /** Their face and stats, as last seen (in a room, or while their app was open). */
  profile?: Profile;
  /** This phone's record against them, kept here only. */
  h2h?: HeadToHead;
}

export const randomFace = (): Face => {
  const pick = (n: number) => Math.floor(Math.random() * n);
  return Object.fromEntries(Object.entries(FACE_PARTS).map(([k, n]) => [k, pick(n)])) as Face;
};


const fresh = (): SaveData => ({ coins: 120, tokens: 0, boosts: noBoosts(), unlocked: 1, stars: {}, best: {}, sound: true, music: true, vibration: true, hints: true, name: '', claimed: { chest: [], gold: [] }, levels: 2, me: { id: randomKey(), secret: randomKey() }, friends: [], face: randomFace(), versus: { won: 0, played: 0, bestRace: 0, bestScramble: 0 } });

export function load(): SaveData {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return migrate({ ...fresh(), levels: 1, ...JSON.parse(raw) });
  } catch {
    // A broken save starts over rather than stopping the game.
  }
  return fresh();
}

export function store(s: SaveData) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Private mode or full storage: progress just isn't kept.
  }
}

/**
 * What Reset progress keeps: the Settings switches, the name, face and friends, and the two-player
 * record (it isn't progress through the levels). A new setting goes here too.
 */
const KEPT = ['sound', 'music', 'vibration', 'hints', 'name', 'me', 'friends', 'face', 'versus', 'challengeTry', 'challengesSeen'] as const;

/** Starts the progress over in place (level 1, starting coins), keeping KEPT. */
export function resetProgress(s: SaveData) {
  const kept = Object.fromEntries(KEPT.map((k) => [k, s[k]]));
  Object.assign(s, fresh(), kept);
  store(s);
}

/** What friends see of this player: their face, and stats from the save. */
export function myProfile(s: SaveData): Profile {
  // Past the last level: the last one's world.
  const world = worldOf(Math.min(LEVELS.length, s.unlocked));
  return {
    face: s.face,
    stats: {
      won: s.versus.won,
      played: s.versus.played,
      bestRace: s.versus.bestRace,
      bestScramble: s.versus.bestScramble,
      stars: Object.values(s.stars).reduce((a, b) => a + b, 0),
      world,
    },
  };
}

/**
 * A two-player match ended: counts it in the record, and against the friend it was with (by id; the
 * computer has none), once per match (`seed`). `won` is null for a draw; `score` is this player's
 * (Race and Scramble keep a best). Returns whether it counted (false: counted already).
 */
export function recordMatch(s: SaveData, seed: number, mode: Mode, won: boolean | null, score: number, friendId?: string): boolean {
  const v = s.versus;
  if (v.seen?.includes(seed)) return false;
  v.seen = [seed, ...(v.seen ?? [])].slice(0, SEEN_MAX);
  v.played++;
  if (won) v.won++;
  if (mode === 'race') v.bestRace = Math.max(v.bestRace, score);
  if (mode === 'scramble') v.bestScramble = Math.max(v.bestScramble, score);
  const f = friendId ? s.friends.find((x) => x.id === friendId) : undefined;
  if (f && won !== null) {
    const h = (f.h2h ??= {});
    const [w, l] = h[mode] ?? [0, 0];
    h[mode] = won ? [w + 1, l] : [w, l + 1];
  }
  store(s);
  return true;
}

/** Moves a save's stars, best scores and unlocked level to the current level ids. */
function migrate(s: SaveData): SaveData {
  s.boosts = { ...noBoosts(), ...s.boosts };
  if (s.levels < 2) {
    const move = (r: Record<number, number>) =>
      Object.fromEntries(Object.entries(r).map(([id, v]) => [MOVED_IN_V2[Number(id)] ?? Number(id), v]));
    s.stars = move(s.stars);
    s.best = move(s.best);
    s.unlocked = MOVED_IN_V2[s.unlocked] ?? s.unlocked;
    s.levels = 2;
  }
  return s;
}
