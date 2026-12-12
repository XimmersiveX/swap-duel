import { key, samePos, type Board } from './board';
import type { PowerKind, Pos } from './types';

export interface Run {
  dir: 'h' | 'v';
  cells: Pos[];
}

export interface MatchGroup {
  color: number;
  cells: Pos[];
  runs: Run[];
  squares: Pos[][];
}

/** Lines of 3+ and 2x2 squares of one colour, joined into groups where they share a cell. */
export function findGroups(board: Pick<Board, 'w' | 'h' | 'gemColor'>): MatchGroup[] {
  const { w, h } = board;
  const colors = new Int8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) colors[y * w + x] = board.gemColor(x, y);
  return findGroupsIn(colors, w, h);
}

/** findGroups on the board's gem colours, row by row (-1 where no gem matches). */
export function findGroupsIn(colors: ArrayLike<number>, w: number, h: number): MatchGroup[] {
  const runs: Run[] = [];
  const squares: Pos[][] = [];

  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      const col = colors[y * w + x];
      let end = x + 1;
      while (col >= 0 && end < w && colors[y * w + end] === col) end++;
      if (col >= 0 && end - x >= 3) runs.push({ dir: 'h', cells: range(x, end).map((i) => ({ x: i, y })) });
      x = end;
    }
  }
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      const col = colors[y * w + x];
      let end = y + 1;
      while (col >= 0 && end < h && colors[end * w + x] === col) end++;
      if (col >= 0 && end - y >= 3) runs.push({ dir: 'v', cells: range(y, end).map((i) => ({ x, y: i })) });
      y = end;
    }
  }
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const col = colors[y * w + x];
      if (col < 0) continue;
      if (colors[y * w + x + 1] === col && colors[(y + 1) * w + x] === col && colors[(y + 1) * w + x + 1] === col) {
        squares.push([
          { x, y },
          { x: x + 1, y },
          { x, y: y + 1 },
          { x: x + 1, y: y + 1 },
        ]);
      }
    }
  }

  // Union the shapes that share a cell.
  const shapes: { run?: Run; square?: Pos[]; cells: Pos[] }[] = [
    ...runs.map((r) => ({ run: r, cells: r.cells })),
    ...squares.map((s) => ({ square: s, cells: s })),
  ];
  const parent = shapes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const owner = new Map<number, number>();
  shapes.forEach((s, i) => {
    for (const c of s.cells) {
      const k = key(c, w);
      const o = owner.get(k);
      if (o === undefined) owner.set(k, i);
      else parent[find(i)] = find(o);
    }
  });

  const groups = new Map<number, MatchGroup>();
  shapes.forEach((s, i) => {
    const root = find(i);
    let g = groups.get(root);
    if (!g) {
      g = { color: colors[key(s.cells[0], w)], cells: [], runs: [], squares: [] };
      groups.set(root, g);
    }
    if (s.run) g.runs.push(s.run);
    if (s.square) g.squares.push(s.square);
  });
  for (const g of groups.values()) {
    const seen = new Set<number>();
    for (const shape of [...g.runs.map((r) => r.cells), ...g.squares]) {
      for (const c of shape) {
        const k = key(c, w);
        if (!seen.has(k)) {
          seen.add(k);
          g.cells.push(c);
        }
      }
    }
  }
  // Stable order: by first cell, top-left first.
  return [...groups.values()].sort((a, b) => first(a, w) - first(b, w));
}

function first(g: MatchGroup, w: number) {
  return Math.min(...g.cells.map((c) => key(c, w)));
}

function range(a: number, b: number) {
  return Array.from({ length: b - a }, (_, i) => a + i);
}

/** Which power-up a group makes: 5 in a line an orb, L/T a bomb, 4 a rocket, a square a propeller. */
export function powerFor(g: MatchGroup): PowerKind | null {
  const longest = Math.max(0, ...g.runs.map((r) => r.cells.length));
  if (longest >= 5) return 'orb';
  const hasH = g.runs.some((r) => r.dir === 'h');
  const hasV = g.runs.some((r) => r.dir === 'v');
  if (hasH && hasV) return 'bomb';
  if (longest === 4) {
    const run = g.runs.find((r) => r.cells.length === 4)!;
    return run.dir === 'h' ? 'rocketH' : 'rocketV';
  }
  if (g.squares.length) return 'propeller';
  return null;
}

/** Where the new power-up appears: a cell the player moved, the L/T corner, or the middle. */
export function powerSpot(g: MatchGroup, kind: PowerKind, preferred: Pos[]): Pos {
  const inGroup = (p: Pos) => g.cells.some((c) => samePos(c, p));
  const pref = preferred.find(inGroup);
  if (pref) return pref;
  if (kind === 'bomb') {
    for (const h of g.runs.filter((r) => r.dir === 'h')) {
      for (const v of g.runs.filter((r) => r.dir === 'v')) {
        const hit = h.cells.find((c) => v.cells.some((d) => samePos(c, d)));
        if (hit) return hit;
      }
    }
  }
  if (kind === 'propeller' && g.squares.length) return g.squares[0][2];
  const longest = g.runs.reduce<Run | null>((m, r) => (!m || r.cells.length > m.cells.length ? r : m), null);
  if (longest) return longest.cells[Math.floor((longest.cells.length - 1) / 2)];
  return g.cells[0];
}
