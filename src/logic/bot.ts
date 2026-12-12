import { Engine } from './engine';
import type { Match, Move } from './modes';
import { RaceMatch, attackFor } from './race';
import type { TurnStats } from './types';

/** A move with what it would do, found by playing it on a copy of the board. */
export interface RankedMove {
  move: Move;
  stats: TurnStats;
  /** Crates it sends (Race). */
  attack: number;
  /** Goal gems it collects (Race), counting only what is still needed. */
  goal: number;
  rank: number;
}

/** Crates a move with these stats sends to the other board (Race only). */
export const attackBy = (m: Match, s: TurnStats) => (m instanceof RaceMatch ? attackFor(s, m.config.maxAttack) : 0);

/**
 * Every move player p can make now, each played on a copy of p's board, best first: in Race the
 * goal gems it collects, then the crates it sends, then its score; elsewhere its score.
 * `peek`: the copy keeps the board's random state, so it sees the refills the real move will get
 * (unbeatable at speed). Without it the refills it imagines are other ones, as a person's would be.
 */
export function rankMoves(m: Match, p: 0 | 1, { peek }: { peek: boolean }): RankedMove[] {
  const race = m instanceof RaceMatch ? m : null;
  const need = race ? race.config.goals.map((g, i) => ({ color: g.color, left: race.left[p][i] })) : [];
  const goals = need.map((g) => g.color);
  const board = m.board(p);
  const out: RankedMove[] = [];
  for (const move of board.validMoves()) {
    const engine = new Engine(board.clone({ blind: !peek }));
    engine.goalColors = goals;
    const turn = engine.play(move.a, move.b);
    if (!turn || Engine.refused(turn)) continue;
    const s = turn.stats;
    const attack = attackBy(m, s);
    const goal = need.reduce((n, g) => n + Math.min(g.left, s.cleared[g.color]), 0);
    out.push({ move, stats: s, attack, goal, rank: race ? goal * 100 + attack * 60 + s.score / 100 : s.score });
  }
  return out.sort((a, b) => b.rank - a.rank);
}
