import { describe, expect, it } from 'vitest';
import { Board } from '../src/logic/board';
import { Engine } from '../src/logic/engine';
import { Game } from '../src/logic/game';
import type { LevelDef } from '../src/logic/levels';
import { Rng } from '../src/logic/rng';
import { boardFrom, events } from './helpers';
import { makeMove } from '../scripts/sim';

const MEADOW: LevelDef = {
  id: 997,
  name: 'Test Meadow',
  moves: 30,
  colors: 5,
  layout: ['.....', '.....', 'bgg..', '.....', '..g..'],
  goals: [{ type: 'bloom' }],
  stars: [0, 1, 2],
};

const bloomAt = (b: Board, x: number, y: number) => b.cells[y][x].bloom;

describe('meadow tiles', () => {
  it('layout `g` is bare meadow and `b` in bloom; the goal counts the bare ones', () => {
    const b = Board.fromLayout(MEADOW.layout, 5, new Rng(1));
    expect(bloomAt(b, 0, 2)).toBe(2);
    expect(bloomAt(b, 1, 2)).toBe(1);
    expect(b.cells[2][1].piece?.kind).toBe('gem');
    expect(new Game(MEADOW, 1).goals[0]).toMatchObject({ kind: { type: 'bloom' }, target: 3, left: 3 });
  });

  it('a match that touches bloom brings its bare tiles into bloom', () => {
    const b = boardFrom(['01234', '12341', '01103', '23402', '34013']);
    b.cells[2][0].bloom = 2;
    b.cells[2][1].bloom = 1;
    b.cells[2][2].bloom = 1;
    b.cells[3][2].bloom = 1; // beside the match, not in it
    // (0,1) down into (0,2): 1 1 1 across x 0..2 of row 2.
    const r = new Engine(b).swap({ x: 0, y: 1 }, { x: 0, y: 2 })!;
    expect(r.stats.blooms).toBe(2);
    expect(events(r.phases).filter((e) => e.type === 'bloom')).toHaveLength(2);
    expect([bloomAt(b, 1, 2), bloomAt(b, 2, 2), bloomAt(b, 3, 2)]).toEqual([2, 2, 0]);
    expect(bloomAt(b, 2, 3)).toBe(1);
  });

  it('a match that touches no bloom changes nothing', () => {
    const b = boardFrom(['01234', '12341', '01103', '23402', '34013']);
    b.cells[2][1].bloom = 1;
    b.cells[2][2].bloom = 1;
    b.cells[3][0].bloom = 2; // under the match, not in it
    const r = new Engine(b).swap({ x: 0, y: 1 }, { x: 0, y: 2 })!;
    expect(r.stats.blooms).toBe(0);
    expect(bloomAt(b, 1, 2)).toBe(1);
  });

  it('a blast never spreads bloom', () => {
    const b = boardFrom(['01234', '12340', 'h1012', '23401', '34013']);
    b.cells[2][1].bloom = 2;
    b.cells[2][2].bloom = 1;
    const r = new Engine(b).tap({ x: 0, y: 2 })!;
    expect(r.stats.blooms).toBe(0);
    expect(bloomAt(b, 2, 2)).toBe(1);
  });

  it('spreads on the clock too, and the last bare tile wins', () => {
    const lvl: LevelDef = { ...MEADOW, layout: ['.....', '.....', 'bgg..', '.....', '.....'] };
    const g = new Game(lvl, 3);
    const rows = ['01234', '12341', '01103', '23402', '34013'];
    for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) g.board.cells[y][x].piece = g.board.newPiece('gem', Number(rows[y][x]));
    const t = makeMove(g, { x: 0, y: 1 }, { x: 0, y: 2 });
    expect(t).not.toBeNull();
    expect(t!.stats.blooms).toBe(2);
    expect(g.goals[0].left).toBe(0);
    expect(g.status).toBe('won');
  });
});
