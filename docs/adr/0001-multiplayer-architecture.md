# ADR-0001: Multiplayer architecture

**Status:** Accepted
**Date:** 2026-12-02
**Deciders:** the maintainer

## Context

Two phones play one match, started by sending a link. Three modes are planned:

- **Take Turns:** one shared board, players alternate moves (built first).
- **Race:** each player has a board, both play live, big combos send blockers across.
- **Scramble:** one shared board, both play at the same time.

Forces at play:

- The rules engine (`src/logic`) is deterministic: a seed plus a list of moves always gives the same
  board, events and scores, and it has no browser code, so Node can run it unchanged.
- The server runs on one ordinary computer; friends reach it over the internet through an HTTPS
  reverse proxy or tunnel that passes WebSockets through.
- Two players per match, a handful of matches at once. Scale is not a concern; latency, fairness
  and simplicity are.
- Phones drop connections (screen off, network switch); a match must survive that.
- The game must feel the same as single player: each phone animates moves with the same engine.

## Decision

**Server-authoritative lockstep over WebSockets, relaying moves, not state.**

1. **One Node process** serves the built client (static files) and a WebSocket endpoint `/ws`.
   The same origin means one hostname, no CORS, and the installable app's HTTPS for free.
2. **The server is the authority.** It holds every match in memory and runs the real engine. A
   client sends a *move* (`{a, b}` cells); the server checks it (whose turn, legal, makes a match),
   applies it, and broadcasts the accepted move with a sequence number and a board hash.
3. **Clients replay accepted moves with the same engine**, so they get the full event list for
   animation without the server sending it. Each client compares its board hash with the server's
   after every move; on a mismatch it rebuilds the match from the seed and history (`replay`).
   A phone joins with its `rulesFingerprint()` (`src/logic/fingerprint.ts`: each mode plays a fixed
   opening and the boards are hashed, so it changes with any rule change by itself); the server
   turns away a phone with other rules (`outdated`), and the phone reloads once to get the new page
   (added 2026-12-03, before the first rule change after a ship).
4. **Rooms and links.** Creating a match makes a 4-letter room code (letters that can't be confused)
   and a link `…/?room=CODE`. Each player gets a random token, kept in `localStorage` per room.
5. **Reconnect = replay.** A returning token gets the seed, config and move history and rebuilds the
   match locally. The opponent sees "waiting for …" meanwhile. Rooms expire after 30 minutes idle;
   a server restart loses live matches (acceptable at this scale).
   *Since 2026-12-04 a room lasts beyond its match:* the two players stay in it and pick the next game
   (`pick`; both on the same mode starts it), a room with both players lasts 24 hours idle, the
   server saves rooms (not matches) to `ROOMS_FILE` and brings them back after a restart, `forfeit`
   gives up a match in play (a logged step, so it replays like any other), and `leave` closes the
   room for both.
   *Since 2026-12-06, friends:* no accounts; each phone makes a random public id and a secret once
   (its save). While the app is in front it keeps a second, small socket (`hello`, then `watch` its
   friends' ids for offline / online / busy, `invite` and `decline`); matches keep their own socket,
   which sends the id with `create`/`join` so the room's seats show it and each phone keeps the other
   as a friend. The first `hello` claims an id; the server keeps a hash of its secret (saved with the
   rooms), so nobody else can claim it later. Kept apart from the match socket on purpose: the match
   code's sync stayed untouched. Only someone who knows an id (they shared a room) can watch it.
6. **Messages are small JSON**, checked on the server with plain type guards (no trust in clients).

How the later modes fit:

- **Race:** two engines from the same seed (a fair start), one per player. Moves are relayed the same
  way; a blocker attack becomes a server-ordered, deterministic *inject* step (e.g. crates added at
  the top) in the target board's history, so both phones replay it identically.
- **Scramble:** the server orders moves by arrival (Node's single event loop is the tie-break). A
  move names the pieces it swaps (their ids); if either has moved or gone since, the server refuses
  it and the client bounces the swap back (see the addendum on Scramble below). Moves resolve instantly in the rules;
  "locked while cascading" is a client-side rule (input waits for the animation of moves already
  received). If arrival order feels unfair over the internet, a short server-side batching window
  (~50 ms) can be added without changing the protocol.

## Options Considered

### Option A: Server-authoritative lockstep, relaying moves (chosen)

| Dimension | Assessment |
|-----------|------------|
| Complexity | Low: the engine already exists and is deterministic |
| Cost | Free: one Node process on an ordinary computer |
| Scalability | Plenty for a few matches; memory per match is tiny |
| Familiarity | TypeScript end to end, same code on both sides |

**Pros:** cheat-proof (the server checks every move); tiny messages; identical animation on both
phones; reconnect and late join are a replay; desync is detectable with a hash.
**Cons:** relies on determinism staying perfect (guarded by replay tests and the hash check); the
server must run the engine (cheap).

### Option B: Server sends full state snapshots after each move

| Dimension | Assessment |
|-----------|------------|
| Complexity | Medium: the client must animate from before/after states, not events |
| Cost | Free |
| Scalability | Fine |
| Familiarity | Same stack |

**Pros:** no determinism requirement; desync impossible.
**Cons:** the client can't animate cascades from two snapshots, so the server would have to send the
event list as well (bigger messages, and two sources of truth for the animation).

### Option C: Peer-to-peer (WebRTC), one phone hosts

| Dimension | Assessment |
|-----------|------------|
| Complexity | High: signalling server still needed, plus STUN/TURN for NAT traversal |
| Cost | A TURN relay costs money or is unreliable for free |
| Scalability | n/a |
| Familiarity | Low |

**Pros:** lowest latency between two phones on good networks.
**Cons:** the host phone can cheat; a phone sleeping kills the match; still needs a server.

### Option D: Hosted realtime service (Firebase, PartyKit, Colyseus Cloud)

**Pros:** no server to run. **Cons:** an account, a bill or limits, and the rules engine would
still have to run somewhere trusted; more moving parts than one Node process.

## Trade-off Analysis

The engine's determinism is the deciding factor: it makes relaying moves (A) both the smallest and
the richest option, because each phone regenerates the exact event stream it needs for animation.
B buys protection from determinism bugs at the cost of a second animation path; the hash check plus
replay gives most of that protection in A at almost no cost. C and D solve problems we don't have
(scale, no server) and add ones we'd rather not (cheating, NAT, accounts).

## Consequences

- Easier: every mode is "validate, apply, broadcast"; reconnect and spectating are replays.
- Easier: server tests can drive matches without sockets, using the same `TurnsMatch` API.
- Harder: any non-determinism in `src/logic` (time, `Math.random`, iteration order) breaks matches;
  AGENTS.md already forbids it, and replay tests guard it.
- Revisit: Scramble fairness over the internet (batching window), and persistence if matches
  should survive a server restart.

## Action Items

1. [x] Take Turns rules (`src/logic/versus.ts`) with replay tests.
2. [x] Server: static files + `/ws`, rooms, tokens, move validation, broadcast with hash, idle expiry.
3. [x] Client: 2-player screens (create, share link, join, waiting), versus HUD, turn lock, desync resync.
4. [x] End-to-end test with two browser tabs and two phones on the same network; [ ] over the internet.
5. [x] Race on the same protocol (below); [x] Scramble (below; rules not yet judged with people).

## Addendum (2026-12-02): modes and Race

Every mode implements one `Match` interface (`src/logic/modes.ts`): `submit(player, move, seen)` checks
a move and turns it into a logged step, `apply(step, at)` replays one. The protocol carries a mode and a
whole-match state (seed, first player, step log) instead of Take Turns specifics, and a side-effect-free
`sync` replaces rejoining to resync.

Race keeps the lockstep design without rollback by making attacks *pull*, not push: a good move sends
crates to the other player, but they only land on the victim's board as part of the victim's own next
move (right after it, so a swap that looks valid on the victim's screen always plays), and only the attacks the victim's phone had seen count (the move carries `seen`, the number of
server steps it had received; attacks are stamped with their server log index). The server and the
victim's phone therefore compute the same crates at the same moment. The countdown and the end of the
clock are server steps (`go`, `end`), and the server's clock is the only one that counts.

## Addendum (2026-12-03): games against the computer

A game against the computer runs the same `Lobby` inside the page (`src/client/local.ts`): the
client talks to it through the same message surface as the WebSocket, and a computer player takes the
second seat, keeping its own `MatchCopy` like a phone. Nothing is trusted that wasn't before (the
only person in the game is the one holding the page), and the two-player screens need no special
case beyond not keeping a rejoin token or link. The computer judges moves on a copy of its board with
a different random state, so it can't see the refills, and plays one of its best few at a steady
pace. How many it picks among and how fast it moves is its level (`src/client/computer-level.ts`),
which the phone finds by itself and never shows: a win moves it up one, a loss down one, and a big
first result two; each mode keeps its own.

## Addendum (2026-12-03): Scramble

Both players move on one board at once, so a phone can no longer trust its own move to play the same
on the server: the other player's move may get there first. Decided with the developer:

- A move carries `saw`, the ids of the two pieces it swaps as the mover saw them. The server refuses
  it (`moved`) only if either piece has moved or gone; otherwise it plays on the board as it is now,
  even if other parts of it changed. A piece that fell back into its own cell is still the same piece.
- The phone's `MatchCopy` keeps the server's confirmed match apart from what it shows (confirmed
  plus its own moves in flight). When another step lands first it rebuilds what it shows from a
  clone of the confirmed match and replays its moves, marking the ones the server will now refuse;
  a refusal it predicted needs no resync. The confirmed match is checked against the server's hash
  on every step. Modes without `clone` (Take Turns, Race) keep the simpler copy.
- On the phone a rebuild makes the board jump (after what is playing has played) rather than
  animate. Input waits while the player's own move plays; during the other player's, a touch
  fast-forwards it and the swipe cuts in (the first playtest starved a person of moves otherwise).
- New gems never complete a match where they land (`calmRefills`, Scramble only): the other
  player's lucky cascades were what felt worst. Half as many chains of 5 or more (11.8% to 5.3% of
  moves in a scripted run); set-ups that slide into place still cascade.

Rules (first guesses): 3 s countdown, 1:30, each scores what their own moves set off, higher score
wins; the computer moves every 4.5 s at its old strength (its level scales that). Still to judge with people: whether arrival order over the
internet feels fair (a batching window is the fallback).
