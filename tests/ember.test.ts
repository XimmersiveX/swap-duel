import { describe, expect, it } from 'vitest';
import { Board } from '../src/logic/board';
import { Engine } from '../src/logic/engine';
import { Game } from '../src/logic/game';
import { LEVELS, type LevelDef } from '../src/logic/levels';
import { Rng } from '../src/logic/rng';
import { boardFrom, events, picture } from './helpers';

const EMBERS: LevelDef = {
  id: 999,
  name: 'Test Fire',
  moves: 30,
  colors: 5,
  layout: ['........', '........', '........', '...e....', '........', '..e..e..', '........', '........', '........'],
  goals: [{ type: 'ember' }],
  stars: [0, 1, 2],
};

/** A fresh game of `level` and the first move the board allows whose outcome passes `test` (null if none). */
function findMove(level: LevelDef, seed: number, test: (embersOut: number) => boolean) {
  for (const { a, b } of new Game(level, seed).board.validMoves()) {
    const t = new Game(level, seed).swap(a, b);
    if (t && !Engine.refused(t) && test(t.stats.embers)) return { a, b };
  }
  return null;
}

const embersOn = (b: Board) => b.cells.flat().filter((c) => c.ember).length;

describe('embers', () => {
  it('a layout `e` is an ember: a one-hit crate cell with no piece', () => {
    const b = Board.fromLayout(EMBERS.layout, 5, new Rng(1));
    const c = b.cells[3][3];
    expect(c).toMatchObject({ crate: 1, ember: 1, piece: null });
    expect(b.open(3, 3)).toBe(false);
  });

  it('a match next to an ember puts it out (an ember, not a crate)', () => {
    const b = boardFrom(['01234', '12341', '0E113', '23402', '34013']);
    // (4,1) down into (4,2) makes 1 1 1 at x 2..4 of row 2, beside the ember at x 1.
    const r = new Engine(b).swap({ x: 4, y: 1 }, { x: 4, y: 2 })!;
    expect(events(r.phases)).toContainEqual(expect.objectContaining({ type: 'ember', at: { x: 1, y: 2 } }));
    expect(r.stats.embers).toBe(1);
    expect(r.stats.crates).toBe(0);
    expect(b.cells[2][1]).toMatchObject({ ember: 0, crate: 0 });
  });

  it('a blast puts an ember out', () => {
    const b = boardFrom(['01234', '12340', 'hE012', '23401', '34013']);
    const r = new Engine(b).tap({ x: 0, y: 2 })!;
    expect(events(r.phases)).toContainEqual(expect.objectContaining({ type: 'ember', at: { x: 1, y: 2 } }));
    expect(r.stats.embers).toBe(1);
  });

  it('spreads only into a plain gem: never a power-up, a moon or a frozen gem', () => {
    // Around the ember at (2,2): a rocket above, a bomb left, an orb below, a plain gem right.
    const b = boardFrom(['01234', '12h40', '2bE03', '34o12', '40123']);
    const r = new Engine(b).spread({ x: 2, y: 2 });
    expect(events(r.phases)[0]).toMatchObject({ type: 'spread', from: { x: 2, y: 2 }, at: { x: 3, y: 2 } });
    expect(picture(b)[2]).toBe('2bEE3');

    const c = boardFrom(['01234', '12h40', '2bE03', '34o12', '40123']);
    c.cells[1][2].piece = c.newPiece('moon');
    c.cells[2][3].frost = 1;
    expect(new Engine(c).spread({ x: 2, y: 2 }).phases).toEqual([]);
    expect(embersOn(c)).toBe(1);
  });

  it('a spread from a cell that is no longer an ember does nothing', () => {
    const b = boardFrom(['012', '120', '201']);
    expect(new Engine(b).spread({ x: 1, y: 1 }).phases).toEqual([]);
  });

  it('a move that puts no ember out lets the glowing one spread, and the goal grows', () => {
    const m = findMove(EMBERS, 7, (out) => out === 0)!;
    const g = new Game(EMBERS, 7);
    const glow = g.glowing;
    expect(glow).not.toBeNull();
    const t = g.swap(m.a, m.b)!;
    const spread = events(t.phases).find((e) => e.type === 'spread');
    expect(spread).toMatchObject({ from: glow });
    expect(embersOn(g.board)).toBe(4);
    expect(g.goals[0]).toMatchObject({ target: 3, left: 4 });
    expect(g.glowing).not.toBeNull();
  });

  it('a move that puts one out stops the spread that turn', () => {
    const m = findMove(EMBERS, 7, (out) => out > 0)!;
    const g = new Game(EMBERS, 7);
    const t = g.swap(m.a, m.b)!;
    expect(events(t.phases).some((e) => e.type === 'spread')).toBe(false);
    expect(g.goals[0].left).toBe(3 - t.stats.embers);
  });

  it('on the clock, a chain that puts the glowing ember out has the next one glow (not the dead cell)', () => {
    // Moves at rest through the client's calls (moveAt, then endChain), until one puts the glowing ember out.
    let checked = 0;
    for (let seed = 1; seed <= 40 && !checked; seed++) {
      const g = new Game(EMBERS, seed);
      for (let i = 0; i < 20 && g.status === 'playing' && !checked; i++) {
        const glow = g.glowing!;
        const move = g.board.findValidMove();
        if (!move || !g.moveAt(move.a, move.b, null)?.phases[0]?.times) break;
        g.endChain();
        if (g.status !== 'playing' || g.board.cells[glow.y][glow.x].ember) continue;
        expect(g.glowing && g.board.cells[g.glowing.y][g.glowing.x].ember).toBeTruthy();
        checked++;
      }
    }
    expect(checked).toBe(1);
  });

  it('is deterministic: the same seed and moves give the same board and glow', () => {
    const play = () => {
      const g = new Game(EMBERS, 11);
      for (let i = 0; i < 8 && g.status === 'playing'; i++) {
        const move = g.board.findValidMove();
        if (!move) break;
        g.swap(move.a, move.b);
      }
      return { pic: picture(g.board), glow: g.glowing, left: g.goals[0].left };
    };
    const first = play();
    expect(play()).toEqual(first);
  });

  it('a level without embers never glows and leaves the rng alone', () => {
    const g = new Game(LEVELS[0], 5);
    const b = Board.fromLayout(LEVELS[0].layout, LEVELS[0].colors, new Rng(5));
    expect(g.glowing).toBeNull();
    expect(g.board.rng.state).toBe(b.rng.state);
  });

  it('embers are not counted as crates for a crate goal', () => {
    const level: LevelDef = { ...EMBERS, layout: ['cc......', ...EMBERS.layout.slice(1)], goals: [{ type: 'crate' }, { type: 'ember' }] };
    const g = new Game(level, 3);
    expect(g.goals.map((x) => x.target)).toEqual([2, 3]);
  });

  it('in the top two rows spreads only into the corners: two cells each side on top, one on the next row', () => {
    // Ember at (1,0): beside it (0,0) and (2,0) on top and (1,1) below; only (0,0) is allowed.
    const b = boardFrom(['0E123', '12340', '23401', '34012', '40123']);
    for (let i = 0; i < 20; i++) new Engine(b).spread({ x: 1, y: 0 });
    expect(picture(b).map((r) => r.replace(/[^E]/g, '.')).slice(0, 2)).toEqual(['EE...', '.....']);
    // Ember at (0,1): beside it (0,0) above, (1,1) right, (0,2) below; (1,1) is never allowed.
    const c = boardFrom(['01234', 'E2340', '23401', '34012', '40123']);
    for (let i = 0; i < 20; i++) new Engine(c).spread({ x: 0, y: 1 });
    expect(picture(c)[1][1]).not.toBe('E');
  });

  it('no ember level starts an ember outside the top rows\' corners', () => {
    for (const level of LEVELS) {
      level.layout.slice(0, 2).forEach((row, y) =>
        [...row].forEach((ch, x) => {
          if (ch === 'e') expect(Math.min(x, row.length - 1 - x), `L${level.id} (${x},${y})`).toBeLessThan(2 - y);
        }),
      );
    }
  });
});
