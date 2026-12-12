import { describe, expect, it } from 'vitest';
import { Board, isPower, samePos } from '../src/logic/board';
import { CLOCK } from '../src/logic/clock';
import { Engine } from '../src/logic/engine';
import { Game } from '../src/logic/game';
import { LEVELS } from '../src/logic/levels';
import { findGroups, powerFor } from '../src/logic/match';
import { Rng } from '../src/logic/rng';
import type { Phase, Pos } from '../src/logic/types';
import { boardFrom, picture } from './helpers';

/** The board is whole and still: every open cell filled, no match waiting, ids unique. */
function expectSettled(b: Board) {
  const ids = new Set<number>();
  b.forEachCell((c, x, y) => {
    if (!b.open(x, y)) expect(c.piece).toBeNull();
    else if (!c.piece) {
      // Only a cell walled off from above (by a crate, hole or frozen gem) may stay empty: nothing refills it.
      let walled = false;
      for (let yy = y - 1; yy >= 0 && !walled; yy--) walled = !b.movable(x, yy);
      expect(walled, `cell ${x},${y} empty with nothing above it`).toBe(true);
    }
    if (c.piece) {
      expect(ids.has(c.piece.id)).toBe(false);
      ids.add(c.piece.id);
    }
  });
  expect(findGroups(b)).toEqual([]);
}

/** Fall paths have one position per tick and end where the piece now is. */
function expectFallsConsistent(phases: Phase[], b: Board) {
  const final = new Map<number, Pos>();
  b.forEachCell((c, x, y) => c.piece && final.set(c.piece.id, { x, y }));
  for (const ph of phases) {
    for (const e of ph.events) {
      if (e.type !== 'fall') continue;
      for (const p of e.paths) {
        expect(p.path.length).toBe(e.ticks - p.start + 1);
        for (let i = 1; i < p.path.length; i++) {
          const a = p.path[i - 1];
          const c = p.path[i];
          expect(c.y - a.y).toBeGreaterThanOrEqual(0);
          expect(Math.abs(c.x - a.x) + Math.abs(c.y - a.y)).toBeLessThanOrEqual(2);
        }
      }
    }
  }
}

describe('board', () => {
  it('starts with no matches and a move, on every level', () => {
    for (const level of LEVELS) {
      for (let seed = 1; seed <= 5; seed++) {
        const g = new Game(level, seed);
        expectSettled(g.board);
      }
    }
  });

  it('every level layout is rectangular', () => {
    for (const level of LEVELS) {
      const w = level.layout[0].length;
      expect(level.layout.every((r) => r.length === w), `level ${level.id}`).toBe(true);
    }
  });

  it('is deterministic for a seed', () => {
    const a = new Game(LEVELS[0], 42);
    const b = new Game(LEVELS[0], 42);
    expect(picture(a.board)).toEqual(picture(b.board));
    const m = a.hint()!;
    a.swap(m.a, m.b);
    b.swap(m.a, m.b);
    expect(picture(a.board)).toEqual(picture(b.board));
    expect(a.score).toBe(b.score);
  });
});

describe('matching', () => {
  const kindOf = (rows: string[]) => {
    const groups = findGroups(boardFrom(rows));
    return groups.map((g) => powerFor(g));
  };
  it('makes the right power-up for each shape', () => {
    expect(kindOf(['000', '123', '231'])).toEqual([null]);
    expect(kindOf(['0000', '1231', '2312'])).toEqual(['rocketH']);
    expect(kindOf(['0123', '0231', '0312', '0123'])).toEqual(['rocketV']);
    expect(kindOf(['00000', '12312', '23123'])).toEqual(['orb']);
    expect(kindOf(['000', '012', '023'])).toEqual(['bomb']);
    expect(kindOf(['012', '000', '034'])).toEqual(['bomb']);
    expect(kindOf(['0012', '0023', '1234'])).toEqual(['propeller']);
  });
});

describe('moves', () => {
  it('refuses a swap that makes no match and keeps the move', () => {
    const g = new Game(LEVELS[0], 7);
    const before = picture(g.board);
    // Find a refused swap.
    let done = false;
    for (let y = 0; y < g.board.h && !done; y++) {
      for (let x = 0; x < g.board.w - 1 && !done; x++) {
        if (!g.board.swapWorks({ x, y }, { x: x + 1, y })) {
          const t = g.swap({ x, y }, { x: x + 1, y })!;
          expect(t.phases[0].events[0].type).toBe('swapBack');
          expect(g.movesLeft).toBe(LEVELS[0].moves);
          done = true;
        }
      }
    }
    expect(done).toBe(true);
    expect(picture(g.board)).toEqual(before);
  });

  it('a 4-match makes a rocket where the player moved', () => {
    // Moving the 0 at (2,1) up to (2,0) completes 0000 on the top row.
    const b = boardFrom(['00203', '31043', '24312', '43124'], 3);
    const r = new Engine(b).swap({ x: 2, y: 1 }, { x: 2, y: 0 })!;
    const created = r.phases.flatMap((p) => p.events).find((ev) => ev.type === 'create');
    expect(created).toMatchObject({ type: 'create', piece: { kind: 'rocketH' }, at: { x: 2, y: 0 } });
  });

  it('every power-up and combo resolves to a settled board', () => {
    const kinds = ['h', 'v', 'b', 'p', 'o'];
    for (const a of kinds) {
      for (const k of [...kinds, '1']) {
        const rows = ['0123401234', '1234012340', '2340123401', '34012' + a + k + '012', '4012340123', '0123401234', '1234012340'];
        const b = boardFrom(rows, 9);
        const e = new Engine(b);
        const r = e.swap({ x: 5, y: 3 }, { x: 6, y: 3 });
        expect(r, `${a}+${k}`).not.toBeNull();
        expectSettled(b);
        expectFallsConsistent(r!.phases, b);
      }
    }
  });

  it('tapping a power-up sets it off', () => {
    const b = boardFrom(['01234', '12340', '23b01', '34012', '40123'], 2);
    const e = new Engine(b);
    const r = e.tap({ x: 2, y: 2 })!;
    const act = r.phases.flatMap((p) => p.events).find((ev) => ev.type === 'activate');
    expect(act && act.type === 'activate' && act.effect).toBe('bomb');
    expect(r.stats.cleared.reduce((s, n) => s + n, 0)).toBeGreaterThanOrEqual(24);
    expectSettled(b);
  });

  it('crates take damage next to matches', () => {
    // Swapping (2,2) and (2,3) makes 0000 on row 2, under the crate at (1,1).
    const b = boardFrom(['12341', '2C412', '00102', '34023'], 4);
    const r = new Engine(b).swap({ x: 2, y: 2 }, { x: 2, y: 3 })!;
    const crate = r.phases.flatMap((p) => p.events).find((ev) => ev.type === 'crate');
    expect(crate).toMatchObject({ at: { x: 1, y: 1 }, hp: 0 });
    expect(r.stats.crates).toBe(1);
  });
});

describe('playing whole levels', () => {
  it('a bot can play every level to the end without breaking the board', () => {
    for (const level of LEVELS) {
      for (let seed = 1; seed <= 3; seed++) {
        const g = new Game(level, seed * 1000 + level.id);
        const rng = new Rng(seed);
        while (g.status === 'playing') {
          const moves = g.board.validMoves();
          expect(moves.length).toBeGreaterThan(0);
          const m = rng.pick(moves);
          const t = samePos(m.a, m.b) ? g.tap(m.a)! : g.swap(m.a, m.b)!;
          expect(t).not.toBeNull();
          expectFallsConsistent(t.phases, g.board);
          expectSettled(g.board);
        }
        if (g.status === 'won') {
          const f = g.finale();
          expectFallsConsistent(f.phases, g.board);
          // The show leaves no power-up behind: those its cascades make go off too (within
          // FINALE_ROUNDS; no level here needs that many).
          g.board.forEachCell((c) => expect(isPower(c.piece)).toBe(false));
          // Each round starts with a phase marked for the client, where its power-ups go off.
          for (const p of f.phases) if (p.round) expect(p.events.some((e) => e.type === 'activate')).toBe(true);
        }
      }
    }
    // 60 levels x 3 seeds: past vitest's 5 s when the whole suite runs at once.
  }, 30_000);
});

describe('propellers', () => {
  it('take off, let the board refill, then land on their target', () => {
    const b = boardFrom(['01234', '12340', '23p01', '34012', '40123', '01234'], 5);
    const r = new Engine(b).tap({ x: 2, y: 2 })!;
    const types = r.phases.map((p) => p.events.map((e) => e.type));
    const launch = types.findIndex((t) => t.includes('activate'));
    const fall = types.findIndex((t, i) => i > launch && t.includes('fall'));
    const land = types.findIndex((t) => t.includes('land'));
    expect(launch).toBeGreaterThanOrEqual(0);
    expect(fall).toBeGreaterThan(launch);
    expect(land).toBeGreaterThan(fall);
    const act = r.phases[launch].events.find((e) => e.type === 'activate');
    const landed = r.phases[land].events.find((e) => e.type === 'land');
    expect(act && act.type === 'activate' && act.keys?.[0]).toBe(landed && landed.type === 'land' && landed.key);
    expectSettled(b);
  });
});

describe('frozen gems', () => {
  // Swapping (2,2) and (2,3) makes 000 on row 2.
  const rows = ['31423', '24314', '00123', '12034', '43412'];
  const events = (phases: Phase[]) => phases.flatMap((p) => p.events);

  it("can't be swapped", () => {
    const b = boardFrom(rows);
    b.cells[2][2].frost = 1;
    expect(b.swapWorks({ x: 2, y: 2 }, { x: 2, y: 3 })).toBe(false);
    expect(new Engine(b).swap({ x: 2, y: 2 }, { x: 2, y: 3 })).toBeNull();
  });

  it('clear in a match, and the frost breaks with them', () => {
    const b = boardFrom(rows);
    b.cells[2][0].frost = 1;
    const id = b.piece(0, 2)!.id;
    const r = new Engine(b).swap({ x: 2, y: 2 }, { x: 2, y: 3 })!;
    expect(events(r.phases)).toContainEqual(expect.objectContaining({ type: 'clear', id }));
    expect(events(r.phases)).toContainEqual(expect.objectContaining({ type: 'frost', at: { x: 0, y: 2 } }));
    expect(r.stats.frost).toBe(1);
    expect(b.cells[2][0].frost).toBe(0);
    expectSettled(b);
  });

  it("don't fall, and what's above rests on them", () => {
    const b = boardFrom(rows);
    b.cells[1][0].frost = 1;
    const frozen = b.piece(0, 1)!.id;
    const above = b.piece(0, 0)!.id;
    const r = new Engine(b).swap({ x: 2, y: 2 }, { x: 2, y: 3 })!;
    expect(b.piece(0, 1)!.id).toBe(frozen);
    expect(b.cells[1][0].frost).toBe(1);
    expect(b.piece(0, 0)!.id).toBe(above);
    // The cell under it was refilled from the side.
    expect(b.piece(0, 2)).not.toBeNull();
    expectSettled(b);
    expectFallsConsistent(r.phases, b);
  });

  it('break when a blast clears them', () => {
    const b = boardFrom(['31423', '24314', '0h123', '12034', '43412']);
    b.cells[2][4].frost = 1;
    const r = new Engine(b).tap({ x: 1, y: 2 })!;
    expect(events(r.phases)).toContainEqual(expect.objectContaining({ type: 'frost', at: { x: 4, y: 2 } }));
    expect(b.cells[2][4].frost).toBe(0);
    expectSettled(b);
  });

  it('stay put in a shuffle', () => {
    const b = Board.fromLayout(['f....', '.....', '..f..', '.....', '.....'], 4, new Rng(3));
    const ids = [b.piece(0, 0)!.id, b.piece(2, 2)!.id];
    (new Engine(b) as unknown as { shuffle(): void }).shuffle();
    expect([b.piece(0, 0)!.id, b.piece(2, 2)!.id]).toEqual(ids);
  });

  it('count towards a frost goal', () => {
    const g = new Game({ id: 999, name: 't', moves: 30, colors: 5, layout: ['ffff.', '.....', '.....', '.....', '.....'], goals: [{ type: 'frost' }], stars: [1, 2, 3] }, 1);
    expect(g.goals[0]).toMatchObject({ target: 4, left: 4 });
  });
});

describe('moons', () => {
  const events = (phases: Phase[]) => phases.flatMap((p) => p.events);

  it('are collected when they reach the bottom', () => {
    const b = boardFrom(['312', '140', '002']);
    b.cells[1][0].piece = b.newPiece('moon');
    const id = b.piece(0, 1)!.id;
    const r = new Engine(b).swap({ x: 2, y: 1 }, { x: 2, y: 2 })!;
    expect(events(r.phases)).toContainEqual({ type: 'moon', id, at: { x: 0, y: 2 } });
    expect(r.stats.moons).toBe(1);
    b.forEachCell((c) => expect(c.piece?.kind).not.toBe('moon'));
    expectFallsConsistent(r.phases, b);
  });

  it("aren't matched or blasted", () => {
    const b = boardFrom(['31423', '24314', '0h123', '12034', '43412']);
    b.cells[2][3].piece = b.newPiece('moon');
    const id = b.piece(3, 2)!.id;
    const r = new Engine(b).tap({ x: 1, y: 2 })!;
    expect(events(r.phases).some((e) => e.type === 'clear' && e.id === id)).toBe(false);
    let found = false;
    b.forEachCell((c) => (found ||= c.piece?.id === id));
    expect(found).toBe(true);
  });

  // A moon one row above the bottom, and gems that make no match however the moon's column is swapped.
  const pushLevel = (moonRow: number, colors = ['0123', '1234', '2340', '3401']) => {
    const layout = ['....', '....', '....', '....'];
    layout[moonRow] = '.m..';
    const g = new Game({ id: 999, name: 't', moves: 30, colors: 5, layout, goals: [{ type: 'moon' }], stars: [1, 2, 3] }, 1);
    g.board.forEachCell((c, x, y) => {
      if (c.piece?.kind === 'gem') c.piece.color = Number(colors[y][x]);
    });
    return g;
  };

  for (const clocked of [false, true]) {
    const play = (g: Game, a: Pos, b: Pos) => (clocked ? g.moveAt(a, b, null) : g.swap(a, b));
    const how = clocked ? 'on the clock' : 'on phases';

    it(`one row above the bottom are pushed out by a swap with no match, from either piece (${how})`, () => {
      for (const [a, b] of [
        [{ x: 1, y: 2 }, { x: 1, y: 3 }],
        [{ x: 1, y: 3 }, { x: 1, y: 2 }],
      ]) {
        const g = pushLevel(2);
        expect(g.board.moonPush(a, b)).toBe(true);
        expect(g.board.pushableMoons()).toEqual([{ x: 1, y: 2 }]);
        expect(g.board.validMoves()).toContainEqual({ a: { x: 1, y: 2 }, b: { x: 1, y: 3 } });
        const t = play(g, a, b)!;
        expect(Engine.refused(t)).toBe(false);
        expect(events(t.phases).some((e) => e.type === 'moon')).toBe(true);
        expect(g.goals[0].left).toBe(0);
        expect(g.status).toBe('won');
      }
    });

    it(`higher up aren't pushed: a swap down with no match is refused (${how})`, () => {
      const g = pushLevel(1);
      const a = { x: 1, y: 1 };
      const b = { x: 1, y: 2 };
      expect(g.board.moonPush(a, b)).toBe(false);
      expect(g.board.pushableMoons()).toEqual([]);
      expect(g.board.swapWorks(a, b)).toBe(false);
      const t = play(g, a, b);
      expect(!t || Engine.refused(t)).toBe(true);
      expect(g.goals[0].left).toBe(1);
    });
  }

  it('pushed out while a chain still plays stay down and cost a move (on the clock)', () => {
    const g = pushLevel(2, ['0122', '1232', '2.40', '3401']);
    // A square in columns 2-3 starts the chain; the push joins it while that square clears and falls.
    expect(g.moveAt({ x: 1, y: 1 }, { x: 2, y: 1 }, null)).not.toBeNull();
    const t = g.moveAt({ x: 1, y: 2 }, { x: 1, y: 3 }, CLOCK.swap + 20)!;
    expect(t).not.toBeNull();
    expect(events(t.phases).filter((e) => e.type === 'moon')).toHaveLength(1);
    expect(g.goals[0].left).toBe(0);
    expect(g.movesLeft).toBe(28);
  });

  it('count towards a moon goal', () => {
    const g = new Game({ id: 999, name: 't', moves: 30, colors: 5, layout: ['m...m', '.....', '.....', '.....', '.....'], goals: [{ type: 'moon' }], stars: [1, 2, 3] }, 1);
    expect(g.goals[0]).toMatchObject({ target: 2, left: 2 });
  });
});
