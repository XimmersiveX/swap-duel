// Load test: how many players the game server can hold. Adds pairs of scripted phones in stages; each
// pair shares a room and plays Take Turns, Race and Scramble in turn at about a person's pace (the
// real client's MatchCopy, so the server does the same work as for real phones), and each phone also
// keeps a second socket open, like the app's friends line. Every own move is timed from sending it
// to the server's answer (its echo, or a refusal). Each stage prints its moves per second and those
// times; the server's CPU and memory are read beside it (`docker stats`, or top).
//
//   npx tsx scripts/load.ts [ws-url] [--stages 10,50,100] [--hold 60] [--pace 1]
//
// --stages: total pairs at each stage; --hold: seconds each stage runs; --pace: scales the gap
// between one phone's moves, which is the computer opponent's per-mode PACE (a person's, from playtests). Pairs close their rooms when the run ends. The phones say no `me`, so
// they claim no friend ids. `gen lag` is this script's own event loop delay: when it climbs past a
// few tens of ms the load script, not the server, is the limit (run a second copy beside it).
import { monitorEventLoopDelay } from 'node:perf_hooks';
import WebSocket from 'ws';
import { PACE } from '../src/client/computer-level';
import { MatchCopy } from '../src/logic/copy';
import { rulesFingerprint } from '../src/logic/fingerprint';
import type { Mode } from '../src/logic/modes';
import type { ServerMsg } from '../src/net/protocol';

const args = process.argv.slice(2);
const opt = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args.splice(i, 2)[1] : dflt;
};
const STAGES = opt('stages', '10,50,100').split(',').map(Number);
const HOLD_MS = Number(opt('hold', '60')) * 1000;
const PACE_SCALE = Number(opt('pace', '1'));
const URL = args[0] ?? 'ws://127.0.0.1:8787/ws';
const MODES: Mode[] = ['turns', 'race', 'scramble'];
const RULES = rulesFingerprint();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A person's gap between moves in this mode, give or take half. */
const humanGap = (mode: Mode) => PACE[mode] * PACE_SCALE * (0.5 + Math.random());

/** What the current stage has seen. */
const freshStats = () => ({ moves: 0, times: [] as number[], refused: {} as Record<string, number>, errors: 0, drops: 0, matches: 0 });
let stats = freshStats();

/** Every phone made, so a stopped run can still close its rooms. */
const phones: Phone[] = [];

class Phone {
  ws: WebSocket;
  extra: WebSocket;
  copy: MatchCopy | null = null;
  you: 0 | 1 = 0;
  room = '';
  /** When each own move still unanswered was sent, oldest first (the server answers in order). */
  sent: number[] = [];
  open: Promise<unknown>;
  closing = false;
  private onJoin: { ok: () => void; fail: (e: Error) => void } | null = null;

  constructor() {
    phones.push(this);
    this.ws = new WebSocket(URL);
    // The app's friends line: a second socket, idle here (a hello would claim an id).
    this.extra = new WebSocket(URL);
    this.extra.on('error', () => {});
    this.extra.on('close', () => !this.closing && stats.drops++);
    this.open = Promise.all([this.ws, this.extra].map((w) => new Promise((r, j) => w.once('open', r).once('error', j))));
    this.ws.on('message', (d) => this.onMessage(JSON.parse(String(d)) as ServerMsg));
    this.ws.on('close', () => !this.closing && stats.drops++);
    this.ws.on('error', () => stats.errors++);
  }

  send(m: object) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ ...m, rules: RULES }));
  }

  joined() {
    return new Promise<void>((ok, fail) => (this.copy ? ok() : (this.onJoin = { ok, fail })));
  }

  /** Ends a wait for `joined()`: the match came, or the create or join failed. */
  private settle(err?: Error) {
    if (err) this.onJoin?.fail(err);
    else this.onJoin?.ok();
    this.onJoin = null;
  }

  private answered() {
    const at = this.sent.shift();
    if (at !== undefined) stats.times.push(performance.now() - at);
  }

  private onMessage(m: ServerMsg) {
    if (m.t === 'ping') this.send({ t: 'pong', n: m.n });
    else if (m.t === 'joined' || m.t === 'state') {
      if (m.t === 'joined') Object.assign(this, { you: m.you, room: m.room });
      if (!m.state) return;
      this.copy = new MatchCopy(m.state, m.elapsed);
      this.sent = [];
      this.settle();
    } else if (m.t === 'step') {
      if ((m.step.t === 'move' || m.step.t === 'rest') && m.step.p === this.you) this.answered();
      const r = this.copy?.receive(this.you, m.seq, m.step, m.hash);
      if (r?.resync) {
        stats.errors++;
        this.send({ t: 'sync' });
      }
    } else if (m.t === 'refused') {
      this.answered();
      stats.refused[m.reason] = (stats.refused[m.reason] ?? 0) + 1;
      if (this.copy?.refused()) this.send({ t: 'sync' });
    } else if (m.t === 'error' || m.t === 'outdated') {
      stats.errors++;
      // A create or join that failed: this pair gives up rather than waiting for ever.
      this.settle(new Error(m.t === 'error' ? m.message : 'outdated'));
    }
  }

  /** One move the way a phone makes it: here first, then to the server. */
  move() {
    const copy = this.copy;
    if (!copy || copy.match.over || !copy.canMove(this.you)) return;
    const moves = copy.match.board(this.you).validMoves();
    if (!moves.length) return;
    // Race: a chain of one move, closed at once (the server answers the rest too).
    const r = copy.play(this.you, moves[Math.floor(Math.random() * moves.length)], { close: true });
    for (const msg of r.msgs) {
      this.sent.push(performance.now());
      this.send(msg);
    }
    if (r.ok) stats.moves++;
  }

  close() {
    this.closing = true;
    this.send({ t: 'leave' });
    setTimeout(() => {
      this.ws.close();
      this.extra.close();
    }, 200);
  }
}

let stopping = false;

// Ctrl-C: leave every room first, so none linger on the server (or in its saved rooms file).
process.once('SIGINT', () => {
  stopping = true;
  phones.forEach((p) => p.closing || p.close());
  setTimeout(() => process.exit(130), 500);
});

/** One pair: a room, then match after match until the run stops. */
async function pair(n: number) {
  const a = new Phone();
  await a.open;
  a.send({ t: 'create', name: `Load${n}a`, mode: MODES[n % MODES.length] });
  await a.joined();
  const b = new Phone();
  await b.open;
  b.send({ t: 'join', room: a.room, name: `Load${n}b` });
  await b.joined();
  let round = n;
  while (!stopping) {
    // Both phones move on their own clocks; Take Turns' copy says whose turn it is.
    const players = [a, b].map(async (p) => {
      // Until it's over: a resync swaps the copy mid-match, and the next match only comes after the picks.
      while (!stopping && !p.copy?.match.over) {
        await sleep(humanGap(p.copy!.match.mode));
        p.move();
      }
    });
    await Promise.all(players);
    if (stopping) break;
    stats.matches++;
    // The result screen, then both pick the next game, which starts it.
    await sleep(3000 + Math.random() * 2000);
    const next = MODES[++round % MODES.length];
    const was = a.copy;
    a.send({ t: 'pick', mode: next });
    b.send({ t: 'pick', mode: next });
    for (let i = 0; i < 50 && a.copy === was; i++) await sleep(100);
    if (a.copy === was) break; // the room is gone; this pair stops
  }
  a.close();
  b.close();
}

const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] : NaN);
const ms = (x: number) => (Number.isNaN(x) ? '-' : `${Math.round(x)}`);

const lag = monitorEventLoopDelay({ resolution: 10 });
lag.enable();
console.log(`load: ${URL}, stages ${STAGES.join(',')} pairs, ${HOLD_MS / 1000}s each, pace x${PACE_SCALE}`);
console.log('pairs  phones  sockets  moves/s  answer ms p50/p95/p99/max   refused         matches  errors drops  gen lag p99');
const pairs: Promise<void>[] = [];
for (const target of STAGES) {
  // Rooms open a few at a time, as people arriving would.
  while (pairs.length < target) {
    pairs.push(pair(pairs.length).catch(() => void stats.errors++));
    if (pairs.length % 10 === 0) await sleep(200);
  }
  await sleep(5000); // let the new pairs settle into play
  stats = freshStats();
  lag.reset();
  const t0 = performance.now();
  await sleep(HOLD_MS);
  const secs = (performance.now() - t0) / 1000;
  const times = stats.times.sort((x, y) => x - y);
  const refused = Object.entries(stats.refused).map(([k, v]) => `${k} ${v}`).join(', ') || '0';
  console.log(
    [
      String(target).padEnd(6),
      String(target * 2).padEnd(7),
      String(target * 4).padEnd(8),
      (stats.moves / secs).toFixed(1).padEnd(8),
      [50, 95, 99, 100].map((p) => ms(pct(times, p))).join('/').padEnd(27),
      refused.padEnd(15),
      String(stats.matches).padEnd(8),
      String(stats.errors).padEnd(6),
      String(stats.drops).padEnd(6),
      `${(lag.percentile(99) / 1e6).toFixed(0)}ms`,
    ].join(' '),
  );
}
stopping = true;
await Promise.race([Promise.all(pairs), sleep(Math.max(...Object.values(PACE)) * PACE_SCALE * 1.5 + 10000)]);
await sleep(500);
process.exit(0);
