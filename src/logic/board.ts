import { Rng } from './rng';
import type { Cell, Piece, PieceKind, PowerKind, Pos } from './types';

export const isPowerKind = (k: PieceKind | undefined): k is PowerKind => k !== undefined && k !== 'gem' && k !== 'moon';
export const isPower = (p: Piece | null | undefined): p is Piece & { kind: PowerKind } => isPowerKind(p?.kind);
export const isGem = (p: Piece | null | undefined): p is Piece => !!p && p.kind === 'gem';
export const isMoon = (p: Piece | null | undefined): p is Piece => !!p && p.kind === 'moon';
/** A gem that may be moved: shuffled, turned into a crate or a bonus (not frozen). */
export const looseGem = (c: Cell) => isGem(c.piece) && !c.frost;
/** Can hold a piece: not a hole, not a crate (Board.open, for a cell in hand). */
export const openCell = (c: Cell) => !c.hole && c.crate === 0;
/** Holds a piece the player can swap and gravity can move: open and not frozen (Board.movable, for a cell in hand). */
export const movableCell = (c: Cell) => openCell(c) && !c.frost;
/** Makes a cell an ember: a one-hit crate that burns (an ember is always a crate cell with crate 1). */
export const setEmber = (c: Cell) => {
  c.piece = null;
  c.crate = 1;
  c.ember = 1;
};
export const key = (p: Pos, w: number) => p.y * w + p.x;
export const samePos = (a: Pos, b: Pos) => a.x === b.x && a.y === b.y;
export const adjacent = (a: Pos, b: Pos) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;

/**
 * Layout characters, one per cell:
 *   .  plain cell      #  hole (not part of the board)
 *   c  crate (1 hit)   C  crate (2 hits)
 *   i  ice (1 layer)   I  ice (2 layers)
 *   f  frozen gem (stuck in place until cleared)
 *   m  moon (bring it down to the bottom)
 *   e  ember (put out like a 1-hit crate; spreads into gems)
 *   s  sun tile (a dark tile under a gem; only a power-up's blast lights it)
 *   g  bare meadow (a tile under a gem; blooms when a match over it touches bloom)
 *   b  meadow in bloom (spreads through matches that touch it)
 */
export class Board {
  cells: Cell[][];
  nextId = 1;
  /**
   * New gems never complete a match where they land (recoloured if they would), so no cascade comes
   * from lucky refills; pieces already on the board still slide into matches. Scramble only.
   */
  calmRefills = false;

  constructor(
    public w: number,
    public h: number,
    public colors: number,
    public rng: Rng,
    /** The cells, when the caller has made them already (clone). */
    cells?: Cell[][],
  ) {
    this.cells =
      cells ??
      Array.from({ length: h }, () =>
        Array.from({ length: w }, () => ({ hole: false, crate: 0, ice: 0, frost: 0, ember: 0, sun: 0, bloom: 0, piece: null }) as Cell),
      );
  }

  static fromLayout(layout: string[], colors: number, rng: Rng): Board {
    const h = layout.length;
    const w = Math.max(...layout.map((r) => r.length));
    const b = new Board(w, h, colors, rng);
    const moons: Pos[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const ch = layout[y][x] ?? '#';
        const c = b.cells[y][x];
        if (ch === '#') c.hole = true;
        else if (ch === 'c') c.crate = 1;
        else if (ch === 'C') c.crate = 2;
        else if (ch === 'i') c.ice = 1;
        else if (ch === 'I') c.ice = 2;
        else if (ch === 'f') c.frost = 1;
        else if (ch === 'm') moons.push({ x, y });
        else if (ch === 'e') setEmber(c);
        else if (ch === 's') c.sun = 1;
        else if (ch === 'g') c.bloom = 1;
        else if (ch === 'b') c.bloom = 2;
      }
    }
    b.fillFresh();
    for (const m of moons) b.cells[m.y][m.x].piece = b.newPiece('moon');
    return b;
  }

  /**
   * An independent copy with its own rng in the same state, for trying moves without changing this
   * one. `blind`: the rng is in another state, so the refills a move gets there aren't the real ones
   * (a bot that plays fair).
   */
  clone({ blind = false } = {}): Board {
    const b = new Board(this.w, this.h, this.colors, new Rng(0), copyCells(this.cells));
    b.nextId = this.nextId;
    b.rng.state = this.rng.state;
    b.calmRefills = this.calmRefills;
    if (blind) b.rng.state = (b.rng.state ^ 0x9e3779b9) >>> 0;
    return b;
  }

  /** Becomes a copy of another board of the same level (cells, ids, rng), in place, so whatever draws it keeps it. */
  copyFrom(o: Board) {
    this.cells = copyCells(o.cells);
    this.spawnRows = null;
    this.nextId = o.nextId;
    this.rng.state = o.rng.state;
    this.calmRefills = o.calmRefills;
  }

  inside(x: number, y: number) {
    return x >= 0 && y >= 0 && x < this.w && y < this.h;
  }

  cell(x: number, y: number): Cell | null {
    return this.inside(x, y) ? this.cells[y][x] : null;
  }

  /** Part of the board (not a hole). */
  playable(x: number, y: number) {
    const c = this.cell(x, y);
    return !!c && !c.hole;
  }

  /** Can hold a piece: on the board and not a crate. */
  open(x: number, y: number) {
    const c = this.cell(x, y);
    return !!c && openCell(c);
  }

  /** Holds a piece the player can swap and gravity can move: open and not frozen. */
  movable(x: number, y: number) {
    const c = this.cell(x, y);
    return !!c && movableCell(c);
  }

  piece(x: number, y: number): Piece | null {
    return this.cell(x, y)?.piece ?? null;
  }

  gemColor(x: number, y: number): number {
    const p = this.piece(x, y);
    return p && p.kind === 'gem' ? p.color : -1;
  }

  newPiece(kind: PieceKind, color = -1): Piece {
    return { id: this.nextId++, kind, color: kind === 'gem' ? color : -1 };
  }

  randomGem(): Piece {
    return this.newPiece('gem', this.rng.int(this.colors));
  }

  /** The row where new pieces enter column x, or -1 if the column has no board. */
  spawnRow(x: number): number {
    if (!this.spawnRows) {
      this.spawnRows = [];
      for (let xx = 0; xx < this.w; xx++) {
        let s = -1;
        for (let y = 0; y < this.h && s < 0; y++) if (this.playable(xx, y)) s = y;
        this.spawnRows.push(s);
      }
    }
    return this.spawnRows[x] ?? -1;
  }

  /** spawnRow's answers: holes are set once, by fromLayout (or copyFrom, which clears this). */
  private spawnRows: number[] | null = null;

  forEachCell(fn: (c: Cell, x: number, y: number) => void) {
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) fn(this.cells[y][x], x, y);
  }

  /** Fills every open cell with gems that make no match, retrying until a move exists. */
  fillFresh() {
    for (let attempt = 0; attempt < 200; attempt++) {
      this.forEachCell((c, x, y) => {
        c.piece = null;
        if (!this.open(x, y)) return;
        const allowed: number[] = [];
        for (let col = 0; col < this.colors; col++) if (!this.wouldMatch(x, y, col)) allowed.push(col);
        const color = allowed.length ? this.rng.pick(allowed) : this.rng.int(this.colors);
        c.piece = this.newPiece('gem', color);
      });
      if (this.hasValidMove()) return;
    }
  }

  /** Whether placing colour col at (x,y) completes a line or square with cells above/left. */
  private wouldMatch(x: number, y: number, col: number) {
    const g = (xx: number, yy: number) => this.gemColor(xx, yy);
    if (g(x - 1, y) === col && g(x - 2, y) === col) return true;
    if (g(x, y - 1) === col && g(x, y - 2) === col) return true;
    if (g(x - 1, y) === col && g(x, y - 1) === col && g(x - 1, y - 1) === col) return true;
    return false;
  }

  /** The colours the gem at (x,y) could have without being part of a match. */
  calmColors(x: number, y: number): number[] {
    const piece = this.piece(x, y)!;
    const was = piece.color;
    const out: number[] = [];
    for (let c = 0; c < this.colors; c++) {
      piece.color = c;
      if (!this.matchesAt(x, y)) out.push(c);
    }
    piece.color = was;
    return out;
  }

  /** `calmRefills`: the new gem at (x,y), if it landed in a match, takes a colour that makes none (if any does). */
  calmNew(x: number, y: number) {
    if (!this.matchesAt(x, y)) return;
    const ok = this.calmColors(x, y);
    if (ok.length) this.piece(x, y)!.color = this.rng.pick(ok);
  }

  /** Whether the gem at (x,y) is part of a line of 3 or a 2x2 square. */
  matchesAt(x: number, y: number): boolean {
    const col = this.gemColor(x, y);
    if (col < 0) return false;
    const same = (xx: number, yy: number) => this.gemColor(xx, yy) === col;
    let run = 1;
    for (let i = x - 1; same(i, y); i--) run++;
    for (let i = x + 1; same(i, y); i++) run++;
    if (run >= 3) return true;
    run = 1;
    for (let i = y - 1; same(x, i); i--) run++;
    for (let i = y + 1; same(x, i); i++) run++;
    if (run >= 3) return true;
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      if (same(x + dx, y) && same(x, y + dy) && same(x + dx, y + dy)) return true;
    }
    return false;
  }

  /**
   * A moon pushed out: a and b are a moon and the gem right under it, at the bottom of its column. The
   * swap needs no match: the moon lands at the bottom and leaves the board. (Only there: one row above
   * the bottom, a moon can otherwise come down only by a match along the bottom row.)
   */
  moonPush(a: Pos, b: Pos): boolean {
    if (a.x !== b.x) return false;
    const top = a.y < b.y ? a : b;
    const low = top === a ? b : a;
    return isMoon(this.piece(top.x, top.y)) && low.y === top.y + 1 && isGem(this.piece(low.x, low.y)) && !this.playable(low.x, low.y + 1);
  }

  /** Whether swapping a and b would do anything (a match, a power-up involved, or a moon pushed out). */
  swapWorks(a: Pos, b: Pos): boolean {
    if (!this.movable(a.x, a.y) || !this.movable(b.x, b.y)) return false;
    const pa = this.piece(a.x, a.y);
    const pb = this.piece(b.x, b.y);
    if (!pa || !pb) return false;
    if (isPower(pa) || isPower(pb) || this.moonPush(a, b)) return true;
    this.cells[a.y][a.x].piece = pb;
    this.cells[b.y][b.x].piece = pa;
    const ok = this.matchesAt(a.x, a.y) || this.matchesAt(b.x, b.y);
    this.cells[a.y][a.x].piece = pa;
    this.cells[b.y][b.x].piece = pb;
    return ok;
  }

  /** The moons that can be pushed out now (moonPush with the gem under each, both free to move). */
  pushableMoons(): Pos[] {
    const out: Pos[] = [];
    this.forEachCell((c, x, y) => {
      if (isMoon(c.piece) && this.swapWorks({ x, y }, { x, y: y + 1 }) && this.moonPush({ x, y }, { x, y: y + 1 })) out.push({ x, y });
    });
    return out;
  }

  /** Whether any move does something. */
  hasValidMove(): boolean {
    return this.validMoves(1).length > 0;
  }

  /** A swap that works (used for the hint), else a power-up to tap (a === b), else null. */
  findValidMove(): { a: Pos; b: Pos } | null {
    const moves = this.validMoves();
    return moves.find((m) => !samePos(m.a, m.b)) ?? moves[0] ?? null;
  }

  /**
   * Every move that does something: swaps that match or involve a power-up, and power-up taps (a === b).
   * Stops once it has `limit`.
   */
  validMoves(limit = Infinity): { a: Pos; b: Pos }[] {
    const out: { a: Pos; b: Pos }[] = [];
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const a = { x, y };
        if (isPower(this.piece(x, y))) out.push({ a, b: a });
        for (const b of [{ x: x + 1, y }, { x, y: y + 1 }]) if (this.swapWorks(a, b)) out.push({ a, b });
        if (out.length >= limit) return out;
      }
    }
    return out;
  }
}

/** A copy of a board's cells, pieces copied too (a plain literal: quicker than a spread, same shape). */
function copyCells(cells: Cell[][]): Cell[][] {
  return cells.map((row) =>
    row.map((c) => ({ hole: c.hole, crate: c.crate, ice: c.ice, frost: c.frost, ember: c.ember, sun: c.sun, bloom: c.bloom, piece: c.piece && { ...c.piece } })),
  );
}
