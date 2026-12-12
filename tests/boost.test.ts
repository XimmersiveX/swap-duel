import { describe, expect, it } from 'vitest';
import { isPower } from '../src/logic/board';
import { BOOST_LIMIT, Game } from '../src/logic/game';
import { LEVELS } from '../src/logic/levels';
import type { Pos } from '../src/logic/types';

const level = (id: number) => LEVELS.find((l) => l.id === id)!;

function powers(g: Game): Pos[] {
  const out: Pos[] = [];
  g.board.forEachCell((c, x, y) => {
    if (isPower(c.piece)) out.push({ x, y });
  });
  return out;
}

describe('tray power-ups', () => {
  it('land on a loose gem without costing a move', () => {
    const g = new Game(level(24), 7);
    const before = g.movesLeft;
    const t = g.boost('bomb')!;
    expect(g.movesLeft).toBe(before);
    const ev = t.phases[0].events[0];
    expect(ev.type).toBe('transform');
    if (ev.type !== 'transform') return;
    const c = g.board.cells[ev.at.y][ev.at.x];
    expect(c.piece?.kind).toBe('bomb');
    expect(c.frost).toBe(0);
    expect(g.clean).toBe(false);
  });

  it('land the same on every copy of the board', () => {
    const a = new Game(level(13), 3);
    const b = new Game(level(13), 3);
    expect(a.boost('rocket')!.phases).toEqual(b.boost('rocket')!.phases);
  });

  it('allow only so many of each kind per level', () => {
    const g = new Game(level(5), 1);
    for (let i = 0; i < BOOST_LIMIT; i++) expect(g.boost('propeller')).not.toBeNull();
    expect(g.boost('propeller')).toBeNull();
    expect(g.boost('orb')).not.toBeNull();
  });

  it('often land beside a power-up already there', () => {
    let beside = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const g = new Game(level(5), seed);
      g.boost('bomb');
      const [first] = powers(g);
      g.boost('bomb');
      const second = powers(g).find((p) => p.x !== first.x || p.y !== first.y)!;
      if (Math.abs(first.x - second.x) + Math.abs(first.y - second.y) === 1) beside++;
    }
    // Half the time by the nudge, plus the odd random landing next to it.
    expect(beside).toBeGreaterThan(20);
    expect(beside).toBeLessThan(50);
  });

  it('point a rocket along the line with more blockers', () => {
    // Level 20's rows of frost and ice: a rocket on one of them goes across.
    for (let seed = 1; seed <= 20; seed++) {
      const g = new Game(level(20), seed);
      const t = g.boost('rocket')!;
      const ev = t.phases[0].events[0];
      if (ev.type !== 'transform') throw new Error('no transform');
      let row = 0;
      let col = 0;
      g.board.forEachCell((c, x, y) => {
        const b = c.crate || c.ice || c.frost ? 1 : 0;
        if (y === ev.at.y) row += b;
        if (x === ev.at.x) col += b;
      });
      expect(ev.piece.kind).toBe(col > row ? 'rocketV' : 'rocketH');
    }
  });
});
