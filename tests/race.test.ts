import { describe, expect, it } from 'vitest';
import { samePos } from '../src/logic/board';
import { CHAIN_GRACE } from '../src/logic/chain';
import { fromState } from '../src/logic/matches';
import { closeChain, snapshot, type Move, type Submitted } from '../src/logic/modes';
import { RaceMatch, attackFor } from '../src/logic/race';
import { emptyStats } from '../src/logic/types';

function started(seed = 7) {
  const m = new RaceMatch(seed);
  m.apply({ t: 'go' });
  return m;
}

/** A move on p's board that sets off something big, if there is one: a power-up tap or a combo. */
function bestMove(m: RaceMatch, p: 0 | 1): Move {
  const moves = m.boards[p].validMoves();
  return moves.find((mv) => samePos(mv.a, mv.b)) ?? moves[0];
}

/** A move as a phone with nothing to add plays it: a chain of one move, closed at once (`seen` for both). */
function play(m: RaceMatch, p: 0 | 1, seen = m.log.length, move = bestMove(m, p)): [Submitted, Submitted] {
  const a = m.submit(p, move);
  return [a, a.ok ? closeChain(m, p, seen)! : a];
}

const garbageOf = (r: Submitted) => (r.ok && r.step.t === 'rest' ? r.step.garbage : undefined);

describe('Race', () => {
  it('gives both players the same board and refuses moves before the go', () => {
    const m = new RaceMatch(3);
    expect(m.boards[0].cells.map((r) => r.map((c) => c.piece?.color))).toEqual(m.boards[1].cells.map((r) => r.map((c) => c.piece?.color)));
    expect(m.submit(0, m.boards[0].findValidMove()!)).toEqual({ ok: false, reason: 'not-started' });
  });

  it("lets both play at once: one player's moves leave the other board alone", () => {
    const m = started();
    const before = JSON.stringify(m.boards[1].cells);
    for (let i = 0; i < 5; i++) expect(play(m, 0).every((r) => r.ok)).toBe(true);
    // Attacks don't land until player 1's chain closes.
    expect(JSON.stringify(m.boards[1].cells)).toBe(before);
  });

  it('sends crates for power-ups, combos and long cascades', () => {
    expect(attackFor({ ...emptyStats(), powersMade: 1 }, 6)).toBe(1);
    expect(attackFor({ ...emptyStats(), combos: 1, maxCascade: 4 }, 6)).toBe(4);
    expect(attackFor({ ...emptyStats(), powersMade: 5, combos: 3 }, 6)).toBe(6);
    expect(attackFor(emptyStats(), 6)).toBe(0);
  });

  it('drops only the attacks the victim had seen, the same way on the server and the phone', () => {
    // Find a game where player 0 sends an attack within a few moves.
    for (let seed = 1; seed < 40; seed++) {
      const server = started(seed);
      let sent = 0;
      for (let i = 0; i < 12 && !sent; i++) {
        play(server, 0);
        sent = server.incoming(1);
      }
      if (!sent) continue;
      // Player 1's phone saw everything so far; it plays and closes its chain with seen = log length.
      const phone = fromState(snapshot(server)) as RaceMatch;
      const seen = server.log.length;
      const move = bestMove(phone, 1);
      const a = play(phone, 1, seen, move);
      const b = play(server, 1, seen, move);
      expect([...a, ...b].every((r) => r.ok)).toBe(true);
      expect(a.map((r) => r.ok && r.step)).toEqual(b.map((r) => r.ok && r.step));
      expect(garbageOf(b[1])).toBe(sent);
      expect(phone.hash()).toBe(server.hash());
      expect(server.boards[1].cells.flat().filter((c) => c.crate).length).toBeGreaterThan(0);
      // A chain closed before the phone had seen the attack carries no crates.
      const late = started(seed);
      for (const s of server.log.slice(1, seen)) late.apply(s);
      expect(garbageOf(play(late, 1, 1)[1])).toBeFalsy();
      return;
    }
    throw new Error('no attack found in 40 seeds');
  });

  it('plays every valid move in full with crates due, and drops the crates when the chain closes', () => {
    for (let seed = 1; seed < 40; seed++) {
      const server = started(seed);
      for (let i = 0; i < 12 && !server.incoming(1); i++) play(server, 0);
      const sent = server.incoming(1);
      if (!sent) continue;
      const seen = server.log.length;
      for (const move of server.boards[1].validMoves()) {
        const copy = fromState(snapshot(server)) as RaceMatch;
        const [r, rest] = play(copy, 1, seen, move);
        expect(r.ok && rest.ok).toBe(true);
        if (!r.ok || !rest.ok) return;
        expect(r.applied.turn?.stats.score).toBeGreaterThan(0);
        expect(r.applied.garbage).toBeUndefined();
        expect(rest.applied.garbage).toBeDefined();
        expect(copy.dropped[1]).toBe(sent);
      }
      return;
    }
    throw new Error('no attack found in 40 seeds');
  });

  it('ends when a player finishes the goals, and that player wins', () => {
    const m = started(9);
    // Pretend the goals are nearly done: the next valid chain on board 0 completes them.
    m.left[0] = [0, 0];
    const [r, rest] = play(m, 0);
    expect(r.ok && rest.ok).toBe(true);
    expect(m.over).toBe(true);
    expect(m.winner()).toBe(0);
    expect(m.submit(1, bestMove(m, 1))).toEqual({ ok: false, reason: 'over' });
  });

  it('when time runs out, the most progress wins, open chains counted in full', () => {
    const m = started(10);
    for (let i = 0; i < 6; i++) play(m, 1);
    // A chain still open when the clock runs out counts too.
    expect(m.submit(0, bestMove(m, 0)).ok).toBe(true);
    m.apply({ t: 'end' });
    expect(m.over).toBe(true);
    expect(m.chainOpen(0)).toBe(false);
    expect(m.scores[0]).toBeGreaterThan(0);
    expect(m.winner()).toBe(m.progress(1) > m.progress(0) ? 1 : m.progress(0) > m.progress(1) ? 0 : m.scores[1] > m.scores[0] ? 1 : null);
  });

  it('replays a long race exactly from its log', () => {
    const m = started(12);
    for (let i = 0; i < 30 && !m.over; i++) play(m, (i % 3 === 0 ? 1 : 0) as 0 | 1);
    const again = fromState(snapshot(m)) as RaceMatch;
    expect(again.hash()).toBe(m.hash());
    expect(again.left).toEqual(m.left);
    expect(again.dropped).toEqual(m.dropped);
  });
});

describe('Race on the clock', () => {
  /** A move on p's board that joins p's open chain `at` ms in, if one is there. */
  function joinAt(m: RaceMatch, p: 0 | 1, at: number): Submitted | null {
    for (const mv of m.boards[p].validMoves()) {
      const r = m.submit(p, { ...mv, at });
      if (r.ok) return r;
    }
    return null;
  }

  it('lets a move join the chain still playing, and counts the chain only when it closes', () => {
    for (let seed = 1; seed < 40; seed++) {
      const m = started(seed);
      expect(m.submit(0, bestMove(m, 0)).ok).toBe(true);
      expect(m.chainOpen(0)).toBe(true);
      const joined = joinAt(m, 0, 300);
      if (!joined) continue;
      expect(joined.ok && joined.step.t === 'move' && joined.step.move.at).toBe(300);
      // Nothing counts while it is open.
      expect(m.scores[0]).toBe(0);
      expect(m.left[0]).toEqual(m.config.goals.map((g) => g.count));
      const rest = m.rest(0, m.log.length);
      expect(rest.ok).toBe(true);
      expect(m.scores[0]).toBeGreaterThan(0);
      expect(m.chainOpen(0)).toBe(false);
      // And it all replays the same.
      expect((fromState(snapshot(m)) as RaceMatch).hash()).toBe(m.hash());
      return;
    }
    throw new Error('no move joined a chain in 40 seeds');
  });

  it('refuses a time that is before the last move, after the chain went quiet, or with no chain open', () => {
    const m = started(5);
    expect(m.submit(0, { ...bestMove(m, 0), at: 100 })).toEqual({ ok: false, reason: 'time' });
    expect(m.submit(0, bestMove(m, 0)).ok).toBe(true);
    // A new chain while one is open: the phone must close it first.
    expect(m.submit(0, bestMove(m, 0))).toEqual({ ok: false, reason: 'invalid' });
    expect(m.submit(0, { ...bestMove(m, 0), at: 60_000 + CHAIN_GRACE })).toEqual({ ok: false, reason: 'time' });
    const joined = [400, 800, 1200].some((at) => joinAt(m, 0, at));
    if (joined) {
      const last = (m.log[m.log.length - 1] as { move: Move }).move.at!;
      expect(m.submit(0, { ...bestMove(m, 0), at: last - 1 })).toEqual({ ok: false, reason: 'time' });
    }
    expect(m.rest(1, 1)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('sends one attack for a whole chain, when it closes', () => {
    for (let seed = 1; seed < 60; seed++) {
      const m = started(seed);
      expect(m.submit(0, bestMove(m, 0)).ok).toBe(true);
      for (const at of [200, 500, 900]) joinAt(m, 0, at);
      if (m.incoming(1)) throw new Error('an attack went before the chain closed');
      m.rest(0, m.log.length);
      if (!m.incoming(1)) continue;
      expect(m.incoming(1)).toBeLessThanOrEqual(m.config.maxAttack);
      return;
    }
    throw new Error('no chain sent an attack in 60 seeds');
  });
});

describe('Race with steps in flight', () => {
  it('drops the same crates on the server and on a phone whose own steps are still unconfirmed', () => {
    for (let seed = 1; seed < 60; seed++) {
      const server = started(seed);
      // Player 0's first chain must send crates for this test to mean anything.
      const probe = fromState(snapshot(server)) as RaceMatch;
      play(probe, 0);
      if (!probe.incoming(1)) continue;

      const phone = fromState(snapshot(server)) as RaceMatch; // player 1's phone, has seen 'go' (1 step)
      const m1 = bestMove(phone, 1);
      expect(play(phone, 1, 1, m1).every((r) => r.ok)).toBe(true);
      const m2 = bestMove(phone, 1);
      expect(phone.submit(1, m2).ok).toBe(true);
      // Meanwhile the server got player 0's chain first, then the phone's steps.
      const attack = play(server, 0);
      expect(attack.every((r) => r.ok)).toBe(true);
      expect(play(server, 1, 1, m1).every((r) => r.ok)).toBe(true);
      expect(server.submit(1, m2).ok).toBe(true);
      // The phone receives player 0's move and rest as server steps 2 and 3 (indexes 1, 2).
      attack.forEach((r, i) => r.ok && phone.apply(r.step, 1 + i));
      // Its next rest has seen 3 server steps: the attack counts on both sides.
      const a = phone.rest(1, 3);
      const b = server.rest(1, 3);
      expect(a.ok && b.ok).toBe(true);
      if (a.ok && b.ok) expect(a.step).toEqual(b.step);
      expect(garbageOf(b)).toBeTruthy();
      expect(phone.hash()).toBe(server.hash());
      return;
    }
    throw new Error('no attacking first chain found');
  });

  it("counts an opponent's steps on a phone whose own unconfirmed rest already won there", () => {
    for (let seed = 1; seed < 60; seed++) {
      const server = started(seed);
      // Player 0 sends crates to player 1, and both sides see it.
      play(server, 0);
      if (!server.incoming(1)) continue;
      const seen = server.log.length;
      const phone = fromState(snapshot(server)) as RaceMatch; // player 0's phone
      // Player 0 is one chain from the finish, and plays it on the phone first.
      server.left[0] = [0, 0];
      phone.left[0] = [0, 0];
      const win = bestMove(phone, 0);
      expect(play(phone, 0, seen, win).every((r) => r.ok)).toBe(true);
      expect(phone.over).toBe(true);
      // The server got player 1's chain first: its crates drop, then player 0 wins.
      const hit = play(server, 1, seen);
      expect(garbageOf(hit[1])).toBeTruthy();
      expect(play(server, 0, seen, win).every((r) => r.ok)).toBe(true);
      // The phone gets player 1's steps after its own win: they must still count there.
      hit.forEach((r, i) => r.ok && phone.apply(r.step, seen + i));
      expect(phone.hash()).toBe(server.hash());
      expect(phone.winner()).toBe(0);
      return;
    }
    throw new Error('no attacking first chain found');
  });
});
