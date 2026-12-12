import { rankMoves } from '../logic/bot';
import { LEVELS, levelFor, outcome, paceMs, pickMove, record, type Level, type Result } from './computer-level';
import { MatchCopy } from '../logic/copy';
import { forfeiter, type Mode } from '../logic/modes';
import { Lobby, type Conn } from '../net/lobby';
import type { ClientMsg, Profile, ServerMsg } from '../net/protocol';
import type { Link } from './net';

export const COMPUTER_NAME = 'Computer';
/** The computer's face: always the same one, so it reads as the computer at a glance. */
export const COMPUTER_PROFILE: Profile = { face: { skin: 3, eyes: 4, mouth: 1, top: 0 }, stats: { won: 0, played: 0, stars: 0, world: 0, bestRace: 0, bestScramble: 0 } };

/**
 * A game against the computer, with no server: the lobby runs in the page and a computer player takes
 * the second seat. It is a Link like the WebSocket's, so the two-player screens play it exactly like a
 * match over the network. Every message is delivered in a later task, as a socket's would be: no
 * reply arrives in the middle of the code that sent it, and frames can draw in between.
 */
export class LocalLink implements Link {
  readonly connected = true;
  readonly rejoinable = false;
  private lobby = new Lobby();
  private closed = false;
  /** The two seats' connections, as the lobby knows them (it finds seats by these objects). */
  private me: Conn;
  private cpu: Conn;
  private computer: Computer;

  constructor(
    mode: Mode,
    private onMessage: (m: ServerMsg) => void,
    onOpen: () => void,
  ) {
    this.computer = new Computer(mode, (m) => this.later(() => this.lobby.handle(this.cpu, m)));
    this.me = { send: (m) => this.later(() => this.toPlayer(m)) };
    this.cpu = { send: (m) => this.later(() => this.computer.receive(m)) };
    this.later(onOpen);
  }

  send(m: ClientMsg): boolean {
    this.later(() => this.lobby.handle(this.me, m));
    return true;
  }

  wake() {}

  close() {
    this.closed = true;
    this.computer.stop();
    this.computer.left();
    this.lobby.close();
  }

  private later(fn: () => void) {
    setTimeout(() => !this.closed && fn(), 0);
  }

  private toPlayer(m: ServerMsg) {
    this.onMessage(m);
    // The computer takes the other seat as soon as the room exists.
    if (m.t === 'joined' && !m.seats[1]) this.later(() => this.lobby.handle(this.cpu, { t: 'join', room: m.room, name: COMPUTER_NAME, profile: COMPUTER_PROFILE }));
  }
}

/**
 * The computer: keeps its copy of the match like a phone, and plays a good simulated move at its
 * pace. Its level is the player's, read at each match's start and moved by each finished match.
 */
class Computer {
  private copy: MatchCopy | null = null;
  private you: 0 | 1 = 1;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private level: Level;
  /** The seed of the match whose result is already counted (a rematch has a new one). */
  private counted: number | null = null;

  constructor(
    private mode: Mode,
    private toLobby: (m: ClientMsg) => void,
  ) {
    this.level = LEVELS[levelFor(mode)];
  }

  private get person() {
    return (1 - this.you) as 0 | 1;
  }

  stop() {
    clearTimeout(this.timer);
  }

  receive(m: ServerMsg) {
    if (m.t === 'joined') this.you = m.you;
    if ((m.t === 'joined' || m.t === 'state') && m.state) {
      this.copy = new MatchCopy(m.state, m.elapsed);
      // The player may have picked another game; a rematch may play at a new level (a resync mid-match
      // reads the same one).
      this.mode = m.state.mode;
      this.level = LEVELS[levelFor(this.mode)];
      this.count(); // a resync can bring the end
    } else if (m.t === 'step') {
      // resync is null when the copy agrees with the server.
      const r = this.copy?.receive(this.you, m.seq, m.step, m.hash);
      if (!r || r.resync) return this.toLobby({ t: 'sync' });
      this.count();
    } else if (m.t === 'picks') {
      // Always up for another, of whatever the player picked.
      const theirs = m.picks[this.person];
      if (theirs && m.picks[this.you] !== theirs) this.toLobby({ t: 'pick', mode: theirs });
      return;
    }
    else if (m.t === 'refused') return void ((this.copy?.refused() ?? true) && this.toLobby({ t: 'sync' }));
    else return;
    this.plan();
  }

  /** The player left: a match given up while behind counts as a loss (it only ever makes it easier). */
  left() {
    const match = this.copy?.match;
    if (match && !match.over && match.log.some((s) => s.t === 'move') && match.leader() === this.you) this.settle(match.seed, { won: false, big: false });
  }

  /** A match that just ended moves the player's level. */
  private count() {
    const match = this.copy?.match;
    if (!match?.over) return;
    // Given up before any move (a mis-tap): not counted.
    if (forfeiter(match.log) !== null && !match.log.some((s) => s.t === 'move')) this.counted = match.seed;
    else this.settle(match.seed, outcome(match, this.person));
  }

  /** Records a match's result, once. */
  private settle(seed: number, r: Result) {
    if (this.counted === seed) return;
    this.counted = seed;
    record(this.mode, r);
  }

  /** Thinks for a moment, then moves if it may (in a timed mode, it keeps going until the clock ends it). */
  private plan() {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.move();
    }, paceMs(this.mode, this.level));
  }

  private move() {
    const copy = this.copy;
    if (!copy || copy.match.over) return;
    const timed = !!copy.match.clock;
    // A clock not started yet: look again soon. A turn not ours: the other player's step wakes us.
    if (!copy.canMove(this.you)) return void (timed && this.plan());
    const pick = pickMove(rankMoves(copy.match, this.you, { peek: false }), this.level, Math.random);
    // Race: each move is a chain of its own, closed at once (moving inside a chain: later, ADR 0003).
    if (pick) copy.play(this.you, pick.move, { close: true }).msgs.forEach((msg) => this.toLobby(msg));
    if (timed) this.plan();
  }
}
