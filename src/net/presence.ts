import type { Mode } from '../logic/modes';
import { Challenges, ReplayGate } from './challenges';
import { Daily } from './daily';
import { Endless } from './endless';
import type { Conn, Room } from './lobby';
import type { ClientMsg, Profile, ServerMsg, Status } from './protocol';

/** What presence needs to know of the rooms (the lobby answers). */
export interface RoomsView {
  /** Whether this id is in a match in play, with both players there. */
  busy(id: string): boolean;
  /**
   * If `from` may ask `to` to play in room `code` (`from` sits in it, and the other seat is free or
   * is `to`'s): the mode waiting there, if any (none: they pick together once in). Null otherwise.
   */
  inviteMode(code: string, from: string, to: string): { mode?: Mode } | null;
  /** Whether `id` is connected in room `code` now (null: no such room). */
  connectedIn(code: string, id: string): boolean | null;
}

/** An id as saved: a hash of its secret (so the file can't be used to claim it) and when it was last seen. */
export interface SavedId {
  id: string;
  hash: string;
  last: number;
}

/** Ids not seen for this long are forgotten (a phone that comes back claims its id again). */
export const ID_KEEP_MS = 180 * 24 * 60 * 60 * 1000;
/** New ids the server takes per minute, and in all: a flood of made-up ids can't fill memory or the file. */
export const CLAIMS_PER_MIN = 30;
export const IDS_MAX = 50_000;
/** When an id was last seen is kept to the day, so an ordinary app open doesn't change the saved file. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Friends on the game server: who each open app is (`hello`), who is watching whom (`watch`, answered
 * with statuses and then every change), and play requests between friends (`invite`, `decline`). No
 * accounts: an id is a phone's own random one, claimed by its first hello and held by its secret. Only
 * a phone that knows an id (a friend: they shared a room) can ask about it. Pure logic, like the lobby.
 */
export class Presence {
  private ids = new Map<string, { hash: string; last: number }>();
  /** Open apps: each presence connection's id, name and profile. */
  private sessions = new Map<Conn, { id: string; name: string; profile?: Profile }>();
  private byId = new Map<string, Set<Conn>>();
  /** Who each connection watches, and who watches each id. */
  private watching = new Map<Conn, Set<string>>();
  private watchers = new Map<string, Set<Conn>>();
  /** The last status sent for each watched id (to push only changes). */
  private sent = new Map<string, Status>();
  /** Invites waiting for an answer, by room. */
  private invites = new Map<string, { from: string; to: string }>();
  /** When the recent new ids were claimed (ms), for CLAIMS_PER_MIN. */
  private claims: number[] = [];
  /** Where the game server writes what happened (unset in tests that don't look). */
  log?: (e: Record<string, string | number | boolean>) => void;
  /** Challenges between friends (see challenges.ts), carried on this line. */
  readonly challenges: Challenges;
  /** The daily board (see daily.ts), carried on this line too. */
  readonly daily: Daily;
  /** Endless standings (see endless.ts), on this line too. */
  readonly endless: Endless;

  constructor(
    private rooms: RoomsView,
    private hash: (secret: string) => string,
    private now: () => number = () => Date.now(),
    /** The rules challenges are played under (the server's `rulesFingerprint()`). */
    rules = '',
  ) {
    const gate = new ReplayGate(now);
    this.challenges = new Challenges((id, msg) => this.toId(id, msg), rules, now, gate);
    this.challenges.log = (e) => this.log?.(e);
    this.daily = new Daily(gate, now);
    this.daily.log = (e) => this.log?.(e);
    this.endless = new Endless(gate);
    this.endless.log = (e) => this.log?.(e);
  }

  /** Handles a presence message (hello, watch, invite, decline); false for anything else (the lobby's). */
  handle(conn: Conn, msg: ClientMsg): boolean {
    switch (msg.t) {
      case 'hello':
        this.hello(conn, msg.id, msg.secret, msg.name, msg.profile);
        return true;
      case 'watch':
        this.watch(conn, msg.ids);
        return true;
      case 'invite':
        this.invite(conn, msg.to, msg.room);
        return true;
      case 'decline':
        this.decline(conn, msg.room);
        return true;
      case 'challenge': {
        const me = this.sessions.get(conn);
        if (!me) return true;
        // A page on other rules would have played another board.
        if (msg.rules !== this.challenges.rules) return conn.send({ t: 'outdated' }), true;
        const r = this.challenges.send(me, msg.to, msg.name, { level: msg.level, seed: msg.seed, steps: msg.steps });
        conn.send(r.ok ? { t: 'challenge-sent', to: msg.to, level: msg.level, score: r.result.score } : { t: 'error', message: r.message });
        return true;
      }
      case 'answer': {
        const me = this.sessions.get(conn);
        const err = me && this.challenges.answer(me, msg.id, msg.steps);
        if (err) conn.send({ t: 'error', message: err });
        return true;
      }
      case 'dismiss': {
        const me = this.sessions.get(conn);
        if (me) this.challenges.dismiss(me.id, msg.id);
        return true;
      }
      case 'daily-get':
        this.sendDaily(conn);
        return true;
      case 'daily': {
        const me = this.sessions.get(conn);
        if (!me) return true;
        if (msg.rules !== this.challenges.rules) return conn.send({ t: 'outdated' }), true;
        const r = this.daily.play(me, msg.day, msg.steps);
        if ('error' in r) return conn.send({ t: 'error', message: r.error }), true;
        // Their own apps see their tries left; the friends watching them, a new best.
        const to = new Set(this.byId.get(me.id));
        if (r.better) for (const c of this.watchers.get(me.id) ?? []) to.add(c);
        for (const c of to) this.sendDaily(c);
        return true;
      }
      case 'endless-get':
        this.sendEndless(conn);
        return true;
      case 'endless': {
        const me = this.sessions.get(conn);
        if (!me) return true;
        if (msg.rules !== this.challenges.rules) return conn.send({ t: 'outdated' }), true;
        const r = this.endless.play(me, msg.seed, msg.steps);
        if ('error' in r) return conn.send({ t: 'error', message: r.error }), true;
        if (!r.better) return true;
        const to = new Set(this.byId.get(me.id));
        for (const c of this.watchers.get(me.id) ?? []) to.add(c);
        for (const c of to) this.sendEndless(c);
        return true;
      }
    }
    return false;
  }

  /** Whether `secret` holds `id`: an id nobody has claimed yet becomes this secret's. */
  check(id: string, secret: string): boolean {
    const h = this.hash(secret);
    const known = this.ids.get(id);
    const now = Math.floor(this.now() / DAY_MS) * DAY_MS;
    if (known) {
      if (known.hash !== h) return false;
      known.last = now;
      return true;
    }
    const at = this.now();
    this.claims = this.claims.filter((t) => t > at - 60_000);
    if (this.claims.length >= CLAIMS_PER_MIN || this.ids.size >= IDS_MAX) return false;
    this.claims.push(at);
    this.ids.set(id, { hash: h, last: now });
    return true;
  }

  /**
   * The app opened (or reconnected, or its player changed their name, face or stats): this connection
   * is `id` until it closes. Watchers get the status and the profile at once, changed or not (a hello
   * is rare: an app opening, or something to show).
   */
  hello(conn: Conn, id: string, secret: string, name: string, profile?: Profile) {
    if (!this.check(id, secret)) return conn.send({ t: 'error', message: 'This phone could not be recognised.' });
    const was = this.sessions.get(conn);
    // The same app again (a new name, face or stats): its watch list stays as it is.
    if (was?.id === id) Object.assign(was, { name, profile });
    else {
      this.drop(conn);
      this.sessions.set(conn, { id, name, profile });
      let set = this.byId.get(id);
      if (!set) this.byId.set(id, (set = new Set()));
      set.add(conn);
    }
    this.changed([id], true);
    conn.send(this.challenges.listFor(id));
  }

  /** Replaces what this connection watches, and sends their statuses now. */
  watch(conn: Conn, ids: string[]) {
    if (!this.sessions.has(conn)) return;
    this.unwatch(conn);
    const set = new Set(ids);
    this.watching.set(conn, set);
    for (const id of set) {
      let w = this.watchers.get(id);
      if (!w) this.watchers.set(id, (w = new Set()));
      w.add(conn);
      this.sent.set(id, this.status(id));
    }
    conn.send({ t: 'presence', list: [...set].map((id) => ({ id, status: this.sent.get(id)!, profile: this.profileOf(id) })) });
    // The friends list is what the daily and endless standings show: they come with it.
    this.sendDaily(conn);
    this.sendEndless(conn);
  }

  /** Sends this connection the endless standings, with the friends it watches. */
  private sendEndless(conn: Conn) {
    const me = this.sessions.get(conn);
    if (me) conn.send({ t: 'endless', board: this.endless.viewFor(me.id, this.watching.get(conn) ?? []) });
  }

  /** Sends this connection the daily board, with the friends it watches. */
  private sendDaily(conn: Conn) {
    const me = this.sessions.get(conn);
    if (me) conn.send({ t: 'daily', board: this.daily.viewFor(me.id, this.watching.get(conn) ?? []) });
  }

  /** A presence connection closed. */
  disconnect(conn: Conn) {
    const me = this.sessions.get(conn);
    this.drop(conn);
    if (me) this.changed([me.id]);
  }

  /**
   * Something about these ids may have changed (an app opened or closed, a match started or ended):
   * tell whoever watches them, if their status did change, or anyway (`always`: a hello, which may
   * bring a new profile).
   */
  changed(ids: Iterable<string>, always = false) {
    for (const id of ids) {
      const w = this.watchers.get(id);
      if (!w?.size) continue;
      const status = this.status(id);
      if (!always && this.sent.get(id) === status) continue;
      this.sent.set(id, status);
      const msg: ServerMsg = { t: 'presence', list: [{ id, status, profile: this.profileOf(id) }] };
      for (const c of w) c.send(msg);
    }
  }

  /**
   * A room changed (someone came or went, a match started or ended, the room is gone): its players'
   * friends may see a new status, and an invite into it is over if the room is gone or the invited
   * player is in it now.
   */
  roomChanged(room: Room) {
    this.changed(room.players.flatMap((p) => (p?.id ? [p.id] : [])));
    const code = room.code;
    const inv = this.invites.get(code);
    if (!inv || this.rooms.connectedIn(code, inv.to) === false) return;
    this.invites.delete(code);
    this.toId(inv.to, { t: 'uninvited', room: code });
  }

  /** `conn` asks friend `to` to play in `room`. Their open apps are told; a closed one never hears. */
  invite(conn: Conn, to: string, room: string) {
    const me = this.sessions.get(conn);
    if (!me || to === me.id) return;
    const may = this.rooms.inviteMode(room, me.id, to);
    if (!may) return conn.send({ t: 'error', message: 'That room is not yours to invite to.' });
    this.invites.set(room, { from: me.id, to });
    const reached = this.toId(to, { t: 'invited', from: { id: me.id, name: me.name }, room, ...may });
    this.log?.({ ev: 'invite', room, mode: may.mode ?? 'open', reached });
    // Not there after all (closed just now): the asker hears it at once.
    if (!reached) conn.send({ t: 'declined', room, name: '' });
  }

  /** The invited player said not now: the asker is told. */
  decline(conn: Conn, room: string) {
    const me = this.sessions.get(conn);
    const inv = this.invites.get(room);
    if (!me || !inv || inv.to !== me.id) return;
    this.invites.delete(room);
    this.toId(inv.from, { t: 'declined', room, name: me.name });
    this.log?.({ ev: 'declined', room });
  }

  /** Forgets ids not seen for a long time, and old challenges (call now and then). */
  sweep() {
    this.challenges.sweep();
    this.daily.sweep();
    const old = this.now() - ID_KEEP_MS;
    for (const [id, v] of this.ids) if (v.last < old && !this.byId.has(id)) this.ids.delete(id);
  }

  save(): SavedId[] {
    return [...this.ids].map(([id, v]) => ({ id, ...v }));
  }

  restore(saved: SavedId[]) {
    for (const s of saved) if (typeof s.id === 'string' && typeof s.hash === 'string') this.ids.set(s.id, { hash: s.hash, last: Number(s.last) || 0 });
  }

  /** How many apps are open (for the metrics). */
  get open() {
    return this.sessions.size;
  }

  /** The profile `id`'s open app last said, if it is open and said one. */
  private profileOf(id: string): Profile | undefined {
    let profile: Profile | undefined;
    for (const c of this.byId.get(id) ?? []) profile = this.sessions.get(c)?.profile ?? profile;
    return profile;
  }

  private status(id: string): Status {
    if (this.rooms.busy(id)) return 'busy';
    return this.byId.has(id) ? 'online' : 'offline';
  }

  /** Sends to every open app of `id`; returns whether any got it. */
  private toId(id: string, msg: Parameters<Conn['send']>[0]): boolean {
    const set = this.byId.get(id);
    for (const c of set ?? []) c.send(msg);
    return !!set?.size;
  }

  private unwatch(conn: Conn) {
    for (const id of this.watching.get(conn) ?? []) {
      const w = this.watchers.get(id);
      w?.delete(conn);
      if (!w?.size) {
        this.watchers.delete(id);
        this.sent.delete(id);
      }
    }
    this.watching.delete(conn);
  }

  private drop(conn: Conn) {
    this.unwatch(conn);
    const me = this.sessions.get(conn);
    if (!me) return;
    this.sessions.delete(conn);
    const set = this.byId.get(me.id);
    set?.delete(conn);
    if (!set?.size) this.byId.delete(me.id);
  }
}
