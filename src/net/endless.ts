import { replayEndless, type RunStep } from '../logic/challenge';
import type { EndlessRow, EndlessView } from './protocol';
import type { ReplayGate } from './challenges';

/** A player's best endless run as the server keeps it: their name then, and its score. */
export interface EndlessEntry {
  name: string;
  score: number;
}

/** Steps of an endless run that cost one replay of the limit (a daily try is up to RUN_STEPS_MAX). */
export const ENDLESS_STEPS_PER_REPLAY = 50;

/** Players kept, at most (the lowest bests go first past it). */
export const ENDLESS_PLAYERS_MAX = 5000;

/**
 * Endless standings (src/logic/endless.ts): each player's best run ever. A run is replayed from its
 * seed like a challenge, so a score is what the moves made; a long run costs the replay limit more
 * (one replay per ENDLESS_STEPS_PER_REPLAY steps). Each player sees themselves and the friends they
 * watch who played.
 */
export class Endless {
  private best = new Map<string, EndlessEntry>();
  log?: (e: Record<string, string | number | boolean>) => void;

  constructor(private gate: ReplayGate) {}

  /** `me` ended a run: an error, or whether their best changed (friends see only that). */
  play(me: { id: string; name: string }, seed: number, steps: RunStep[]): { error: string } | { better: boolean } {
    if (!this.gate.take(Math.ceil(steps.length / ENDLESS_STEPS_PER_REPLAY))) return { error: 'The server is busy. Your run could not be counted.' };
    const t0 = performance.now();
    const score = replayEndless(seed, steps);
    const ms = Math.round(performance.now() - t0);
    if (score === null) {
      this.log?.({ ev: 'endless-bad', steps: steps.length, ms });
      return { error: 'That run could not be checked. Update the app and try again.' };
    }
    const was = this.best.get(me.id);
    const better = !was || score > was.score;
    this.best.set(me.id, { name: me.name || was?.name || '', score: better ? score : was.score });
    this.log?.({ ev: 'endless', score, steps: steps.length, ms, best: better });
    this.trim();
    return { better };
  }

  /** What `id` sees: them and their friends who played, best first. */
  viewFor(id: string, friends: Iterable<string>): EndlessView {
    const rows: EndlessRow[] = [];
    for (const who of new Set([id, ...friends])) {
      const e = this.best.get(who);
      if (e) rows.push({ id: who, name: e.name, score: e.score });
    }
    return { rows: rows.sort((a, b) => b.score - a.score) };
  }

  private trim() {
    if (this.best.size <= ENDLESS_PLAYERS_MAX) return;
    const low = [...this.best].sort((a, b) => a[1].score - b[1].score);
    for (const [id] of low.slice(0, this.best.size - ENDLESS_PLAYERS_MAX)) this.best.delete(id);
  }

  save(): Record<string, EndlessEntry> {
    return Object.fromEntries(this.best);
  }

  restore(saved: Record<string, EndlessEntry> | undefined) {
    if (!saved || typeof saved !== 'object') return;
    for (const [id, e] of Object.entries(saved)) if (e && typeof e.score === 'number') this.best.set(id, { name: String(e.name ?? ''), score: e.score });
  }
}
