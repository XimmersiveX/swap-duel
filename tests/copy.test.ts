import { describe, expect, it } from 'vitest';
import { samePos } from '../src/logic/board';
import { MatchCopy } from '../src/logic/copy';
import { snapshot } from '../src/logic/modes';
import { RaceMatch } from '../src/logic/race';
import { TurnsMatch } from '../src/logic/versus';

describe("a phone's copy of a match", () => {
  it('plays its own move at once, skips the echo, applies the other phone, and checks the hash', () => {
    const server = new TurnsMatch(5, 0);
    const copy = new MatchCopy(snapshot(server));
    const mine = server.board().findValidMove()!;
    expect(copy.play(0, mine)).toMatchObject({ ok: true, msgs: [{ t: 'move', seen: 0, move: mine }] });
    expect(copy.pending).toBe(1);

    const s1 = server.submit(0, mine);
    if (!s1.ok) throw new Error('server refused');
    const echo = copy.receive(0, 1, s1.step, server.hash());
    expect(echo).toEqual({ applied: null, resync: null, checked: true });
    expect(copy.pending).toBe(0);

    const theirs = server.board().findValidMove()!;
    const s2 = server.submit(1, theirs);
    if (!s2.ok) throw new Error('server refused');
    const r = copy.receive(0, 2, s2.step, server.hash());
    expect(r.applied?.turn).toBeDefined();
    expect(r.resync).toBeNull();
    expect(copy.match.hash()).toBe(server.hash());

    // A wrong hash is drift; a skipped seq is a gap (and changes nothing).
    expect(copy.receive(0, 4, s2.step, server.hash())).toMatchObject({ resync: 'gap' });
    const s3 = server.submit(0, server.board().findValidMove()!);
    if (!s3.ok) throw new Error('server refused');
    expect(copy.receive(0, 3, s3.step, 'nope')).toMatchObject({ resync: 'drift' });
  });

  it("reports drift when a step won't replay here, instead of throwing", () => {
    const server = new RaceMatch(5);
    server.apply({ t: 'go' });
    const copy = new MatchCopy(snapshot(server));
    // A swap that makes no match: no server would log it, so a copy can't replay it.
    const b = server.boards[1];
    let bad = null;
    for (let y = 0; y < b.h && !bad; y++) {
      for (let x = 0; x + 1 < b.w && !bad; x++) {
        const mv = { a: { x, y }, b: { x: x + 1, y } };
        if (!b.validMoves().some((v) => samePos(v.a, mv.a) && samePos(v.b, mv.b))) bad = mv;
      }
    }
    expect(bad).not.toBeNull();
    expect(copy.receive(0, 2, { t: 'move', p: 1, move: bad! }, server.hash())).toMatchObject({ applied: null, resync: 'drift' });
  });
});
