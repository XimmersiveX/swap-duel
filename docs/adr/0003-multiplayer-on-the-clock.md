# ADR-0003: Two-player modes on the clock (Race and Take Turns first)

**Status:** Accepted, built for 2.1.0 (the maintainer took the proposed answer to each open question)
**Date:** 2026-12-07
**Deciders:** the maintainer

## Context

ADR 0002 put single-player levels on the clock: a move resolves as a timed simulation, and a move
made while a chain is still playing joins it (`Game.moveAt`, `runChain` in `src/logic/clock.ts`).
Two-player modes still resolve on phases, one move at a time (`Engine.play`), and that is its open
action item 7.

What the server log shows from real matches (the `touches` and `match` lines, ADR 0001's logging):

- **Race:** each own move locks the board for its whole resolution, about 1.5 s a move (12-20 s of
  `ownPlayMs` in a race of 7-12 moves), and touches in that time are thrown away (`busy` up to 12 in
  one race). No refusals, no lag: the lock is the whole problem, and it is the one the clock removes.
- **Take Turns:** no lock problem (the other player waits anyway), but the turn plays in waves.
- **Scramble:** after its catch-up tempo and stale-swipe refusal, the other player's moves show within
  about 1 s and a few stale swipes are refused a match. Workable on phases for now.

Forces:

- Determinism and server authority (ADR 0001) stay: both phones and the server run the same rules on
  the same log; the server never trusts a move because a phone sent it.
- **The time of a move inside a chain is now part of the move.** On a phone it is the moment on
  screen (`BoardView.chainTime`). A server can't see a screen; it can only bound the claim.
- **A move changes how the rest of its chain plays** (everything after its time). So a chain's
  totals (score, goals, the attack it sends) are only final when the chain is over. On phases every
  move was final when it was made.
- Race's attack rule ("crates land right after the owner's next move, counting the attacks its phone
  had seen") exists so that the server and the victim's phone drop the same crates at the same moment
  without rollback. Whatever replaces it must keep that property.
- Scramble is a different problem: two people adding moves to one chain, with 50-250 ms of network
  between them (638 ms peaks seen). Each phone would have to rewind and replay whenever the other
  player's move lands earlier in the chain than its own. That needs its own design.

## Decision

**Race and Take Turns move to the clock. Scramble stays on phases until its own ADR.** As built (the
proposal differed in two places, noted below).

### Protocol

- A move carries its time in the mover's chain: `Move.at` (in the `move` message and the logged
  step), in ms since the chain's first move; left out for the first move of a new chain. Only Race
  uses it.
- A new step, **`rest`**, closes a player's chain: `{ t: 'rest', p, garbage? }`. The mover's phone
  sends it (`{ t: 'rest', seen }`) when its chain has played out on screen (where single player calls
  `Game.endChain`). The server makes no `rest` of its own (proposed: one on a timer for a phone that
  went away). Instead the rules refuse a move joining a chain more than `CHAIN_GRACE` (2 s) after its
  last event, so a phone can't hold a chain open to dodge crates; the `end` step counts every chain
  still open; and a phone that comes back closes its open chain with its next move.
- `PROTOCOL` 5; the rules change moved `rulesFingerprint()` by itself.

### Race

- Each player has an open chain or none (`src/logic/chain.ts`, the same `Chain` single player uses).
  A move with `at` joins the open chain, and the rules replay it with the move added (`runChain` from
  its saves). A move without `at` starts a new chain; if one is open, the phone sends its `rest` first.
- **Counting happens at `rest`.** Score, goals, the finish and the attack are counted from the whole
  chain when it closes. A finish is the first `rest` the server logs with every goal done.
- **Attacks:** a chain's attack is `attackFor` its whole stats (the same formula, over a chain
  instead of a move), sent at its `rest`. **Crates land at the victim's own `rest`**, counting the
  attacks its phone had seen (the `rest` carries `seen`, as moves did). The victim's board is at rest
  then, so no move is in the way, and the server and phone drop the same crates with no rollback.
- **Times are checked twice.** The rules (on every copy) refuse a time before the chain's last move
  or more than `CHAIN_GRACE` after it went quiet (`time`). The server also bounds it by its own clock:
  it notes when each chain's first move arrived (`chainAt`), and refuses (`time`) a time more than
  `AT_AHEAD_MS` (750) ahead of the time since then, which only network jitter explains, or more than
  `AT_BEHIND_MS` (2000) behind, which a phone's animation clock can fall in a stutter. A refusal is
  logged with its gap, so both can be tuned from real games. A phone can't push a move back in time
  by more than that, and none of this affects the other board. The rules still refuse a move on
  pieces that aren't at rest, as in single player.
- **The `end` step** counts every open chain in full (a cascade already falling plays out); moves
  after it are refused, as before. A finish doesn't close the other player's chain.
- **The phone** (`src/client/versus.ts`) lets a touch through during its own chain (`busyInput`
  'alongside', pieces at rest only, as in single player) and plays its own moves with
  `BoardView.playChain`, outside the step queue; the other player's small board (`themView`) the same
  way. A `rest`'s crates wait for its chain to finish playing. The HUD moves at each `rest`.

### Take Turns

- **A turn is still one move**, now resolved on the clock (a `Chain` of one move): it plays flowing,
  not in waves. The turn passes when the server logs the move, as before; the next player's phone
  lets them move once the chain has played out there. No `at`, no `rest`.

### Everything else that plays like a phone

- `MatchCopy` (`src/logic/copy.ts`), for the client, the scripted phones and the MCP player alike:
  `play(p, move, { close })` closes an open chain itself before a new chain's move (no `move.at`),
  and with `close` the move's own chain right after; it returns every message to send, in order
  (`msgs`). `rest(p)` is the phone's own close when its chain has played out. `closeChain` in
  `src/logic/modes.ts` does the same on a bare `Match` (the fingerprint, `computer-levels.ts`, tests).
  `Chain.play` turns a run into a two-player result (no-match, invalid), for Race and Take Turns.
- The computer opponent (`src/client/local.ts`) and the MCP player close their chain right after each
  move (a chain of one, `close`); moving inside a chain is a later step for them. Their move ranking
  (`src/logic/bot.ts`) stays on phases: it imagines other refills anyway (no peeking), and on the
  clock it costs about six times as much (30 ms a ranking on a desktop, before every move, on the
  phone's main thread). `scripts/computer-levels.ts` gives the same win rates as before within noise
  (40 runs a cell), so `LEVELS` is unchanged; real people, who can now move inside their chain, may
  beat it more in Race, which its level-finding absorbs.
- `scripts/two-phones.ts`: in Race half the moves join the phone's chain (timed by the wall clock),
  rests bring crates, and one move claims a time too far ahead, which the server must refuse.
  `scripts/load.ts` and `mcp-player-check.ts` close a chain after each move.
- Logging: `refused` with reason `time` and its `gap`; the `match` line's per-seat tally has `joined`
  (moves that joined a chain). Success is Race's `busy` near 0 and `ownPlayMs` 0 (the board no longer
  held by its own chain).

## Options considered

### A: Race and Turns now, Scramble later (chosen)

| Dimension | Assessment |
|---|---|
| Complexity | Medium: one board, one owner, so no rollback |
| Gain | Race's lock is gone; Turns flows |
| Risk | The time bound and counting at `rest` are new; Scramble stays on phases |

### B: All three modes at once

**Pros:** one protocol change, one engine for every mode. **Cons:** Scramble needs rollback on both
phones (the other player's move landing earlier in a chain than one already shown), and that design
work would hold back Race, where the gain is clearest and the work is smallest.

### C: Clocked playback, phases rules (only the look)

Resolve on phases, play the result on the clock. **Cons:** what ADR 0002 rejected for single player
(the screen and the rules disagreeing), and it doesn't unlock the board, which is the gain.

## Consequences

- Easier: Race plays like single player; Turns looks like single player; two-player and
  single-player rules share one engine for two of the three modes.
- Harder: Race counts at `rest`, so the finish and the attacks arrive when a chain closes rather than
  per move; the server checks a time it can only bound; two engines stay in play (phases for
  Scramble and the end-of-level show) until Scramble moves.
- Balance: chains count cascades by generation, and an attack is per chain, not per move;
  `maxAttack` and the goals are checked again with the computer opponent and a real race.
- To revisit: Scramble on the clock (its own ADR: rollback, or one chain each on a shared board);
  whether Turns may add moves inside its own chain; the computer and the MCP player moving inside
  a chain.

## Open questions (answered 2026-12-07)

1. Turns: one move a turn (not adding moves into one's own turn's chain).
2. Race crates: land at the victim's `rest`.
3. Version: 2.1.0.

## Action items

1. [x] Rules: `RaceMatch` with chains (`at`, `rest`, counting and attacks at rest), `TurnsMatch` on
       `runChain`; `Step`/`MoveMsg`; `MatchCopy`; tests (a copy and the server agree after moves inside
       a chain, crates at rest, a refused `at`).
2. [x] Server (`src/net/lobby.ts`): the `at` bound, the `rest` message, the new log fields.
3. [x] Client (`src/client/versus.ts`): Race unlocked during its own chain, `playChain` for both
       boards; Turns played on the clock.
4. [x] Computer opponent, MCP player, `two-phones.ts`, `mcp-player-check.ts`, `load.ts`.
5. [ ] Retune: `scripts/computer-levels.ts` (done, unchanged); two-phones and mcp-player-check
       against the live server; a real race on a phone.
6. [ ] Scramble: its own ADR (proposed: ADR 0004, server time).
