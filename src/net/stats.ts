/**
 * Counts of what happens in a lobby, for whoever runs the server: rooms made, players joining (from a
 * shared link or a typed code), games started and finished. Counts only: no room codes, names or
 * addresses. Plain logic like the lobby itself (it runs in the page too, where nothing reads it).
 * `prometheus()` writes them in Prometheus's text format, for the server's metrics port.
 */
import { MODE_NAMES, type Mode } from '../logic/modes';

export type Via = 'link' | 'code';
const VIAS: Via[] = ['link', 'code'];

type Labels = Record<string, string>;

interface Counter {
  help: string;
  values: Map<string, { labels: Labels; value: number }>;
}

export class Stats {
  private counters = new Map<string, Counter>();

  constructor() {
    this.declare('swap_duel_rooms_created_total', 'Rooms made by a player, by mode.');
    this.declare('swap_duel_joins_total', 'Second players taking their seat, by mode and how they came: a shared link or a typed code.');
    this.declare('swap_duel_join_failures_total', 'Joins refused, by how they came and why: the room had ended (or the code was wrong), or it was full.');
    this.declare('swap_duel_rejoins_total', 'Players taking their own seat back (a reconnect or a reopened link).');
    this.declare('swap_duel_matches_started_total', 'Games started with both players in, rematches included, by mode and how the second player came.');
    this.declare('swap_duel_matches_finished_total', 'Games played to the end, by mode and how the second player came.');
    // Every count is there from the start at 0, so a graph shows 0 rather than nothing, and
    // Prometheus sees the first one happen.
    // 'open': a room made with no game yet (made, and joined; its matches count under their own mode).
    for (const mode of ['open', ...Object.keys(MODE_NAMES)]) {
      this.add('swap_duel_rooms_created_total', { mode }, 0);
      for (const via of VIAS) this.add('swap_duel_joins_total', { mode, via }, 0);
    }
    for (const mode of Object.keys(MODE_NAMES)) {
      for (const via of VIAS) {
        this.add('swap_duel_matches_started_total', { mode, via }, 0);
        this.add('swap_duel_matches_finished_total', { mode, via }, 0);
      }
    }
    for (const via of VIAS) for (const reason of ['ended', 'full']) this.add('swap_duel_join_failures_total', { via, reason }, 0);
    this.add('swap_duel_rejoins_total', {}, 0);
  }

  /** mode 'open': a room made with no game yet (both pick once in). */
  roomCreated(mode: Mode | 'open') {
    this.add('swap_duel_rooms_created_total', { mode });
  }
  joined(mode: Mode | 'open', via: Via) {
    this.add('swap_duel_joins_total', { mode, via });
  }
  joinFailed(via: Via, reason: 'ended' | 'full') {
    this.add('swap_duel_join_failures_total', { via, reason });
  }
  rejoined() {
    this.add('swap_duel_rejoins_total', {});
  }
  matchStarted(mode: Mode, via: Via) {
    this.add('swap_duel_matches_started_total', { mode, via });
  }
  matchFinished(mode: Mode, via: Via) {
    this.add('swap_duel_matches_finished_total', { mode, via });
  }

  /** The counters, plus gauges measured at the moment of asking (players connected, rooms open). */
  prometheus(gauges: { name: string; help: string; value: number }[] = []): string {
    const out: string[] = [];
    for (const g of gauges) out.push(`# HELP ${g.name} ${g.help}`, `# TYPE ${g.name} gauge`, `${g.name} ${g.value}`);
    for (const [name, f] of this.counters) {
      out.push(`# HELP ${name} ${f.help}`, `# TYPE ${name} counter`);
      for (const { labels, value } of f.values.values()) out.push(`${name}${labelText(labels)} ${value}`);
    }
    return out.join('\n') + '\n';
  }

  /** One counter's value (for tests). */
  get(name: string, labels: Labels = {}): number {
    return this.counters.get(name)?.values.get(labelText(labels))?.value ?? 0;
  }

  private declare(name: string, help: string) {
    this.counters.set(name, { help, values: new Map() });
  }

  private add(name: string, labels: Labels, by = 1) {
    const f = this.counters.get(name)!;
    const key = labelText(labels);
    const v = f.values.get(key);
    if (v) v.value += by;
    else f.values.set(key, { labels, value: by });
  }
}

/** Label values here are always our own words (modes, via, reasons), so they need no escaping. */
function labelText(labels: Labels): string {
  const parts = Object.keys(labels).sort().map((k) => `${k}="${labels[k]}"`);
  return parts.length ? `{${parts.join(',')}}` : '';
}
