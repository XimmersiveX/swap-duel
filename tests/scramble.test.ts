import { describe, expect, it } from 'vitest';
import { MatchCopy, type MoveMsg } from '../src/logic/copy';
import { fromState } from '../src/logic/matches';
import { sawOf, snapshot, type Move } from '../src/logic/modes';
import { SCRAMBLE_DEFAULT, ScrambleMatch } from '../src/logic/scramble';

/** A move as a phone sends it: the first that works on the board as the chain leaves it, with its pieces. */
function next(m: ScrambleMatch, at?: number): Move {
  const mv = m.board().findValidMove()!;
  return { ...mv, saw: sawOf(m.board(), mv), ...(at !== undefined ? { at } : {}) };
}

function started(seed = 7) {
  const m = new ScrambleMatch(seed);
  m.apply({ t: 'go' });
  return m;
}


describe('Scramble on the server’s time', () => {
  it('lets both players move on one board, whenever, until the clock ends it', () => {
    const m = new ScrambleMatch(3);
    expect(m.submit(0, next(m))).toEqual({ ok: false, reason: 'not-started' });
    m.apply({ t: 'go' });
    // Each move after the last has played out: a chain of its own each.
    for (const p of [0, 0, 1, 0, 1, 1] as const) expect(m.submit(p, next(m, 60_000)).ok).toBe(true);
    expect(m.scores[0]).toBeGreaterThan(0);
    expect(m.scores[1]).toBeGreaterThan(0);
    expect(m.winner()).toBeNull();
    m.apply({ t: 'end' });
    expect(m.over).toBe(true);
    expect(m.submit(0, next(m))).toEqual({ ok: false, reason: 'over' });
    expect(m.winner()).toBe(m.scores[0] > m.scores[1] ? 0 : 1);
    // A late joiner rebuilds it exactly from the log.
    expect(fromState(snapshot(m)).hash()).toBe(m.hash());
  });

  it('needs the pieces a move saw, logs moves without them, and starts a chain with no time', () => {
    const m = started();
    const mv = m.board().findValidMove()!;
    const saw = sawOf(m.board(), mv);
    expect(m.submit(1, mv)).toEqual({ ok: false, reason: 'invalid' });
    expect(m.submit(1, { ...mv, saw: [saw[0] + 1000, saw[1]] })).toEqual({ ok: false, reason: 'moved' });
    // The first move of a match starts a chain, whatever time the server gave it.
    const r = m.submit(1, { ...mv, saw, at: 500 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.step).toEqual({ t: 'move', p: 1, move: { a: mv.a, b: mv.b } });
  });

  it('joins a move made while the chain plays, at its time, and credits each player their own', () => {
    let joined = 0;
    for (let seed = 1; seed <= 40 && joined < 5; seed++) {
      const m = started(seed);
      const first = next(m);
      if (!m.submit(0, first).ok) continue;
      const end = m.chainEnd;
      // The other player, a little later, on pieces the first move left alone (at rest then).
      const board = m.board();
      for (const mv of board.validMoves()) {
        const touched = [first.a, first.b].some((p) => Math.abs(p.x - mv.a.x) <= 1 || Math.abs(p.x - mv.b.x) <= 1);
        if (touched) continue;
        const at = Math.min(200, end - 1);
        const r = m.submit(1, { ...mv, saw: sawOf(board, mv), at });
        if (!r.ok) continue;
        joined++;
        expect(r.step).toMatchObject({ t: 'move', p: 1, move: { at } });
        // Both moves are in one chain, and each player has their own points from it.
        expect(r.applied.turn!.credit).toEqual(m.scores);
        expect(m.scores[0]).toBeGreaterThan(0);
        expect(m.scores[1]).toBeGreaterThan(0);
        expect(m.scores[0] + m.scores[1]).toBe(r.applied.turn!.stats.score);
        expect(fromState(snapshot(m)).hash()).toBe(m.hash());
        break;
      }
    }
    expect(joined).toBe(5);
  });

  it('refuses a move on pieces still moving at its time, and banks a chain once a move starts the next', () => {
    let refused = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const m = started(seed);
      const first = next(m);
      if (!m.submit(0, first).ok) continue;
      // The board as the chain leaves it: in the middle of the chain the pieces of the first move's
      // cells are still falling or gone, so a move on them then is refused...
      const board = m.board();
      const onIt = board.validMoves().find((mv) => [mv.a, mv.b].some((p) => p.x === first.a.x || p.x === first.b.x));
      if (!onIt) continue;
      const mid = m.submit(1, { ...onIt, saw: sawOf(board, onIt), at: 1 });
      // (Pieces there and at rest that make no match at that time are 'no-match'.)
      if (mid.ok || mid.reason === 'no-match') continue;
      expect(mid.reason).toBe('moved');
      refused++;
      // ...and after it played out it starts a new chain, the first one's points kept.
      const before = [...m.scores];
      const later = m.submit(1, { ...onIt, saw: sawOf(board, onIt), at: m.chainEnd + 1 });
      expect(later.ok).toBe(true);
      if (later.ok) expect(later.step).toEqual({ t: 'move', p: 1, move: { a: onIt.a, b: onIt.b } });
      expect(m.scores[0]).toBe(before[0]);
      expect(m.scores[1]).toBeGreaterThan(before[1]);
      expect(fromState(snapshot(m)).hash()).toBe(m.hash());
    }
    expect(refused).toBeGreaterThan(10);
  });

  it('counts a chain still playing at the end in full', () => {
    const m = started(4);
    expect(m.submit(0, next(m)).ok).toBe(true);
    const score = m.scores[0];
    m.apply({ t: 'end' });
    expect(m.scores[0]).toBe(score);
    expect(m.winner()).toBe(0);
  });

  it('drops new gems that never land in a match, so lucky cascades are rarer', () => {
    const chains = (calmRefills: boolean) => {
      let long = 0;
      for (let seed = 1; seed <= 30; seed++) {
        const m = new ScrambleMatch(seed, 0, { ...SCRAMBLE_DEFAULT, calmRefills });
        m.apply({ t: 'go' });
        for (let i = 0; i < 20; i++) {
          const r = m.submit((i % 2) as 0 | 1, next(m, 60_000));
          if (!r.ok) throw new Error(r.reason);
          if (r.applied.turn!.stats.maxCascade >= 4) long++;
        }
        // The default: a phone rebuilding it from the log gets the same board.
        if (calmRefills) expect(fromState(snapshot(m)).hash()).toBe(m.hash());
      }
      return long;
    };
    expect(chains(true)).toBeLessThan(chains(false) * 0.75);
  });
});

describe("a phone's copy of a Scramble", () => {
  it('only sends its own moves, plays them when they come back, and checks the hash every step', () => {
    const server = started(5);
    const copy = new MatchCopy(snapshot(server));
    const sent = copy.play(0, copy.match.board(0).findValidMove()!);
    expect(sent).toMatchObject({ ok: true, applied: {} });
    // Nothing played here yet: the copy is still the server's match.
    expect(copy.match.hash()).toBe(server.hash());
    expect(copy.pending).toBe(1);
    const move = (sent.msgs[0] as MoveMsg).move;
    expect(move.saw).toBeDefined();
    const s = server.submit(0, move);
    if (!s.ok) throw new Error(`server refused: ${s.reason}`);
    const r = copy.receive(0, 2, s.step, server.hash());
    expect(r).toMatchObject({ resync: null, checked: true });
    expect(r.applied?.turn).toBeDefined();
    expect(copy.pending).toBe(0);
    expect(copy.match.hash()).toBe(server.hash());
  });

  it("takes a refusal as news, not drift: the other player's move got there first", () => {
    const server = started(5);
    const copy = new MatchCopy(snapshot(server));
    const mv = copy.match.board(0).findValidMove()!;
    const mine = (copy.play(0, mv).msgs[0] as MoveMsg).move;
    // The other phone's move on the same pieces reaches the server first.
    const theirs = server.submit(1, { ...mv, saw: sawOf(server.board(), mv) });
    if (!theirs.ok) throw new Error('their move refused');
    expect(copy.receive(0, 2, theirs.step, server.hash())).toMatchObject({ resync: null, checked: true });
    expect(server.submit(0, { ...mine, at: 1 })).toEqual({ ok: false, reason: 'moved' });
    expect(copy.refused()).toBe(false);
    expect(copy.pending).toBe(0);
    expect(copy.match.hash()).toBe(server.hash());
  });
});
