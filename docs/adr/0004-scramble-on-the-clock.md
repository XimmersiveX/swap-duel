# ADR-0004: Scramble on the clock

**Status:** Proposed
**Date:** 2026-12-08
**Deciders:** the maintainer

## Context

ADR 0003 put Race and Take Turns on the clock and left Scramble on phases, with "its own ADR" as an
action item: two people adding moves to one chain is a different problem from one owner per chain.

How Scramble works now (`src/logic/scramble.ts`): the server takes moves in the order they arrive and
resolves each one in full, at once, on the shared board (`Engine.play`). A move names the pieces it
swaps (`Move.saw`); if either has moved or gone, it is refused (`moved`). The phones play each move back
as an animation, one after another, with a catch-up tempo when moves pile up, and a swipe may cut into
the other player's move while it plays (`SCRAMBLE_TEMPO` in `src/client/versus.ts`).

What the server log shows from the two real (human) Scramble matches so far:

| Match | Round trip avg / max | Other player's move shown after the server took it: avg / max | Moves | Refused `moved` |
|---|---|---|---|---|
| SFHM | 121 / 281 ms and 48 / 50 ms | 344 / 1556 ms and 187 / 525 ms | 25 + 18 | 0 + 1 |
| RYWM | 251 / 638 ms and 59 / 143 ms | 181 / 1027 ms and 88 / 803 ms | 35 + 21 | 1 + 1 |

(The scripted matches beside them, hundreds of moves each, are load tests, not people.)

The lag is mostly not network. On phases the server's board jumps straight to the end of a move that
takes a second or two to play on screen, so each phone shows a board that is up to a second behind the
match, and a swipe on it can be on pieces that are already gone. The stale-swipe refusal (2796d0b) and
the catch-up tempo manage that; they don't remove it. On the clock, the rules' time is the screen's
time, so the only lag left would be the network's.

Forces:

- Determinism and server authority (ADR 0001) stay.
- **One shared chain.** Both players' moves land on one board, and a fall in a column moves both
  players' pieces, so the board can't run one chain per player: there is one timeline, and every move
  of either player joins it.
- **Credit.** Scramble scores each player for what their own move sets off. The clocked engine keeps
  one `TurnStats` for a whole chain; it has no owner per event. Every option below needs owners added
  (a rule change, and a balance one).
- **Who says when.** In Race a move's time is a moment on the mover's own screen, bounded by the
  server (`AT_AHEAD_MS` 750, `AT_BEHIND_MS` 2000). In a contested mode a claimed time is a weapon: a
  phone that backdates a swipe by a second wins the race to the pieces.
- **Cost of inserting into the past.** `runChain` carries on from a save only when a move lands after
  the chain's last one (4-15 ms a move on a desktop, `scripts/chain-cost.ts`); a move landing earlier
  replays the chain from its start, and a busy Scramble chain can run for most of the 90 s.

## Options considered

### A: Phone time with rollback (Race's way, both phones)

Each phone stamps its move with its screen time (`Move.at`), as in Race. The server takes the claim
within bounds; when the other player's move arrives with a time earlier than what a phone has already
shown, that phone rewinds and replays.

| Dimension | Assessment |
|---|---|
| Own move | Instant (the phone plays it at once) |
| Fairness | Weak: claimed times decide who gets contested pieces; the bounds that are harmless in Race (750 ms ahead, 2 s behind) are an edge here |
| Server | Inserts moves into the past: replays from mid-chain saves (new) |
| Phones | Rewind on almost every move of the other player's (it always arrives late) |
| Complexity | High |

### B: One chain each on the shared board

ADR 0003 named it. Looked at closely, it isn't possible as stated: gravity is shared, so two chains on
one board are one timeline. It works only by splitting the board (each player owns columns or a half),
which is a different game, not Scramble on the clock.

### C: Server time (the phones send input; the server says when)

The server stamps each move with its own clock when the move arrives: `at` is the time since the shared
chain began, and a chain ends when the board goes quiet (no `rest` message, unlike Race). Moves arrive in
order, so the server only ever appends (the cheap path `runChain` already has), never rewinds, and
there is no claimed time to bound. The server sends each move with its time; every phone plays the
server's timeline.

Two ways for the phone to play it:

- **C1, no prediction.** The phone plays the server's timeline a little behind (a buffer of about the
  one-way time). The other player's moves arrive before the phone reaches their time, so the screen
  never rewinds. The phone's own move starts when the server's answer comes back, one round trip later;
  the swap (150 ms) starts at once as a look only, and is taken back if the server refuses.
- **C2, prediction.** The phone also plays its own move at once, at its best guess of the server's time
  for it (now plus half a round trip), and corrects small differences when the answer comes. The other
  player's moves land up to one one-way time in the past and need a short rewind, from a save just
  before them (a short replay, not the whole chain).

| Dimension | Assessment |
|---|---|
| Own move | C1: one round trip (about 50-250 ms seen, 638 peak), part hidden by the swap; C2: instant |
| Fairness | Strong: arrival order decides, as Scramble already does; nothing to claim |
| Server | Appends only; simpler than Race (no `at` bound, no `rest`) |
| Phones | C1: no rewind; C2: short rewinds, the other player's moves only |
| Stale swipes | Window is the network (one-way plus the buffer), not today's up to 1 s of animation backlog |
| Complexity | C1 Medium, C2 Medium-high |

The `saw` check stays and gets stronger: at the move's server time, both pieces must be the ones named
and at rest (else `moved`).

## Decision (proposed)

**C, server time, built as C1 first.** It is the only option where the server stays the sole judge of
who got there first, it never rewinds, and it is the smallest change on the server. C1 has no rollback
anywhere. Its one cost is the round trip on the player's own move; whether that feels sluggish is the
question for a real match on a phone, and C2 is the answer if it does: it adds prediction on the phone
without changing the server or the protocol again.

Under every option the same rule work comes first: credit on the clock (who owns a match).

## Open questions

1. **Credit rule.** Answered (2026-12-08): owner of the pieces. Pieces moved by a swap belong to its
   mover; pieces that fall into a gap (refills too) belong to whoever made the gap; a power-up's blast
   belongs to whoever set it off; a match belongs to the owner of the piece that completed it (the last
   to arrive), and when several arrive at the same moment, to the latest move's owner among them. Pieces
   not touched since the chain began belong to no one. (Rejected: a match belongs to whoever made the
   most recent move, which credits a player for the other's cascade.)
2. **Playback buffer for C1.** Answered (2026-12-08): from each phone's measured behaviour, not fixed (a
   fixed 100 ms would rewind on a 250 ms phone like RYWM's). As built, what is measured is how late
   joining moves arrive rather than the round trip, since jitter, not latency, is what makes a move
   late: the board starts 60 ms behind, and each late move puts it that late plus 20 ms behind, up to
   250 (`SCRAMBLE_BUFFER`). A late move plays from its time, a little back.
3. **Version.** Answered (2026-12-08): `PROTOCOL` 6, and 2.2.0.

## Action items

1. [x] Rules: owners on the clock: `ClockInput.p`, `TurnResult.credit`, a `p` on score events
       (`src/logic/clock.ts`, `tests/credit.test.ts`). Single player unchanged (same fingerprint).
1b. [x] `ScrambleMatch` on a shared `Chain`: the rules take the server's time since the go and work out
       each move's `at` (a move after the chain has played out, `Chain.endAt`, starts a new one), the
       pieces a move names checked at its time (`moved`, or `no-match` then), `end` counting the chain in
       full. Calm refills ported to the clock (`Board.calmNew`). Branch `scramble-clock`.
2. [x] Protocol: the server's time on each logged move (`Move.at`), `PROTOCOL` 6, the touch report's
       `rebuilds` gone and `late` added (joining moves that came after the board passed their time).
3. [x] Client (`playScramble`, `sendScramble` in `src/client/versus.ts`): Scramble plays the server's
       timeline behind an adaptive buffer (C1); a swipe is sent with the pieces shown and its swap
       shows at once, put back if refused (a ring for `moved`, the swap-back sound for `no-match`).
       `SCRAMBLE_TEMPO`, the cut-in, fast-forward and two-player tempo retired. Checked in a browser
       against the computer, with and without 40-160 ms of added jitter; not yet on a phone.
4. [~] MCP player, `two-phones.ts`, `mcp-player-check.ts`, `computer-levels.ts` done (both checks pass
       against a local server); the computer opponent and `load.ts` work unchanged through MatchCopy.
5. [ ] Balance: `scripts/computer-levels.ts` for Scramble (credit changes scores); a real match on two
       phones, then decide on C2.
6. [ ] With Scramble moved, phases remain only for the end-of-level show and the bot's ranking.
