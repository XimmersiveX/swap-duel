import { describe, expect, it } from 'vitest';
import { beats, replay } from '../src/logic/challenge';
import { Game } from '../src/logic/game';
import { LEVELS } from '../src/logic/levels';
import { Lobby } from '../src/net/lobby';
import { Presence } from '../src/net/presence';
import { bestMove, makeMove } from '../scripts/sim';
import { Challenges } from '../src/net/challenges';
import { parseClientMsg, type ServerMsg } from '../src/net/protocol';
import { A, B, phone } from './helpers';

/**
 * Plays a level the way the client does on the clock (scripts/sim.ts makeMove): a move as a new
 * chain, and every third chain a second move joining it 250 ms in. The run is what Game recorded.
 */
function play(levelId: number, seed: number, maxMoves = 200) {
  const g = new Game(LEVELS[levelId - 1], seed);
  for (let i = 0; i < maxMoves && g.status === 'playing' && g.board.validMoves().length; i++) {
    const m = bestMove(g, seed + 1, true);
    if (i % 3) {
      makeMove(g, m.a, m.b, true);
      continue;
    }
    // As clockMove then playChain, with a second move (if its pieces are at rest then) before the chain ends.
    const turn = g.moveAt(m.a, m.b, null);
    if (!turn?.phases[0]?.times) continue;
    const n = g.board.findValidMove();
    if (n && g.status === 'playing') g.moveAt(n.a, n.b, 250);
    g.endChain();
  }
  g.endChain();
  if (g.status === 'won') g.finale();
  return { g, run: { level: levelId, seed, steps: [...g.steps] } };
}

describe('challenge runs', () => {
  it('replaying a recorded run gives the score the player got', () => {
    let checked = 0;
    let wins = 0;
    let joined = 0;
    for (const id of [1, 20, 49]) {
      for (const seed of [3]) {
        const { g, run } = play(id, seed);
        expect(replay(run)).toEqual({ score: g.score, won: g.status === 'won' });
        checked++;
        if (g.status === 'won') wins++;
        joined += run.steps.filter((x) => x !== 'r' && x[4] !== null).length;
      }
    }
    expect(checked).toBe(3);
    // Won runs too (the end-of-level show counted), not only lost ones.
    expect(wins).toBeGreaterThan(0);
    // Moves that joined a chain mid-way too.
    expect(joined).toBeGreaterThan(0);
  }, 30_000);

  it('a run with a move that cannot be made, or on no such level, is refused', () => {
    const { run } = play(1, 5);
    expect(replay({ ...run, steps: [[0, 0, 0, 0, null], ...run.steps] })).toBeNull();
    expect(replay({ ...run, level: 999 })).toBeNull();
  });

  it('a win beats a loss, then the higher score', () => {
    expect(beats({ won: true, score: 10 }, { won: false, score: 900 })).toBe(true);
    expect(beats({ won: true, score: 10 }, { won: true, score: 900 })).toBe(false);
    expect(beats({ won: true, score: 10 }, { won: true, score: 10 })).toBe(false);
  });
});

/** A won run of level 1 (the bot wins it with these seeds). */
function wonRun() {
  for (let seed = 1; seed < 50; seed++) {
    const r = play(1, seed);
    if (r.g.status === 'won') return r;
  }
  throw new Error('no win');
}

describe('challenges on the server', () => {
  function setup() {
    let now = 1_000_000;
    const presence = new Presence(new Lobby(), (s) => `h:${s}`, () => now, 'rules1');
    const a = phone();
    const b = phone();
    presence.hello(a.conn, A.id, A.secret, 'Ann');
    presence.hello(b.conn, B.id, B.secret, 'Bo');
    return { presence, a, b, later: (ms: number) => (now += ms) };
  }

  const msg = (o: object) => parseClientMsg(JSON.stringify(o))!;

  it('a challenge goes to the friend with the replayed score; their answer comes back to both', () => {
    const { presence, a, b, later } = setup();
    const { g, run } = wonRun();
    presence.handle(a.conn, msg({ t: 'challenge', to: B.id, name: 'Bo', level: run.level, seed: run.seed, steps: run.steps, rules: 'rules1' }));
    expect(a.last('challenge-sent')).toEqual({ t: 'challenge-sent', to: B.id, level: 1, score: g.score });
    const got = b.last('challenges')!.list;
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ level: 1, seed: run.seed, mine: false, from: { id: A.id, name: 'Ann' }, score: g.score, won: true });
    expect(got[0].reply).toBeUndefined();
    expect(got[0].left).toBe(3);

    // Bo plays the same board: here, the same moves (a tie).
    presence.handle(b.conn, msg({ t: 'answer', id: got[0].id, steps: run.steps }));
    const back = a.last('challenges')!.list[0];
    expect(back).toMatchObject({ mine: true, reply: { score: g.score, won: true } });
    expect(b.last('challenges')!.list[0]).toMatchObject({ left: 2, reply: { score: g.score } });
    // A worse try (two moves, out of moves short of the win) doesn't take the best's place.
    const worse = play(1, run.seed, 2).run;
    presence.handle(b.conn, msg({ t: 'answer', id: got[0].id, steps: worse.steps }));
    expect(a.last('challenges')!.list[0]).toMatchObject({ reply: { score: g.score, won: true } });
    expect(a.last('challenges')!.list[0].left).toBeUndefined(); // the sender has no tries
    later(1000); // (the server replays at most 3 runs a second)
    presence.handle(b.conn, msg({ t: 'answer', id: got[0].id, steps: worse.steps }));
    expect(b.last('challenges')!.list[0].left).toBe(0);
    // Three is all.
    presence.handle(b.conn, msg({ t: 'answer', id: got[0].id, steps: run.steps }));
    expect(b.last('error')?.message).toMatch(/already had your 3 tries/);

    // Put away by one: gone from their list only; by both: gone.
    presence.handle(a.conn, msg({ t: 'dismiss', id: got[0].id }));
    expect(a.last('challenges')!.list).toHaveLength(0);
    presence.handle(b.conn, msg({ t: 'dismiss', id: got[0].id }));
    expect(presence.challenges!.save()).toHaveLength(0);
  });

  it('an answer saved before there were tries counts as one: two more are left, under the same rules only', () => {
    const { run } = wonRun();
    const sent: ServerMsg[] = [];
    const ch = new Challenges((_, m) => (sent.push(m), true), 'rules1', () => 1_000_000);
    const g = replay(run)!;
    const saved = (id: string, rules: string) => ({ id, level: 1, seed: run.seed, rules, from: { id: A.id, name: 'Ann' }, to: { id: B.id, name: 'Bo' }, made: 1_000_000, ...g, reply: { score: 10, won: false } });
    // (Saved before there were tries: no `tries`.)
    ch.restore([saved('c1', 'rules1'), saved('c0', 'rules0')] as unknown as Parameters<typeof ch.restore>[0]);
    // Made under other rules: kept to be seen, but no more tries (it would be another board).
    expect(ch.listFor(B.id).list.find((c) => c.id === 'c0')!.left).toBe(0);
    expect(ch.answer({ id: B.id, name: 'Bo' }, 'c0', run.steps)).toMatch(/before the game changed/);

    const view = ch.listFor(B.id).list.find((c) => c.id === 'c1')!;
    expect(view.left).toBe(2);
    expect(ch.answer({ id: B.id, name: 'Bo' }, 'c1', run.steps)).toBeNull();
    expect(ch.listFor(A.id).list.find((c) => c.id === 'c1')).toMatchObject({ reply: { score: g.score, won: true } });
    expect(ch.listFor(B.id).list.find((c) => c.id === 'c1')!.left).toBe(1);
  });

  it('turns away a lost level, a made-up run, old rules and a stranger answering', () => {
    const { presence, a, b } = setup();
    const lost = play(1, 1, 2).run; // two moves: not won
    presence.handle(a.conn, msg({ t: 'challenge', to: B.id, name: 'Bo', level: 1, seed: lost.seed, steps: lost.steps, rules: 'rules1' }));
    expect(a.last('error')?.message).toMatch(/won/);
    presence.handle(a.conn, msg({ t: 'challenge', to: B.id, name: 'Bo', level: 1, seed: 1, steps: [[0, 0, 0, 0, null]], rules: 'rules1' }));
    expect(a.last('error')?.message).toMatch(/checked/);
    const { run } = wonRun();
    presence.handle(a.conn, msg({ t: 'challenge', to: B.id, name: 'Bo', level: 1, seed: run.seed, steps: run.steps, rules: 'old' }));
    expect(a.last('outdated')).toBeTruthy();
    presence.handle(a.conn, msg({ t: 'challenge', to: B.id, name: 'Bo', level: 1, seed: run.seed, steps: run.steps, rules: 'rules1' }));
    const id = b.last('challenges')!.list[0].id;
    // Ann can't answer her own challenge.
    presence.handle(a.conn, msg({ t: 'answer', id, steps: run.steps }));
    expect(a.last('error')?.message).toMatch(/gone/);
  });

  it('a friend whose app is closed gets it on their next hello; a week later it is gone', () => {
    const { presence, a, later } = setup();
    const { run } = wonRun();
    presence.handle(a.conn, msg({ t: 'challenge', to: B.id, name: 'Bo', level: 1, seed: run.seed, steps: run.steps, rules: 'rules1' }));
    const b2 = phone();
    presence.hello(b2.conn, B.id, B.secret, 'Bo');
    expect(b2.last('challenges')!.list).toHaveLength(1);
    later(8 * 24 * 60 * 60 * 1000);
    presence.sweep();
    const b3 = phone();
    presence.hello(b3.conn, B.id, B.secret, 'Bo');
    expect(b3.last('challenges')!.list).toHaveLength(0);
  });

  it('a run fits in one message (the server takes 4 KB)', () => {
    const { run } = play(40, 7);
    const json = JSON.stringify({ t: 'challenge', to: B.id, name: 'Somebody Long', level: 40, seed: 4294967295, steps: run.steps, rules: 'x'.repeat(32) });
    expect(json.length).toBeLessThan(4096);
  });
});
