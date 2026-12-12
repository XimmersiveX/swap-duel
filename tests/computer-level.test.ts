import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEVELS, levelFor, pickMove, record } from '../src/client/computer-level';
import type { RankedMove } from '../src/logic/bot';
import { stubStorage } from './helpers';

const win = { won: true, big: false };
const loss = { won: false, big: false };

describe("the computer's level", () => {
  beforeEach(() => void stubStorage());
  afterEach(() => vi.unstubAllGlobals());

  it('starts a new player below the old computer, and keeps each mode apart', () => {
    expect(levelFor('race')).toBe(3);
    record('race', win);
    expect(levelFor('race')).toBe(4);
    expect(levelFor('scramble')).toBe(3);
  });

  it('places a new player two levels away after a big first result, then one at a time', () => {
    record('turns', { won: false, big: true });
    expect(levelFor('turns')).toBe(1);
    record('turns', { won: false, big: true });
    expect(levelFor('turns')).toBe(0);
    record('race', { won: true, big: true });
    expect(levelFor('race')).toBe(5);
    record('race', { won: true, big: true });
    expect(levelFor('race')).toBe(6);
  });

  it('a win moves it up, a loss down, a draw nowhere, within the ladder', () => {
    record('scramble', { won: null, big: false });
    expect(levelFor('scramble')).toBe(3);
    // A draw doesn't use up the first match's faster placement.
    record('race', { won: null, big: false });
    record('race', { won: false, big: true });
    expect(levelFor('race')).toBe(1);
    for (let i = 0; i < 20; i++) record('scramble', win);
    expect(levelFor('scramble')).toBe(LEVELS.length - 1);
    record('scramble', loss);
    expect(levelFor('scramble')).toBe(LEVELS.length - 2);
    for (let i = 0; i < 20; i++) record('scramble', loss);
    expect(levelFor('scramble')).toBe(0);
  });

  it('a broken or missing saved level starts over, and no storage at all still plays', () => {
    const kept = stubStorage();
    kept.set('swap-duel/computer/race', '{"level":99}');
    expect(levelFor('race')).toBe(3);
    kept.set('swap-duel/computer/race', 'not json');
    expect(levelFor('race')).toBe(3);
    vi.unstubAllGlobals();
    vi.stubGlobal('localStorage', undefined);
    expect(levelFor('race')).toBe(3);
    expect(() => record('race', win)).not.toThrow();
  });

  it('picks among the level’s best moves only', () => {
    const ranked = [1, 2, 3, 4, 5].map((rank) => ({ rank }) as RankedMove);
    expect(pickMove(ranked, { pace: 1, top: 2 }, () => 0.99)?.rank).toBe(2);
    expect(pickMove(ranked, { pace: 1, top: Infinity }, () => 0.99)?.rank).toBe(5);
    expect(pickMove([], { pace: 1, top: 3 }, () => 0.5)).toBeUndefined();
  });
});
