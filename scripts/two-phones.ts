// End-to-end check of the real server: two WebSocket "phones" play a match of each mode, each keeping
// its own copy of the match with the real client's MatchCopy (own moves applied at once, the server's
// echo skipped, everything else applied on arrival) and checking the server's hash whenever nothing
// of its own is unconfirmed. Take Turns also drops and rejoins a phone mid-game; Race has both phones
// moving at once, so attacks cross in flight; Scramble has both moving on one board at once, so moves
// cross in flight and some are refused, which each phone must see coming. After Take Turns the two
// stay in their room: each picks a different game, one goes away and comes back, they agree on Race,
// one gives it up (forfeit), and then leaves the room, which closes it for the other. In Race each
// phone's moves also join its chain still playing (ADR 0003), timed by the wall clock as a phone's
// screen times them, and one move claims a time too far ahead, which the server must refuse.
// Run with the server up: npx tsx scripts/two-phones.ts [ws-url]
import WebSocket from 'ws';
import { samePos } from '../src/logic/board';
import { MatchCopy } from '../src/logic/copy';
import { rulesFingerprint } from '../src/logic/fingerprint';
import type { Match, Mode, Move } from '../src/logic/modes';
import { RACE_DEFAULT, RaceMatch } from '../src/logic/race';
import { SCRAMBLE_DEFAULT, type ScrambleMatch } from '../src/logic/scramble';
import { TurnsMatch } from '../src/logic/versus';
import { AT_AHEAD_MS, type Picks, type ServerMsg } from '../src/net/protocol';

const URL = process.argv[2] ?? 'ws://127.0.0.1:8787/ws';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Phone {
  ws: WebSocket;
  copy: MatchCopy | null = null;
  you: 0 | 1 = 0;
  token = '';
  room = '';
  checks = 0;
  resyncs = 0;
  /**
   * Scramble: own moves the server refused (their pieces had moved by the time they got there, or
   * made no match then), and own moves it timed into the chain still playing (`Move.at`).
   */
  bounced = 0;
  joinedShared = 0;
  /** Race: when this phone's chain started (its clock), moves that joined one, and a refusal for time it asked for. */
  chainStart = 0;
  joinedChain = 0;
  expectTime = false;
  triedTime = false;
  timeRefused = 0;
  /** Asked for the match again: steps until it comes are for the copy being replaced. */
  syncing = false;
  picks: Picks = [null, null];
  /** Why the room closed, once it has. */
  closed: string | null = null;
  open: Promise<unknown>;
  private joinedWaiters: (() => void)[] = [];

  constructor(public name: string) {
    this.ws = new WebSocket(URL);
    this.open = new Promise((r) => this.ws.on('open', r));
    this.ws.on('message', (d) => this.onMessage(JSON.parse(String(d)) as ServerMsg));
  }

  /** Every message carries this build's rules, as a phone's create and join do (the server reads them there). */
  send(m: object) {
    this.ws.send(JSON.stringify({ ...m, rules: rulesFingerprint() }));
  }

  get match(): Match | null {
    return this.copy?.match ?? null;
  }

  joined() {
    return new Promise<void>((r) => (this.copy ? r() : this.joinedWaiters.push(r)));
  }

  private onMessage(m: ServerMsg) {
    if (m.t === 'ping') this.send({ t: 'pong', n: m.n });
    else if (m.t === 'picks') this.picks = m.picks;
    else if (m.t === 'closed') this.closed = m.message;
    else if (m.t === 'joined' || m.t === 'state') {
      if (m.t === 'joined') Object.assign(this, { you: m.you, token: m.token, room: m.room, picks: m.picks });
      if (!m.state) throw new Error(`${this.name}: joined a room with no match (only after a restart)`);
      this.copy = new MatchCopy(m.state);
      this.syncing = false;
      this.joinedWaiters.splice(0).forEach((r) => r());
    } else if (m.t === 'step') {
      if (this.syncing) return;
      const copy = this.copy!;
      const r = copy.receive(this.you, m.seq, m.step, m.hash);
      if (r.resync === 'gap') throw new Error(`${this.name}: step ${m.seq} out of order (had ${copy.seq})`);
      if (r.resync) throw new Error(`${this.name}: out of step at ${m.seq}`);
      if (r.checked) this.checks++;
      if (m.step.t === 'move' && m.step.p === this.you && this.match!.serverTime && m.step.move.at !== undefined) this.joinedShared++;
    } else if (m.t === 'refused') {
      if (!this.copy!.refused()) return void this.bounced++;
      // Moves already on their way after one the server refused built on it, so they are refused too;
      // the state asked for replaces this copy.
      if (this.syncing) return;
      if (m.reason === 'time' && this.expectTime) {
        this.expectTime = false;
        this.timeRefused++;
        this.resyncs++;
        this.syncing = true;
        return void this.send({ t: 'sync' });
      }
      // Like the real client: a refused move (e.g. the race ended while it was in flight) means this
      // copy ran ahead of the server, so fetch the server's state.
      if (m.reason !== 'over') throw new Error(`${this.name}: refused ${m.reason}`);
      this.resyncs++;
      this.send({ t: 'sync' });
    }
    else if (m.t === 'error') throw new Error(`${this.name}: ${m.message}`);
    else if (m.t === 'outdated') throw new Error(`${this.name}: the server plays other rules than this copy of the game`);
  }

  /** Plays a move the way the phone does: locally first, then tells the server. */
  play(move: Move) {
    const r = this.copy!.play(this.you, move);
    r.msgs.forEach((msg) => this.send(msg));
    if (!r.ok) return false;
    if (move.at === undefined) this.chainStart = performance.now();
    return true;
  }

  /** Race: a move joining the chain still playing, `ahead` ms later than now on its clock; false if none can. */
  join(ahead = 0) {
    if (!this.copy!.chainOpen(this.you)) return false;
    const at = Math.round(performance.now() - this.chainStart) + ahead;
    const moves = this.match!.board(this.you).validMoves().slice(0, 12);
    return moves.some((mv) => this.play({ ...mv, at }));
  }

  close() {
    this.ws.close();
  }
}

async function pair(mode: Mode) {
  const a = new Phone('Ann');
  await a.open;
  a.send({ t: 'create', name: 'Ann', mode });
  await a.joined();
  const b = new Phone('Bo');
  await b.open;
  b.send({ t: 'join', room: a.room, name: 'Bo' });
  await b.joined();
  await sleep(50);
  return { a, b };
}

const pick = (moves: Move[]) => moves.find((m) => samePos(m.a, m.b)) ?? moves[Math.floor(moves.length / 2)];

// --- Take Turns ------------------------------------------------------------------------------------
{
  let { a, b } = await pair('turns');
  let moves = 0;
  while (!a.match!.over) {
    const mover = a.match!.canMove(a.you, null) ? a : b;
    mover.play(pick(mover.match!.board(mover.you).validMoves()));
    moves++;
    await sleep(30);
    if (moves === 9) {
      b.close();
      await sleep(50);
      const back = new Phone('Bo again');
      await back.open;
      back.send({ t: 'join', room: a.room, name: 'Bo', token: b.token });
      await back.joined();
      if (back.match!.hash() !== a.match!.hash()) throw new Error('rejoin rebuilt a different board');
      b = back;
      console.log(`turns: rejoined after ${moves} moves`);
    }
  }
  await sleep(100);
  const m = a.match as TurnsMatch;
  console.log(`turns: over after ${moves} moves, scores ${m.scores.join(' - ')}, checks ${a.checks}/${b.checks}`);

  // The room lasts: different picks start nothing; Bo goes away and comes back to the same picks.
  a.send({ t: 'pick', mode: 'race' });
  b.send({ t: 'pick', mode: 'scramble' });
  // Both picks back, not a fixed wait: over the internet a round trip can pass 100 ms.
  for (let t = 0; t < 60 && !(a.picks[0] && a.picks[1]); t++) await sleep(50);
  if (a.match !== m || a.picks[0] !== 'race' || a.picks[1] !== 'scramble') throw new Error(`room: picks ${a.picks} (or a match started)`);
  b.close();
  await sleep(50);
  const back = new Phone('Bo back');
  await back.open;
  back.send({ t: 'join', room: a.room, name: 'Bo', token: b.token });
  await back.joined();
  b = back;
  if (!b.match!.over || b.picks[0] !== 'race') throw new Error('room: coming back lost the room');
  // Both on Race: it starts, with the other player first this time.
  b.send({ t: 'pick', mode: 'race' });
  await sleep(150);
  if (a.match!.mode !== 'race' || b.match!.mode !== 'race' || a.match!.first === m.first) throw new Error('room: the agreed game did not start');
  // Ann gives it up: Bo wins, and both are still in the room.
  a.send({ t: 'forfeit' });
  await sleep(150);
  if (!a.match!.over || a.match!.winner() !== 1 || b.match!.winner() !== 1) throw new Error('room: the forfeit did not end the match for Bo');
  // Ann leaves the room for good: it closes for Bo.
  a.send({ t: 'leave' });
  await sleep(150);
  if (!b.closed) throw new Error('room: Bo was not told the room closed');
  console.log(`room: picked apart, came back, agreed on race, forfeit won by Bo, closed ("${b.closed}")`);
  a.close();
  b.close();
}

// --- Race --------------------------------------------------------------------------------------------
{
  const { a, b } = await pair('race');
  // The server refuses moves during the countdown; wait it out.
  await sleep(RACE_DEFAULT.countdownMs + 100);
  let rounds = 0;
  while (!a.match!.over && rounds < 400) {
    // Both phones move "at once": neither waits for the other's echo. Half the time a move joins
    // the phone's chain still playing; otherwise the chain is closed and a new one starts.
    for (const p of [a, b]) {
      const m = p.match as RaceMatch;
      if (m.over || p.syncing) continue;
      // Once: a time too far ahead of the server's clock (the rules allow it; the server mustn't).
      if (rounds >= 5 && p === a && !a.triedTime && a.copy!.chainOpen(a.you)) {
        a.expectTime = true;
        if (a.join(AT_AHEAD_MS + 600)) {
          a.triedTime = true;
          continue;
        }
        a.expectTime = false;
      }
      if (Math.random() < 0.5 && p.join()) {
        p.joinedChain++;
        continue;
      }
      // (A new chain's move closes the open one first.)
      p.play(pick(m.boards[p.you].validMoves()));
    }
    rounds++;
    await sleep(rounds % 5 ? 5 : 60);
  }
  await sleep(200);
  const m = a.match as RaceMatch;
  if (m.hash() !== b.match!.hash()) throw new Error('race: phones ended different');
  if (!a.joinedChain || !b.joinedChain) throw new Error('race: no move joined a chain; the check proved nothing');
  if (a.timeRefused !== 1) throw new Error(`race: the server let a move's time far ahead through (refused ${a.timeRefused})`);
  console.log(
    `race: ${m.over ? `won by ${m.winner() === null ? 'nobody' : ['Ann', 'Bo'][m.winner()!]}` : 'still going'} after ${rounds} rounds, ` +
      `progress ${m.progress(0).toFixed(2)} - ${m.progress(1).toFixed(2)}, crates dropped ${m.dropped.join(' / ')}, ` +
      `joined a chain ${a.joinedChain}/${b.joinedChain}, refused for time ${a.timeRefused}, checks ${a.checks}/${b.checks}, resyncs ${a.resyncs + b.resyncs}`,
  );
  a.close();
  b.close();
}
// --- Scramble ----------------------------------------------------------------------------------------
{
  const { a, b } = await pair('scramble');
  await sleep(SCRAMBLE_DEFAULT.countdownMs + 100);
  let rounds = 0;
  // Both phones move on the one board "at once", neither waiting for the other's echo. A move is chosen
  // on the board as the chain will leave it, so one that gets there while the chain still plays is
  // refused if its pieces are still moving then, and joins the chain if they are at rest.
  while (rounds < 300) {
    // Different picks (Bo's from the other end of the list), so moves sometimes clash and sometimes don't.
    for (const p of [a, b]) {
      const moves = p.match!.board(p.you).validMoves();
      p.play(p === a ? pick(moves) : moves[moves.length - 1 - (rounds % Math.max(1, moves.length))]);
    }
    rounds++;
    await sleep(rounds % 4 ? 3 : 40);
  }
  await sleep(300);
  const m = a.match as ScrambleMatch;
  if (a.copy!.pending || b.copy!.pending) throw new Error('scramble: moves still unanswered');
  if (m.hash() !== b.match!.hash()) throw new Error('scramble: phones ended different');
  console.log(
    `scramble: ${m.log.length - 1} moves played in ${rounds} rounds, scores ${m.scores.join(' - ')}, ` +
      `refused (moved or no match then) ${a.bounced}/${b.bounced}, joined the chain playing ${a.joinedShared}/${b.joinedShared}, checks ${a.checks}/${b.checks}, resyncs ${a.resyncs + b.resyncs}`,
  );
  if (a.bounced + b.bounced === 0 || a.joinedShared + b.joinedShared === 0) throw new Error('scramble: no moves crossed; the check proved nothing');
  a.close();
  b.close();
}
console.log('both phones agreed with the server throughout');
