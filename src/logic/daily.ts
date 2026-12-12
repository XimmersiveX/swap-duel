import { fnv1a } from './fingerprint';
import { WORLDS } from './levels';

/** Daily boards come from the first two worlds' levels: nobody meets a thing they haven't been shown. */
export const DAILY_FIRST = WORLDS[0].first;
export const DAILY_LAST = WORLDS[1].last;

/** Tries a player gets at the day's board; their best counts. */
export const DAILY_TRIES = 3;

/**
 * The day's board, the same for everyone: a level of the first two worlds and a seed, both from the
 * day ('2026-12-10'). Pure, so the server and a test agree; the phone is told it by the server.
 */
export function dailyBoard(day: string): { level: number; seed: number } {
  // FNV-1a over the day, then a mix, for a seed that changes wholly from one day to the next.
  let h = fnv1a(day);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  const seed = (h ^ (h >>> 16)) >>> 0;
  return { level: DAILY_FIRST + (seed % (DAILY_LAST - DAILY_FIRST + 1)), seed };
}

/** The day turns at midnight in this zone, for everyone. */
export const DAILY_ZONE = 'America/Chicago';
/** A try begun before midnight still counts for its own day if it arrives this soon after. */
export const DAILY_GRACE_MS = 30 * 60 * 1000;

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: DAILY_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
/** The day at `ms` where the day turns ('2026-12-10'). Not a rule: the server says which day it is. */
export const dayAt = (ms: number) => dayFormat.format(ms);
