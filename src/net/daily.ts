import { beats, byBest, replay, type RunStep } from '../logic/challenge';
import { DAILY_GRACE_MS, DAILY_TRIES, dailyBoard, dayAt } from '../logic/daily';
import type { DailyRow, DailyView } from './protocol';
import { ReplayGate } from './challenges';

/** A player's day as the server keeps it: their name then, their best try, and how many they played. */
export interface DailyEntry {
  name: string;
  score: number;
  won: boolean;
  tries: number;
}

/** A day as saved: who played it and how they did. */
export interface SavedDay {
  day: string;
  players: Record<string, DailyEntry>;
}

/**
 * The daily board (src/logic/daily.ts): one board a day for everyone, DAILY_TRIES tries, the best
 * counting. Runs are replayed from the day's seed like challenges, so a score is what the moves made.
 * Each player sees themselves and the friends they watch who played. Today and yesterday are kept.
 */
export class Daily {
  private days = new Map<string, Map<string, DailyEntry>>();
  log?: (e: Record<string, string | number | boolean>) => void;

  constructor(
    private gate: ReplayGate,
    private now: () => number = () => Date.now(),
  ) {}

  get today(): string {
    return dayAt(this.now());
  }

  /** `me` played a try at `day`'s board: an error, or whether their best changed (friends see only that). */
  play(me: { id: string; name: string }, day: string, steps: RunStep[]): { error: string } | { better: boolean } {
    const today = this.today;
    if (day !== today && day !== dayAt(this.now() - DAILY_GRACE_MS)) return { error: `That day's board is over.` };
    let players = this.days.get(day);
    const was = players?.get(me.id);
    if (was && was.tries >= DAILY_TRIES) return { error: `You already had your ${DAILY_TRIES} tries today.` };
    if (!this.gate.take()) return { error: 'The server is busy. Try again in a minute.' };
    const result = replay({ ...dailyBoard(day), steps });
    if (!result) {
      this.log?.({ ev: 'daily-bad', day });
      return { error: 'That game could not be checked. Update the app and try again.' };
    }
    if (!players) this.days.set(day, (players = new Map()));
    const better = !was || beats(result, was);
    const best = better ? result : was;
    players.set(me.id, { name: me.name || was?.name || '', score: best.score, won: best.won, tries: (was?.tries ?? 0) + 1 });
    this.log?.({ ev: 'daily', day, try: (was?.tries ?? 0) + 1, score: result.score, won: result.won });
    this.sweep();
    return { better };
  }

  /** What `id` sees: today's board, their tries left, and them and their friends who played, best first; yesterday's too. */
  viewFor(id: string, friends: Iterable<string>): DailyView {
    const today = this.today;
    const rows = (day: string): DailyRow[] => {
      const players = this.days.get(day);
      if (!players) return [];
      const list: DailyRow[] = [];
      const add = (who: string) => {
        const e = players.get(who);
        if (e) list.push({ id: who, name: e.name, score: e.score, won: e.won });
      };
      add(id);
      for (const who of friends) if (who !== id) add(who);
      return list.sort(byBest);
    };
    const yesterday = this.dayBefore(today);
    const past = yesterday ? rows(yesterday) : [];
    return {
      day: today,
      ...dailyBoard(today),
      left: DAILY_TRIES - (this.days.get(today)?.get(id)?.tries ?? 0),
      rows: rows(today),
      ...(yesterday && past.length ? { yesterday: { day: yesterday, level: dailyBoard(yesterday).level, rows: past } } : {}),
    };
  }

  /** Keeps only today and the day before it that was played. */
  sweep() {
    const today = this.today;
    const keep = new Set([today, this.dayBefore(today)]);
    for (const d of this.days.keys()) if (!keep.has(d)) this.days.delete(d);
  }

  /** The last day before `today` that anyone played. */
  private dayBefore(today: string): string | undefined {
    return [...this.days.keys()].filter((d) => d < today).sort().pop();
  }

  save(): SavedDay[] {
    return [...this.days].map(([day, players]) => ({ day, players: Object.fromEntries(players) }));
  }

  restore(saved: SavedDay[]) {
    for (const s of saved) {
      if (!s || typeof s.day !== 'string' || !s.players || typeof s.players !== 'object') continue;
      this.days.set(s.day, new Map(Object.entries(s.players)));
    }
    this.sweep();
  }
}
