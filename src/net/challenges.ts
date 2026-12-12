import { beats, CHALLENGE_TRIES, replay, type Run, type RunResult, type RunStep } from '../logic/challenge';
import { randomKey, type ChallengeView, type ServerMsg } from './protocol';

/** A challenge as the server keeps it. */
export interface SavedChallenge {
  id: string;
  level: number;
  seed: number;
  /** The rules it was played under (a ship that changes them drops it: the boards would differ). */
  rules: string;
  from: { id: string; name: string };
  to: { id: string; name: string };
  made: number;
  score: number;
  won: boolean;
  /** The friend's best try so far. */
  reply?: RunResult;
  /** How many tries the friend has played (see restore for ones saved before tries). */
  tries: number;
  /** Who no longer wants to see it (it goes when both have, or it expires). */
  gone?: ('from' | 'to')[];
}

/** How long a challenge is kept, answered or not. */
export const CHALLENGE_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** Challenges one player may have waiting for them, and send per minute; and in all on the server. */
export const CHALLENGES_PER_PLAYER = 20;
export const CHALLENGES_PER_MIN = 10;
export const CHALLENGES_MAX = 20_000;
/**
 * Runs the server plays again, from everyone, per minute and per second (each holds up every match
 * for tens of ms while it runs: spread out, never a burst).
 */
export const REPLAYS_PER_MIN = 120;
export const REPLAYS_PER_SEC = 3;

/**
 * Keeps the server's replays (challenges, daily boards, endless runs) within REPLAYS_PER_MIN and
 * _PER_SEC. A long one (an endless run) weighs more against the minute's; the second's counts replays.
 */
export class ReplayGate {
  private replays: { at: number; weight: number }[] = [];
  constructor(private now: () => number = () => Date.now()) {}

  /** Whether one more replay of this weight fits now (and counts it). */
  take(weight = 1): boolean {
    const at = this.now();
    this.replays = this.replays.filter((r) => r.at > at - 60_000);
    const minute = this.replays.reduce((sum, r) => sum + r.weight, 0);
    if (minute + weight > REPLAYS_PER_MIN || this.replays.filter((r) => r.at > at - 1000).length >= REPLAYS_PER_SEC) return false;
    this.replays.push({ at, weight });
    return true;
  }
}

/**
 * Challenges between friends (the presence line carries them): one player sends a level they won,
 * as the run they played (seed and moves); the friend plays the same board and sends their run. The
 * server plays both runs again from the seed (src/logic/challenge.ts), so a score is what the moves
 * made, not what a phone says. Kept a week, through restarts (saved with the ids). Pure logic.
 */
export class Challenges {
  private list = new Map<string, SavedChallenge>();
  /** When each sender's recent challenges were made, for CHALLENGES_PER_MIN. */
  private recent = new Map<string, number[]>();
  log?: (e: Record<string, string | number | boolean>) => void;

  constructor(
    /** Sends to every open app of an id; returns whether any got it. */
    private toId: (id: string, msg: ServerMsg) => boolean,
    readonly rules: string,
    private now: () => number = () => Date.now(),
    private gate = new ReplayGate(now),
  ) {}

  /** `me` challenges friend `to` with a level they played: the replayed result, or why not. */
  send(me: { id: string; name: string }, to: string, toName: string, run: Run): { ok: true; result: RunResult } | { ok: false; message: string } {
    if (to === me.id) return { ok: false, message: 'That is you.' };
    const at = this.now();
    const times = (this.recent.get(me.id) ?? []).filter((t) => t > at - 60_000);
    if (times.length >= CHALLENGES_PER_MIN) return { ok: false, message: 'Too many challenges at once. Try again in a minute.' };
    const waiting = [...this.list.values()].filter((c) => c.to.id === to && !c.reply).length;
    if (waiting >= CHALLENGES_PER_PLAYER || this.list.size >= CHALLENGES_MAX) return { ok: false, message: 'They have too many challenges waiting.' };
    if (!this.gate.take()) return { ok: false, message: 'The server is busy. Try again in a minute.' };
    const result = replay(run);
    if (!result) {
      this.log?.({ ev: 'challenge-bad', level: run.level });
      return { ok: false, message: 'That game could not be checked. Update the app and try again.' };
    }
    if (!result.won) return { ok: false, message: 'Only a level you won can be a challenge.' };
    times.push(at);
    this.recent.set(me.id, times);
    const c: SavedChallenge = { id: randomKey(), level: run.level, seed: run.seed, rules: this.rules, from: { ...me }, to: { id: to, name: toName }, made: at, tries: 0, ...result };
    this.list.set(c.id, c);
    this.log?.({ ev: 'challenge', level: c.level, score: c.score });
    this.changed(c);
    return { ok: true, result };
  }

  /**
   * `me` played challenge `id` (one of CHALLENGE_TRIES): their run is replayed from its seed, their best
   * try is kept, and both players hear the outcome.
   */
  answer(me: { id: string; name: string }, id: string, steps: RunStep[]): string | null {
    const c = this.list.get(id);
    if (!c || c.to.id !== me.id) return 'That challenge is gone.';
    // (One answered under other rules is kept to be seen, but another try would be another board.)
    if (c.rules !== this.rules) return `That challenge is from before the game changed: it can't be played again.`;
    if (c.tries >= CHALLENGE_TRIES) return `You already had your ${CHALLENGE_TRIES} tries at that challenge.`;
    if (!this.gate.take()) return 'The server is busy. Try again in a minute.';
    const result = replay({ level: c.level, seed: c.seed, steps });
    if (!result) {
      this.log?.({ ev: 'answer-bad', level: c.level });
      return 'That game could not be checked. Update the app and try again.';
    }
    c.tries++;
    if (!c.reply || beats(result, c.reply)) c.reply = result;
    // Their latest name, as the sender's friends list will show it.
    c.to.name = me.name || c.to.name;
    this.log?.({ ev: 'answer', level: c.level, try: c.tries, beat: beats(result, c) });
    this.changed(c);
    return null;
  }

  /** `me` no longer wants to see challenge `id` (an answered one, or one sent or left unplayed). */
  dismiss(me: string, id: string) {
    const c = this.list.get(id);
    if (!c) return;
    const side: 'from' | 'to' | null = c.from.id === me ? 'from' : c.to.id === me ? 'to' : null;
    if (!side) return;
    const gone = [...new Set([...(c.gone ?? []), side])];
    c.gone = gone;
    if (gone.length === 2) this.list.delete(id);
    // Both hear it: one passed on unplayed shows as passed to the sender.
    this.changed(c);
  }

  /** Everything `id` should see (sent and received), newest first. */
  listFor(id: string): Extract<ServerMsg, { t: 'challenges' }> {
    const list: ChallengeView[] = [];
    for (const c of this.list.values()) {
      const side = c.from.id === id ? 'from' : c.to.id === id ? 'to' : null;
      if (!side || c.gone?.includes(side)) continue;
      list.push({ id: c.id, level: c.level, seed: c.seed, from: c.from, to: c.to, mine: side === 'from', score: c.score, won: c.won, made: c.made, ...(c.gone?.includes('to') ? { passed: true } : {}), ...(c.reply ? { reply: c.reply } : {}), ...(side === 'to' ? { left: this.triesLeft(c) } : {}) });
    }
    list.sort((a, b) => b.made - a.made);
    return { t: 'challenges', list };
  }

  /** Tries the friend has left at `c`: none under other rules (it would be another board). */
  private triesLeft(c: SavedChallenge) {
    return c.rules === this.rules ? CHALLENGE_TRIES - c.tries : 0;
  }

  /** Drops challenges past their week (call now and then). */
  sweep() {
    const old = this.now() - CHALLENGE_KEEP_MS;
    for (const [id, c] of this.list) if (c.made < old) this.list.delete(id);
    for (const [id, t] of this.recent) if (!t.some((x) => x > this.now() - 60_000)) this.recent.delete(id);
  }

  save(): SavedChallenge[] {
    return [...this.list.values()];
  }

  /**
   * Brings back saved challenges: an answered one always (nothing left to replay), one still to play
   * only under these rules (the board would differ under others). One answered before there were
   * tries counts as one.
   */
  restore(saved: SavedChallenge[]) {
    for (const c of saved) {
      if (!c || typeof c.id !== 'string' || (!c.reply && c.rules !== this.rules)) continue;
      c.tries ??= c.reply ? 1 : 0;
      this.list.set(c.id, c);
    }
  }

  /** Both players' open apps get their lists again. */
  private changed(c: SavedChallenge) {
    for (const id of [c.from.id, c.to.id]) this.toId(id, this.listFor(id));
  }
}
