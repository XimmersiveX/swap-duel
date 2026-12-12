import { Board } from './board';
import { Chain } from './chain';
import { Engine } from './engine';
import { FULL_BOARD, ReplayError, boardHash, higherScore, winnerOf, type Applied, type Match, type Move, type Step, type Submitted } from './modes';
import { Rng } from './rng';

export interface TurnsConfig {
  layout: string[];
  colors: number;
  /** Moves each player gets; the higher score after both have used them wins. */
  movesEach: number;
}

export const TURNS_DEFAULT: TurnsConfig = { layout: FULL_BOARD, colors: 5, movesEach: 15 };

/**
 * Take Turns: two players share one board and alternate moves. Each scores what their own move sets
 * off (cascades included). A move resolves on the clock (ADR 0003): one move, the whole of its chain.
 */
export class TurnsMatch implements Match {
  readonly mode = 'turns' as const;
  /** The one board both players share. */
  shared: Board;
  engine: Engine;
  scores: [number, number] = [0, 0];
  movesLeft: [number, number];
  /** Whose move it is. */
  turn: 0 | 1;
  over = false;
  log: Step[] = [];

  constructor(
    public readonly seed: number,
    public readonly first: 0 | 1 = 0,
    public readonly config: TurnsConfig = TURNS_DEFAULT,
  ) {
    this.shared = Board.fromLayout(config.layout, config.colors, new Rng(seed));
    this.engine = new Engine(this.shared);
    this.movesLeft = [config.movesEach, config.movesEach];
    this.turn = first;
  }

  submit(p: 0 | 1, move: Move): Submitted {
    if (this.over) return { ok: false, reason: 'over' };
    if (p !== this.turn) return { ok: false, reason: 'not-your-turn' };
    const r = new Chain(this.shared).play(this.engine, move.a, move.b);
    if (!r.ok) return r;
    const turn = r.turn;
    const step: Step = { t: 'move', p, move: { a: { ...move.a }, b: { ...move.b } } };
    this.log.push(step);
    this.scores[p] += turn.stats.score;
    this.movesLeft[p]--;
    if (this.movesLeft[0] === 0 && this.movesLeft[1] === 0) this.over = true;
    else this.turn = this.movesLeft[1 - p] > 0 ? ((1 - p) as 0 | 1) : p;
    return { ok: true, step, applied: { board: p, turn } };
  }

  apply(step: Step): Applied {
    if (step.t === 'forfeit') {
      this.log.push(step);
      this.over = true;
      return {};
    }
    if (step.t !== 'move') return {};
    const r = this.submit(step.p, step.move);
    if (!r.ok) throw new ReplayError(`turns: step refused on replay (${r.reason})`);
    return r.applied;
  }

  canMove(p: 0 | 1): boolean {
    return !this.over && this.turn === p;
  }

  board(): Board {
    return this.shared;
  }

  winner(): 0 | 1 | null {
    return this.over ? winnerOf(this.log, this.scores) : null;
  }

  leader(): 0 | 1 | null {
    return higherScore(this.scores);
  }

  standing(p: 0 | 1): number {
    return this.scores[p];
  }

  hash(): string {
    return boardHash(2166136261, this.shared.cells).toString(36) + ':' + this.scores.join(',');
  }
}
