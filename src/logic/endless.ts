import type { LevelDef } from './levels';
import type { TurnStats } from './types';

/**
 * Endless: one board with no goals, played until the moves run out. Each chain earns moves back for
 * what it set off (power-ups made, combos, a long cascade), and the run climbs through STAGES by
 * score: each earns back less, raises more crates from the floor after every chain, and later ones add
 * the sixth colour. The score is the high score.
 */
export const ENDLESS_ID = 1000;

export const ENDLESS: LevelDef = {
  id: ENDLESS_ID,
  name: 'Endless',
  moves: 20,
  colors: 5,
  layout: ['........', '........', '........', '........', '........', '........', '........', '........', '........'],
  goals: [],
  stars: [0, 0, 0],
};

export const isEndless = (level: LevelDef) => level.id === ENDLESS_ID;

export interface Stage {
  /** The score the stage begins at. */
  from: number;
  colors: number;
  /** Moves earned back per power-up made, per combo, and for a chain whose cascade went this deep or deeper. */
  power: number;
  combo: number;
  cascade: number;
  deep: number;
  /** Crates that rise from the floor after each chain (Engine.rise). */
  crates: number;
}

export const STAGES: Stage[] = [
  { from: 0, colors: 5, power: 1, combo: 2, cascade: 1, deep: 4, crates: 0 },
  { from: 15_000, colors: 5, power: 1, combo: 2, cascade: 1, deep: 4, crates: 1 },
  { from: 40_000, colors: 5, power: 1, combo: 2, cascade: 1, deep: 5, crates: 2 },
  { from: 80_000, colors: 6, power: 1, combo: 2, cascade: 1, deep: 5, crates: 2 },
  { from: 110_000, colors: 6, power: 1, combo: 1, cascade: 1, deep: 6, crates: 3 },
];

/** The most moves a player can hold: earning stops there. */
export const ENDLESS_MOVES_MAX = 30;

/** The stage a score is in (0-based). */
export function stageAt(score: number): number {
  let s = 0;
  while (s + 1 < STAGES.length && score >= STAGES[s + 1].from) s++;
  return s;
}

/** Moves a chain earns back in a stage, for what it set off. */
export function earned(stage: number, s: TurnStats): number {
  const st = STAGES[stage];
  return s.powersMade * st.power + s.combos * st.combo + (s.maxCascade >= st.deep ? st.cascade : 0);
}
