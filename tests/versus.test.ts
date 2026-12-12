import { describe, expect, it } from 'vitest';
import { fromState } from '../src/logic/matches';
import { snapshot, type Move } from '../src/logic/modes';
import { Rng } from '../src/logic/rng';
import { TURNS_DEFAULT, TurnsMatch } from '../src/logic/versus';

/** Plays a whole match with random valid moves. */
function playOut(seed: number) {
  const m = new TurnsMatch(seed);
  const rng = new Rng(seed);
  while (!m.over) {
    const move: Move = rng.pick(m.board().validMoves());
    expect(m.submit(m.turn, move).ok).toBe(true);
  }
  return m;
}

describe('Take Turns', () => {
  it('alternates turns and refuses the wrong player', () => {
    const m = new TurnsMatch(11);
    const move = m.board().findValidMove()!;
    expect(m.submit(1, move)).toEqual({ ok: false, reason: 'not-your-turn' });
    expect(m.submit(0, move).ok).toBe(true);
    expect(m.turn).toBe(1);
  });

  it('refuses a swap that makes no match without using a move', () => {
    const m = new TurnsMatch(12);
    let bad: Move | null = null;
    for (let y = 0; y < m.board().h && !bad; y++)
      for (let x = 0; x < m.board().w - 1 && !bad; x++)
        if (!m.board().swapWorks({ x, y }, { x: x + 1, y })) bad = { a: { x, y }, b: { x: x + 1, y } };
    expect(m.submit(0, bad!)).toMatchObject({ ok: false, reason: 'no-match' });
    expect(m.movesLeft[0]).toBe(TURNS_DEFAULT.movesEach);
    expect(m.turn).toBe(0);
  });

  it('ends after both players use their moves, with each score counted to its player', () => {
    const m = playOut(21);
    expect(m.over).toBe(true);
    expect(m.log.length).toBe(TURNS_DEFAULT.movesEach * 2);
    expect(m.scores[0]).toBeGreaterThan(0);
    expect(m.scores[1]).toBeGreaterThan(0);
    expect(m.submit(0, (m.log[0] as { move: Move }).move).ok).toBe(false);
  });

  it('rebuilds from its state to exactly the same board and scores (what keeps two phones in step)', () => {
    for (const seed of [31, 32, 33]) {
      const m = playOut(seed);
      const again = fromState(snapshot(m)) as TurnsMatch;
      expect(again.hash()).toBe(m.hash());
      expect(again.scores).toEqual(m.scores);
      expect(again.winner()).toBe(m.winner());
    }
  });

  it('starts with the given player', () => {
    expect(new TurnsMatch(5, 1).turn).toBe(1);
  });

  it('treats a move with a === b as a power-up tap', () => {
    const m = new TurnsMatch(41);
    const gem = { x: 0, y: 0 };
    expect(m.submit(0, { a: gem, b: gem })).toEqual({ ok: false, reason: 'invalid' });
  });
});
