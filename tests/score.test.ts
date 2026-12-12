import { expect, it } from 'vitest';
import { samePos } from '../src/logic/board';
import { Game } from '../src/logic/game';
import { LEVELS } from '../src/logic/levels';

it('score popups never add up to more than the score', () => {
  for (const level of LEVELS) {
    const g = new Game(level, 99 + level.id);
    let shown = 0;
    for (let i = 0; i < 12 && g.status === 'playing'; i++) {
      const m = g.hint()!;
      const t = samePos(m.a, m.b) ? g.tap(m.a)! : g.swap(m.a, m.b)!;
      for (const ph of t.phases) for (const e of ph.events) if (e.type === 'score') shown += e.amount;
      expect(shown, `level ${level.id} move ${i}`).toBeLessThanOrEqual(g.score);
    }
  }
});
