export type PowerKind = 'rocketH' | 'rocketV' | 'bomb' | 'propeller' | 'orb';
/** A power-up the player keeps in the tray and places on the board (a rocket picks its own way). */
export type BoostKind = 'propeller' | 'rocket' | 'bomb' | 'orb';
/** A moon can't be matched or blasted: it is brought down, and counts when it reaches the bottom. */
export type PieceKind = 'gem' | 'moon' | PowerKind;

/** A gem has a colour 0..5; a power-up or a moon has colour -1. */
export interface Piece {
  id: number;
  kind: PieceKind;
  color: number;
}

export interface Cell {
  hole: boolean;
  /** Crate hit points left; a crate cell holds no piece. */
  crate: number;
  /** Ice layers on the floor of the cell, broken when the cell is cleared or hit. */
  ice: number;
  /** A frozen gem: it can't be swapped and doesn't fall; clearing it (a match or a blast) breaks the frost. */
  frost: number;
  /** An ember (in a crate cell, `crate` 1): put out like a crate, and it spreads into gems (see Game). */
  ember: number;
  /** A sun tile on the floor of the cell: 1 dark, 2 lit. Only a power-up's blast lights it (see Engine.lightSun). */
  sun: number;
  /** Meadow on the floor of the cell: 1 bare, 2 in bloom. A match that touches bloom spreads it to all its cells (see Engine.spreadBloom). */
  bloom: number;
  piece: Piece | null;
}

export interface Pos {
  x: number;
  y: number;
}

/** What an activation does; the power-up kinds plus the bigger shapes combos make. */
export type EffectKind = PowerKind | 'cross' | 'wideCross' | 'bigBomb' | 'superOrb';

export interface FallPath {
  id: number;
  /** Tick at which path[0] applies. */
  start: number;
  path: Pos[];
  /** Set for a piece that entered from above the board. */
  spawned?: Piece;
  /** On the clock (ADR 0002): the time, in ms of the move, the piece is at each cell of path. */
  times?: number[];
}

export type GameEvent =
  | { type: 'swap'; a: Pos; b: Pos; aId: number; bId: number }
  | { type: 'swapBack'; a: Pos; b: Pos; aId: number; bId: number }
  | { type: 'merge'; id: number; from: Pos; to: Pos }
  /** cascade: on the clock (ADR 0002), the cascade of the match it is in (its sound); otherwise the phase's. */
  | { type: 'clear'; id: number; at: Pos; color: number; kind: Piece['kind']; toward?: Pos; delay?: number; cascade?: number }
  | { type: 'create'; piece: Piece; at: Pos }
  /** bonus: the end-of-level bonus, the n-th leftover move (0 first), flown in from the moves counter. */
  /** tray: a power-up placed from the tray (thrown in from its button). */
  | { type: 'transform'; at: Pos; piece: Piece; fromId: number; bonus?: number; tray?: true }
  | {
      type: 'activate';
      id: number;
      effect: EffectKind;
      at: Pos;
      cells: Pos[];
      targets?: Pos[];
      /** For a propeller: one key per target, matching the 'land' event that ends that flight. */
      keys?: string[];
      color?: number;
    }
  | { type: 'land'; key: string; at: Pos }
  /** Crates dropped onto the board by the other player (Race); ids are the gems they replaced. */
  | { type: 'garbage'; cells: Pos[]; ids: number[] }
  | { type: 'crate'; at: Pos; hp: number; delay?: number }
  | { type: 'ice'; at: Pos; layers: number; delay?: number }
  | { type: 'frost'; at: Pos; delay?: number }
  /** A sun tile was lit by a blast. */
  | { type: 'sun'; at: Pos; delay?: number }
  /** A bare meadow tile came into bloom: a match over it touched bloom. */
  | { type: 'bloom'; at: Pos }
  /** An ember was put out (by a match next to it or a blast). */
  | { type: 'ember'; at: Pos; delay?: number }
  /** An ember spread: the gem `id` at `at`, next to the ember at `from`, burned into a new ember. */
  | { type: 'spread'; from: Pos; at: Pos; id: number }
  /** A moon reached the bottom of its column and is collected. */
  | { type: 'moon'; id: number; at: Pos }
  | { type: 'fall'; paths: FallPath[]; ticks: number }
  | { type: 'shuffle'; moves: { id: number; to: Pos }[] }
  /** `p`: the player credited (Scramble, ADR 0004); left out in single player. */
  | { type: 'score'; amount: number; at: Pos; cascade: number; p?: 0 | 1 };

export interface Phase {
  events: GameEvent[];
  /** End-of-level show: this phase starts a round of power-ups going off (see Engine.finale). */
  round?: true;
  /** On the clock (ADR 0002): the time, in ms of the move, each event starts at (one per event). */
  times?: number[];
}

/**
 * What an event changes on the board: the cells and the pieces it touches, or the whole board. The
 * client plays a later turn's event only once earlier turns are done with any of it (levels play
 * turns alongside each other), so a new event type must say what it touches here.
 */
export function touches(e: GameEvent): { cells: Pos[]; ids: number[]; all?: true } {
  switch (e.type) {
    case 'swap':
    case 'swapBack':
      return { cells: [e.a, e.b], ids: [e.aId, e.bId] };
    case 'merge':
      return { cells: [e.from, e.to], ids: [e.id] };
    case 'clear':
      return { cells: [e.at], ids: [e.id] };
    case 'create':
      return { cells: [e.at], ids: [e.piece.id] };
    case 'transform':
      return { cells: [e.at], ids: [e.fromId, e.piece.id] };
    case 'activate':
      return { cells: [e.at, ...e.cells, ...(e.targets ?? [])], ids: [e.id] };
    case 'land':
    case 'crate':
    case 'ice':
    case 'frost':
    case 'ember':
    case 'sun':
    case 'bloom':
      return { cells: [e.at], ids: [] };
    case 'spread':
      return { cells: [e.from, e.at], ids: [e.id] };
    case 'moon':
      return { cells: [e.at], ids: [e.id] };
    case 'garbage':
      return { cells: e.cells, ids: e.ids };
    case 'fall':
      return { cells: e.paths.flatMap((p) => p.path), ids: e.paths.map((p) => p.id) };
    case 'shuffle':
      return { cells: [], ids: [], all: true };
    case 'score':
      return { cells: [], ids: [] };
    default: {
      const never: never = e;
      return never;
    }
  }
}

export interface TurnStats {
  /** Gems cleared, by colour. */
  cleared: number[];
  crates: number;
  ice: number;
  frost: number;
  moons: number;
  /** Embers put out. */
  embers: number;
  /** Sun tiles lit. */
  suns: number;
  /** Meadow tiles brought into bloom. */
  blooms: number;
  score: number;
  powersMade: number;
  combos: number;
  maxCascade: number;
}

export function emptyStats(): TurnStats {
  return { cleared: [0, 0, 0, 0, 0, 0], crates: 0, ice: 0, frost: 0, moons: 0, embers: 0, suns: 0, blooms: 0, score: 0, powersMade: 0, combos: 0, maxCascade: 0 };
}
