import { describe, expect, it } from 'vitest';
import { Lobby, ROOM_IDLE_MS, ROOM_KEEP_MS, type Conn, type LobbyClock } from '../src/net/lobby';
import { rulesFingerprint } from '../src/logic/fingerprint';
import { fromState } from '../src/logic/matches';
import { sawOf, type Match, type Mode, type Step } from '../src/logic/modes';
import { SCRAMBLE_DEFAULT } from '../src/logic/scramble';
import { RACE_DEFAULT, type RaceMatch } from '../src/logic/race';
import type { TurnsMatch } from '../src/logic/versus';
import { AT_AHEAD_MS, emptyReport, parseClientMsg, type ServerMsg } from '../src/net/protocol';

/** A fake phone: records what the server sends it, and keeps its own copy of the match like a real one. */
function phone() {
  const got: ServerMsg[] = [];
  const conn: Conn = { send: (m) => got.push(JSON.parse(JSON.stringify(m))) };
  const last = <T extends ServerMsg['t']>(t: T) => [...got].reverse().find((m) => m.t === t) as Extract<ServerMsg, { t: T }> | undefined;
  return { conn, got, last };
}

/** A clock the tests move by hand; timers fire when it passes them. */
function fakeClock() {
  let t = 0;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  const clock: LobbyClock = {
    now: () => t,
    after: (ms, fn) => {
      const timer = { at: t + ms, fn, live: true };
      timers.push(timer);
      return { cancel: () => (timer.live = false) };
    },
  };
  const tick = (ms: number) => {
    t += ms;
    for (const timer of timers) if (timer.live && timer.at <= t) {
      timer.live = false;
      timer.fn();
    }
  };
  return { clock, tick };
}

function startPair(mode: Mode = 'turns') {
  const { clock, tick } = fakeClock();
  const lobby = new Lobby(clock);
  const a = phone();
  const b = phone();
  lobby.handle(a.conn, { t: 'create', name: 'Ann', mode });
  const room = a.last('joined')!.room;
  lobby.handle(b.conn, { t: 'join', room, name: 'Bo' });
  return { lobby, a, b, room, tick };
}

/** Each phone's copy of the match, built from its 'joined' and kept up with every 'step'. */
function copyOf(p: ReturnType<typeof phone>): Match {
  const j = p.last('joined')!;
  const m = fromState(j.state!);
  for (const msg of p.got.filter((g) => g.t === 'step')) if (msg.t === 'step' && msg.seq > m.log.length) m.apply(msg.step);
  return m;
}

describe('lobby: Take Turns', () => {
  it('creates a room and lets a second phone join by code', () => {
    const { a, b, room } = startPair();
    expect(room).toMatch(/^[A-Z]{4}$/);
    expect(a.last('joined')!.you).toBe(0);
    expect(b.last('joined')!.you).toBe(1);
    expect(a.last('seats')!.seats[1]).toEqual({ name: 'Bo', connected: true });
  });

  it('checks moves, relays them to both phones, and both phones stay in step', () => {
    const { lobby, a, b } = startPair();
    for (let i = 0; i < 10; i++) {
      const local = copyOf(a) as TurnsMatch;
      const mover = local.turn;
      const move = local.board().findValidMove()!;
      lobby.handle([a, b][1 - mover].conn, { t: 'move', seen: i, move });
      expect([a, b][1 - mover].last('refused')!.reason).toBe('not-your-turn');
      lobby.handle([a, b][mover].conn, { t: 'move', seen: i, move });
      for (const p of [a, b]) {
        const msg = p.last('step')!;
        expect(msg.seq).toBe(i + 1);
        expect(copyOf(p).hash()).toBe(msg.hash);
      }
    }
  });

  it('answers sync with the whole match and nothing else', () => {
    const { lobby, a, b } = startPair();
    const before = b.got.length;
    lobby.handle(a.conn, { t: 'sync' });
    expect(a.last('state')!.state.mode).toBe('turns');
    expect(b.got.length).toBe(before);
  });

  it('gives a returning phone its seat and the whole match back', () => {
    const { lobby, a, b, room } = startPair();
    const move = (copyOf(a) as TurnsMatch).board().findValidMove()!;
    lobby.handle(a.conn, { t: 'move', seen: 0, move });
    lobby.disconnect(b.conn);
    expect(a.last('seats')!.seats[1]!.connected).toBe(false);
    const b2 = phone();
    lobby.handle(b2.conn, { t: 'join', room, name: '', token: b.last('joined')!.token });
    const back = b2.last('joined')!;
    expect(back.you).toBe(1);
    expect(back.state!.log).toHaveLength(1);
    expect(fromState(back.state!).hash()).toBe(a.last('step')!.hash);
    const c = phone();
    lobby.handle(c.conn, { t: 'join', room, name: 'Cy' });
    expect(c.last('error')).toBeDefined();
  });

  it('starts the same game again only when both pick it, with the other player first', () => {
    const { lobby, a, b } = startPair();
    const room = [...lobby.rooms.values()][0];
    (room.match as TurnsMatch).over = true;
    lobby.handle(a.conn, { t: 'pick', mode: 'turns' });
    expect(b.last('picks')!.picks).toEqual(['turns', null]);
    expect(a.last('state')).toBeUndefined();
    lobby.handle(b.conn, { t: 'pick', mode: 'turns' });
    expect(a.last('picks')!.picks).toEqual([null, null]);
    expect(a.last('state')!.state.first).toBe(1);
    expect((room.match as TurnsMatch).turn).toBe(1);
  });

  it('keeps the room between matches: different picks start nothing, the same pick starts that game', () => {
    const { lobby, a, b } = startPair();
    const room = [...lobby.rooms.values()][0];
    // Not while a match is in play.
    lobby.handle(a.conn, { t: 'pick', mode: 'race' });
    expect(a.last('picks')).toBeUndefined();
    (room.match as TurnsMatch).over = true;
    lobby.handle(a.conn, { t: 'pick', mode: 'race' });
    lobby.handle(b.conn, { t: 'pick', mode: 'scramble' });
    expect(a.last('state')).toBeUndefined();
    expect(b.last('picks')!.picks).toEqual(['race', 'scramble']);
    // Coming back to the room shows the picks still standing.
    const b2 = phone();
    lobby.handle(b2.conn, { t: 'join', room: room.code, name: 'Bo', token: b.last('joined')!.token });
    expect(b2.last('joined')!.picks).toEqual(['race', 'scramble']);
    lobby.handle(b2.conn, { t: 'pick', mode: 'race' });
    expect(a.last('state')!.state.mode).toBe('race');
    expect(room.mode).toBe('race');
    expect(room.picks).toEqual([null, null]);
    // Race's countdown starts at once.
    expect(a.last('step')!.step).toEqual({ t: 'go' });
  });

  it('opens a room with no game for both to pick, keeping a pick made before the friend comes', () => {
    const { clock } = fakeClock();
    const lobby = new Lobby(clock);
    const a = phone();
    const b = phone();
    lobby.handle(a.conn, { t: 'create', name: 'Ann' });
    const joined = a.last('joined')!;
    expect(joined.state).toBeUndefined();
    lobby.handle(a.conn, { t: 'pick', mode: 'race' });
    expect(a.last('picks')!.picks).toEqual(['race', null]);
    lobby.handle(b.conn, { t: 'join', room: joined.room, name: 'Bo' });
    expect(b.last('joined')!.picks).toEqual(['race', null]);
    expect(b.last('joined')!.state).toBeUndefined();
    lobby.handle(b.conn, { t: 'pick', mode: 'race' });
    expect(a.last('state')!.state.mode).toBe('race');
    expect(b.last('state')!.state.mode).toBe('race');
  });

  it('a player who goes away drops their pick, so no game starts without them', () => {
    const { lobby, a, b } = startPair();
    (lobby.rooms.values().next().value!.match as TurnsMatch).over = true;
    lobby.handle(a.conn, { t: 'pick', mode: 'scramble' });
    lobby.disconnect(a.conn);
    expect(b.last('picks')!.picks).toEqual([null, null]);
    lobby.handle(b.conn, { t: 'pick', mode: 'scramble' });
    expect(b.last('state')).toBeUndefined();
  });

  it('a forfeit ends the match for the other player, and both stay in the room', () => {
    for (const mode of ['turns', 'race', 'scramble'] as Mode[]) {
      const { lobby, a, b, tick } = startPair(mode);
      if (mode !== 'turns') tick(10_000);
      lobby.handle(a.conn, { t: 'forfeit' });
      const step = b.last('step')!;
      expect(step.step).toEqual({ t: 'forfeit', p: 0 });
      const mine = copyOf(b);
      expect(mine.over).toBe(true);
      expect(mine.winner()).toBe(1);
      expect(mine.hash()).toBe(step.hash);
      // Once over, no second forfeit; the room is still there for the next game.
      lobby.handle(b.conn, { t: 'forfeit' });
      expect(b.got.filter((m) => m.t === 'step' && m.step.t === 'forfeit')).toHaveLength(1);
      expect(lobby.rooms.size).toBe(1);
      lobby.handle(a.conn, { t: 'pick', mode });
      lobby.handle(b.conn, { t: 'pick', mode });
      expect(a.last('state')!.state.log.some((s) => s.t === 'forfeit')).toBe(false);
    }
  });

  it('leaving the room closes it for the other player (giving up a match in play)', () => {
    const { lobby, a, b, room } = startPair();
    lobby.handle(b.conn, { t: 'leave' });
    expect(a.last('step')!.step).toEqual({ t: 'forfeit', p: 1 });
    expect(a.last('closed')!.message).toBe('Bo left the room.');
    expect(lobby.rooms.size).toBe(0);
    lobby.handle(a.conn, { t: 'move', seen: 0, move: { a: { x: 0, y: 0 }, b: { x: 1, y: 0 } } });
    expect(a.last('refused')!.reason).toBe('not-in-a-game');
    const cy = phone();
    lobby.handle(cy.conn, { t: 'join', room, name: 'Cy' });
    expect(cy.last('error')).toBeDefined();
  });

  it('saves rooms and brings them back without a match, seats kept for their tokens', () => {
    const { lobby, a, b } = startPair('scramble');
    const saved = JSON.parse(JSON.stringify(lobby.save()));
    const next = new Lobby();
    next.restore(saved);
    const code = a.last('joined')!.room;
    const a2 = phone();
    next.handle(a2.conn, { t: 'join', room: code, name: 'Ann', token: a.last('joined')!.token });
    const j = a2.last('joined')!;
    expect(j.you).toBe(0);
    expect(j.state).toBeUndefined();
    expect(j.seats[1]).toEqual({ name: 'Bo', connected: false });
    // Moves and syncs before a match are turned away quietly.
    next.handle(a2.conn, { t: 'sync' });
    next.handle(a2.conn, { t: 'move', seen: 0, move: { a: { x: 0, y: 0 }, b: { x: 1, y: 0 } } });
    expect(a2.last('refused')!.reason).toBe('over');
    const b2 = phone();
    next.handle(b2.conn, { t: 'join', room: code, name: 'Bo', token: b.last('joined')!.token });
    next.handle(a2.conn, { t: 'pick', mode: 'turns' });
    next.handle(b2.conn, { t: 'pick', mode: 'turns' });
    expect(b2.last('state')!.state.mode).toBe('turns');
    // A stranger can't take a saved seat.
    const cy = phone();
    next.handle(cy.conn, { t: 'join', room: code, name: 'Cy' });
    expect(cy.last('error')!.message).toMatch(/two players/);
  });

  it('keeps a room with both players a day, and an unjoined one half an hour', () => {
    const { clock, tick } = fakeClock();
    const lobby = new Lobby(clock);
    const a = phone();
    lobby.handle(a.conn, { t: 'create', name: 'Ann', mode: 'turns' });
    const alone = a.last('joined')!.room;
    const c = phone();
    const d = phone();
    lobby.handle(c.conn, { t: 'create', name: 'Cy', mode: 'turns' });
    lobby.handle(d.conn, { t: 'join', room: c.last('joined')!.room, name: 'Di' });
    tick(ROOM_IDLE_MS + 1);
    lobby.sweep();
    expect(lobby.rooms.has(alone)).toBe(false);
    expect(lobby.rooms.size).toBe(1);
    tick(ROOM_KEEP_MS);
    lobby.sweep();
    expect(lobby.rooms.size).toBe(0);
  });

  it('drops rooms left idle, and their players with them', () => {
    const { lobby, a, tick } = startPair();
    tick(ROOM_KEEP_MS + 1);
    lobby.sweep();
    expect(lobby.rooms.size).toBe(0);
    lobby.handle(a.conn, { t: 'move', seen: 0, move: { a: { x: 0, y: 0 }, b: { x: 1, y: 0 } } });
    expect(a.last('refused')!.reason).toBe('not-in-a-game');
  });

  it('a rejoin on the same connection does not flash the seat as disconnected', () => {
    const { lobby, a, b, room } = startPair();
    const seatsBefore = a.got.filter((m) => m.t === 'seats').length;
    lobby.handle(b.conn, { t: 'join', room, name: 'Bo', token: b.last('joined')!.token });
    const newSeats = a.got.filter((m) => m.t === 'seats').slice(seatsBefore);
    expect(newSeats.every((m) => m.t === 'seats' && m.seats[1]!.connected)).toBe(true);
  });

  it('tells a phone with a wrong code that the game is gone', () => {
    const lobby = new Lobby();
    const p = phone();
    lobby.handle(p.conn, { t: 'join', room: 'ZZZZ', name: '' });
    expect(p.last('error')).toBeDefined();
  });

  it('turns away a phone that plays other rules than the server, and seats one that plays the same', () => {
    const lobby = new Lobby();
    lobby.rules = rulesFingerprint();
    const old = phone();
    lobby.handle(old.conn, { t: 'create', name: 'Ann', mode: 'scramble', rules: '1.other' });
    expect(old.got).toEqual([{ t: 'outdated' }]);
    // A page from before the check sends no rules: it gets an error it knows how to show.
    const older = phone();
    lobby.handle(older.conn, { t: 'create', name: 'Ann', mode: 'scramble' });
    expect(older.got).toEqual([{ t: 'error', message: expect.stringContaining('reload') }]);
    const a = phone();
    lobby.handle(a.conn, { t: 'create', name: 'Ann', mode: 'scramble', rules: rulesFingerprint() });
    const room = a.last('joined')!.room;
    const b = phone();
    lobby.handle(b.conn, { t: 'join', room, name: 'Bo', rules: '1.other' });
    expect(b.last('outdated')).toBeDefined();
    expect(lobby.rooms.get(room)!.players[1]).toBeNull();
    lobby.handle(b.conn, { t: 'join', room, name: 'Bo', rules: rulesFingerprint() });
    expect(b.last('joined')!.you).toBe(1);
    expect(parseClientMsg(JSON.stringify({ t: 'join', room, name: 'x', rules: rulesFingerprint() }))).toMatchObject({ rules: rulesFingerprint() });
  });

  it('fingerprints the rules the same way every time', () => {
    expect(rulesFingerprint()).toMatch(/^\d+\.[0-9a-z]+$/);
    expect(rulesFingerprint()).toBe(rulesFingerprint());
  });
});

describe('lobby: Race', () => {
  it('starts the countdown when the second player arrives and refuses moves until it ends', () => {
    const { lobby, a, b, tick } = startPair('race');
    expect(a.last('step')!.step).toEqual({ t: 'go' });
    expect(b.last('step')!.step).toEqual({ t: 'go' });
    const local = copyOf(a) as RaceMatch;
    const move = local.boards[0].findValidMove()!;
    lobby.handle(a.conn, { t: 'move', seen: 1, move });
    expect(a.last('refused')!.reason).toBe('not-started');
    tick(RACE_DEFAULT.countdownMs);
    lobby.handle(a.conn, { t: 'move', seen: 1, move });
    expect(a.last('step')!.step).toMatchObject({ t: 'move', p: 0 });
    // Both players can move without waiting for each other.
    lobby.handle(b.conn, { t: 'move', seen: 2, move: (copyOf(b) as RaceMatch).boards[1].findValidMove()! });
    expect(b.last('step')!.step).toMatchObject({ t: 'move', p: 1 });
    expect(copyOf(a).hash()).toBe(copyOf(b).hash());
  });

  it("ends the race on the server's clock", () => {
    const { a, b, tick } = startPair('race');
    tick(RACE_DEFAULT.countdownMs + RACE_DEFAULT.timeLimitMs);
    expect(a.last('step')!.step).toEqual({ t: 'end' });
    expect(copyOf(b).over).toBe(true);
  });

  it("bounds a move's time in its chain by the server's clock, and closes a chain on rest", () => {
    const { lobby, a, b, tick } = startPair('race');
    tick(RACE_DEFAULT.countdownMs);
    const first = (copyOf(a) as RaceMatch).boards[0].findValidMove()!;
    lobby.handle(a.conn, { t: 'move', seen: 1, move: first });
    // 100 ms later on the server's clock, a move claiming 1000 ms into the chain: too far ahead.
    tick(100);
    const join = (at: number) => {
      const m = copyOf(a) as RaceMatch;
      const mv = m.boards[0].validMoves().find((v) => m.submit(0, { ...v, at }).ok);
      if (mv) lobby.handle(a.conn, { t: 'move', seen: 1, move: { ...mv, at } });
      return mv;
    };
    expect(join(100 + AT_AHEAD_MS + 150)).toBeDefined();
    expect(a.last('refused')!.reason).toBe('time');
    // One at the time the server has seen pass joins the chain.
    const steps = a.got.filter((m) => m.t === 'step').length;
    if (join(120)) expect(a.got.filter((m) => m.t === 'step').length).toBe(steps + 1);
    lobby.handle(a.conn, { t: 'rest', seen: 1 });
    expect(a.last('step')!.step).toMatchObject({ t: 'rest', p: 0 });
    expect(copyOf(b).hash()).toBe(copyOf(a).hash());
    expect((copyOf(b) as RaceMatch).scores[0]).toBeGreaterThan(0);
    // A rest with no chain open is refused.
    lobby.handle(a.conn, { t: 'rest', seen: 1 });
    expect(a.last('refused')!.reason).toBe('invalid');
  });

  it('tells a returning phone how far into the race the clock is', () => {
    const { lobby, b, room, tick } = startPair('race');
    tick(5000);
    const b2 = phone();
    lobby.handle(b2.conn, { t: 'join', room, name: 'Bo', token: b.last('joined')!.token });
    expect(b2.last('joined')!.elapsed).toBe(5000);
  });
});

describe('messages from phones', () => {
  it('drops malformed messages, trims names, and leaves out an unknown mode', () => {
    expect(parseClientMsg('nope')).toBeNull();
    expect(parseClientMsg('{"t":"move","seen":1,"move":{"a":{"x":1},"b":{"x":1,"y":2}}}')).toBeNull();
    expect(parseClientMsg('{"t":"move","seen":-1,"move":{"a":{"x":1,"y":1},"b":{"x":1,"y":2}}}')).toBeNull();
    expect(parseClientMsg('{"t":"hack"}')).toBeNull();
    expect(parseClientMsg('{"t":"rest","seen":"x"}')).toBeNull();
    expect(parseClientMsg('{"t":"move","seen":1,"move":{"a":{"x":1,"y":1},"b":{"x":1,"y":2},"at":-5}}')).toBeNull();
    expect(parseClientMsg('{"t":"move","seen":1,"move":{"a":{"x":1,"y":1},"b":{"x":1,"y":2},"at":40}}')).toMatchObject({ move: { at: 40 } });
    expect(parseClientMsg(JSON.stringify({ t: 'create', name: '   A very long player name indeed ' }))).toEqual({ t: 'create', name: 'A very long play' });
    expect(parseClientMsg(JSON.stringify({ t: 'create', name: 'x', mode: 'race' }))).toMatchObject({ mode: 'race' });
    expect(parseClientMsg(JSON.stringify({ t: 'create', name: 'x', mode: 'chess' }))).not.toHaveProperty('mode');
    expect(parseClientMsg(JSON.stringify({ t: 'join', room: 'abcd', name: 'x' }))).toMatchObject({ room: 'ABCD' });
  });
});

describe("lobby: the game server's log", () => {
  it('logs refused moves with how far behind the mover was, drops, the phones\' reports and each match', () => {
    const { clock, tick } = fakeClock();
    const lobby = new Lobby(clock);
    const events: Record<string, unknown>[] = [];
    lobby.log = (e) => events.push(e);
    const a = phone();
    const b = phone();
    const rtt = { avg: 120, max: 300, n: 4 };
    lobby.handle(a.conn, { t: 'create', name: 'Ann', mode: 'scramble' });
    lobby.handle({ ...b.conn, rtt: () => rtt } as Conn, { t: 'join', room: a.last('joined')!.room, name: 'Bo' });
    tick(SCRAMBLE_DEFAULT.countdownMs + 10);
    // Both move on the board as it was after 'go' (seen 1): the second one crossed the first.
    const board = copyOf(a).board(0);
    const moves = board.validMoves();
    const first = { ...moves[0], saw: sawOf(board, moves[0]) };
    lobby.handle(a.conn, { t: 'move', seen: 1, move: first });
    lobby.handle(a.conn, { t: 'move', seen: 1, move: first });
    const refused = events.find((e) => e.ev === 'refused')!;
    expect(refused).toMatchObject({ mode: 'scramble', seat: 0, behind: 1 });
    lobby.handle(a.conn, { t: 'report', ...emptyReport(), busy: 3, notYet: 1, theirs: 5, lagMs: 600, lagMax: 400, ownPlayMs: 9000 });
    expect(events.find((e) => e.ev === 'touches')).toMatchObject({ seat: 0, busy: 3, notYet: 1, resyncs: 0, theirs: 5, lagMs: 600, lagMax: 400, ownPlayMs: 9000 });
    expect(events.find((e) => e.ev === 'touches')).not.toHaveProperty('t');
    lobby.handle(a.conn, { t: 'forfeit' });
    const end = events.find((e) => e.ev === 'match') as { players: { moves: number; refused: Record<string, number>; crossed: number; rtt: unknown }[]; forfeit: boolean; winner: number };
    expect(end.forfeit).toBe(true);
    expect(end.winner).toBe(1);
    expect(end.players[0]).toMatchObject({ moves: 1, crossed: 1 });
    expect(Object.values(end.players[0].refused).reduce((x, y) => x + y, 0)).toBe(1);
    expect(end.players[1].rtt).toEqual(rtt);
    lobby.disconnect(a.conn);
    expect(events.at(-1)).toMatchObject({ ev: 'dropped', seat: 0, playing: false });
    // Bad values read as 0, and so do the fields an older phone doesn't send.
    expect(parseClientMsg(JSON.stringify({ t: 'report', busy: -2, offline: 'x', notYet: 2.5, lagMax: 300 }))).toEqual({ t: 'report', ...emptyReport(), lagMax: 300 });
  });
});

describe('lobby: counts for whoever runs the server', () => {
  it('counts a shared-link join through to the end of the game, and a rematch', () => {
    const { clock, tick } = fakeClock();
    const lobby = new Lobby(clock);
    const a = phone();
    const b = phone();
    lobby.handle(a.conn, { t: 'create', name: 'Ann', mode: 'race' });
    const room = a.last('joined')!.room;
    lobby.handle(b.conn, { t: 'join', room, name: 'Bo', via: 'link' });
    const s = lobby.stats;
    expect(s.get('swap_duel_rooms_created_total', { mode: 'race' })).toBe(1);
    expect(s.get('swap_duel_joins_total', { mode: 'race', via: 'link' })).toBe(1);
    expect(s.get('swap_duel_matches_started_total', { mode: 'race', via: 'link' })).toBe(1);
    tick(RACE_DEFAULT.countdownMs + RACE_DEFAULT.timeLimitMs);
    expect(s.get('swap_duel_matches_finished_total', { mode: 'race', via: 'link' })).toBe(1);
    // A reconnect is a rejoin, not a second join.
    lobby.handle(phone().conn, { t: 'join', room, name: 'Bo', token: b.last('joined')!.token });
    expect(s.get('swap_duel_rejoins_total')).toBe(1);
    expect(s.get('swap_duel_joins_total', { mode: 'race', via: 'link' })).toBe(1);
    lobby.handle(a.conn, { t: 'pick', mode: 'race' });
    lobby.handle(b.conn, { t: 'pick', mode: 'race' });
    expect(s.get('swap_duel_matches_started_total', { mode: 'race', via: 'link' })).toBe(2);
    expect(s.prometheus()).toContain('swap_duel_matches_finished_total{mode="race",via="link"} 1');
  });

  it('counts a typed-code game played to the end once, and refused joins', () => {
    const { lobby, a, b, room } = startPair();
    for (let i = 0; !copyOf(a).over; i++) {
      const local = copyOf(a) as TurnsMatch;
      lobby.handle([a, b][local.turn].conn, { t: 'move', seen: i, move: local.board().findValidMove()! });
    }
    const s = lobby.stats;
    expect(s.get('swap_duel_joins_total', { mode: 'turns', via: 'code' })).toBe(1);
    expect(s.get('swap_duel_matches_finished_total', { mode: 'turns', via: 'code' })).toBe(1);
    lobby.handle(phone().conn, { t: 'join', room, name: 'Cy', via: 'link' });
    lobby.handle(phone().conn, { t: 'join', room: 'ZZZZ', name: 'Cy' });
    expect(s.get('swap_duel_join_failures_total', { reason: 'full', via: 'link' })).toBe(1);
    expect(s.get('swap_duel_join_failures_total', { reason: 'ended', via: 'code' })).toBe(1);
  });

  it('keeps the link flag, and only that value, from a phone', () => {
    expect(parseClientMsg(JSON.stringify({ t: 'join', room: 'abcd', name: 'x', via: 'link' }))).toMatchObject({ via: 'link' });
    expect((parseClientMsg(JSON.stringify({ t: 'join', room: 'abcd', name: 'x', via: 'evil"} 1' })) as { via?: string }).via).toBeUndefined();
  });
});

describe('lobby: Scramble', () => {
  it('times every move itself, joins the chain playing or starts a new one, and ends on the clock', () => {
    const { lobby, a, b, tick } = startPair('scramble');
    expect(a.last('step')!.step).toEqual({ t: 'go' });
    tick(SCRAMBLE_DEFAULT.countdownMs);
    const withSaw = (m: Match, mv: { a: { x: number; y: number }; b: { x: number; y: number } }) => ({ ...mv, saw: sawOf(m.board(0), mv) });
    // Ann's move starts a chain: no time in the step.
    const first = copyOf(a).board(0).findValidMove()!;
    lobby.handle(a.conn, { t: 'move', seen: 1, move: withSaw(copyOf(a), first) });
    expect(a.last('step')!.step).toEqual({ t: 'move', p: 0, move: { a: first.a, b: first.b } });
    // 100 ms later Bo moves on pieces far from it (at rest then): it joins the chain at the server's
    // time, whatever time Bo's phone claimed.
    tick(100);
    const before = copyOf(b);
    // Moves that work on the board as the chain leaves it, away from Ann's: some work at 100 ms too.
    const far = before
      .board(0)
      .validMoves()
      .filter((mv) => [mv.a, mv.b].every((p) => Math.abs(p.x - first.a.x) > 1 && Math.abs(p.x - first.b.x) > 1));
    let joined: Step | undefined;
    for (const mv of far) {
      lobby.handle(b.conn, { t: 'move', seen: 2, move: { ...withSaw(before, mv), at: 99_999 } });
      const last = b.last('step')!.step;
      if (last.t === 'move' && last.p === 1) {
        joined = last;
        break;
      }
    }
    expect(joined).toMatchObject({ t: 'move', p: 1, move: { at: 100 } });
    // Long after the chain played out, a move starts a new one.
    tick(10_000);
    const later = copyOf(a);
    const mv = later.board(0).findValidMove()!;
    lobby.handle(a.conn, { t: 'move', seen: 3, move: withSaw(later, mv) });
    expect(a.last('step')!.step).toEqual({ t: 'move', p: 0, move: { a: mv.a, b: mv.b } });
    // A move naming pieces that aren't there is refused, and the phones agree.
    lobby.handle(b.conn, { t: 'move', seen: 4, move: { ...mv, saw: [-5, -6] } });
    expect(b.last('refused')!.reason).toBe('moved');
    expect(copyOf(a).hash()).toBe(copyOf(b).hash());
    tick(SCRAMBLE_DEFAULT.timeLimitMs);
    expect(b.last('step')!.step).toEqual({ t: 'end' });
    expect(copyOf(b).over).toBe(true);
  });

  it("drops a malformed saw rather than the move", () => {
    const m = parseClientMsg(JSON.stringify({ t: 'move', seen: 1, move: { a: { x: 0, y: 0 }, b: { x: 1, y: 0 }, saw: ['x', 2] } }));
    expect(m).toEqual({ t: 'move', seen: 1, move: { a: { x: 0, y: 0 }, b: { x: 1, y: 0 } } });
  });
});
