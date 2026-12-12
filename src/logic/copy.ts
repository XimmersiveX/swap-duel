import { fromState } from './matches';
import { ReplayError, sawOf, type Applied, type Match, type MatchState, type Move, type Step, type Submitted } from './modes';

/** The message that tells the server about a move a phone just played. */
export interface MoveMsg {
  t: 'move';
  seen: number;
  move: Move;
}

/** Race (ADR 0003): the message that closes this phone's chain, once it has played out here. */
export interface RestMsg {
  t: 'rest';
  seen: number;
}

/** What a phone sends the server for what it just did here, in order. */
export type SentMsg = MoveMsg | RestMsg;

/** What a step from the server did to a phone's copy. */
export interface Received {
  /** What the step did here, to animate; null for the echo of an own move or rest (played already). */
  applied: Applied | null;
  /**
   * Why this copy must be rebuilt from the server's state, or null: a step was missed ('gap'), or it
   * didn't replay here or the hashes differ ('drift').
   */
  resync: null | 'gap' | 'drift';
  /** Whether the server's hash was compared. */
  checked: boolean;
}

/**
 * A phone's copy of a match, shared by the client, the scripted phones and the MCP player so they
 * can't drift apart: rebuilt from the server's state, own moves played at once and confirmed by the
 * server's echo, everything else applied as it arrives.
 *
 * Most modes trust an own move to play the same on the server (no one else touches the mover's board
 * meanwhile), and the server's hash is checked whenever nothing of its own is unconfirmed. A mode on
 * the server's time (Scramble, ADR 0004) can't know when the server will take a move, so an own move
 * is only sent: it plays here when the server's step comes back, like the other player's, and a
 * refusal changes nothing here. The copy is then always the server's match, checked every step.
 */
export class MatchCopy {
  /** What this phone shows: the server's match plus its own moves still in flight (none on the server's time). */
  match: Match;
  /** Steps received from the server (what this phone's moves say it had seen). */
  seq: number;
  /** Timed modes: when the server's 'go' step was (on `now`'s clock), or null before it. */
  goAt: number | null;
  /** Own steps sent and not yet answered (a move, or a rest: null), oldest first. */
  private flight: (Move | null)[] = [];

  /** `elapsed`: ms since the 'go' step, from the server's state message, if there was one. */
  constructor(
    state: MatchState,
    elapsed?: number,
    private now: () => number = () => performance.now(),
  ) {
    this.match = fromState(state);
    this.seq = state.log.length;
    this.goAt = elapsed !== undefined ? now() - elapsed : null;
  }

  /** Own moves sent that the server hasn't answered yet. */
  get pending(): number {
    return this.flight.length;
  }

  /** Ms since the 'go' step, or null before it. */
  sinceGo(): number | null {
    return this.goAt === null ? null : this.now() - this.goAt;
  }

  /** Whether p may move now, as far as this copy knows. */
  canMove(p: 0 | 1): boolean {
    return this.match.canMove(p, this.sinceGo());
  }

  /**
   * Plays p's move here first; `msgs` is what to send the server, in order (even when the move itself
   * is refused). In Race a move with no `Move.at` starts a new chain, so an open one is closed first;
   * `close` closes the move's own chain at once too (a phone with nothing to add: the computer,
   * scripts), its result in `closed`. On the server's time the move is only sent (with the pieces it
   * swaps, `saw`): `applied` is empty, and the move plays when its step comes back.
   */
  play(p: 0 | 1, move: Move, { close = false } = {}): Submitted & { msgs: SentMsg[]; closed?: Submitted } {
    if (this.match.serverTime) {
      const sent: Move = { a: move.a, b: move.b, saw: move.saw ?? sawOf(this.match.board(p), move) };
      this.flight.push(sent);
      return { ok: true, step: { t: 'move', p, move: sent }, applied: {}, msgs: [{ t: 'move', seen: this.seq, move: sent }] };
    }
    const msgs: SentMsg[] = [];
    if (move.at === undefined) {
      const before = this.rest(p);
      if (before) msgs.push(...before.msgs);
      if (before && !before.ok) return { ...before, msgs };
    }
    const r = this.match.submit(p, move, this.seq);
    if (!r.ok) return { ...r, msgs };
    this.flight.push(move);
    msgs.push({ t: 'move', seen: this.seq, move });
    const closed = close ? this.rest(p) : null;
    if (closed) msgs.push(...closed.msgs);
    return { ...r, msgs, ...(closed ? { closed } : {}) };
  }

  /** Whether p has a chain open here (Race): one to close with `rest` before a new chain's first move. */
  chainOpen(p: 0 | 1): boolean {
    return !!this.match.chainOpen?.(p);
  }

  /** Closes p's open chain here first (Race); `msgs` is what to send. Null with none open. */
  rest(p: 0 | 1): (Submitted & { msgs: SentMsg[] }) | null {
    if (!this.chainOpen(p)) return null;
    const r = this.match.rest!(p, this.seq);
    if (!r.ok) return { ...r, msgs: [] };
    this.flight.push(null);
    return { ...r, msgs: [{ t: 'rest', seen: this.seq }] };
  }

  /** A step from the server, at its 1-based `seq`, with the server's hash after it. */
  receive(you: 0 | 1, seq: number, step: Step, hash: string): Received {
    if (seq !== this.seq + 1) return { applied: null, resync: 'gap', checked: false };
    this.seq = seq;
    if (step.t === 'go') this.goAt = this.now();
    const own = (step.t === 'move' || step.t === 'rest') && step.p === you && this.flight.length > 0;
    if (own) this.flight.shift();
    let applied: Applied | null = null;
    // An own step played here already, except on the server's time, where it plays now.
    if (!own || this.match.serverTime) {
      const r = this.tryApply(this.match, step, seq);
      if (r === 'drift') return { applied: null, resync: 'drift', checked: false };
      applied = r;
    }
    const checked = this.flight.length === 0 || !!this.match.serverTime;
    return { applied, resync: checked && this.match.hash() !== hash ? 'drift' : null, checked };
  }

  /**
   * The server refused a move of this phone's. Returns whether that means the copy has drifted (so it
   * must resync): always, except on the server's time, where nothing was played here.
   */
  refused(): boolean {
    this.flight.shift();
    return !this.match.serverTime;
  }

  /** Applies a server step; a step that won't replay means this copy has drifted from the server's. */
  private tryApply(m: Match, step: Step, seq: number): Applied | 'drift' {
    try {
      // The server's index: with own moves unconfirmed the local log is longer, and Race stamps
      // attacks with this index.
      return m.apply(step, seq - 1);
    } catch (e) {
      if (e instanceof ReplayError) return 'drift';
      throw e;
    }
  }
}
