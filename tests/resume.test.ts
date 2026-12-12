import { describe, expect, it } from 'vitest';
import { Game } from '../src/logic/game';
import { LEVELS } from '../src/logic/levels';
import { resumeLevel } from '../src/logic/resume';
import { bestMove, makeBoost, makeMove } from '../scripts/sim';

/** What the player sees of a level: the board's cells, the counts, the ember glowing. */
function seen(g: Game) {
  const cells: unknown[] = [];
  g.board.forEachCell((c) => cells.push(c));
  return JSON.stringify({ cells, score: g.score, coins: g.coins, moves: g.movesLeft, goals: g.goals, status: g.status, glowing: g.glowing, boosts: g.boosts });
}

/**
 * Plays a level as the client does on the clock: moves, a second move joining a chain, a power-up
 * from the tray, moves bought when out of them; `stop` steps in, the level as it stands.
 */
function play(levelId: number, seed: number, stop: number, weak = false) {
  const g = new Game(LEVELS[levelId - 1], seed);
  for (let i = 0; i < stop && g.board.validMoves().length; i++) {
    if (g.status === 'lost' && !g.boughtMoves) g.addMoves(5);
    if (g.status !== 'playing') break;
    if (i === 2) makeBoost(g, 'bomb');
    const m = weak ? g.board.validMoves()[0] : bestMove(g, seed + 1, true);
    if (i % 3) {
      makeMove(g, m.a, m.b, true);
      continue;
    }
    const turn = g.moveAt(m.a, m.b, null);
    if (!turn?.phases[0]?.times) continue;
    const n = g.board.findValidMove();
    if (n && g.status === 'playing') g.moveAt(n.a, n.b, 250);
    // Every sixth chain the app is closed mid-chain: left open here, resumeLevel closes it.
    if (i % 6 && i < stop - 1) g.endChain();
  }
  return g;
}

describe('a level left mid-way', () => {
  it('comes back as it was, power-ups and bought moves included', () => {
    let bought = 0;
    for (const [id, seed] of [[1, 3], [20, 7], [49, 11]]) {
      for (const [stop, weak] of [[1, false], [4, false], [9, false], [40, false], [60, true]] as const) {
        const g = play(id, seed, stop, weak);
        if (g.boughtMoves) bought++;
        // Left with the last chain still playing: back, it is what the phone came to once it played out.
        const back = resumeLevel(LEVELS[id - 1], seed, structuredClone(g.log));
        g.endChain();
        expect(back && seen(back)).toBe(seen(g));
      }
    }
    expect(bought).toBeGreaterThan(0);
  }, 60_000);

  it('a step that is not taken gives nothing', () => {
    expect(resumeLevel(LEVELS[0], 3, [[0, 0, 0, 0, null]])).toBeNull();
    expect(resumeLevel(LEVELS[0], 3, [['m', 5]])).toBeNull();
  });
});
