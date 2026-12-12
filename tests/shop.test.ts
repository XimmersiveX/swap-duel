import { describe, expect, it } from 'vitest';
import { price } from '../src/logic/shop';

describe('shop', () => {
  it('prices rise with how many are held', () => {
    expect(price('propeller', 0)).toBe(1);
    expect(price('propeller', 1)).toBe(4);
    expect(price('orb', 0)).toBe(50);
    expect(price('orb', 1)).toBe(100);
  });
});
