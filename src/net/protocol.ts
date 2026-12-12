import { ENDLESS_STEPS_MAX, RUN_STEPS_MAX, type RunStep } from '../logic/challenge';
import { LEVELS } from '../logic/levels';
import { MODE_NAMES, type MatchState, type Mode, type Move, type Step } from '../logic/modes';

/** Messages between the phones and the server (JSON over one WebSocket). See docs/adr/0001. */

/**
 * create and join carry `rules`, the phone's `rulesFingerprint()`: the game server turns away a phone
 * whose rules differ from its own (`outdated`). The lobby in the page (games against the computer)
 * runs this same build and doesn't check.
 */
export type ClientMsg =
  /** mode: the game the room starts with; none, and the room opens empty for both to pick (a friend's room). */
  | { t: 'create'; name: string; mode?: Mode; rules?: string; me?: Me; profile?: Profile }
  /** via: 'link' when the phone opened a shared link (a count for whoever runs the server, nothing more). */
  | { t: 'join'; room: string; name: string; token?: string; via?: 'link'; rules?: string; me?: Me; profile?: Profile }
  /**
   * seen: how many steps this phone had received from the server when it made the move. The move's
   * `saw` (Scramble) names the pieces it swaps.
   */
  | { t: 'move'; seen: number; move: Move }
  /** Race (ADR 0003): this phone's chain has played out; seen as for a move. */
  | { t: 'rest'; seen: number }
  /** Ask for the whole match again (this phone's copy drifted); no side effects. */
  | { t: 'sync' }
  /** Between matches: this player wants to play `mode` next; when both pick the same, it starts. */
  | { t: 'pick'; mode: Mode }
  /** Gives up the match in play (the other player wins); both stay in the room. */
  | { t: 'forfeit' }
  /** Leaves the room for good (forfeiting a match in play): it closes for the other player too. */
  | { t: 'leave' }
  /** The answer to the server's ping, at once: how long the round trip to this phone takes. */
  | { t: 'pong'; n: number }
  /** A match has ended here: what this phone did with the touches it couldn't use (for the server's log). */
  | ({ t: 'report' } & TouchReport)
  /**
   * The app is open (its presence line, a socket of its own beside a match's): who this phone is. The
   * first hello with an id claims it; later ones need the same secret.
   */
  | ({ t: 'hello'; name: string; profile?: Profile } & Me)
  /** The friends whose status this phone wants (answered with `presence`, then each change pushed). */
  | { t: 'watch'; ids: string[] }
  /** Asks a friend to play in `room` (one this phone is in, with a free seat or that friend in it). */
  | { t: 'invite'; to: string; room: string }
  /** "Not now" to a friend's invite to `room`. */
  | { t: 'decline'; room: string }
  /**
   * Challenges a friend (`to`, called `name` on this phone) to a level this phone won: the run as it
   * was played, which the server plays again (src/logic/challenge.ts). `rules` as for create.
   */
  | { t: 'challenge'; to: string; name: string; level: number; seed: number; steps: RunStep[]; rules?: string }
  /** Played challenge `id`: the run, on its level and seed. */
  | { t: 'answer'; id: string; steps: RunStep[] }
  /** Doesn't want to see challenge `id` any more. */
  | { t: 'dismiss'; id: string }
  /** Asks for the daily board as it stands (answered with `daily`). */
  | { t: 'daily-get' }
  /** Played a try at `day`'s daily board (src/logic/daily.ts): the run. `rules` as for create. */
  | { t: 'daily'; day: string; steps: RunStep[]; rules?: string }
  /** Asks for the endless standings (answered with `endless`). */
  | { t: 'endless-get' }
  /** Played an endless run (src/logic/endless.ts) from `seed`: the run. `rules` as for create. */
  | { t: 'endless'; seed: number; steps: RunStep[]; rules?: string };

/**
 * Who a phone is, for friends: a random public id (what friends know it by) and a secret that proves
 * it (made on the phone's first open, kept in its save). No accounts.
 */
export interface Me {
  id: string;
  secret: string;
}

/** How many choices each part of a face has (the art in client/face.ts follows these). */
export const FACE_PARTS = { skin: 6, eyes: 6, mouth: 6, top: 6 } as const;
/** A face, built by the player from parts: each a choice from 0 to its count in FACE_PARTS less 1. */
export type Face = Record<keyof typeof FACE_PARTS, number>;

/** What a player's phone says about them to the other player and to friends (kept on the phone, not checked). */
export interface PublicStats {
  /** Two-player matches won and played, against anyone (the computer too). */
  won: number;
  played: number;
  /** Single player: stars in all, and the furthest world reached (0: the first). */
  stars: number;
  world: number;
  /** Best scores in Race and Scramble (0: none yet). */
  bestRace: number;
  bestScramble: number;
}

/** A player's face and stats: travels with their name (rooms, and friends' lists). */
export interface Profile {
  face: Face;
  stats: PublicStats;
}

const STAT_KEYS = ['won', 'played', 'stars', 'world', 'bestRace', 'bestScramble'] as const;

/** A count from a phone: a whole number from 0, cut to `max`; anything else is 0. */
const count = (v: unknown, max: number) => (Number.isInteger(v) && (v as number) >= 0 ? Math.min(v as number, max) : 0);

/** Whether two profiles say the same (either may be missing). */
export const sameProfile = (a?: Profile, b?: Profile) =>
  a === b || (!!a && !!b && (Object.keys(FACE_PARTS) as (keyof Face)[]).every((k) => a.face[k] === b.face[k]) && STAT_KEYS.every((k) => a.stats[k] === b.stats[k]));

/** A profile as sent by a phone, checked: parts in range, stats whole numbers; anything else is none. */
export function checkProfile(v: unknown): Profile | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const { face, stats } = v as Record<string, unknown>;
  if (!face || typeof face !== 'object' || !stats || typeof stats !== 'object') return undefined;
  const f = face as Record<string, unknown>;
  const out = {} as Face;
  for (const [k, n] of Object.entries(FACE_PARTS) as [keyof Face, number][]) {
    const x = f[k];
    if (!Number.isInteger(x) || (x as number) < 0 || (x as number) >= n) return undefined;
    out[k] = x as number;
  }
  const st = stats as Record<string, unknown>;
  return { face: out, stats: Object.fromEntries(STAT_KEYS.map((k) => [k, count(st[k], 1e9)])) as unknown as PublicStats };
}

/** A challenge as a phone sees it (one it sent, `mine`, or one sent to it), with the friend's answer once played. */
export interface ChallengeView {
  id: string;
  level: number;
  seed: number;
  from: { id: string; name: string };
  to: { id: string; name: string };
  mine: boolean;
  score: number;
  won: boolean;
  made: number;
  /** The friend's best try so far. */
  reply?: { score: number; won: boolean };
  /** Tries this phone has left at a challenge sent to it (of CHALLENGE_TRIES; their best counts). */
  left?: number;
  /** The friend put it away without playing it. */
  passed?: boolean;
}

/** One player's best at a daily board. */
export interface DailyRow {
  id: string;
  name: string;
  score: number;
  won: boolean;
}

/** The daily board as a phone sees it: today's level and seed, tries left, and it and its friends who played, best first. */
export interface DailyView {
  day: string;
  level: number;
  seed: number;
  left: number;
  rows: DailyRow[];
  /** How the last day played ended, if anyone here played it. */
  yesterday?: { day: string; level: number; rows: DailyRow[] };
}

/** One player's best endless run. */
export interface EndlessRow {
  id: string;
  name: string;
  score: number;
}

/** Endless as a phone sees it: it and its friends who played, best first. */
export interface EndlessView {
  rows: EndlessRow[];
}

/** A friend's status: the app closed, open, or in a match (never with whom). */
export type Status = 'offline' | 'online' | 'busy';

/**
 * What a phone saw during a match, for the server's log. Touches it couldn't turn into moves, by why:
 * its own move still playing (`busy`), no connection (`offline`), or the clock not running (`notYet`).
 * How the board behaved: reloaded from the server (`resyncs`); how long the other player's moves on
 * this player's board waited here before they started to show (`theirs` of them, `lagMs` in all,
 * `lagMax` the longest); and how long this phone's own moves held the board (`ownPlayMs`, input locked).
 */
const EMPTY_REPORT = { busy: 0, offline: 0, notYet: 0, resyncs: 0, theirs: 0, lagMs: 0, lagMax: 0, ownPlayMs: 0, late: 0 };
export type TouchReport = typeof EMPTY_REPORT;
const REPORT_KEYS = Object.keys(EMPTY_REPORT) as (keyof TouchReport)[];

export function emptyReport(): TouchReport {
  return { ...EMPTY_REPORT };
}

/** What each player wants to play next (null: nothing picked yet). */
export type Picks = [Mode | null, Mode | null];

export interface Seat {
  name: string;
  connected: boolean;
  /** The player's public id, when their phone has one (each phone keeps the other as a friend). */
  id?: string;
  /** Their face and stats, when their phone sent them. */
  profile?: Profile;
}

/** A match as sent to a phone: it rebuilds it by replaying the log. elapsed: ms since 'go' (Race clock). */
export interface StateMsg {
  state: MatchState;
  elapsed?: number;
}

export type ServerMsg =
  /**
   * In the room. No state: no match yet (a room brought back after the server restarted): the room
   * screen, where both pick what to play.
   */
  | ({ t: 'joined'; room: string; you: 0 | 1; token: string; seats: [Seat, Seat | null]; picks: Picks } & Partial<StateMsg>)
  /** The whole match again: an answer to 'sync', or a new match after a rematch. */
  | ({ t: 'state' } & StateMsg)
  | { t: 'seats'; seats: [Seat, Seat | null] }
  /** One step in server order; seq counts steps including this one; hash is the match after it. */
  | { t: 'step'; seq: number; step: Step; hash: string }
  | { t: 'picks'; picks: Picks }
  /** The room is gone: the other player left it. */
  | { t: 'closed'; message: string }
  | { t: 'refused'; reason: string }
  /** Answer with a pong carrying `n` (the server times the round trip). */
  | { t: 'ping'; n: number }
  /** This phone runs other rules than the server (an old copy of the page): reload. */
  | { t: 'outdated' }
  | { t: 'error'; message: string }
  /** Friends' statuses: all watched ones after a `watch`, then each one that changes. */
  | { t: 'presence'; list: { id: string; status: Status; profile?: Profile }[] }
  /** A friend asks this phone to play: join `room` (a match of `mode`, or the room's picks if it has one). */
  /** mode: the game waiting in the room, if one is (none: they pick together once in). */
  | { t: 'invited'; from: { id: string; name: string }; room: string; mode?: Mode }
  /** That invite is gone (the room closed, or this phone is in it now). */
  | { t: 'uninvited'; room: string }
  /** The friend asked to `room` said not now. */
  | { t: 'declined'; room: string; name: string }
  /** This phone's challenges, sent and received (after a hello, and again whenever one changes). */
  | { t: 'challenges'; list: ChallengeView[] }
  /** A challenge this phone sent went out: `score` is the server's count of the run. */
  | { t: 'challenge-sent'; to: string; level: number; score: number }
  /** The daily board (after a watch or a daily-get, and again whenever this phone's or a friend's best changes). */
  | { t: 'daily'; board: DailyView }
  /** Endless standings (after a watch or an endless-get, and again whenever this phone's or a friend's best changes). */
  | { t: 'endless'; board: EndlessView };

export const ROOM_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O: they read as 1 and 0
export const ROOM_LENGTH = 4;
export const NAME_MAX = 16;
/** Whether a value names a two-player mode. */
export const isMode = (m: unknown): m is Mode => typeof m === 'string' && Object.hasOwn(MODE_NAMES, m);

/** Whether a string looks like a room code (any case), e.g. from an address or this phone's storage. */
export const isRoomCode = (s: string | null): s is string => !!s && s.length === ROOM_LENGTH && /^[A-Za-z]+$/.test(s);

/** 16 random bytes as lowercase hex (Web Crypto, so the page and Node both have it): ids, secrets, room tokens. */
export const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

/** A room code as typed or sent (any case, any length): upper case, cut to length. */
const roomOf = (room: string) => room.toUpperCase().slice(0, ROOM_LENGTH);

/** Ids and secrets are lowercase hex, 32 characters (16 random bytes, `randomKey`). */
export const isKey = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
/** How many friends a phone may watch at once. */
export const WATCH_MAX = 100;

const meOf = (o: Record<string, unknown>) => {
  const me = o.me as Record<string, unknown> | undefined;
  return me && isKey(me.id) && isKey(me.secret) ? { me: { id: me.id, secret: me.secret } } : {};
};

const withProfile = (o: Record<string, unknown>) => {
  const profile = checkProfile(o.profile);
  return profile ? { profile } : {};
};

const isPos = (p: unknown): p is { x: number; y: number } =>
  !!p && typeof p === 'object' && Number.isInteger((p as { x: unknown }).x) && Number.isInteger((p as { y: unknown }).y);

/** The longest a chain could run (ms): a whole Race. A move claiming a time in its chain past this is dropped. */
const AT_MAX = 600_000;

/**
 * Race (ADR 0003): how far a move's time in its chain (`Move.at`) may be from the time since the
 * chain's first move reached the server. Ahead: network jitter only (a phone can't have moved later
 * than now). Behind: jitter, and a phone's animation clock falling behind in a stutter.
 */
export const AT_AHEAD_MS = 750;
export const AT_BEHIND_MS = 2000;

/** A run's steps as sent (see RunStep): whole numbers on the board, times in range; anything else is none. */
function stepsOf(v: unknown, max = RUN_STEPS_MAX): RunStep[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  const cell = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < 16;
  const out: RunStep[] = [];
  for (const s of v) {
    if (s === 'r') out.push('r');
    else if (Array.isArray(s) && s.length === 5 && s.slice(0, 4).every(cell) && (s[4] === null || (Number.isInteger(s[4]) && s[4] >= 0 && s[4] <= AT_MAX))) out.push([s[0], s[1], s[2], s[3], s[4]]);
    else return null;
  }
  return out;
}

/** Checks a message from a phone; anything malformed is dropped. */
export function parseClientMsg(raw: string): ClientMsg | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  const name = typeof o.name === 'string' ? o.name.trim().slice(0, NAME_MAX) : '';
  const rules = typeof o.rules === 'string' ? { rules: o.rules.slice(0, 32) } : {};
  switch (o.t) {
    case 'create':
      return { t: 'create', name, ...(isMode(o.mode) ? { mode: o.mode } : {}), ...rules, ...meOf(o), ...withProfile(o) };
    case 'join':
      if (typeof o.room !== 'string') return null;
      return { t: 'join', room: roomOf(o.room), name, token: typeof o.token === 'string' ? o.token.slice(0, 64) : undefined, via: o.via === 'link' ? 'link' : undefined, ...rules, ...meOf(o), ...withProfile(o) };
    case 'move': {
      const mv = o.move as Record<string, unknown> | undefined;
      if (!Number.isInteger(o.seen) || (o.seen as number) < 0 || !mv || !isPos(mv.a) || !isPos(mv.b)) return null;
      const move: Move = { a: { x: mv.a.x, y: mv.a.y }, b: { x: mv.b.x, y: mv.b.y } };
      const saw = mv.saw;
      if (Array.isArray(saw) && saw.length === 2 && saw.every((n) => Number.isInteger(n))) move.saw = [saw[0], saw[1]];
      if (mv.at !== undefined) {
        // A time in the chain that can't be is no move at all (not a new chain's first move).
        if (!Number.isInteger(mv.at) || (mv.at as number) < 0 || (mv.at as number) > AT_MAX) return null;
        move.at = mv.at as number;
      }
      return { t: 'move', seen: o.seen as number, move };
    }
    case 'rest':
      return Number.isInteger(o.seen) && (o.seen as number) >= 0 ? { t: 'rest', seen: o.seen as number } : null;
    case 'sync':
      return { t: 'sync' };
    case 'pick':
      return isMode(o.mode) ? { t: 'pick', mode: o.mode } : null;
    case 'forfeit':
    case 'leave':
      return { t: o.t };
    case 'pong':
      return Number.isFinite(o.n) ? { t: 'pong', n: o.n as number } : null;
    case 'report': {
      // Older phones send only the touches: the rest read as 0.
      const report = emptyReport();
      for (const k of REPORT_KEYS) report[k] = count(o[k], 1e7);
      return { t: 'report', ...report };
    }
    case 'hello':
      return isKey(o.id) && isKey(o.secret) ? { t: 'hello', name, id: o.id, secret: o.secret, ...withProfile(o) } : null;
    case 'watch':
      return Array.isArray(o.ids) ? { t: 'watch', ids: [...new Set(o.ids.filter(isKey))].slice(0, WATCH_MAX) } : null;
    case 'invite':
      return isKey(o.to) && typeof o.room === 'string' ? { t: 'invite', to: o.to, room: roomOf(o.room) } : null;
    case 'decline':
      return typeof o.room === 'string' ? { t: 'decline', room: roomOf(o.room) } : null;
    case 'challenge': {
      const steps = stepsOf(o.steps);
      const level = o.level as number;
      const ok = isKey(o.to) && steps && Number.isInteger(level) && level >= 1 && level <= LEVELS.length && Number.isInteger(o.seed) && (o.seed as number) >= 0 && (o.seed as number) < 2 ** 32;
      return ok ? { t: 'challenge', to: o.to as string, name, level, seed: o.seed as number, steps, ...rules } : null;
    }
    case 'answer': {
      const steps = stepsOf(o.steps);
      return isKey(o.id) && steps ? { t: 'answer', id: o.id, steps } : null;
    }
    case 'dismiss':
      return isKey(o.id) ? { t: 'dismiss', id: o.id } : null;
    case 'daily-get':
      return { t: 'daily-get' };
    case 'daily': {
      const steps = stepsOf(o.steps);
      return typeof o.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.day) && steps ? { t: 'daily', day: o.day, steps, ...rules } : null;
    }
    case 'endless-get':
      return { t: 'endless-get' };
    case 'endless': {
      const steps = stepsOf(o.steps, ENDLESS_STEPS_MAX);
      return steps && Number.isInteger(o.seed) && (o.seed as number) >= 0 && (o.seed as number) < 2 ** 32 ? { t: 'endless', seed: o.seed as number, steps, ...rules } : null;
    }
  }
  return null;
}
