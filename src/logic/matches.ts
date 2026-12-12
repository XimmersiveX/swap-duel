import type { Match, MatchState, Mode } from './modes';
import { RaceMatch } from './race';
import { ScrambleMatch } from './scramble';
import { TurnsMatch } from './versus';

/** How to start a match of each mode. */
export const MODES: Record<Mode, (seed: number, first: 0 | 1) => Match> = {
  turns: (seed, first) => new TurnsMatch(seed, first),
  race: (seed, first) => new RaceMatch(seed, first),
  scramble: (seed, first) => new ScrambleMatch(seed, first),
};

/** Rebuilds a match from its state: a phone that joins late, reconnects or resyncs. */
export function fromState(s: MatchState): Match {
  const m = MODES[s.mode](s.seed, s.first);
  for (const step of s.log) m.apply(step);
  return m;
}
