import { MODES } from '../logic/matches';
import { clockLive, snapshot, type Match, type Mode, type Move, type Step, type Submitted } from '../logic/modes';
import { AT_AHEAD_MS, AT_BEHIND_MS, ROOM_LENGTH, ROOM_LETTERS, isMode, checkProfile, randomKey as token, type ClientMsg, type Me, type Picks, type Profile, type Seat, type ServerMsg, type StateMsg } from './protocol';
import type { RoomsView } from './presence';
import { Stats, type Via } from './stats';

/** Anything that can receive messages: a WebSocket in the server, the page's own player in a game
 * against the computer (src/client/local.ts), a stub in tests. */
export interface Conn {
  send(msg: ServerMsg): void;
  /** Round trips to this phone so far, in ms (the game server times its pings; nothing in the page). */
  rtt?(): RoundTrips | null;
}

export interface RoundTrips {
  avg: number;
  max: number;
  n: number;
}

/** What each player's moves met during the current match, for the log at its end. */
interface Tally {
  moves: number;
  /** Moves the server turned away, by reason. */
  refused: Record<string, number>;
  /** Scramble: moves made before the phone had seen the other player's last steps (crossing in flight). */
  crossed: number;
  /** Race: moves that joined the player's chain still playing (ADR 0003). */
  joined: number;
}

const tally = (): [Tally, Tally] => [0, 1].map(() => ({ moves: 0, refused: {}, crossed: 0, joined: 0 })) as [Tally, Tally];


/** One line in the game server's log (the page's own lobby has none). */
export type LobbyEvent = Record<string, string | number | boolean | null | object>;

interface Player {
  token: string;
  name: string;
  conn: Conn | null;
  /** The phone's public id, if it sent one that checked out (friends; none against the computer). */
  id?: string;
  /** Their face and stats, as their phone last sent them. */
  profile?: Profile;
}

/**
 * Two players and the matches they play, one after another: the room lasts after a match ends, and
 * between matches each player picks what to play next.
 */
export interface Room {
  code: string;
  /**
   * The current (or last) match: its seed and who went first travel with it. Null before the first
   * one in a room brought back after a restart.
   */
  match: Match | null;
  /**
   * The current or last match's mode (the mode a room was made for, until it has had a match). None:
   * made with no game yet, for both players to pick one.
   */
  mode?: Mode;
  /** What each player wants to play next; cleared when a match starts. */
  picks: Picks;
  players: [Player, Player | null];
  lastActive: number;
  /** Race: when the countdown started (ms), and the timer that ends the match. */
  goAt?: number;
  endTimer?: { cancel(): void };
  /** How the second player came: a shared link or a typed code ('code' until they come). */
  via: Via;
  /** Whether the current match's end has been counted. */
  counted?: boolean;
  /** What each player's moves met in the current match. */
  tally?: [Tally, Tally];
  /**
   * Race: when each player's latest chain's first move arrived (ms), for the bound on its later moves'
   * times (a move joining a chain closed since is the rules' refusal).
   */
  chainAt?: [number | null, number | null];
}

/** Rooms nobody joined are dropped after this long with nothing happening. */
export const ROOM_IDLE_MS = 30 * 60 * 1000;
/** Rooms with both players last this long with nothing happening. */
export const ROOM_KEEP_MS = 24 * 60 * 60 * 1000;

const saved = (p: Player): SavedPlayer => ({ token: p.token, name: p.name, id: p.id, profile: p.profile });

/** A room as saved when the server stops, to bring back when it starts (matches in play are lost). */
export interface SavedRoom {
  code: string;
  mode?: Mode;
  players: [SavedPlayer, SavedPlayer | null];
  lastActive: number;
  via: Via;
}

type SavedPlayer = { token: string; name: string; id?: string; profile?: Profile };

export interface LobbyClock {
  now(): number;
  /** Runs fn after ms; returns a way to cancel it. */
  after(ms: number, fn: () => void): { cancel(): void };
}

const realClock: LobbyClock = {
  // Looked up on each call, so whatever Date is in effect is used.
  now: () => Date.now(),
  after: (ms, fn) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return { cancel: () => clearTimeout(t) };
  },
};

/**
 * The matches in play, for every mode. Pure logic with no sockets, so tests can drive it directly:
 * every message from a phone goes through `handle`, and replies go out through each player's Conn.
 */
export class Lobby implements RoomsView {
  rooms = new Map<string, Room>();
  /** Which room and seat each connection is in. */
  private seats = new Map<Conn, { room: Room; seat: 0 | 1 }>();
  /** What has happened here, as counts (the server publishes them on its metrics port). */
  readonly stats = new Stats();
  /**
   * The game server's `rulesFingerprint()`: a phone that creates or joins with other rules (an old copy
   * of the page) is turned away, since it would disagree on every board. Unset in the page's own lobby.
   */
  rules?: string;
  /**
   * Where the game server writes what happened to moves and connections (refused moves, drops, each
   * match's summary with round trips), to see why a match felt unfair. Unset in the page's own lobby.
   */
  log?: (e: LobbyEvent) => void;
  /**
   * Whether a phone's id is its own (the game server's friends check, `Presence.check`): an id that
   * fails is ignored. Unset in the page's own lobby, which keeps no ids.
   */
  identify?: (me: Me) => boolean;
  /**
   * A room changed in a way friends may see: someone came or went, a match started or ended, or the
   * room is gone (no longer in `rooms`).
   */
  roomChanged?: (room: Room) => void;

  constructor(private clock: LobbyClock = realClock) {}

  handle(conn: Conn, msg: ClientMsg) {
    if ((msg.t === 'create' || msg.t === 'join') && this.rules && msg.rules !== this.rules) {
      // A page from before the check doesn't know `outdated`, but shows an error.
      return conn.send(msg.rules ? { t: 'outdated' } : { t: 'error', message: 'There is a new version of the game: reload the page.' });
    }
    switch (msg.t) {
      case 'create':
        return this.create(conn, msg.name, msg.mode, this.idOf(msg.me), msg.profile);
      case 'join':
        return this.join(conn, msg.room, msg.name, msg.token, msg.via ?? 'code', this.idOf(msg.me), msg.profile);
      case 'move':
        return this.move(conn, msg.seen, msg.move);
      case 'rest':
        return this.rest(conn, msg.seen);
      case 'sync': {
        const at = this.seats.get(conn);
        if (at?.room.match) conn.send({ t: 'state', ...this.stateOf(at.room)! });
        return;
      }
      case 'pick':
        return this.pick(conn, msg.mode);
      case 'forfeit':
        return this.forfeit(conn);
      case 'leave':
        return this.leave(conn);
      case 'pong':
        return; // timed by the server's socket, not the lobby
      case 'report': {
        const at = this.seats.get(conn);
        const { t: _, ...report } = msg;
        if (at) this.log?.({ ev: 'touches', room: at.room.code, mode: at.room.mode ?? 'open', seat: at.seat, ...report });
        return;
      }
    }
  }

  /** A connection closed: the seat stays for a reconnect, and the other player is told. */
  disconnect(conn: Conn) {
    const at = this.seats.get(conn);
    this.seats.delete(conn);
    if (!at) return;
    const p = at.room.players[at.seat];
    if (p && p.conn === conn) {
      this.log?.({ ev: 'dropped', room: at.room.code, seat: at.seat, playing: !!at.room.match && !at.room.match.over });
      p.conn = null;
      // A pick stands only while its player is here: a game must not start with one of them away.
      if (at.room.picks[at.seat]) {
        at.room.picks[at.seat] = null;
        this.broadcast(at.room, { t: 'picks', picks: [...at.room.picks] });
      }
    }
    this.broadcastSeats(at.room);
  }

  /** Ends every room and its timers (a game against the computer that the player left). */
  close() {
    for (const room of this.rooms.values()) room.endTimer?.cancel();
    this.rooms.clear();
    this.seats.clear();
  }

  /** Drops idle rooms; call now and then. */
  sweep() {
    const now = this.clock.now();
    for (const [code, room] of this.rooms) {
      if (room.lastActive < now - (room.players[1] ? ROOM_KEEP_MS : ROOM_IDLE_MS)) {
        room.endTimer?.cancel();
        this.rooms.delete(code);
        this.roomChanged?.(room);
      }
    }
    for (const [conn, at] of this.seats) if (!this.rooms.has(at.room.code)) this.seats.delete(conn);
  }

  /** The rooms worth bringing back after a restart (each with its players' tokens, so they get their seats back). */
  save(): SavedRoom[] {
    return [...this.rooms.values()].map((r) => ({
      code: r.code,
      mode: r.mode,
      players: [saved(r.players[0]), r.players[1] && saved(r.players[1])],
      lastActive: r.lastActive,
      via: r.via,
    }));
  }

  /** Brings back saved rooms, without a match: both players pick one when they come back. */
  restore(saved: SavedRoom[]) {
    for (const r of saved) {
      if (this.rooms.has(r.code) || (r.mode !== undefined && !isMode(r.mode))) continue;
      // The file is trusted no more than a phone: a profile in it is checked again.
      const player = (p: SavedPlayer | null) => p && { ...p, profile: checkProfile(p.profile), conn: null };
      this.rooms.set(r.code, {
        code: r.code,
        match: null,
        mode: r.mode,
        picks: [null, null],
        players: [player(r.players[0])!, player(r.players[1])],
        lastActive: r.lastActive,
        via: r.via,
      });
    }
  }

  // --- what friends (Presence) ask --------------------------------------------------------------

  busy(id: string): boolean {
    for (const room of this.rooms.values()) {
      if (!room.match || room.match.over || !room.players.every((p) => p?.conn)) continue;
      if (room.players.some((p) => p!.id === id)) return true;
    }
    return false;
  }

  inviteMode(code: string, from: string, to: string): { mode?: Mode } | null {
    const room = this.rooms.get(code);
    const seat = room?.players.findIndex((p) => p?.id === from) ?? -1;
    if (!room || seat < 0) return null;
    const other = room.players[1 - seat];
    if (other && other.id !== to) return null;
    return room.match ? { mode: room.match.mode } : {};
  }

  connectedIn(code: string, id: string): boolean | null {
    const room = this.rooms.get(code);
    return room ? room.players.some((p) => p?.id === id && !!p.conn) : null;
  }

  private idOf(me: Me | undefined): string | undefined {
    return me && this.identify?.(me) ? me.id : undefined;
  }

  /** A new room with this phone in seat 0: with a match of `mode` waiting, or empty (no mode) for both to pick. */
  private create(conn: Conn, name: string, mode: Mode | undefined, id?: string, profile?: Profile) {
    this.disconnect(conn);
    const code = this.newCode();
    const room: Room = {
      code,
      match: mode ? MODES[mode](randomBelow(2 ** 31), 0) : null,
      mode,
      picks: [null, null],
      players: [{ token: token(), name: name || 'Player 1', conn, id, profile }, null],
      lastActive: this.clock.now(),
      via: 'code',
    };
    this.rooms.set(code, room);
    this.stats.roomCreated(mode ?? 'open');
    this.seats.set(conn, { room, seat: 0 });
    this.sendJoined(room, 0);
    this.roomChanged?.(room);
  }

  private join(conn: Conn, code: string, name: string, tok: string | undefined, via: Via, id?: string, profile?: Profile) {
    const room = this.rooms.get(code);
    if (!room) {
      this.stats.joinFailed(via, 'ended');
      return conn.send({ t: 'error', message: 'That game has ended or the link is wrong.' });
    }
    // Rejoining your own seat on the same connection isn't leaving: no flicker for the other phone.
    if (this.seats.get(conn)?.room !== room) this.disconnect(conn);
    room.lastActive = this.clock.now();
    // A returning player (same token) gets their seat back.
    const back = room.players.findIndex((p) => p && tok && p.token === tok);
    let seat: 0 | 1;
    if (back >= 0) {
      seat = back as 0 | 1;
      const p = room.players[seat]!;
      p.conn = conn;
      if (name) p.name = name;
      if (id) p.id = id;
      if (profile) p.profile = profile;
      this.stats.rejoined();
      this.log?.({ ev: 'rejoined', room: room.code, seat, playing: !!room.match && !room.match.over });
    } else if (!room.players[1]) {
      seat = 1;
      room.players[1] = { token: token(), name: name || 'Player 2', conn, id, profile };
      room.via = via;
      this.stats.joined(room.mode ?? 'open', via);
      if (room.match) this.stats.matchStarted(room.match.mode, via);
    } else {
      this.stats.joinFailed(via, 'full');
      return conn.send({ t: 'error', message: 'That game already has two players.' });
    }
    this.seats.set(conn, { room, seat });
    this.sendJoined(room, seat);
    this.broadcastSeats(room);
    this.maybeStart(room);
  }

  private move(conn: Conn, seen: number, move: Move) {
    this.take(conn, seen, (room, seat, now) => {
      const match = room.match!;
      // Scramble (ADR 0004) times every move itself, from when it got here (`sinceGo`).
      if (match.serverTime) {
        const r = match.submit(seat, move, seen, now - room.goAt!);
        return { r, move: r.ok && r.step.t === 'move' ? r.step.move : move };
      }
      // A move joining the chain still playing (Race): its time there can't be far from the time since
      // the chain's first move got here (the rules check the rest: in order, not after it went quiet).
      const since = room.chainAt?.[seat] ?? null;
      if (move.at !== undefined) {
        const gap = since === null ? null : move.at - (now - since);
        if (gap === null || gap > AT_AHEAD_MS || gap < -AT_BEHIND_MS) return { r: { ok: false, reason: 'time' }, gap };
      }
      const r = match.submit(seat, move, seen);
      if (r.ok && move.at === undefined) (room.chainAt ??= [null, null])[seat] = now;
      return { r, move };
    });
  }

  /** Race: the player's chain has played out on their phone, and counts now. */
  private rest(conn: Conn, seen: number) {
    this.take(conn, seen, (room, seat) => ({ r: room.match!.rest?.(seat, seen) ?? { ok: false, reason: 'invalid' } }));
  }

  /**
   * A step a phone asks for (a move, a rest): checked for where the phone is, judged by `judge`, then
   * logged and sent to both phones, or refused. `move` counts it as one; `gap` is a refused time's.
   */
  private take(conn: Conn, seen: number, judge: (room: Room, seat: 0 | 1, now: number) => { r: Submitted; move?: Move; gap?: number | null }) {
    const at = this.seats.get(conn);
    if (!at) return conn.send({ t: 'refused', reason: 'not-in-a-game' });
    const { room, seat } = at;
    if (!room.players[1]) return conn.send({ t: 'refused', reason: 'waiting-for-opponent' });
    if (!room.match) return conn.send({ t: 'refused', reason: 'over' });
    if (seen > room.match.log.length) return conn.send({ t: 'refused', reason: 'stale' });
    // Timed modes: nothing counts before the countdown ends.
    const clock = room.match.clock;
    const now = this.clock.now();
    if (clock && (room.goAt === undefined || !clockLive(clock, now - room.goAt))) {
      return conn.send({ t: 'refused', reason: 'not-started' });
    }
    // Steps the mover hadn't seen when it moved: the other player's moves still on their way to it.
    const behind = room.match.log.length - seen;
    const { r, move, gap } = judge(room, seat, now);
    const t = (room.tally ??= tally())[seat];
    if (move && behind > 0) t.crossed++;
    // The phone only sends moves its own copy accepted, except on the server's time (Scramble), where
    // the server judges a move when it gets there and a refusal is just news to the phone; anywhere
    // else a refusal (even no-match) means the copies differ. Either way the phone is told and decides
    // whether to resync.
    if (!r.ok) {
      t.refused[r.reason] = (t.refused[r.reason] ?? 0) + 1;
      this.log?.({ ev: 'refused', room: room.code, mode: room.match.mode, seat, reason: r.reason, behind, ...(gap !== undefined ? { gap: gap === null ? null : Math.round(gap) } : {}) });
      return conn.send({ t: 'refused', reason: r.reason });
    }
    if (move) t.moves++;
    if (move?.at !== undefined) t.joined++;
    room.lastActive = now;
    this.broadcastStep(room, r.step);
    if (room.match.over) room.endTimer?.cancel();
  }

  /** A timed mode starts its countdown once both players are in; the server's clock ends it. */
  private maybeStart(room: Room) {
    const match = room.match;
    const clock = match?.clock;
    if (!match || !clock || room.goAt !== undefined || !room.players[1]) return;
    room.goAt = this.clock.now();
    this.applyAndBroadcast(room, { t: 'go' });
    room.endTimer = this.clock.after(clock.countdownMs + clock.limitMs, () => {
      if (room.match === match && !match.over) this.applyAndBroadcast(room, { t: 'end' });
    });
  }

  private applyAndBroadcast(room: Room, step: Step) {
    room.match!.apply(step);
    this.broadcastStep(room, step);
  }

  private broadcastStep(room: Room, step: Step) {
    const match = room.match!;
    this.broadcast(room, { t: 'step', seq: match.log.length, step, hash: match.hash() });
    // Every step passes here, so this is where a match's end is counted, once.
    if (match.over && !room.counted) {
      room.counted = true;
      this.stats.matchFinished(match.mode, room.via);
      this.logEnd(room, match);
      this.roomChanged?.(room);
    }
  }

  /**
   * Between matches (or before the first in a restored room): p wants to play `mode` next. Both on
   * the same mode starts it, with the other player first this time.
   */
  private pick(conn: Conn, mode: Mode) {
    const at = this.seats.get(conn);
    // A pick made before the friend comes waits for them (a room made with no game yet).
    if (!at || (at.room.match && !at.room.match.over)) return;
    const { room, seat } = at;
    room.picks[seat] = mode;
    room.lastActive = this.clock.now();
    if (room.picks[0] !== mode || room.picks[1] !== mode) return this.broadcast(room, { t: 'picks', picks: [...room.picks] });
    room.endTimer?.cancel();
    room.goAt = undefined;
    const first = room.match ? ((1 - room.match.first) as 0 | 1) : 0;
    room.match = MODES[mode](randomBelow(2 ** 31), first);
    room.mode = mode;
    room.counted = false;
    room.tally = tally();
    room.chainAt = undefined;
    room.picks = [null, null];
    this.stats.matchStarted(mode, room.via);
    this.broadcast(room, { t: 'picks', picks: [null, null] });
    this.broadcast(room, { t: 'state', ...this.stateOf(room)! });
    this.maybeStart(room);
    this.roomChanged?.(room);
  }

  /** p gives up the match in play: the other player wins, and both stay in the room. */
  private forfeit(conn: Conn) {
    const at = this.seats.get(conn);
    const match = at?.room.match;
    if (!at || !match || match.over || !at.room.players[1]) return;
    at.room.endTimer?.cancel();
    at.room.lastActive = this.clock.now();
    this.applyAndBroadcast(at.room, { t: 'forfeit', p: at.seat });
  }

  /** p leaves the room for good (giving up a match in play): it closes, and the other player is told. */
  private leave(conn: Conn) {
    const at = this.seats.get(conn);
    if (!at) return;
    this.forfeit(conn);
    const { room, seat } = at;
    room.endTimer?.cancel();
    this.rooms.delete(room.code);
    const other = room.players[1 - seat];
    other?.conn?.send({ t: 'closed', message: `${room.players[seat]!.name} left the room.` });
    for (const [c, s] of this.seats) if (s.room === room) this.seats.delete(c);
    this.roomChanged?.(room);
  }

  /** A match's summary: the result, and per player their moves, what was refused, and round trips. */
  private logEnd(room: Room, match: Match) {
    if (!this.log) return;
    const t = room.tally ?? tally();
    this.log({
      ev: 'match',
      room: room.code,
      mode: match.mode,
      winner: match.winner(),
      forfeit: match.log[match.log.length - 1]?.t === 'forfeit',
      scores: match.scores,
      players: room.players.map((p, i) => ({ seat: i, ...t[i], connected: !!p?.conn, rtt: p?.conn?.rtt?.() ?? null })),
    });
  }

  private broadcast(room: Room, msg: ServerMsg) {
    for (const p of room.players) p?.conn?.send(msg);
  }

  /** The match as sent to a phone (undefined before a restored room's first match). */
  private stateOf(room: Room): StateMsg | undefined {
    if (!room.match) return undefined;
    return {
      state: snapshot(room.match),
      ...(room.goAt !== undefined ? { elapsed: this.clock.now() - room.goAt } : {}),
    };
  }

  private sendJoined(room: Room, seat: 0 | 1) {
    const p = room.players[seat]!;
    p.conn?.send({ t: 'joined', room: room.code, you: seat, token: p.token, seats: this.seatInfo(room), picks: [...room.picks], ...this.stateOf(room) });
  }

  /** Who is in the room, to both: someone came, went or came back (friends see it too). */
  private broadcastSeats(room: Room) {
    this.broadcast(room, { t: 'seats', seats: this.seatInfo(room) });
    this.roomChanged?.(room);
  }

  private seatInfo(room: Room): [Seat, Seat | null] {
    const info = (p: Player | null): Seat | null => p && { name: p.name, connected: !!p.conn, id: p.id, profile: p.profile };
    return [info(room.players[0])!, info(room.players[1])];
  }

  private newCode(): string {
    for (;;) {
      let code = '';
      for (let i = 0; i < ROOM_LENGTH; i++) code += ROOM_LETTERS[randomBelow(ROOM_LETTERS.length)];
      if (!this.rooms.has(code)) return code;
    }
  }
}

/** A random whole number in [0, n), without modulo bias (n up to 2^32). */
function randomBelow(n: number) {
  const limit = 2 ** 32 - (2 ** 32 % n);
  const box = new Uint32Array(1);
  do crypto.getRandomValues(box);
  while (box[0] >= limit);
  return box[0] % n;
}
