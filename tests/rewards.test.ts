import { describe, expect, it } from 'vitest';
import { ALL_STARS, CHESTS, dueRewards, tokenLines, tokensFor, worldStars } from '../src/logic/rewards';

const none = () => ({ chest: [], gold: [] });

describe('rewards', () => {
  it("open a world's chest with its 6th level, once", () => {
    expect(dueRewards({ 1: 3, 5: 2 }, none())).toEqual([]);
    expect(dueRewards({ 6: 1 }, none())).toEqual([{ kind: 'chest', world: 0, boosts: CHESTS[0] }]);
    expect(dueRewards({ 6: 1 }, { chest: [0], gold: [] })).toEqual([]);
    expect(dueRewards({ 18: 2 }, none())).toEqual([{ kind: 'chest', world: 1, boosts: CHESTS[1] }]);
  });

  it('turn a world gold at all its stars', () => {
    const all = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 13, 3]));
    expect(worldStars(1, all)).toEqual({ got: 36, max: 36 });
    expect(dueRewards(all, { chest: [1], gold: [] })).toEqual([{ kind: 'gold', world: 1, boosts: ALL_STARS }]);
    expect(dueRewards({ ...all, 24: 2 }, { chest: [1], gold: [] })).toEqual([]);
  });
});

describe('tokens', () => {
  it('pay easy levels little and hard ones most', () => {
    expect(tokenLines(1)).toEqual(['win']);
    expect(tokenLines(4)).toEqual(['win', 'clean']);
    expect(tokenLines(9)).toEqual(['win', 'clean', 'stars']);
    expect(tokenLines(24)).toEqual(['win', 'clean', 'stars', 'hard']);
    expect(tokenLines(25)).toEqual(['win']);
  });

  it('count only what the win earned', () => {
    expect(tokensFor(1, 3, true).total).toBe(1);
    expect(tokensFor(24, 3, true).total).toBe(4);
    // Bought moves lose the clean line and the hard bonus.
    expect(tokensFor(24, 3, false)).toEqual({
      lines: [
        { line: 'win', got: true },
        { line: 'clean', got: false },
        { line: 'stars', got: true },
        { line: 'hard', got: false },
      ],
      total: 2,
    });
    expect(tokensFor(9, 2, true).total).toBe(2);
  });
});
