import { describe, expect, it } from 'vitest';
import { ENDLESS_STEPS_MAX, replayEndless } from '../src/logic/challenge';
import { ENDLESS, ENDLESS_MOVES_MAX, earned, stageAt, STAGES } from '../src/logic/endless';
import { Game } from '../src/logic/game';
import { REPLAYS_PER_MIN } from '../src/net/challenges';
import { ENDLESS_STEPS_PER_REPLAY } from '../src/net/endless';
import { Lobby } from '../src/net/lobby';
import { Presence } from '../src/net/presence';
import { parseClientMsg } from '../src/net/protocol';
import { bestMove, makeMove } from '../scripts/sim';
import { emptyStats } from '../src/logic/types';
import { A, B, phone } from './helpers';

/**
 * An endless run as the phone plays it (scripts/sim.ts makeMove, on the clock), every fourth chain
 * with a second move joining it 250 ms in; at most `moves` moves. Checks after every chain that an
 * open cell is left empty only under a crate (the refill reaches every other).
 */
function run(seed: number, moves = 400) {
  const g = new Game(ENDLESS, seed, { bare: true });
  let most = g.movesLeft;
  for (let i = 0; i < moves && g.status === 'playing'; i++) {
    const m = bestMove(g, seed + 1, true);
    if (i % 4) makeMove(g, m.a, m.b, true);
    else {
      const turn = g.moveAt(m.a, m.b, null);
      if (turn?.phases[0]?.times) {
        const n = g.board.findValidMove();
        if (n && g.status === 'playing') g.moveAt(n.a, n.b, 250);
        g.endChain();
      }
    }
    most = Math.max(most, g.movesLeft);
    // The board never starves: a cell is left empty only under a crate (until that crate is cleared).
    g.board.forEachCell((c, x, y) => {
      const roofed = g.board.cells.slice(0, y).some((row) => row[x].crate > 0);
      expect(c.hole || c.crate > 0 || !!c.piece || roofed, `empty cell at ${x},${y} with nothing over it`).toBe(true);
    });
  }
  return { g, most, steps: [...g.steps] };
}

const msg = (o: object) => parseClientMsg(JSON.stringify(o))!;

describe('endless', () => {
  it('is never won; moves come back; it climbs the stages and ends out of moves', () => {
    const { g, most, steps } = run(11);
    expect(g.status).toBe('lost');
    expect(g.movesLeft).toBe(0);
    expect(most).toBeGreaterThan(ENDLESS.moves);
    expect(most).toBeLessThanOrEqual(ENDLESS_MOVES_MAX);
    expect(g.stage).toBe(stageAt(g.score));
    expect(g.stage).toBeGreaterThan(0);
    expect(g.board.colors).toBe(STAGES[g.stage].colors);
    // Far longer than a level, well inside what a run may send.
    expect(steps.length).toBeGreaterThan(100);
    expect(steps.length).toBeLessThan(ENDLESS_STEPS_MAX);
  });

  it('earns by the stage the chain began in', () => {
    const s = { ...emptyStats(), powersMade: 2, combos: 1, maxCascade: 4 };
    expect(earned(0, s)).toBe(2 * STAGES[0].power + STAGES[0].combo + STAGES[0].cascade);
    expect(earned(STAGES.length - 1, { ...s, maxCascade: 3 })).toBe(2 * STAGES.at(-1)!.power + STAGES.at(-1)!.combo);
  });

  it('a recorded run replays to its score; a run past the limit is refused', () => {
    const { g, steps } = run(23);
    expect(replayEndless(23, steps)).toBe(g.score);
    expect(replayEndless(24, steps)).not.toBe(g.score);
    expect(msg({ t: 'endless', seed: 23, steps })).toMatchObject({ t: 'endless', seed: 23 });
    expect(parseClientMsg(JSON.stringify({ t: 'endless', seed: 23, steps: Array(ENDLESS_STEPS_MAX + 1).fill('r') }))).toBeNull();
    // The longest run allowed still fits the replay limit's minute.
    expect(Math.ceil(ENDLESS_STEPS_MAX / ENDLESS_STEPS_PER_REPLAY)).toBeLessThanOrEqual(REPLAYS_PER_MIN);
  });

  it('the server keeps each best, and friends see it', () => {
    const presence = new Presence(new Lobby(), (s) => `h:${s}`, () => 0, 'rules1');
    const a = phone();
    const b = phone();
    presence.hello(a.conn, A.id, A.secret, 'Ann');
    presence.hello(b.conn, B.id, B.secret, 'Bo');
    presence.watch(a.conn, [B.id]);
    presence.watch(b.conn, [A.id]);
    expect(a.last('endless')!.board.rows).toEqual([]);

    const short = run(5, 10);
    presence.handle(a.conn, msg({ t: 'endless', seed: 5, steps: short.steps, rules: 'rules1' }));
    expect(a.last('endless')!.board.rows).toEqual([{ id: A.id, name: 'Ann', score: short.g.score }]);
    expect(b.last('endless')!.board.rows).toEqual([{ id: A.id, name: 'Ann', score: short.g.score }]);

    // A worse run later keeps the best.
    const shorter = run(5, 3);
    expect(shorter.g.score).toBeLessThan(short.g.score);
    presence.handle(a.conn, msg({ t: 'endless', seed: 5, steps: shorter.steps, rules: 'rules1' }));
    presence.handle(a.conn, msg({ t: 'endless-get' }));
    expect(a.last('endless')!.board.rows[0].score).toBe(short.g.score);

    presence.handle(b.conn, msg({ t: 'endless', seed: 5, steps: [[0, 0, 0, 0, null]], rules: 'rules1' }));
    expect(b.last('error')?.message).toMatch(/could not be checked/);
    presence.handle(b.conn, msg({ t: 'endless', seed: 5, steps: short.steps, rules: 'old' }));
    expect(b.last('outdated')).toBeTruthy();

    const again = new Presence(new Lobby(), (s) => `h:${s}`, () => 0, 'rules1');
    again.endless.restore(presence.endless.save());
    expect(again.endless.viewFor(B.id, [A.id]).rows).toEqual([{ id: A.id, name: 'Ann', score: short.g.score }]);
  });
});
