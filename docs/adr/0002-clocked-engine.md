# ADR-0002: A clocked rule engine (moves resolve on a timeline, not in phases)

**Status:** Accepted for single player (shipped in v2.0.0); two-player modes still on phases
**Date:** 2026-12-06
**Deciders:** the maintainer

## Context

A move resolves in `Engine.settle` as a list of **phases**: gravity for the whole board, then every
match on the board, then gravity again, and so on. Each phase waits for the whole previous one, on
the board and on screen (`BoardView.playPhases`), so the board moves in waves: a column that finished
falling waits for the slowest column before it can match, and a propeller in flight (about 1.1 s on
screen) can only land at a phase boundary. Landing it after the first refill (2311464) cut its wait
from 3 phases to 1, but the rules still have no idea how long anything takes, so the screen and the
rules can never quite agree: either the propeller hovers or the board pauses for it.

The reference game feels like the board *flows*: each column refills and matches on its own, a
propeller lands the moment it arrives, a rocket clears a cell as its nose reaches it. That needs the
rules to know time.

Forces:

- **Determinism is non-negotiable** (ADR 0001): the server and every phone run the same rules and
  must agree on every board. Time in the rules must therefore be *rule time* (integers), never the
  wall clock or the frame rate.
- A move is still atomic for the rules: Take Turns, Race and Scramble all apply one move, get its
  result, and hash the board. Nothing in this ADR lets a player act *inside* a move's resolution.
- What we already have: gravity already steps one cell per tick and stamps each path with a start
  tick; hits already carry a `delay` in cells (a rocket is 42 ms per cell on screen, `UNIT`); the
  client already plays overlapping turns where they share no cells (`playAlongside`).
- The bot (`src/logic/bot.ts`), the balance scripts and the tests simulate thousands of moves, so the
  clocked engine has to stay cheap: event-driven, jumping from one scheduled time to the next.

## Decision

**Resolve each move as a timed simulation in integer milliseconds and emit a timeline: every event
carries the time `t` it happens at. The client plays the timeline on one clock and no longer waits
for phases.** Prototyped behind a flag, for swaps and taps in single player, with the phase engine
left as the default until the prototype is judged.

### The model

- **Time** is integer ms from the start of the move. Durations are rule constants (`CLOCK` in
  `src/logic/clock.ts`), chosen to match what the screen already draws: swap 150, clear 190 (pop to
  "gems above start falling"), power-up made 110, rocket 42 per cell, bomb ring 42 per cell, orb beam
  `(2 + i*0.35) * 42`, propeller flight 1240 (lift 280 + fly 850 + dive 110).
- **A cell holds a piece that is resting or moving.** A moving piece has reserved the cell it is
  falling into. A cleared cell is *blocked* until its clear has played (`t + clear`).
- **Gravity per piece**, not per board: a piece whose cell below is free starts falling after a short
  stagger and moves one cell per step, steps getting quicker (from `d = g t^2 / 2` with the client's
  `GRAVITY` of 165 cells/s^2, rounded to a fixed integer table). When the cell below is not free at a
  step's end, it comes to rest. Spawns enter at each column's spawn row the same way. The diagonal
  slide past crates and holes stays the old rule, applied when a resting piece's column is stuck.
- **Matches are found among resting pieces only**, whenever something comes to rest, so a column that
  has landed matches at once while others are still falling. Groups, power-up spots and scores reuse
  `findGroups` / `powerFor` / `powerSpot` with moving pieces masked out.
- **Power-ups schedule their hits**: a rocket's cell at distance d is hit at `t + 42 d`, a bomb's by
  ring, an orb's by its beam order; a power-up that is hit goes off at that time. A **propeller lands
  at `t + flight`**, re-picking its target then if the old one is gone. The board keeps resolving
  under it the whole time: no hovering, no waiting.
- **The cascade multiplier** counts *generations*: a match made of pieces that fell because of an
  earlier match is one higher than that match. (Phases counted the same thing, but board-wide.)
- **The move ends** when nothing is moving, blocked or scheduled; then the no-moves shuffle as now.

### Output

`TurnResult` keeps `phases` (one phase holding every event, so `Game`, the stats and the copies
work untouched) and adds `timeline: true`. Each event gets an optional `t`. Falls become one `fall`
event per piece *segment* (`path` and the arrival time at each cell), emitted when the piece comes
to rest, so the client interpolates exactly what the rules simulated.

### The client

`BoardView.playChain` plays a timeline on one clock (through the tweens, so hurry, fast-forward
and catch-up still scale it): one tween runs the length of the timeline and starts each event as its
time comes, without waiting for anything else, and resolves when the last has finished. The existing
animators are reused; a propeller's landing starts its dive (`LAND_DIVE`) that long before its time,
so it touches down exactly when the rules hit the cell, and the screen's flight is worked out from
`CLOCK.flight`. A clear carries its match's cascade (its sound).

### Update: move at any time (single player, 2026-12-06)

On the phone the clock alone felt almost the same as phases: the board stayed locked until a move
had played out. So, in levels on the clock, **a move can be made at any time on any two pieces at
rest**, and it joins the move still playing at the moment it was made:

- A level keeps the **chain** of moves still playing: the board and counts from before its first
  move, and each move with its time (`Game.moveAt`, `Game.boostAt`). A new move is played as the
  chain with the move added (`runChain` in `src/logic/clock.ts`); the rules being deterministic,
  everything before the new move's time comes out as it already played, and the screen plays on from
  there (`BoardView.playChain`).
- The simulation's jobs are plain data, so the whole simulation (with the board and the engine's
  counts) is copied just before each move is made. A move added after the last carries on from the
  copy taken before the last instead of replaying the chain from its start: a few ms however long the
  chain (about 4 ms on a desktop at 20 moves, where a full replay took 40). A save keeps only how
  many events were out by then: they never change, so a resumed run shares the earlier run's. A move
  that is refused stops the run there, and the board goes back to where the chain left it.
- Only pieces at rest on something that stays can be moved; pieces falling, popping or about to go
  off can't (as in the reference game). A swap is held while it plays (neither falls nor matches). If
  its match is gone when it has played (something hit the line meanwhile), the pieces go back and
  the move is given back.
- **A propeller whose target is empty when it lands hits the next piece to come into that cell**
  (falling in, or put there by a swap), instead of picking another target.
- **A group waits for a same-colour piece coming in beside it** (falling into a cell that would join
  it), so a cascade makes the same 4s, Ls and 5s it made on phases. **A moon at rest on the bottom
  row is collected** however it got there.
- **Tray power-ups** drop in at any time and join the chain; they cost no move.
- **Embers spread once a chain**, once for each move in it that put none out (on phases each such
  move spreads them).
- Not on the chain: the end-of-level show and Scramble (one move at a time, on phases). Take Turns
  and Race moved to the clock in 2.1.0: ADR 0003. Levels are on the clock by default; `?phases` in the URL
  plays the old way.

Balance: with the bot planning on the same engine (`scripts/sim.ts`), win rates and stars are close
to phases; the moves of levels 22, 23, 24, 30, 34, 36, 40, 41 and 42 were raised to match. Moon
levels 30, 34 and 36 stay a little below.

`scripts/chain-check.ts`: random chains with tray drops on every level; a move never changes what
played before it, boards end settled, and a second copy given the same moves at the same times,
replaying each chain from its start, agrees. `scripts/chain-cost.ts` times a move in a long chain.

## Options considered

### A: Keep phases, retime only the playback

Start each column's part of the next phase as soon as that column's part of the last is done; land a
propeller when it arrives.

| Dimension | Assessment |
|---|---|
| Complexity | Low-Med (client only) |
| Cost | Days |
| Rules change | None: no rebalance, no fingerprint change |
| Fidelity | Partial: the rules still decide in waves |

**Pros:** no risk to multiplayer or balance. **Cons:** the screen would show things in a different
order from the order the rules decided them (a column matching "early" on screen that the rules
matched later, a propeller landing on screen before the rules let it), and every such mismatch has
to be papered over. It moves the hover around instead of removing it.

### B: Clocked engine, move stays atomic (chosen)

| Dimension | Assessment |
|---|---|
| Complexity | High: settle becomes a simulation; playback becomes a timeline |
| Cost | Prototype days; full adoption weeks (rebalance 48 levels, recheck all modes) |
| Rules change | Yes: fingerprint changes, old phones turned away as usual |
| Fidelity | Full: the screen plays exactly what the rules decided, when they decided it |

**Pros:** removes the waves and the hover at the root; the timeline is also exactly what Scramble's
catch-up needs (play the same timeline faster). Determinism is kept by using integer rule time.
**Cons:** animation timing becomes a rule (a slower pop changes outcomes), every level needs
rebalancing, bots/tests get somewhat slower.

### C: Real-time board (input during cascades)

The reference game lets you swipe while the board is still falling.

| Dimension | Assessment |
|---|---|
| Complexity | Very high |
| Multiplayer | Moves are no longer atomic: Take Turns and the hashes per move need redesign |

**Pros:** the most fluid. **Cons:** breaks ADR 0001's move-by-move lockstep. Out of scope; B is a
step toward it if it is ever wanted (a timeline with an input at time t).

## Trade-off analysis

A is cheap but only moves the mismatch between rules and screen. C is the most fluid but costs the
multiplayer design. B removes the mismatch while keeping one move as the unit the server checks,
hashes and relays. Its real costs are rebalancing and the fact that animation timing becomes part of
the rules; both are acceptable if the feel is clearly better, which is what the prototype is for.

## Consequences

- Easier: a propeller, rocket or cascade looks exactly as the rules play it; Scramble catch-up just
  plays a timeline faster; feel tuning has one place (the `CLOCK` constants).
- Harder: changing an animation's length changes the rules (fingerprint, balance); the engine is a
  simulation, not a loop of phases; Race garbage, ember spread, boosts and the end-of-level show
  still need moving over.
- To revisit: whether the end-of-level show moves to the clock (it would flow too); whether the
  cascade multiplier by generation scores close to the old one; bot speed.

## Action items

1. [x] Prototype `src/logic/clock.ts` (the simulation), set on an engine with `Engine.clock` (since removed: the client and the scripts use `Game.moveAt`).
2. [x] Timed playback (`BoardView.playChain`); levels on the clock by default (`?phases` for the old way).
3. [x] Check: deterministic (`scripts/clock-check.ts`, `scripts/chain-check.ts`), the rules' tests
       pass, a bot plays every level with it on.
4. [x] Tried on the Pixel: moving during a flight and moves at any time feel right.
5. [x] Single player: tray power-ups and ember spread on the chain; rebalance.
6. [ ] End-of-level show on the clock (optional).
7. [ ] Two-player modes: a protocol for moves at a time; Race garbage; all modes, two-phones and
       mcp-player-check against live. Race and Take Turns built in ADR 0003 (2.1.0); Scramble open.
