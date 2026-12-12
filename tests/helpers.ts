import { vi } from 'vitest';
import type { Conn } from '../src/net/lobby';
import type { ServerMsg } from '../src/net/protocol';
import { Board, setEmber } from '../src/logic/board';
import { Rng } from '../src/logic/rng';
import type { Phase, PieceKind } from '../src/logic/types';

/**
 * A board from a picture: digits are gem colours, letters power-ups
 * (h rocketH, v rocketV, b bomb, p propeller, o orb), # a hole, C a crate, E an ember.
 */
export function boardFrom(rows: string[], seed = 1, colors = 5): Board {
  const h = rows.length;
  const w = rows[0].length;
  const b = new Board(w, h, colors, new Rng(seed));
  const kinds: Record<string, PieceKind> = { h: 'rocketH', v: 'rocketV', b: 'bomb', p: 'propeller', o: 'orb' };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ch = rows[y][x];
      const c = b.cells[y][x];
      if (ch === '#') c.hole = true;
      else if (ch === 'C') c.crate = 1;
      else if (ch === 'E') setEmber(c);
      else if (kinds[ch]) c.piece = b.newPiece(kinds[ch]);
      else c.piece = b.newPiece('gem', Number(ch));
    }
  }
  return b;
}

export function picture(b: Board): string[] {
  const letters: Record<string, string> = { rocketH: 'h', rocketV: 'v', bomb: 'b', propeller: 'p', orb: 'o' };
  return b.cells.map((row) =>
    row
      .map((c) => (c.hole ? '#' : c.ember ? 'E' : c.crate ? 'C' : !c.piece ? '_' : c.piece.kind === 'gem' ? String(c.piece.color) : letters[c.piece.kind]))
      .join(''),
  );
}

/** A phone's localStorage, empty, in place of the real one until vi.unstubAllGlobals(). */
export function stubStorage(): Map<string, string> {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  return kept;
}

/** Fake timers that also reach Date and performance (the clocks the lobby and match copies keep). */
export const fakeClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });

/** Every event of a turn, phase after phase. */
export const events = (phases: Phase[]) => phases.flatMap((p) => p.events);

/** Two phones' ids and secrets, for the friends tests. */
export const A = { id: 'a'.repeat(32), secret: '1'.repeat(32) };
export const B = { id: 'b'.repeat(32), secret: '2'.repeat(32) };

/** A fake phone's connection: what the server sent it, all of a kind, or the last of a kind. */
export function phone() {
  const got: ServerMsg[] = [];
  const conn: Conn = { send: (m) => got.push(JSON.parse(JSON.stringify(m))) };
  const all = <T extends ServerMsg['t']>(t: T) => got.filter((m) => m.t === t) as Extract<ServerMsg, { t: T }>[];
  const last = <T extends ServerMsg['t']>(t: T) => all(t).at(-1);
  return { conn, got, all, last };
}
