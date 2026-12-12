import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { setFullLooks } from '../src/logic/clock';
import { Game } from '../src/logic/game';
import { LEVELS } from '../src/logic/levels';
import { MODES } from '../src/logic/matches';
import { closeChain, sawOf, type Mode } from '../src/logic/modes';
import { Rng } from '../src/logic/rng';

/**
 * Levels with moves and tray drops joining chains at random times, and all three two-player modes with
 * moves at random times, as one hash of every timeline and board they make.
 */
function playAll(): string {
  const h = createHash('sha1');
  const feed = (x: unknown) => h.update(JSON.stringify(x) + '\n');
  for (const level of LEVELS.filter((_, i) => i % 3 === 0)) {
    const g = new Game(level, 1000 + level.id);
    const rng = new Rng(level.id);
    for (let chain = 0; chain < 25 && g.status === 'playing'; chain++) {
      const valid = g.board.validMoves();
      if (!valid.length) break;
      const first = rng.pick(valid);
      let turn = g.moveAt(first.a, first.b, null);
      feed(turn);
      let last = 0;
      for (let k = 0; k < 3 && turn?.phases[0]?.times && g.status === 'playing'; k++) {
        const end = turn.phases[0].times.at(-1) ?? 0;
        if (end <= last) break;
        const t = last + 1 + rng.int(end - last);
        const next =
          rng.next() < 0.15
            ? g.boostAt(rng.pick(['propeller', 'rocket', 'bomb', 'orb'] as const), t)
            : rng
                .shuffle([...g.board.validMoves()])
                .slice(0, 12)
                .map((m) => g.moveAt(m.a, m.b, t))
                .find((r) => r?.phases[0]?.times);
        feed(next);
        if (!next?.phases[0]?.times) continue;
        turn = next;
        last = t;
      }
      feed(g.endChain());
      feed(g.board.cells);
    }
    feed([level.id, g.status, g.score, g.movesLeft, g.coins]);
  }
  for (const mode of ['turns', 'race', 'scramble'] as Mode[]) {
    for (let seed = 1; seed <= 4; seed++) {
      const m = MODES[mode](seed, (seed % 2) as 0 | 1);
      const rng = new Rng(seed + 77);
      if (m.clock) m.apply({ t: 'go' });
      let sinceGo = 0;
      const at: [number, number] = [0, 0];
      for (let i = 0; i < 60 && !m.over; i++) {
        const p = (mode === 'turns' ? ((m as { turn?: 0 | 1 }).turn ?? i % 2) : rng.int(2)) as 0 | 1;
        const board = m.board(p);
        const valid = board.validMoves();
        if (!valid.length) break;
        const mv = rng.pick(valid);
        const move: { a: typeof mv.a; b: typeof mv.b; saw: [number, number]; at?: number } = { ...mv, saw: sawOf(board, mv) };
        if (mode === 'race') {
          if (rng.next() < 0.3) feed(closeChain(m, p));
          if (m.chainOpen?.(p)) move.at = at[p] += 50 + rng.int(900);
          else at[p] = 0;
        }
        sinceGo += mode === 'scramble' ? 50 + rng.int(1500) : 0;
        try {
          feed(m.submit(p, move, m.log.length, mode === 'scramble' ? sinceGo : undefined));
        } catch (e) {
          feed(`threw ${(e as Error).message}`);
        }
      }
      if (mode === 'race') for (const p of [0, 1] as const) feed(closeChain(m, p));
      feed([mode, seed, m.scores, m.log.length, m.hash()]);
    }
  }
  return h.digest('hex');
}

describe('clock looks', () => {
  it('looking only at changed columns plays exactly what looking everywhere plays', () => {
    const quick = playAll();
    setFullLooks(true);
    try {
      expect(playAll()).toBe(quick);
    } finally {
      setFullLooks(false);
    }
  }, 30_000);
});
