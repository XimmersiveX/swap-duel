import { MODES } from './matches';
import { closeChain, sawOf, type Mode } from './modes';

/**
 * Bump when the messages between phone and server change, or a rule changes that the fixed opening
 * below may never reach (a rare power-up combo, say): the fingerprint can't see those by itself.
 */
const PROTOCOL = 9;

let cached: string | null = null;

/** FNV-1a over a string's char codes, from `h` (to go on from an earlier part). */
export function fnv1a(s: string, h = 2166136261): number {
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}

/**
 * A short code for the rules this build plays by: each two-player mode plays a fixed opening and the
 * boards it ends on are hashed, so any change to the rules changes it with nobody remembering to bump
 * a version. A phone sends it when it joins; the server turns away a phone whose rules differ from its
 * own (an old copy of the page), since the two would disagree on every board.
 */
export function rulesFingerprint(): string {
  if (cached) return cached;
  let h = 2166136261;
  const mix = (s: string) => (h = fnv1a(s, h));
  for (const mode of Object.keys(MODES).sort() as Mode[]) {
    const m = MODES[mode](20261203, 0);
    m.apply({ t: 'go' });
    for (let i = 0; i < 24; i++) {
      // Some time after the go: inside every mode's clock.
      const who = ([i % 2, 1 - (i % 2)] as (0 | 1)[]).find((q) => m.canMove(q, 10_000));
      if (who === undefined) break;
      const board = m.board(who);
      const move = board.findValidMove();
      if (!move) break;
      m.submit(who, { ...move, saw: sawOf(board, move) }, m.log.length);
      closeChain(m, who);
    }
    mix(`${mode}:${m.log.length}:${m.hash()};`);
  }
  cached = `${PROTOCOL}.${h.toString(36)}`;
  return cached;
}
