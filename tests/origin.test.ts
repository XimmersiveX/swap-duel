import { describe, expect, it } from 'vitest';
import { originAllowed, parseOrigins } from '../server/origin';

describe('ALLOWED_ORIGINS', () => {
  it('lets in a page the server served itself, and connections that are not from a browser', () => {
    expect(originAllowed('https://game.example', 'game.example', [])).toBe(true);
    expect(originAllowed('http://192.168.1.5:8787', '192.168.1.5:8787', [])).toBe(true);
    expect(originAllowed(undefined, 'game.example', [])).toBe(true);
  });

  it('turns away a page from another site unless it is listed', () => {
    expect(originAllowed('https://someone.github.io', 'game.example', [])).toBe(false);
    const allowed = parseOrigins(' https://Someone.github.io/ , http://localhost:5180');
    expect(allowed).toEqual(['https://someone.github.io', 'http://localhost:5180']);
    expect(originAllowed('https://someone.github.io', 'game.example', allowed)).toBe(true);
    expect(originAllowed('http://localhost:5180', 'game.example', allowed)).toBe(true);
    expect(originAllowed('https://other.github.io', 'game.example', allowed)).toBe(false);
    expect(originAllowed('https://anyone.example', 'game.example', parseOrigins('*'))).toBe(true);
  });

  it('turns away an origin it cannot read', () => {
    expect(originAllowed('null', 'game.example', [])).toBe(false);
  });
});
