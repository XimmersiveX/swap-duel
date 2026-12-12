import { describe, expect, it } from 'vitest';
import { Board } from '../src/logic/board';
import { Engine } from '../src/logic/engine';
import { Game } from '../src/logic/game';
import type { LevelDef } from '../src/logic/levels';
import { Rng } from '../src/logic/rng';
import { boardFrom, events } from './helpers';
import { makeMove } from '../scripts/sim';

const SUNS: LevelDef = {
  id: 998,
  name: 'Test Light',
  moves: 30,
  colors: 5,
  layout: ['........', '........', '..s.....', '........', '.....s..', '........', '........', '........', '........'],
  goals: [{ type: 'sun' }],
  stars: [0, 1, 2],
};

const sunAt = (b: Board, x: number, y: number) => b.cells[y][x].sun;

describe('sun tiles', () => {
  it('a layout `s` is a dark sun tile under a gem', () => {
    const b = Board.fromLayout(SUNS.layout, 5, new Rng(1));
    expect(b.cells[2][2]).toMatchObject({ sun: 1, crate: 0 });
    expect(b.cells[2][2].piece?.kind).toBe('gem');
    expect(new Game(SUNS, 1).goals[0]).toMatchObject({ kind: { type: 'sun' }, target: 2, left: 2 });
  });

  it('a match over a sun tile does not light it', () => {
    const b = boardFrom(['01234', '12341', '01103', '23402', '34013']);
    b.cells[2][1].sun = 1;
    // (0,1) down into (0,2): 1 1 1 across x 0..2 of row 2, over the tile at x 1.
    const r = new Engine(b).swap({ x: 0, y: 1 }, { x: 0, y: 2 })!;
    expect(r.stats.suns).toBe(0);
    expect(events(r.phases).some((e) => e.type === 'sun')).toBe(false);
    expect(sunAt(b, 1, 2)).toBe(1);
  });

  it('a rocket lights the tiles in its line, and only once', () => {
    const b = boardFrom(['01234', '12340', 'h1012', '23401', '34013']);
    b.cells[2][3].sun = 1;
    b.cells[3][3].sun = 1;
    const r = new Engine(b).tap({ x: 0, y: 2 })!;
    expect(events(r.phases)).toContainEqual(expect.objectContaining({ type: 'sun', at: { x: 3, y: 2 } }));
    expect(r.stats.suns).toBe(1);
    expect(sunAt(b, 3, 2)).toBe(2);
    expect(sunAt(b, 3, 3)).toBe(1);
  });

  it('a power-up on the tile lights it when it goes off', () => {
    const b = boardFrom(['01234', '12340', '0b012', '23401', '34013']);
    b.cells[2][1].sun = 1;
    const r = new Engine(b).tap({ x: 1, y: 2 })!;
    expect(r.stats.suns).toBe(1);
  });

  it('lights on the clock too, and lighting the last tile wins', () => {
    const lvl: LevelDef = { ...SUNS, goals: [{ type: 'sun' }] };
    const g = new Game(lvl, 3);
    // Put a rocket beside the first tile's row and fire it by hand: the clock path lights tiles too.
    g.board.cells[2][0].piece = g.board.newPiece('rocketH');
    g.board.cells[4][0].piece = g.board.newPiece('rocketH');
    const t = makeMove(g, { x: 0, y: 2 }, { x: 0, y: 2 });
    expect(t).not.toBeNull();
    expect(t!.stats.suns).toBe(1);
    expect(g.goals[0].left).toBe(1);
    makeMove(g, { x: 0, y: 4 }, { x: 0, y: 4 });
    expect(g.goals[0].left).toBe(0);
    expect(g.status).toBe('won');
  });
});
