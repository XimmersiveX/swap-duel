// An MCP server that lets an AI assistant play Swap Duel against a person: it joins a match on the
// game server the way a phone does (keeping its own copy of the match with the client's MatchCopy),
// and gives the assistant tools to make or join a room, read the board as text, and move. Each
// suggested move is simulated on a copy of the board, with guessed refills (as a person would guess:
// the real ones would let it pick the lucky cascades), so what follows the first clear may differ.
// The server still checks every move, as it does for a phone.
//   Run by an MCP client over stdio: npx tsx scripts/mcp-player.ts
//   SWAP_DUEL_WS: the game server's WebSocket (default ws://127.0.0.1:8787/ws)
//   SWAP_DUEL_URL: the game page for invite links (default: derived from SWAP_DUEL_WS)
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import WebSocket from 'ws';
import { z } from 'zod';
import { type Board, samePos } from '../src/logic/board';
import { attackBy, rankMoves, type RankedMove } from '../src/logic/bot';
import { COLOR_NAMES } from '../src/logic/levels';
import { MatchCopy } from '../src/logic/copy';
import { rulesFingerprint } from '../src/logic/fingerprint';
import { boardHash, clockLive, fmtClock, MODE_NAMES, timeLeft, type Match, type Mode, type Move } from '../src/logic/modes';
import { RaceMatch } from '../src/logic/race';
import type { Pos, TurnStats } from '../src/logic/types';
import { TurnsMatch } from '../src/logic/versus';
import { NAME_MAX, type Seat, type ServerMsg } from '../src/net/protocol';

const WS_URL = process.env.SWAP_DUEL_WS ?? 'ws://127.0.0.1:8787/ws';
const PAGE_URL = process.env.SWAP_DUEL_URL ?? WS_URL.replace(/^ws/, 'http').replace(/\/ws$/, '');

type ColorName = (typeof COLOR_NAMES)[number];
/** One letter per gem colour, after the gem's shape in the game's art. */
const GEMS: Record<ColorName, { letter: string; name: string; plural: string }> = {
  red: { letter: 'H', name: 'heart', plural: 'hearts' },
  blue: { letter: 'D', name: 'drop', plural: 'drops' },
  green: { letter: 'E', name: 'emerald', plural: 'emeralds' },
  yellow: { letter: 'S', name: 'star', plural: 'stars' },
  purple: { letter: 'M', name: 'moon', plural: 'moons' },
  orange: { letter: 'O', name: 'orange gem', plural: 'orange gems' },
};
const POWERS: Record<string, { letter: string; name: string }> = {
  rocketH: { letter: '-', name: 'row rocket' },
  rocketV: { letter: '|', name: 'column rocket' },
  bomb: { letter: 'b', name: 'bomb' },
  propeller: { letter: 'p', name: 'propeller' },
  orb: { letter: 'o', name: 'colour orb' },
};
const gem = (color: number) => GEMS[COLOR_NAMES[color]];
const legend = (b: Board) =>
  COLOR_NAMES.slice(0, b.colors).map((c) => `${GEMS[c].letter} ${GEMS[c].name}`).join(', ') +
  '; power-ups: ' + Object.values(POWERS).map((p) => `${p.letter} ${p.name}`).join(', ') + '; # crate, . empty';

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const at = (p: Pos) => `(${p.x},${p.y})`;
const moveText = (m: Move) => (samePos(m.a, m.b) ? `tap ${at(m.a)}` : `swap ${at(m.a)}<->${at(m.b)}`);
const clearedText = (s: TurnStats) => s.cleared.map((n, c) => (n ? `${n} ${gem(c).plural}` : '')).filter(Boolean).join(', ') || 'nothing';
const pct = (x: number) => `${Math.round(x * 100)}%`;

const NO_SEATS: [Seat, Seat | null] = [{ name: '', connected: false }, null];

class Player {
  ws: WebSocket | null = null;
  copy: MatchCopy | null = null;
  you: 0 | 1 = 0;
  token = '';
  room = '';
  seats = NO_SEATS;
  /** What happened since the assistant last looked, in its words. */
  news: string[] = [];
  /** The ranked moves from the last look, numbered from 1, and the board they were found on. */
  last: { key: string; options: RankedMove[] } | null = null;
  private waiters = new Set<() => void>();
  private joinWait: { resolve: () => void; reject: (e: Error) => void } | null = null;

  get match(): Match | null {
    return this.copy?.match ?? null;
  }

  /** Forgets the current game. */
  reset() {
    this.close();
    Object.assign(this, { copy: null, room: '', token: '', seats: NO_SEATS, news: [], last: null });
  }

  /**
   * Opens a connection and sends `first` (create or join, with this build's rules); resolves when the
   * server seats us.
   */
  connect(first: object): Promise<void> {
    this.reset();
    const ws = new WebSocket(WS_URL);
    this.ws = ws;
    const joined = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No answer from the game server at ${WS_URL}.`)), 10_000);
      const done = () => clearTimeout(timer);
      this.joinWait = { resolve: () => (done(), resolve()), reject: (e) => (done(), reject(e)) };
    });
    ws.on('open', () => ws.send(JSON.stringify({ ...first, rules: rulesFingerprint() })));
    ws.on('message', (d) => {
      if (this.ws !== ws) return; // a late message on a connection we already left
      // A message our copy can't take (a garbled frame, a step that no longer replays) must not end
      // this process: say so and fetch the server's copy, as a phone does when it drifts.
      try {
        this.onMessage(JSON.parse(String(d)) as ServerMsg);
      } catch (e) {
        this.resync(`out of step with the server (${e instanceof Error ? e.message : e})`);
      }
    });
    ws.on('error', (e) => this.joinWait?.reject(new Error(`Can't reach the game server at ${WS_URL}: ${e.message}`)));
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.room) this.news.push('The connection to the game server dropped; the next tool call reconnects.');
      this.changed();
    });
    return joined;
  }

  close() {
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }

  /** Reconnects to the same seat after a dropped connection. */
  async ensureConnected() {
    if (this.ws || !this.room) return;
    await this.connect({ t: 'join', room: this.room, name: this.myName(), token: this.token });
  }

  send(m: object) {
    this.ws?.send(JSON.stringify(m));
  }

  private resync(why: string) {
    this.news.push(`Resynced: ${why}.`);
    this.send({ t: 'sync' });
  }

  private changed() {
    for (const r of this.waiters) r();
    this.waiters.clear();
  }

  /**
   * Waits until `done()` holds or the time runs out, checking on every server message and at least
   * every 250 ms (a race's countdown ends with no message).
   */
  async waitUntil(done: () => boolean, ms: number) {
    const end = Date.now() + ms;
    while (!done() && Date.now() < end) {
      let wake!: () => void;
      const woken = new Promise<void>((r) => (wake = r));
      this.waiters.add(wake);
      const timer = setTimeout(wake, Math.min(250, end - Date.now()));
      await woken;
      clearTimeout(timer);
      this.waiters.delete(wake);
    }
  }

  private onMessage(m: ServerMsg) {
    switch (m.t) {
      case 'ping':
        // Like a phone: answered at once, so the server's log has this player's round trips too.
        return this.send({ t: 'pong', n: m.n });
      case 'joined':
      case 'state': {
        if (m.t === 'joined') {
          Object.assign(this, { you: m.you, token: m.token, room: m.room, seats: m.seats });
          this.joinWait?.resolve();
          this.joinWait = null;
        } else if (this.match?.over) this.news.push(`A new match started: ${MODE_NAMES[m.state.mode]}.`);
        if (m.state) this.copy = new MatchCopy(m.state, m.elapsed);
        else {
          this.copy = null;
          this.news.push('In the room with no match yet (the server restarted): call rematch with a mode to pick one.');
        }
        break;
      }
      case 'seats': {
        const was = this.seats[this.them];
        const now = m.seats[this.them];
        const who = now?.name || 'The other player';
        if (!was && now) this.news.push(`${who} joined.`);
        else if (was?.connected && now && !now.connected) this.news.push(`${who} lost connection.`);
        else if (was && !was.connected && now?.connected) this.news.push(`${who} is back.`);
        this.seats = m.seats;
        break;
      }
      case 'step':
        this.onStep(m);
        break;
      case 'picks': {
        const theirs = m.picks[this.them];
        if (theirs && theirs !== m.picks[this.you]) this.news.push(`${this.theirName()} wants ${MODE_NAMES[theirs]} (call rematch with mode "${theirs}" to accept).`);
        break;
      }
      case 'closed':
        this.news.push(`${m.message} Make or join another room to play again.`);
        this.room = '';
        break;
      case 'refused':
        // A move our copy accepted but the server didn't: the copies differ, so fetch the server's.
        // In Scramble the server judges every move when it gets there, so a refusal is just news.
        if (this.copy?.refused() ?? true) this.resync(`the server refused a move (${m.reason})`);
        else this.news.push(m.reason === 'moved' ? 'Your move was refused: its pieces had moved by the time it got there.' : `Your move was refused (${m.reason}).`);
        break;
      case 'outdated':
      case 'error': {
        const message = m.t === 'error' ? m.message : `The game server at ${WS_URL} plays other rules than this copy of the game: update one of them.`;
        if (this.joinWait) {
          this.joinWait.reject(new Error(message));
          this.joinWait = null;
          this.room = '';
        } else this.news.push(`Server: ${message}`);
        break;
      }
    }
    this.changed();
  }

  private onStep(m: Extract<ServerMsg, { t: 'step' }>) {
    const copy = this.copy;
    if (!copy) return;
    const { step } = m;
    const before = copy.match.scores[this.them];
    const mine = copy.match.scores[this.you];
    const r = copy.receive(this.you, m.seq, step, m.hash);
    if (r.resync === 'gap') return this.resync(`missed a step (got ${m.seq} after ${copy.seq})`);
    const match = copy.match;
    const { applied } = r;
    if (applied) {
      if (step.t === 'end') this.news.push('Time is up.');
      // On the server's time (Scramble) an own move plays when it comes back: say how it went.
      else if (step.t === 'move' && step.p === this.you) this.news.push(`Your move ${moveText(step.move)}: +${match.scores[this.you] - mine} points.`);
      else if (step.t === 'forfeit' && step.p !== this.you) this.news.push(`${this.theirName()} left the match.`);
      else if (step.t === 'move' && step.p !== this.you) {
        const sent = applied?.turn ? attackBy(match, applied.turn.stats) : 0;
        this.news.push(
          `${this.theirName()}: ${moveText(step.move)}, +${match.scores[this.them] - before} points` + (sent ? `, sending you ${count(sent, 'crate')}` : '') + '.',
        );
      }
    }
    // Like a phone: the server's fingerprint, checked whenever nothing of ours is unconfirmed.
    if (r.resync) this.resync('our copy differed from the server');
    if (match.over) this.news.push(this.result());
  }

  get them(): 0 | 1 {
    return (1 - this.you) as 0 | 1;
  }

  myName() {
    return this.seats[this.you]?.name || 'Claude';
  }

  theirName() {
    return this.seats[this.them]?.name || `Player ${this.them + 1}`;
  }

  /** Why we can't move right now, or null if we can. */
  cannotMove(): string | null {
    const m = this.match;
    if (!m) return 'Not in a game.';
    if (m.over) return this.result();
    if (!this.seats[1]) return 'The other player has not joined yet.';
    if (this.copy!.canMove(this.you)) return null;
    return m instanceof TurnsMatch ? `It is ${this.theirName()}'s move; look with wait_for "my_turn".` : 'The clock has not started yet; look with wait_for "my_turn".';
  }

  result(): string {
    const w = this.match!.winner();
    return w === null ? 'The match is over: a draw.' : w === this.you ? 'The match is over: you won!' : `The match is over: ${this.theirName()} won.`;
  }

  /** Crates that land on our board right after our next move. */
  due() {
    return this.match instanceof RaceMatch ? this.match.due(this.you, this.copy!.seq) : 0;
  }

  /** Our board: what the ranked moves depend on. */
  boardKey() {
    return String(boardHash(2166136261, this.match!.board(this.you).cells));
  }

  /** Every move that does something on our board, simulated and ranked best first. */
  /** The whole picture as text: match, goals, clock, board and the best moves. */
  look(top: number): string {
    const m = this.match;
    const lines: string[] = [];
    if (this.news.length) lines.push('Since you last looked:', ...this.news.splice(0).map((n) => `- ${n}`), '');
    if (!m && this.room) return [...lines, `In room ${this.room} with no match yet: call rematch with a mode to pick one.`].join('\n');
    if (!m) return [...lines, 'Not in a game. Use new_game or join_game.'].join('\n');
    lines.push(`${MODE_NAMES[m.mode]} in room ${this.room}: you are ${this.myName()} (Player ${this.you + 1}) vs ${this.seats[this.them] ? this.theirName() : 'nobody yet'}.`);
    if (!this.seats[1]) lines.push(`Waiting for the other player. Invite link: ${PAGE_URL}/?room=${this.room}`);
    lines.push(`Scores: you ${m.scores[this.you]}, ${this.theirName()} ${m.scores[this.them]}.`);
    if (m instanceof TurnsMatch) {
      lines.push(`Moves left: you ${m.movesLeft[this.you]}, them ${m.movesLeft[this.them]}.`);
      if (!m.over) lines.push(m.turn === this.you ? 'Your move.' : `${this.theirName()}'s move.`);
    } else if (m instanceof RaceMatch) {
      const goals = (p: number) => m.config.goals.map((g, i) => `${gem(g.color).plural} ${m.left[p][i]}`).join(', ');
      lines.push(`Still to collect: you ${goals(this.you)} (${pct(m.progress(this.you))} done); them ${goals(this.them)} (${pct(m.progress(this.them))} done).`);
      const due = this.due();
      if (due) lines.push(`${count(due, 'crate')} will land on your board right after your next move.`);
    } else lines.push('One shared board, both moving at once, timed by the server: a move plays when it gets there, if its pieces are still there and at rest then; else it bounces back.');
    const clock = (m as Match).clock;
    if (clock && !m.over) {
      const t = this.copy!.sinceGo();
      lines.push(
        t === null ? 'The clock starts when both players are in.'
        : clockLive(clock, t) ? `${fmtClock(timeLeft(clock, t))} left.`
        : `Starting in ${Math.ceil((clock.countdownMs - t) / 1000)} s.`,
      );
    }
    if (m.over) lines.push(this.result());
    const board = m.board(this.you);
    lines.push('', 'Your board (x = column 0-7 left to right, y = row 0-8 top to bottom):', drawBoard(board), legend(board));
    if (!m.over) {
      const key = this.boardKey();
      if (this.last?.key !== key) this.last = { key, options: rankMoves(m, this.you, { peek: false }) };
      const { options } = this.last;
      lines.push('', `Best moves (simulated with guessed refills; play one with play({option})) of ${options.length}:`);
      options.slice(0, top).forEach((o, i) => lines.push(`${i + 1}. ${describe(o, m instanceof RaceMatch)}`));
    }
    return lines.join('\n');
  }

  /** Plays a move the way a phone does: on our copy first, then tells the server. */
  play(move: Move): string {
    const why = this.cannotMove();
    if (why) throw new Error(why);
    const copy = this.copy!;
    const m = copy.match;
    const before = m.scores[this.you];
    // Race: a chain of this one move, closed at once (it counts then, and crates seen land).
    const r = copy.play(this.you, move, { close: true });
    r.msgs.forEach((msg) => this.send(msg));
    if (!r.ok) throw new Error(r.reason === 'no-match' ? 'That swap makes no match; nothing happened.' : `Not allowed (${r.reason}).`);
    // On the server's time (Scramble) the move plays when the server takes it: look to see how it went.
    if (m.serverTime) return 'Sent: it plays when it reaches the server, if its pieces are still there and at rest then (look to see how it went).';
    const rest = r.closed;
    const out: string[] = [];
    const turn = r.applied.turn!;
    const sent = attackBy(m, turn.stats);
    out.push(`Done: +${m.scores[this.you] - before} points; cleared ${clearedText(turn.stats)}` + (sent ? `; sent ${count(sent, 'crate')}` : '') + '.');
    if (rest?.ok && rest.step.t === 'rest' && rest.step.garbage) out.push(`Then ${count(rest.step.garbage, 'crate')} landed on your board.`);
    return out.join(' ');
  }
}

function drawBoard(b: Board): string {
  const rows = ['    ' + Array.from({ length: b.w }, (_, x) => x).join(' ')];
  b.cells.forEach((row, y) => {
    const cells = row.map((c) => {
      if (c.hole) return ' ';
      if (c.crate) return '#';
      if (!c.piece) return '.';
      return c.piece.kind === 'gem' ? gem(c.piece.color).letter : POWERS[c.piece.kind].letter;
    });
    rows.push(`${String(y).padStart(2)}  ${cells.join(' ')}`);
  });
  return rows.join('\n');
}

function describe(o: RankedMove, race: boolean): string {
  const s = o.stats;
  const extras = [
    race ? `${o.goal} toward goals` : '',
    `${s.score} points`,
    s.powersMade ? `makes ${count(s.powersMade, 'power-up')}` : '',
    s.combos ? count(s.combos, 'combo') : '',
    s.maxCascade > 1 ? `cascade ${s.maxCascade}` : '',
    o.attack ? `sends ${count(o.attack, 'crate')}` : '',
  ].filter(Boolean);
  return `${moveText(o.move)}: clears ${clearedText(s)}; ${extras.join(', ')}`;
}

// --- MCP tools ---------------------------------------------------------------------------------------

const player = new Player();
const server = new McpServer(
  { name: 'swap-duel', version: '0.1.0' },
  {
    instructions:
      'You play Swap Duel, a two-player match-3 game, against a person on their phone. ' +
      'Before you make or join a room, choose a player name for yourself (up to 16 characters): ' +
      'the other player sees it beside your score. Keep the same name for the rest of the session.',
  },
);
const TOP = 12;

/** A tool body returns its text; anything it throws comes back to the assistant as an error. */
const tool =
  <A>(fn: (args: A) => Promise<string> | string) =>
  async (args: A) => {
    try {
      return { content: [{ type: 'text' as const, text: await fn(args) }] };
    } catch (e) {
      return { content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }], isError: true };
    }
  };

const name = z
  .string()
  .min(1)
  .max(NAME_MAX)
  .describe('The player name you chose for yourself; the other player sees it beside your score');
/** Every two-player mode, for the tools' schemas. */
const MODES_LIST = Object.keys(MODE_NAMES) as [Mode, ...Mode[]];

server.registerTool(
  'new_game',
  {
    description: 'Make a new Swap Duel room and wait in it. Returns the room code and the invite link for the other player.',
    inputSchema: {
      mode: z
        .enum(MODES_LIST)
        .describe(
          'race: both play their own copy of the board at once, first to collect the goal gems wins; ' +
            'turns: one shared board, alternate moves, highest score after 15 moves each wins; ' +
            'scramble: one shared board, both move at once, highest score when the 1:30 clock ends (a move whose pieces the other player moved first bounces)',
        ),
      name,
    },
  },
  tool(async ({ mode, name }) => {
    await player.connect({ t: 'create', name, mode });
    return player.look(TOP);
  }),
);

server.registerTool(
  'join_game',
  {
    description: 'Join a room someone else made, by its 4-letter code.',
    inputSchema: { room: z.string().describe('The room code, e.g. XDGQ'), name },
  },
  tool(async ({ room, name }) => {
    await player.connect({ t: 'join', room: room.toUpperCase(), name });
    return player.look(TOP);
  }),
);

server.registerTool(
  'look',
  {
    description:
      'The match as text: scores, goals, clock, your board, and your best moves (each simulated on a copy of the board, with guessed refills, so cascades may turn out differently). ' +
      'wait_for "my_turn" first waits (up to timeout_s) until you can move: your turn in Take Turns, the countdown over in Race or Scramble.',
    inputSchema: {
      wait_for: z.enum(['nothing', 'my_turn']).optional(),
      timeout_s: z.number().min(0).max(120).optional().describe('Most seconds to wait (default 60)'),
      top: z.number().int().min(1).max(60).optional().describe(`How many best moves to list (default ${TOP})`),
    },
  },
  tool(async ({ wait_for, timeout_s, top }) => {
    await player.ensureConnected();
    if (wait_for === 'my_turn') await player.waitUntil(() => !player.cannotMove() || !!player.match?.over, (timeout_s ?? 60) * 1000);
    return player.look(top ?? TOP);
  }),
);

server.registerTool(
  'play',
  {
    description:
      "Make a move: either `option` (a number from the last look's list, if your board has not changed since), or `from` and `to` (adjacent cells to swap; " +
      'the same cell taps a power-up). Cells are [x, y] with x the column (0 left) and y the row (0 top). Returns what happened and the new picture.',
    inputSchema: {
      option: z.number().int().min(1).optional(),
      from: z.tuple([z.number().int(), z.number().int()]).optional(),
      to: z.tuple([z.number().int(), z.number().int()]).optional(),
    },
  },
  tool(async ({ option, from, to }) => {
    await player.ensureConnected();
    let move: Move;
    if (option !== undefined) {
      if (!player.match || player.last?.key !== player.boardKey()) throw new Error('Your board changed since the last look; look again and pick from the new list.');
      const o = player.last.options[option - 1];
      if (!o) throw new Error(`There is no option ${option}.`);
      move = o.move;
    } else if (from) {
      const b = to ?? from;
      move = { a: { x: from[0], y: from[1] }, b: { x: b[0], y: b[1] } };
    } else throw new Error('Give an option number, or from (and to).');
    return `${player.play(move)}\n\n${player.look(TOP)}`;
  }),
);

server.registerTool(
  'rematch',
  {
    description:
      'Once the match is over, pick what to play next in the same room: the same mode again, or `mode`. It starts when both players have picked the same one.',
    inputSchema: { mode: z.enum(MODES_LIST).optional().describe('The game to play next (default: the same again)') },
  },
  tool(async ({ mode }: { mode?: Mode }) => {
    await player.ensureConnected();
    if (player.match && !player.match.over) throw new Error('The match is not over yet.');
    const next = mode ?? player.match?.mode;
    if (!next) throw new Error('No match has been played in this room yet: say which mode to play.');
    player.send({ t: 'pick', mode: next });
    return `Picked ${mode ? MODE_NAMES[mode] : 'the same game again'}. Look with wait_for "my_turn" to wait for it to start.`;
  }),
);

server.registerTool(
  'leave',
  { description: 'Leave the current room for good (giving up a match in play; the room closes for the other player too) and disconnect.' },
  tool(() => {
    player.send({ t: 'leave' });
    player.reset();
    return 'Left the room.';
  }),
);

await server.connect(new StdioServerTransport());
