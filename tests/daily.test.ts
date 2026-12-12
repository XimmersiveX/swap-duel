import { describe, expect, it } from 'vitest';
import { replay } from '../src/logic/challenge';
import { DAILY_FIRST, DAILY_LAST, dailyBoard, dayAt } from '../src/logic/daily';
import { Game } from '../src/logic/game';
import { LEVELS } from '../src/logic/levels';
import { Lobby } from '../src/net/lobby';
import { Presence } from '../src/net/presence';
import { parseClientMsg } from '../src/net/protocol';
import { bestMove, makeMove } from '../scripts/sim';
import { A, B, phone } from './helpers';

/** A try at `day`'s board as the phone plays it (scripts/sim.ts makeMove, on the clock): `moves` moves at most. */
function tryAt(day: string, moves: number) {
  const { level, seed } = dailyBoard(day);
  const g = new Game(LEVELS[level - 1], seed, { bare: true });
  for (let i = 0; i < moves && g.status === 'playing'; i++) {
    const m = bestMove(g, seed + 1, true);
    makeMove(g, m.a, m.b, true);
  }
  g.endChain();
  if (g.status === 'won') g.finale();
  return { score: g.score, won: g.status === 'won', steps: [...g.steps] };
}

const msg = (o: object) => parseClientMsg(JSON.stringify(o))!;

// 2026-12-10 18:00 UTC is noon in Chicago; 05:30 UTC on the 11th is still the 10th there.
const NOON = Date.UTC(2026, 11, 10, 18);

describe('daily board', () => {
  it('is the same for a day, another the next, from the first two worlds', () => {
    expect(dailyBoard('2026-12-10')).toEqual(dailyBoard('2026-12-10'));
    expect(dailyBoard('2026-12-10').seed).not.toBe(dailyBoard('2026-12-11').seed);
    const levels = new Set<number>();
    for (let d = 1; d <= 300; d++) levels.add(dailyBoard(`2026-01-${d}`).level);
    expect(Math.min(...levels)).toBe(DAILY_FIRST);
    expect(Math.max(...levels)).toBe(DAILY_LAST);
  });

  it('turns at midnight in Chicago', () => {
    expect(dayAt(NOON)).toBe('2026-12-10');
    expect(dayAt(Date.UTC(2026, 11, 11, 5, 30))).toBe('2026-12-10');
    expect(dayAt(Date.UTC(2026, 11, 11, 6, 1))).toBe('2026-12-11');
  });

  function setup() {
    let now = NOON;
    const presence = new Presence(new Lobby(), (s) => `h:${s}`, () => now, 'rules1');
    const a = phone();
    const b = phone();
    presence.hello(a.conn, A.id, A.secret, 'Ann');
    presence.hello(b.conn, B.id, B.secret, 'Bo');
    presence.watch(a.conn, [B.id]);
    presence.watch(b.conn, [A.id]);
    return { presence, a, b, set: (ms: number) => (now = ms), later: (ms: number) => (now += ms) };
  }

  it('a try is replayed, the best of three counts, and friends see the standings', () => {
    const { presence, a, b, later } = setup();
    const day = '2026-12-10';
    const first = a.last('daily')!.board;
    expect(first).toMatchObject({ day, ...dailyBoard(day), left: 3, rows: [] });

    const good = tryAt(day, 12);
    const poor = tryAt(day, 2);
    // The phone's own count is what the server finds.
    expect(replay({ ...dailyBoard(day), steps: good.steps })).toEqual({ score: good.score, won: good.won });

    presence.handle(a.conn, msg({ t: 'daily', day, steps: poor.steps, rules: 'rules1' }));
    expect(a.last('daily')!.board).toMatchObject({ left: 2, rows: [{ id: A.id, name: 'Ann', score: poor.score }] });
    // Bo watches Ann: he sees it too, with his own tries untouched.
    expect(b.last('daily')!.board).toMatchObject({ left: 3, rows: [{ id: A.id, score: poor.score }] });

    presence.handle(b.conn, msg({ t: 'daily', day, steps: good.steps, rules: 'rules1' }));
    expect(a.last('daily')!.board.rows.map((r) => r.id)).toEqual([B.id, A.id]);

    later(1000); // (at most 3 replays a second)
    presence.handle(a.conn, msg({ t: 'daily', day, steps: good.steps, rules: 'rules1' }));
    presence.handle(a.conn, msg({ t: 'daily', day, steps: poor.steps, rules: 'rules1' }));
    // Best counts: the good one stays.
    expect(a.last('daily')!.board).toMatchObject({ left: 0 });
    expect(a.last('daily')!.board.rows.find((r) => r.id === A.id)!.score).toBe(good.score);
    presence.handle(a.conn, msg({ t: 'daily', day, steps: good.steps, rules: 'rules1' }));
    expect(a.last('error')?.message).toMatch(/already had your 3 tries/);

    // A page on other rules played another board.
    presence.handle(b.conn, msg({ t: 'daily', day, steps: good.steps, rules: 'old' }));
    expect(b.last('outdated')).toBeTruthy();
  });

  it('a made-up run is refused; a stranger is not shown', () => {
    const { presence, a } = setup();
    const c = phone();
    const C = { id: 'c'.repeat(32), secret: '3'.repeat(32) };
    presence.hello(c.conn, C.id, C.secret, 'Cy');
    const day = '2026-12-10';
    presence.handle(c.conn, msg({ t: 'daily', day, steps: [[0, 0, 0, 0, null]], rules: 'rules1' }));
    expect(c.last('error')?.message).toMatch(/could not be checked/);
    presence.handle(c.conn, msg({ t: 'daily', day, steps: tryAt(day, 2).steps, rules: 'rules1' }));
    presence.handle(a.conn, msg({ t: 'daily-get' }));
    expect(a.last('daily')!.board.rows).toEqual([]);
  });

  it('a try from before midnight counts for its day a little after; yesterday shows; older days go', () => {
    const { presence, a, set } = setup();
    const steps = tryAt('2026-12-10', 3).steps;
    // 00:10 on the 11th in Chicago.
    set(Date.UTC(2026, 11, 11, 6, 10));
    presence.handle(a.conn, msg({ t: 'daily', day: '2026-12-10', steps, rules: 'rules1' }));
    expect(a.last('error')).toBeUndefined();
    const board = a.last('daily')!.board;
    expect(board).toMatchObject({ day: '2026-12-11', left: 3, rows: [], yesterday: { day: '2026-12-10', level: dailyBoard('2026-12-10').level } });
    // An hour later, too late.
    set(Date.UTC(2026, 11, 11, 7, 10));
    presence.handle(a.conn, msg({ t: 'daily', day: '2026-12-10', steps, rules: 'rules1' }));
    expect(a.last('error')?.message).toMatch(/over/);
    // Days on, saved and brought back: the last day anyone played still shows as the one before.
    set(Date.UTC(2026, 11, 13, 18));
    const saved = presence.daily.save();
    const again = new Presence(new Lobby(), (s) => `h:${s}`, () => Date.UTC(2026, 11, 13, 18), 'rules1');
    again.daily.restore(saved);
    expect(again.daily.viewFor(A.id, []).yesterday).toMatchObject({ day: '2026-12-10' });
  });
});
