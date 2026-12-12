// What the tuning scripts share: a move made the way the client makes it, and the goal-seeking bot,
// which tries every move on a blind copy of the board (no peeking at refills) and makes the one that
// leaves the goals furthest along.
import { samePos } from '../src/logic/board';
import { Game, type Turn } from '../src/logic/game';
import { findGroups } from '../src/logic/match';
import type { Rng } from '../src/logic/rng';
import type { BoostKind, Pos } from '../src/logic/types';

/** Levels on the clock, as the client plays them by default; PHASES=1 for the old way (the client's `?phases`). */
export const CLOCKED = !process.env.PHASES;

/**
 * A move (a tap when a = b) made the way the client makes it with the board at rest (src/client/main.ts:
 * clockMove then playChain, or move() on phases): on the clock a new chain with Game.moveAt, and once
 * it has played, Game.endChain (the ember spread). Scripts make moves only through this, so what they
 * count is what a player gets; never through Game.swap/tap on the clock, which the client doesn't use.
 */
export function makeMove(g: Game, a: Pos, b: Pos, clocked = CLOCKED): Turn | null {
  if (!clocked) return samePos(a, b) ? g.tap(a) : g.swap(a, b);
  const turn = g.moveAt(a, b, null);
  // A swap making no match plays its going back and starts no chain (no playChain, no endChain).
  return turn?.phases[0]?.times ? played(g, turn) : turn;
}

/** A power-up from the tray, placed the way the client does with the board at rest (main.ts useBoost). */
export function makeBoost(g: Game, kind: BoostKind, clocked = CLOCKED): Turn | null {
  if (!clocked) return g.boost(kind);
  const turn = g.boostAt(kind, null);
  return turn && played(g, turn);
}

/** A chain has played out (main.ts playChain): it ends, and the glowing ember's spread joins the turn. */
function played(g: Game, turn: Turn): Turn {
  const spread = g.endChain();
  return spread ? { ...turn, phases: [...turn.phases, ...spread.phases] } : turn;
}

function clone(g: Game, seed: number): Game {
  const c = new Game(g.level, seed);
  // Into the board the game's engine already holds; blind, as the bot must not see the real refills.
  Object.assign(c.board, g.board.clone({ blind: true }));
  c.movesLeft = g.movesLeft;
  c.score = g.score;
  c.goals = g.goals.map((x) => ({ ...x }));
  c.glowing = g.glowing;
  return c;
}

/** Goals left (as a person sees them, with moons part of the way down counting for some), then score. */
const value = (g: Game) => {
  let down = 0;
  const moons = g.goals.find((x) => x.kind.type === 'moon');
  if (moons) g.board.forEachCell((c, _x, y) => c.piece?.kind === 'moon' && (down += (y + 1) / g.board.h));
  const left = g.goals.reduce((s, x) => s + x.left / Math.max(1, x.target), 0) - (moons ? (0.9 * down) / Math.max(1, moons.target) : 0);
  return -left * 10000 + g.score * 0.2;
};

/**
 * Makes one move: the bot's best, or with `sloppy` (a weaker player, 0..1, needs rng) that often a
 * random one of the moves the board allows.
 */
export function botMove(g: Game, seed: number, sloppy = 0, rng?: Rng, clocked = CLOCKED) {
  let best;
  if (sloppy && rng && rng.next() < sloppy) {
    const ms = g.board.validMoves();
    best = ms[rng.int(ms.length)];
  } else best = bestMove(g, seed, clocked);
  makeMove(g, best.a, best.b, clocked);
}

/** The bot's best move (tried on blind copies of the board), without making it. */
export function bestMove(g: Game, seed: number, clocked = CLOCKED) {
  const ms = g.board.validMoves();
  let best = ms[0];
  let bestV = -Infinity;
  for (const m of ms) {
    const c = clone(g, seed);
    makeMove(c, m.a, m.b, clocked);
    const v = value(c);
    if (v > bestV) {
      bestV = v;
      best = m;
    }
  }
  return best;
}

/** A board as text, one row a line: # hole, C crate, a piece's kind initial and colour, _ empty. */
export const picture = (g: Game) => g.board.cells.map((r) => r.map((c) => (c.hole ? '#' : c.crate ? 'C' : c.piece ? `${c.piece.kind[0]}${c.piece.color}` : '_')).join(' ')).join('\n');

/** What is wrong with a board after a move has played out: empty cells something could still fall into, and matches left. */
export function unsettled(g: Game) {
  const B = g.board;
  const movable = (x: number, y: number) => B.movable(x, y) && !!B.piece(x, y);
  let empty = 0;
  B.forEachCell((c, x, y) => {
    if (c.hole || c.crate || c.piece) return;
    // (Under a full row of crates nothing can.)
    let fed = B.spawnRow(x) >= 0;
    for (let yy = y - 1; yy >= 0; yy--) {
      const u = B.cells[yy][x];
      if (u.hole || u.crate || u.frost) {
        fed = false;
        break;
      }
      if (u.piece) break;
    }
    if (fed || movable(x - 1, y - 1) || movable(x + 1, y - 1)) empty++;
  });
  return { empty, matches: findGroups(B).length };
}
