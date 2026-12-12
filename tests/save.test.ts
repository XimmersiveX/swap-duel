import { afterEach, describe, expect, it, vi } from 'vitest';
import { load, myProfile, recordMatch, resetProgress } from '../src/client/save';
import { stubStorage } from './helpers';

describe('save', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('moves an old save to the worlds numbering, once', () => {
    const kept = stubStorage();
    kept.set('swap-duel/save/v1', JSON.stringify({ unlocked: 16, stars: { 12: 3, 13: 2, 15: 1 }, best: { 13: 9000 } }));
    const s = load();
    expect(s.stars).toEqual({ 12: 3, 16: 2, 19: 1 });
    expect(s.best).toEqual({ 16: 9000 });
    expect(s.unlocked).toBe(22);
    expect(s.levels).toBe(2);
    kept.set('swap-duel/save/v1', JSON.stringify(s));
    expect(load().stars).toEqual({ 12: 3, 16: 2, 19: 1 });
  });

  it('starts new saves in the current numbering', () => {
    stubStorage();
    expect(load().levels).toBe(2);
  });

  it('counts matches, best scores and the record against a friend; reset keeps them and the face', () => {
    stubStorage();
    const s = load();
    const sam = 'c'.repeat(32);
    s.friends = [{ id: sam, name: 'Sam', last: 0 }];
    recordMatch(s, 1, 'scramble', true, 9000, sam);
    recordMatch(s, 2, 'scramble', false, 12000, sam);
    recordMatch(s, 2, 'scramble', false, 12000, sam); // seen again: not counted twice
    recordMatch(s, 3, 'race', null, 500, sam);
    recordMatch(s, 4, 'turns', true, 3000);
    expect(s.versus).toEqual({ won: 2, played: 4, bestRace: 500, bestScramble: 12000, seen: [4, 3, 2, 1] });
    expect(s.friends[0].h2h).toEqual({ scramble: [1, 1] });
    s.stars = { 1: 3, 2: 2 };
    s.unlocked = 14;
    expect(myProfile(s).stats).toEqual({ won: 2, played: 4, bestRace: 500, bestScramble: 12000, stars: 5, world: 1 });
    const face = { ...s.face };
    resetProgress(s);
    expect(s.face).toEqual(face);
    expect(s.versus.played).toBe(4);
    expect(myProfile(s).stats.stars).toBe(0);
  });
});
