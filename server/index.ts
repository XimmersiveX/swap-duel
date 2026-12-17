import { createReadStream, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { WebSocketServer, type WebSocket } from 'ws';
import { parseClientMsg, type ServerMsg } from '../src/net/protocol';
import { rulesFingerprint } from '../src/logic/fingerprint';
import { Lobby, type Conn, type SavedRoom } from '../src/net/lobby';
import type { SavedChallenge } from '../src/net/challenges';
import type { SavedDay } from '../src/net/daily';
import type { EndlessEntry } from '../src/net/endless';
import { Presence, type SavedId } from '../src/net/presence';
import { originAllowed, parseOrigins } from './origin';

/**
 * The game server: serves the built game from dist/ and runs matches over a WebSocket at /ws.
 * `npm start` builds and runs it; in development `npm run server` runs it next to Vite, which
 * forwards /ws here. PORT (default 8787) and HOST (default all interfaces) can be set.
 * METRICS_PORT, if set, serves counts in Prometheus's format at /metrics on a port of its own, so the
 * game's public port never shows them (src/net/stats.ts says what is counted).
 * ROOMS_FILE, if set, is where rooms (and phones' ids, for friends) are saved (every minute and when
 * the server stops) and brought back from on start, so an update doesn't end them; matches in play
 * are still lost.
 * ALLOWED_ORIGINS: web pages from other addresses that may use the server (see server/origin.ts); pages
 * it served itself always may.
 * Each can also be set in a `.env` file beside package.json (`.env.example` lists them); a variable
 * already set in the environment wins over the file.
 */
const ENV_FILE = resolve(import.meta.dirname, '..', '.env');
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '0.0.0.0';
const METRICS_PORT = process.env.METRICS_PORT ? Number(process.env.METRICS_PORT) : null;
const DIST = resolve(import.meta.dirname, '..', 'dist');
const ROOMS_FILE = process.env.ROOMS_FILE || null;
const ALLOWED_ORIGINS = parseOrigins(process.env.ALLOWED_ORIGINS);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
};

/** Text files are sent gzipped (the game is ~3x smaller over mobile data); compressed once, then kept. */
const COMPRESS = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest']);
const gzipped = new Map<string, { mtimeMs: number; body: Buffer }>();

async function gzipOf(path: string, mtimeMs: number): Promise<Buffer> {
  const hit = gzipped.get(path);
  if (hit && hit.mtimeMs === mtimeMs) return hit.body;
  const body = gzipSync(await readFile(path));
  gzipped.set(path, { mtimeMs, body });
  return body;
}

const http = createServer((req, res) => {
  serve(req.url ?? '/', req.headers['accept-encoding'] ?? '', res).catch(() => {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  });
});

async function serve(rawUrl: string, acceptEncoding: string | string[], res: import('node:http').ServerResponse) {
  const url = new URL(rawUrl, 'http://x');
  let path = normalize(join(DIST, decodeURIComponent(url.pathname))); // a bad %-escape throws: 400
  // Never serve anything outside dist/ (and not a sibling such as dist-old/).
  if (path !== DIST && !path.startsWith(DIST + sep)) {
    res.writeHead(403).end();
    return;
  }
  let info = await stat(path).catch(() => null);
  if (info?.isDirectory()) {
    path = join(path, 'index.html');
    info = await stat(path).catch(() => null);
  }
  if (!info) {
    // A missing file is a 404: a page from before a ship asking for its old bundle must not get the game
    // page instead (kept a year as that bundle, it would leave the phone blank).
    if (extname(url.pathname)) {
      res.writeHead(404, { 'cache-control': 'no-cache' }).end();
      return;
    }
    // Other unknown paths get the game (room links are ?room=, but be forgiving).
    path = join(DIST, 'index.html');
    info = await stat(path);
  }
  const ext = extname(path);
  const headers: Record<string, string> = {
    'content-type': TYPES[ext] ?? 'application/octet-stream',
    // Hashed bundles never change; everything else is checked each time.
    'cache-control': url.pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'last-modified': info.mtime.toUTCString(),
    vary: 'accept-encoding',
  };
  if (COMPRESS.has(ext) && String(acceptEncoding).includes('gzip')) {
    const body = await gzipOf(path, info.mtimeMs);
    res.writeHead(200, { ...headers, 'content-encoding': 'gzip', 'content-length': String(body.length) });
    res.end(body);
    return;
  }
  res.writeHead(200, headers);
  createReadStream(path).on('error', () => res.end()).pipe(res);
}

const lobby = new Lobby();
lobby.rules = rulesFingerprint();
// One JSON line per event (refused moves, drops, each match's summary): the server's log shows them.
lobby.log = (e) => console.log(JSON.stringify({ at: new Date().toISOString(), ...e }));

// Friends: who each open app is, who is online or busy, and play requests (src/net/presence.ts).
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const presence = new Presence(lobby, sha256, undefined, lobby.rules);
presence.log = lobby.log;
lobby.identify = (me) => presence.check(me.id, me.secret);
lobby.roomChanged = (room) => presence.roomChanged(room);

/** The saved file: rooms, ids, challenges, daily boards and endless bests (a file from before friends is just the rooms). */
type Saved = { rooms: SavedRoom[]; ids: SavedId[]; challenges?: SavedChallenge[]; daily?: SavedDay[]; endless?: Record<string, EndlessEntry> };

/** How often a phone's round trip is timed (an app message, so it crosses any proxy like a move). */
const PING_MS = 5000;

/** Rooms from the last run, if any were saved (a missing or broken file just starts empty). */
if (ROOMS_FILE) {
  try {
    const saved = JSON.parse(readFileSync(ROOMS_FILE, 'utf8')) as Saved | SavedRoom[];
    lobby.restore(Array.isArray(saved) ? saved : saved.rooms);
    if (!Array.isArray(saved)) {
      presence.restore(saved.ids ?? []);
      presence.challenges.restore(saved.challenges ?? []);
      presence.daily.restore(saved.daily ?? []);
      presence.endless.restore(saved.endless);
    }
    lobby.sweep();
    console.log(`brought back ${lobby.rooms.size} room(s) from ${ROOMS_FILE}`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('rooms file', err);
  }
}

/** What was last written, so a quiet minute writes nothing. */
let savedJson = '';

/** Writes the rooms out if they changed (to a temporary file first, so a crash mid-write never leaves half a file). */
function saveRooms() {
  if (!ROOMS_FILE) return;
  try {
    const json = JSON.stringify({ rooms: lobby.save(), ids: presence.save(), challenges: presence.challenges.save(), daily: presence.daily.save(), endless: presence.endless.save() } satisfies Saved);
    if (json === savedJson) return;
    writeFileSync(`${ROOMS_FILE}.tmp`, json);
    renameSync(`${ROOMS_FILE}.tmp`, ROOMS_FILE);
    savedJson = json;
  } catch (err) {
    console.error('saving rooms', err);
  }
}
// 64 KB: an endless run comes as one message (up to ENDLESS_STEPS_MAX steps).
const wss = new WebSocketServer({
  server: http,
  path: '/ws',
  maxPayload: 64 * 1024,
  verifyClient: ({ origin, req }: { origin?: string; req: IncomingMessage }) => originAllowed(origin, req.headers.host, ALLOWED_ORIGINS),
});

wss.on('connection', (ws: WebSocket) => {
  // Round trips to this phone: the server's own ping message (not the socket's ping frame, which a
  // proxy may answer itself) and the phone's pong, timed here.
  let pending: { n: number; at: number } | null = null;
  const trips = { sum: 0, max: 0, n: 0 };
  const conn: Conn = {
    send: (msg: ServerMsg) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg)),
    rtt: () => (trips.n ? { avg: Math.round(trips.sum / trips.n), max: Math.round(trips.max), n: trips.n } : null),
  };
  let pings = 0;
  const timer = setInterval(() => {
    pending = { n: ++pings, at: performance.now() };
    conn.send({ t: 'ping', n: pending.n });
  }, PING_MS);
  let alive = true;
  ws.on('pong', () => (alive = true));
  const ping = setInterval(() => {
    // Phones that vanish without closing (signal lost) are dropped after a missed ping.
    if (!alive) return ws.terminate();
    alive = false;
    ws.ping();
  }, 20000);
  ws.on('message', (data) => {
    const msg = parseClientMsg(String(data));
    if (!msg) return;
    if (msg.t === 'pong') {
      // Only the answer to the ping still out counts (an old or made-up one is ignored).
      if (pending?.n === msg.n) {
        const ms = performance.now() - pending.at;
        trips.sum += ms;
        trips.max = Math.max(trips.max, ms);
        trips.n++;
        pending = null;
      }
      return;
    }
    try {
      if (!presence.handle(conn, msg)) lobby.handle(conn, msg);
    } catch (err) {
      // One bad message must never take every other match down with it.
      console.error('error handling', msg.t, err);
      conn.send({ t: 'error', message: 'Something went wrong on the server.' });
    }
  });
  ws.on('close', () => {
    clearInterval(ping);
    clearInterval(timer);
    lobby.disconnect(conn);
    presence.disconnect(conn);
  });
});

setInterval(() => {
  lobby.sweep();
  presence.sweep();
  saveRooms();
}, 60000).unref();

// An update stops the server with SIGTERM: save the rooms on the way out.
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sig, () => {
    saveRooms();
    process.exit(0);
  });
}

if (METRICS_PORT) {
  createServer((req, res) => {
    if (req.url !== '/metrics') return void res.writeHead(404).end();
    const rooms = [...lobby.rooms.values()];
    const body = lobby.stats.prometheus([
      { name: 'swap_duel_players_connected', help: 'Phones connected to the game server now.', value: wss.clients.size },
      { name: 'swap_duel_apps_open', help: 'Apps open with their presence line (friends can see them online).', value: presence.open },
      { name: 'swap_duel_rooms_open', help: 'Rooms the server is keeping (dropped after 30 idle minutes, or 24 hours with both players).', value: rooms.length },
      {
        name: 'swap_duel_rooms_playing',
        help: 'Rooms with both players connected now.',
        value: rooms.filter((r) => r.players.every((p) => p?.conn)).length,
      },
    ]);
    res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' }).end(body);
  })
    // A port that can't be had costs the counts, never the game.
    .on('error', (err) => console.error('metrics port', err))
    .listen(METRICS_PORT, HOST, () => console.log(`metrics on http://${HOST}:${METRICS_PORT}/metrics`));
}

http.listen(PORT, HOST, () => {
  console.log(`Swap Duel server on http://${HOST}:${PORT} (game from ${DIST}, matches at /ws)`);
});
