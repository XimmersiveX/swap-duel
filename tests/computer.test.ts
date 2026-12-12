import { afterEach, describe, expect, it, vi } from 'vitest';
import { levelFor, outcome } from '../src/client/computer-level';
import { LocalLink } from '../src/client/local';
import { MatchCopy } from '../src/logic/copy';
import type { Mode } from '../src/logic/modes';
import type { ServerMsg } from '../src/net/protocol';
import { fakeClock, stubStorage } from './helpers';

/** Plays a whole match against the computer through the in-page lobby, moving like a phone. */
async function playOut(mode: Mode) {
  fakeClock();
  // Assigned in the link's callback, which TypeScript can't follow: hence the widened types.
  let copy = null as MatchCopy | null;
  let you = 0 as 0 | 1;
  const seen: ServerMsg['t'][] = [];
  const link: LocalLink = new LocalLink(
    mode,
    (m) => {
      seen.push(m.t);
      if (m.t === 'joined') you = m.you;
      if ((m.t === 'joined' || m.t === 'state') && m.state) copy = new MatchCopy(m.state, m.elapsed, Date.now);
      else if (m.t === 'step') expect(copy!.receive(you, m.seq, m.step, m.hash).resync).toBeNull();
    },
    () => link.send({ t: 'create', name: 'Tester', mode }),
  );
  for (let tick = 0; tick < 2000 && !copy?.match.over; tick++) {
    await vi.advanceTimersByTimeAsync(500);
    if (!copy?.canMove(you)) continue;
    const r = copy.play(you, copy.match.board(you).validMoves()[0]);
    r.msgs.forEach((msg) => link.send(msg));
  }
  link.close();
  return { match: copy!.match, seen, you };
}

describe('a game against the computer', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('plays Take Turns to the end', async () => {
    const { match, seen } = await playOut('turns');
    expect(seen).toContain('seats');
    expect(match.over).toBe(true);
    expect(match.scores[1]).toBeGreaterThan(0);
  });

  it('plays a Race to the end', async () => {
    const { match } = await playOut('race');
    expect(match.over).toBe(true);
  });

  it('plays Scramble to the end, and moves its level by how it went for the person', async () => {
    const kept = stubStorage();
    const start = levelFor('scramble');
    const { match, you } = await playOut('scramble');
    expect(match.over).toBe(true);
    expect(match.scores[0] + match.scores[1]).toBeGreaterThan(0);
    const { won } = outcome(match, you);
    expect(Math.sign(levelFor('scramble') - start)).toBe(won === null ? 0 : won ? 1 : -1);
    expect(kept.has('swap-duel/computer/scramble')).toBe(true);
  });

  it('counts leaving a game while behind as a loss', async () => {
    stubStorage();
    fakeClock();
    const start = levelFor('scramble');
    const link: LocalLink = new LocalLink('scramble', () => {}, () => link.send({ t: 'create', name: 'Tester', mode: 'scramble' }));
    // The person never moves; 30 s in, the computer has scored.
    await vi.advanceTimersByTimeAsync(30_000);
    link.close();
    expect(levelFor('scramble')).toBe(start - 1);
  });
});
