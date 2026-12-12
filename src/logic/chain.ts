import type { Board } from './board';
import { runChain, type ChainResult, type ChainSaves, type ClockInput } from './clock';
import { Engine, type TurnResult } from './engine';
import type { Submitted } from './modes';
import type { Pos } from './types';

/**
 * A move added this long after a chain's last event is too late to join it (ADR 0003): by then the
 * chain has played out on the mover's screen, and its phone should have closed it. Rule time, ms.
 */
export const CHAIN_GRACE = 2000;

/** When a chain's timeline has played out: its last event, or the end of its last fall (ms). */
function endOf(result: TurnResult): number {
  const ph = result.phases[0];
  if (!ph?.times) return 0;
  let end = 0;
  ph.events.forEach((e, i) => {
    end = Math.max(end, ph.times![i]);
    if (e.type === 'fall') for (const path of e.paths) end = Math.max(end, path.times?.[path.times.length - 1] ?? 0);
  });
  return end;
}

/**
 * A chain of moves on the clock on one board (ADR 0002, "move at any time"): the board it starts from,
 * its moves (times in ms into the chain), and the timeline they make. Single-player levels (Game) and
 * Race (one per player) keep one while it plays.
 */
export class Chain {
  /** The board as it was before the chain's first move. */
  readonly snap: Board;
  inputs: ClockInput[] = [];
  /** The whole chain's timeline and stats, as of its last move taken. */
  result: TurnResult | null = null;
  /** Moves the board took and then gave back (see Sim.refunds). */
  refunds = 0;
  private saves: ChainSaves = { saves: [], taken: [], out: [] };
  /** The board as the chain leaves it (null: as it starts). */
  private end: Board | null = null;

  constructor(board: Board) {
    this.snap = board.clone();
  }

  /**
   * Plays the chain again with `input` added, on E's board. When the board takes it, the chain keeps
   * it; when not, the board goes back to where the chain left it and the chain is as it was. Either
   * way the run is returned (a refused first swap's has the pieces going back).
   */
  add(E: Engine, input: ClockInput): ChainResult {
    const inputs = [...this.inputs, input];
    E.board.copyFrom(this.snap);
    const run = runChain(E, inputs, this.saves);
    if (!run.taken[run.taken.length - 1]) {
      E.board.copyFrom(this.end ?? this.snap);
      return run;
    }
    this.inputs = inputs;
    this.saves = run.saves;
    this.end = E.board.clone();
    this.refunds = run.refunds;
    this.result = run.result;
    this.endAt = endOf(run.result);
    return run;
  }

  /**
   * A two-player move `at` ms into the chain (0 for its first), as a match judges it: the chain's
   * timeline when the board takes it; else a first swap making no match ('no-match', with the pieces
   * going back), pieces it names (`saw`) that had moved ('moved'), or a move that can't be made
   * ('invalid'). `p`: the mover, in a chain both players add to (credit, ADR 0004).
   */
  play(E: Engine, a: Pos, b: Pos, at = 0, by: { p?: 0 | 1; saw?: [number, number] } = {}): { ok: true; turn: TurnResult } | Exclude<Submitted, { ok: true }> {
    const first = !this.inputs.length;
    const run = this.add(E, { t: at, a, b, ...by });
    if (run.taken[run.taken.length - 1]) return { ok: true, turn: run.result };
    if (run.why === 'moved') return { ok: false, reason: 'moved' };
    // A swap naming its pieces that made no match at its time, though they were there and at rest (a
    // first move's comes with its pieces going back).
    if (run.why === 'no-match' || (first && Engine.refused(run.result))) return { ok: false, reason: 'no-match', turn: run.result };
    return { ok: false, reason: 'invalid' };
  }

  /**
   * When the chain has played out, in ms into it: its last event, or the end of its last fall. A move
   * after that finds the board at rest, so it starts a new chain instead (Scramble).
   */
  endAt = 0;

  /** Moves kept: those taken (not tray power-ups), less those given back. */
  get moves(): number {
    return this.inputs.filter((i) => !i.boost).length - this.refunds;
  }

  /** The time of the last move, or 0 before any. */
  get lastAt(): number {
    return this.inputs[this.inputs.length - 1]?.t ?? 0;
  }

  /** When the chain's last event starts, in ms into the chain. */
  get quietAt(): number {
    const times = this.result?.phases[0]?.times;
    return times?.length ? times[times.length - 1] : 0;
  }

  /** Whether a move `at` ms into the chain may join it: not before its last move, nor long after it went quiet. */
  canJoin(at: number): boolean {
    return at >= this.lastAt && at <= Math.max(this.lastAt, this.quietAt) + CHAIN_GRACE;
  }
}
