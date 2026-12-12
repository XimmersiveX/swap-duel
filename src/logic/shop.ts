import type { BoostKind } from './types';

/**
 * What a tray power-up costs in tokens: a starting price that rises by a step for each one of that kind
 * already held, so stocking up gets dear while using one brings the price back down. First guesses,
 * to tune by simulation.
 */
export const PRICES: Record<BoostKind, { base: number; step: number }> = {
  propeller: { base: 1, step: 3 },
  rocket: { base: 2, step: 4 },
  bomb: { base: 4, step: 6 },
  orb: { base: 50, step: 50 },
};

export const BOOST_KINDS = Object.keys(PRICES) as BoostKind[];

/** None of any kind: a fresh tray, or a level's count before any are placed. */
export const noBoosts = () => Object.fromEntries(BOOST_KINDS.map((k) => [k, 0])) as Record<BoostKind, number>;

export const price = (kind: BoostKind, held: number) => PRICES[kind].base + PRICES[kind].step * held;
