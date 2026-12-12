import { describe, expect, it } from 'vitest';
import { Board } from '../src/logic/board';
import { Chain } from '../src/logic/chain';
import { runChain, type ClockInput } from '../src/logic/clock';
import { Engine } from '../src/logic/engine';
import { Game } from '../src/logic/game';
import { LEVELS } from '../src/logic/levels';
import { FULL_BOARD } from '../src/logic/modes';
import { Rng } from '../src/logic/rng';
import type { BoostKind } from '../src/logic/types';
import { boardFrom, events } from './helpers';

// Credit on the clock (ADR 0004): in a chain both players add to, each player scores what their own
// moves set off, and the board plays exactly as it would without players.

const run = (b: Board, inputs: ClockInput[]) => runChain(new Engine(b), inputs).result;
const strip = (inputs: ClockInput[]) => inputs.map(({ p: _, ...i }) => i as ClockInput);

describe('credit on the clock', () => {
  it('gives one move all its score, and its score events its player', () => {
    const b = Board.fromLayout(FULL_BOARD, 5, new Rng(3));
    const move = b.findValidMove()!;
    const r = run(b, [{ t: 0, a: move.a, b: move.b, p: 1 }]);
    expect(r.stats.score).toBeGreaterThan(0);
    expect(r.credit).toEqual([0, r.stats.score]);
    const scores = events(r.phases).filter((e) => e.type === 'score');
    expect(scores.length).toBeGreaterThan(0);
    for (const e of scores) expect(e).toMatchObject({ p: 1 });
  });

  it('leaves single player as it was: no credit, no player on score events', () => {
    const b = Board.fromLayout(FULL_BOARD, 5, new Rng(7));
    const move = b.findValidMove()!;
    const r = run(b, [{ t: 0, a: move.a, b: move.b }]);
    expect(r.credit).toBeUndefined();
    for (const e of events(r.phases)) if (e.type === 'score') expect(e.p).toBeUndefined();
  });

  it('credits two players in one chain for their own moves, and plays the same board as without them', () => {
    // Every level's layout (crates, frost, moons, embers), two players adding moves to one chain as
    // it plays: each move a random swap, tap or tray drop, kept only if the board takes it then.
    let joined = 0;
    const kinds: BoostKind[] = ['propeller', 'rocket', 'bomb', 'orb'];
    for (const level of LEVELS) {
      for (const seed of [level.id % 3 + 1]) {
        const start = new Game(level, seed).board.clone();
        const rng = new Rng(level.id * 101 + seed);
        const chain = new Chain(start);
        let t = 0;
        for (let n = 0; n < 10; n++) {
          const p = (n % 2) as 0 | 1;
          for (let tries = 0; tries < 30; tries++) {
            const r = rng.next();
            const a = { x: rng.int(start.w), y: rng.int(start.h) };
            const dir = rng.next() < 0.5 ? { x: 1, y: 0 } : { x: 0, y: 1 };
            const input: ClockInput =
              r < 0.05 ? { t, boost: rng.pick(kinds), p } : r < 0.15 ? { t, a, b: a, p } : { t, a, b: { x: a.x + dir.x, y: a.y + dir.y }, p };
            const run = chain.add(new Engine(start.clone()), input);
            if (run.taken[run.taken.length - 1]) break;
          }
          t += 60 + rng.int(340);
        }
        const kept = chain.inputs;
        if (kept.length < 2) continue;
        joined += kept.length - 1;
        const withP = runChain(new Engine(start.clone()), kept);
        const without = runChain(new Engine(start.clone()), strip(kept));
        // Owners change nothing on the board.
        expect(withP.taken).toEqual(without.taken);
        expect(withP.result.stats).toEqual(without.result.stats);
        const plain = (r: typeof withP) => events(r.result.phases).map((e) => (e.type === 'score' ? { ...e, p: undefined } : e));
        expect(plain(withP)).toEqual(plain(without));
        // Every point is someone's.
        const credit = withP.result.credit!;
        expect(credit[0] + credit[1]).toBe(withP.result.stats.score);
      }
    }
    expect(joined).toBeGreaterThan(100);
  }, 30_000);

  it('credits a crate and a blast to the player whose power-up hit them', () => {
    // Player 1 taps the bomb by the crate while player 0's match (3-3-3 down column 6) plays on the far side.
    const b = boardFrom([
      '2340312', //
      '40C4023', //
      '14b0131', //
      '1234023', //
      '0130434', //
    ]);
    const r = run(b, [
      { t: 0, a: { x: 5, y: 2 }, b: { x: 6, y: 2 }, p: 0 },
      { t: 40, a: { x: 2, y: 2 }, b: { x: 2, y: 2 }, p: 1 },
    ]);
    expect(r.stats.crates).toBeGreaterThan(0);
    expect(r.credit![0] + r.credit![1]).toBe(r.stats.score);
    // The bomb's 8 neighbours and the crate are player 1's; player 0 has only their own match and what follows it.
    expect(r.credit![1]).toBeGreaterThanOrEqual(r.stats.score - r.credit![0]);
    expect(r.credit![1]).toBeGreaterThan(0);
    expect(r.credit![0]).toBeGreaterThan(0);
  });

  it("credits a cascade to the player whose move set it off, though the other moved since", () => {
    // Player 0 makes 1-1-1 down column 0; the 2 above falls into row 3 beside 2-2 (a cascade). Player 1
    // makes 0-0-0 down column 4 while it falls.
    const b = boardFrom([
      '23403', //
      '40340', //
      '14001', //
      '12240', //
      '01304', //
    ]);
    const r = run(b, [
      { t: 0, a: { x: 0, y: 4 }, b: { x: 1, y: 4 }, p: 0 },
      { t: 60, a: { x: 3, y: 2 }, b: { x: 4, y: 2 }, p: 1 },
    ]);
    const scores = events(r.phases).filter((e) => e.type === 'score');
    const cascades = scores.filter((e) => e.type === 'score' && e.cascade > 1);
    expect(cascades.length).toBeGreaterThan(0);
    for (const e of cascades) if (e.type === 'score' && e.at.x < 2.5) expect(e.p).toBe(0);
    const first = scores.filter((e) => e.type === 'score' && e.cascade === 1);
    expect(first.map((e) => e.type === 'score' && [Math.round(e.at.x), e.p])).toEqual(expect.arrayContaining([[0, 0], [4, 1]]));
    expect(r.credit![0]).toBeGreaterThan(0);
    expect(r.credit![1]).toBeGreaterThan(0);
    expect(r.credit![0] + r.credit![1]).toBe(r.stats.score);
  });
});
