import { describe, expect, it } from 'vitest';
import { Lobby } from '../src/net/lobby';
import { CLAIMS_PER_MIN, Presence } from '../src/net/presence';
import { parseClientMsg, type Profile } from '../src/net/protocol';

import { A, B, phone } from './helpers';

/** A lobby and presence wired together the way the server does it. */
function setup() {
  const lobby = new Lobby();
  const presence = new Presence(lobby, (s) => `h:${s.charCodeAt(0)}:${s.length}`);
  lobby.identify = (me) => presence.check(me.id, me.secret);
  lobby.roomChanged = (room) => presence.roomChanged(room);
  return { lobby, presence };
}

/** Each phone: its app's presence line, and a line for its matches. */
function friendPair() {
  const s = setup();
  const a = { app: phone(), match: phone() };
  const b = { app: phone(), match: phone() };
  s.presence.hello(a.app.conn, A.id, A.secret, 'Ann');
  s.presence.hello(b.app.conn, B.id, B.secret, 'Bo');
  return { ...s, a, b };
}

describe('protocol', () => {
  it('reads hello, watch, invite and decline, and drops bad ids', () => {
    expect(parseClientMsg(JSON.stringify({ t: 'hello', name: 'Ann', ...A }))).toEqual({ t: 'hello', name: 'Ann', ...A });
    expect(parseClientMsg(JSON.stringify({ t: 'hello', name: 'Ann', id: 'nope', secret: A.secret }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'watch', ids: [A.id, 'x', A.id, B.id] }))).toEqual({ t: 'watch', ids: [A.id, B.id] });
    expect(parseClientMsg(JSON.stringify({ t: 'invite', to: B.id, room: 'abcd' }))).toEqual({ t: 'invite', to: B.id, room: 'ABCD' });
    expect(parseClientMsg(JSON.stringify({ t: 'decline', room: 'ABCD' }))).toEqual({ t: 'decline', room: 'ABCD' });
    const join = parseClientMsg(JSON.stringify({ t: 'join', room: 'ABCD', name: 'Bo', me: { id: B.id, secret: 'short' } }));
    expect(join && 'me' in join).toBe(false);
  });
});

describe('ids', () => {
  it('the first hello claims an id; another secret is turned away', () => {
    const { presence } = setup();
    const p = phone();
    presence.hello(p.conn, A.id, A.secret, 'Ann');
    expect(presence.open).toBe(1);
    const thief = phone();
    presence.hello(thief.conn, A.id, B.secret, 'Mal');
    expect(thief.last('error')).toBeTruthy();
    expect(presence.open).toBe(1);
  });

  it('takes only so many new ids a minute; known ones still pass', () => {
    let t = 0;
    const presence = new Presence(new Lobby(), (s) => `h:${s}`, () => t);
    const key = (n: number) => n.toString(16).padStart(32, '0');
    for (let n = 0; n < CLAIMS_PER_MIN; n++) expect(presence.check(key(n), key(n))).toBe(true);
    expect(presence.check(key(999), key(999))).toBe(false);
    expect(presence.check(key(0), key(0))).toBe(true);
    t += 61_000;
    expect(presence.check(key(999), key(999))).toBe(true);
  });

  it('ids survive a restart (saved as hashes)', () => {
    const { presence } = setup();
    presence.hello(phone().conn, A.id, A.secret, 'Ann');
    const saved = presence.save();
    expect(JSON.stringify(saved)).not.toContain(A.secret);
    const next = setup().presence;
    next.restore(saved);
    expect(next.check(A.id, B.secret)).toBe(false);
    expect(next.check(A.id, A.secret)).toBe(true);
  });

  it('rooms learn ids only from phones that prove them, and show them in the seats', () => {
    const { lobby, a, b } = friendPair();
    lobby.handle(a.match.conn, { t: 'create', name: 'Ann', mode: 'turns', me: A });
    const room = a.match.last('joined')!.room;
    lobby.handle(b.match.conn, { t: 'join', room, name: 'Bo', me: { id: B.id, secret: A.secret } });
    expect(a.match.last('seats')!.seats.map((s) => s?.id)).toEqual([A.id, undefined]);
    // Its own seat back, now with the right secret.
    lobby.handle(b.match.conn, { t: 'join', room, name: 'Bo', token: b.match.last('joined')!.token, me: B });
    expect(a.match.last('seats')!.seats.map((s) => s?.id)).toEqual([A.id, B.id]);
    expect(lobby.save()[0].players.map((p) => p?.id)).toEqual([A.id, B.id]);
  });
});

describe('presence', () => {
  it('a friend sees online, busy in a match, online after it, offline when the app closes', () => {
    const { lobby, presence, a, b } = friendPair();
    presence.watch(b.app.conn, [A.id]);
    expect(b.app.last('presence')!.list).toEqual([{ id: A.id, status: 'online' }]);

    lobby.handle(a.match.conn, { t: 'create', name: 'Ann', mode: 'turns', me: A });
    const room = a.match.last('joined')!.room;
    // Waiting for someone isn't busy.
    expect(b.app.all('presence')).toHaveLength(1);
    const other = phone();
    lobby.handle(other.conn, { t: 'join', room, name: 'Cy' });
    expect(b.app.last('presence')!.list).toEqual([{ id: A.id, status: 'busy' }]);

    lobby.handle(a.match.conn, { t: 'forfeit' });
    expect(b.app.last('presence')!.list).toEqual([{ id: A.id, status: 'online' }]);

    presence.disconnect(a.app.conn);
    expect(b.app.last('presence')!.list).toEqual([{ id: A.id, status: 'offline' }]);
    // Only changes are pushed.
    presence.changed([A.id]);
    expect(b.app.all('presence')).toHaveLength(4);
  });

  it('nobody is told about ids they do not watch', () => {
    const { presence, a, b } = friendPair();
    presence.disconnect(a.app.conn);
    expect(b.app.all('presence')).toHaveLength(0);
  });
});

describe('invites', () => {
  it('asks a friend into a new room; they join and the invite is gone', () => {
    const { lobby, presence, a, b } = friendPair();
    lobby.handle(a.match.conn, { t: 'create', name: 'Ann', mode: 'race', me: A });
    const room = a.match.last('joined')!.room;
    presence.invite(a.app.conn, B.id, room);
    expect(b.app.last('invited')).toEqual({ t: 'invited', from: { id: A.id, name: 'Ann' }, room, mode: 'race' });
    lobby.handle(b.match.conn, { t: 'join', room, name: 'Bo', me: B });
    expect(b.app.last('uninvited')).toEqual({ t: 'uninvited', room });
  });

  it('asks a friend into a room with no game yet: the invite names none', () => {
    const { lobby, presence, a, b } = friendPair();
    lobby.handle(a.match.conn, { t: 'create', name: 'Ann', me: A });
    const room = a.match.last('joined')!.room;
    presence.invite(a.app.conn, B.id, room);
    expect(b.app.last('invited')).toEqual({ t: 'invited', from: { id: A.id, name: 'Ann' }, room });
  });

  it('a decline reaches the asker', () => {
    const { lobby, presence, a, b } = friendPair();
    lobby.handle(a.match.conn, { t: 'create', name: 'Ann', mode: 'turns', me: A });
    const room = a.match.last('joined')!.room;
    presence.invite(a.app.conn, B.id, room);
    presence.decline(a.app.conn, room); // not Ann's to decline
    expect(a.app.last('declined')).toBeUndefined();
    presence.decline(b.app.conn, room);
    expect(a.app.last('declined')).toEqual({ t: 'declined', room, name: 'Bo' });
  });

  it('the invite goes when the room closes', () => {
    const { lobby, presence, a, b } = friendPair();
    lobby.handle(a.match.conn, { t: 'create', name: 'Ann', mode: 'turns', me: A });
    const room = a.match.last('joined')!.room;
    presence.invite(a.app.conn, B.id, room);
    lobby.handle(a.match.conn, { t: 'leave' });
    expect(b.app.last('uninvited')).toEqual({ t: 'uninvited', room });
  });

  it('only into a room of yours, with a free seat or that friend in it', () => {
    const { lobby, presence, a, b } = friendPair();
    const c = phone();
    lobby.handle(c.conn, { t: 'create', name: 'Cy', mode: 'turns' });
    const theirs = c.last('joined')!.room;
    presence.invite(a.app.conn, B.id, theirs);
    expect(a.app.last('error')).toBeTruthy();
    expect(b.app.last('invited')).toBeUndefined();

    // A shared room: Bo away from it, Ann asks him back.
    lobby.handle(a.match.conn, { t: 'create', name: 'Ann', mode: 'turns', me: A });
    const room = a.match.last('joined')!.room;
    lobby.handle(b.match.conn, { t: 'join', room, name: 'Bo', me: B });
    lobby.disconnect(b.match.conn);
    presence.invite(a.app.conn, B.id, room);
    expect(b.app.last('invited')!.room).toBe(room);
  });

  it('a friend with no app open is reported back at once', () => {
    const { lobby, presence, a, b } = friendPair();
    presence.disconnect(b.app.conn);
    lobby.handle(a.match.conn, { t: 'create', name: 'Ann', mode: 'turns', me: A });
    const room = a.match.last('joined')!.room;
    presence.invite(a.app.conn, B.id, room);
    expect(a.app.last('declined')).toEqual({ t: 'declined', room, name: '' });
  });
});

describe('profiles', () => {
  const ANN: Profile = { face: { skin: 1, eyes: 2, mouth: 3, top: 4 }, stats: { won: 3, played: 5, stars: 40, world: 1, bestRace: 0, bestScramble: 12000 } };

  it('keeps a well-formed profile and drops a bad face; stats are cut to whole numbers', () => {
    const hello = (profile: unknown) => parseClientMsg(JSON.stringify({ t: 'hello', name: 'Ann', ...A, profile }));
    expect(hello(ANN)).toEqual({ t: 'hello', name: 'Ann', ...A, profile: ANN });
    expect(hello({ ...ANN, face: { ...ANN.face, eyes: 99 } })).toEqual({ t: 'hello', name: 'Ann', ...A });
    expect(hello({ ...ANN, face: { skin: 1 } })).toEqual({ t: 'hello', name: 'Ann', ...A });
    const odd = hello({ ...ANN, stats: { won: -4, played: 2.5, stars: '9', world: 1e12 } }) as { profile: Profile };
    expect(odd.profile.stats).toEqual({ won: 0, played: 0, stars: 0, world: 1e9, bestRace: 0, bestScramble: 0 });
  });

  it('a room shows each player\'s profile in the seats, keeps it in the save and checks it on restore', () => {
    const { lobby, a, b } = friendPair();
    lobby.handle(a.match.conn, { t: 'create', name: 'Ann', mode: 'turns', me: A, profile: ANN });
    const room = a.match.last('joined')!.room;
    lobby.handle(b.match.conn, { t: 'join', room, name: 'Bo', me: B });
    expect(b.match.last('joined')!.seats[0].profile).toEqual(ANN);
    expect(a.match.last('seats')!.seats[1]!.profile).toBeUndefined();
    const saved = lobby.save();
    expect(saved[0].players[0].profile).toEqual(ANN);
    const again = new Lobby();
    saved[0].players[0].profile = { face: { skin: 50 } } as unknown as Profile;
    again.restore(saved);
    expect(again.save()[0].players[0].profile).toBeUndefined();
  });

  it('friends get the profile with the status, and again when it changes', () => {
    const { presence, a, b } = friendPair();
    presence.hello(a.app.conn, A.id, A.secret, 'Ann', ANN);
    presence.watch(b.app.conn, [A.id]);
    expect(b.app.last('presence')!.list).toEqual([{ id: A.id, status: 'online', profile: ANN }]);
    const better = { ...ANN, stats: { ...ANN.stats, won: 4, played: 6 } };
    presence.hello(a.app.conn, A.id, A.secret, 'Ann', better);
    expect(b.app.last('presence')!.list).toEqual([{ id: A.id, status: 'online', profile: better }]);
    presence.disconnect(a.app.conn);
    expect(b.app.last('presence')!.list).toEqual([{ id: A.id, status: 'offline' }]);
  });

  it('a new profile from an open app keeps what it watches', () => {
    const { presence, a, b } = friendPair();
    presence.watch(a.app.conn, [B.id]);
    presence.hello(a.app.conn, A.id, A.secret, 'Ann', ANN);
    presence.disconnect(b.app.conn);
    expect(a.app.last('presence')!.list).toEqual([{ id: B.id, status: 'offline' }]);
  });
});
