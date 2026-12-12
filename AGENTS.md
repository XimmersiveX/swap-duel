# swap-duel

A two-player match-3 game for phone browsers, installable as a PWA, with a small Node server that
hosts matches between two phones. Working title.

This file is for any coding agent working on this repo, on anyone's machine. Read it as good defaults:
the developer you're working for can override anything here.

## Run and test

- `npm run dev`: the game at port 5180 (listens on the network so a phone can reach it).
- `npm run server`: the game server (matches over WebSocket at `/ws`, port 8787); run it beside
  `npm run dev` for two-player games with a friend, which Vite forwards to it (a game against the
  computer runs the same lobby in the page: `src/client/local.ts`). `npm start` builds and serves
  everything from the one server (what a real deployment runs).
- Settings live in `.env` (git-ignored; `.env.example` lists and explains each): the server's (`PORT`,
  `HOST`, `ROOMS_FILE`, `METRICS_PORT`, `ALLOWED_ORIGINS`) and the page's `VITE_SERVER`, read when it is
  built (`src/client/server.ts`: unset is the page's own server, `none` a build with no server).
  `docker compose up -d --build` runs the server in Docker (`compose.yml`). The `Pages` workflow puts a
  build with no server on GitHub Pages; with no server the page hides friends, play-a-friend,
  challenges and the daily board (`ONLINE`), and Endless runs stay on the phone.
- `npx tsx scripts/two-phones.ts [ws-url]`: two scripted phones play a Take Turns match (with a
  mid-game reconnect), a Race (both moving at once, crates crossing, moves joining a chain and one
  refused for its time) and a Scramble (both on one
  board at once, timed by the server: moves joining the chain playing, and moves refused because
  their pieces had moved by then) against a running server,
  and between matches the room: picks, a phone coming back, a forfeit and leaving the room.
- `scripts/mcp-player.ts`: an MCP server (stdio) that lets an AI assistant play a person: it makes
  or joins a room, shows the board as text with every move simulated, and moves like a phone. Add it
  with `claude mcp add swap-duel -e SWAP_DUEL_WS=<ws-url> -- npx tsx scripts/mcp-player.ts` (default
  URL: the local server). `npx tsx scripts/mcp-player-check.ts [ws-url]` plays it against a scripted
  phone through the MCP client, all three modes.
- `npx tsx scripts/load.ts [ws-url] [--stages 10,50,100] [--hold 60] [--pace 1]`: load test. Pairs
  of scripted phones play all three modes at a person's pace (the computer opponent's `PACE`; `--pace`
  scales it), added in stages; each stage prints moves per second and how long the server took to
  answer a move. Read the server's CPU and memory beside it. When the script's own `gen lag` passes a
  few tens of ms it is the limit, not the server: run a second copy beside it.
- `npm test`: the rules' tests, including a bot playing every level to the end.
- `npm run typecheck`, `npm run build` (typecheck plus the production build: the game in `dist/`, the
  server bundled into `dist-server/`, which `npm start` and the Docker image run; `npm run server` runs
  the source through tsx instead).
- `npx vite-node scripts/balance.ts [runs] [level]`: win rates and scores per level, for tuning
  `moves` and `stars` in `src/logic/levels.ts` after a rule or level change.
- `npx vite-node scripts/economy.ts [players]`: simulated players of a few strengths go through the
  levels in order, earning Lumens (the shop's currency) and buying tray power-ups when stuck; for tuning
  the prices in `src/logic/shop.ts` and the token lines in `src/logic/rewards.ts`.
- `npx vite-node scripts/computer-levels.ts [runs] [mode]`: how often simulated players of a few
  strengths beat the computer at each of its levels, for tuning `LEVELS` in `src/client/computer-level.ts`.
- `npx vite-node scripts/chain-check.ts [seeds]` and `scripts/clock-check.ts`: levels on the clock
  stay deterministic (a move made mid-chain never changes what already played); `scripts/chain-cost.ts`
  times a move in a long chain. `balance.ts` and `economy.ts` use the clock (`PHASES=1` for the old way).
- `npx vite-node scripts/endless.ts [runs]`: endless runs by simulated players of a few strengths (how
  long they last, their scores, the stage they reach), for tuning `STAGES` in `src/logic/endless.ts`.

Layout: `src/logic/` holds the rules and must stay free of browser code (the server imports it);
two-player modes implement `Match` (`src/logic/modes.ts`) and are listed in `src/logic/matches.ts`,
and each has a screen (its HUD and layout) in `src/client/screens.ts`;
a phone's copy of a match (the client, the scripts) is `MatchCopy` (`src/logic/copy.ts`), and the
computer's (and the MCP player's) move ranking is `src/logic/bot.ts`; the lobby (`src/net/lobby.ts`) must stay
free of Node-only code too, since the client runs it for games against the computer; friends (who
is online or in a match, play requests) are `src/net/presence.ts` on the server and
`src/client/friends.ts` on the phone, on a socket of their own while the app is in front;
challenges between friends ride that socket too: a won level's seed and the moves `Game.steps`
recorded go to a friend, the server plays both runs again from the seed to count them
(`src/logic/challenge.ts`, `src/net/challenges.ts`, kept a week in the rooms file), and the cards are
`src/client/challenge-cards.ts`; the daily board (`src/logic/daily.ts`, `src/net/daily.ts`) and
Endless (one board until the moves run out, moves earned back, stages by score: `src/logic/endless.ts`,
`src/net/endless.ts` for friends' bests, `src/client/endless-card.ts`) are checked the same way;
`src/client/` draws and animates them (the app opens on home, a tile per place in the app: `src/client/home.ts`; the world map is behind its Play tile); `server/` runs matches; `src/net/protocol.ts` is the message
format between them. A move returns phases of events, and the client only plays them back; it never
decides anything. Why multiplayer works this way: `docs/adr/0001-multiplayer-architecture.md`.
Single-player levels resolve on a clock instead (`src/logic/clock.ts`, timed events, moves at any
time that join the chain still playing, `src/logic/chain.ts`; `?phases` in the URL for the old way):
`docs/adr/0002-clocked-engine.md`. Its `CLOCK` durations are rules: changing one changes balance.
Take Turns and Race are on the clock too: `docs/adr/0003-multiplayer-on-the-clock.md`.
In Race a move carries its time in the mover's chain (`Move.at`), the phone closes a chain once it
has played out (the `rest` step), and only then does it count and send or take crates.
Scramble is on the clock on the server's time (`docs/adr/0004-scramble-on-the-clock.md`): both
players' moves go into one chain, the server stamps each move's `at` when it gets there, a phone
plays its own move only when the server's step comes back, and each player scores what their own
moves set off (`TurnResult.credit`).

In development, `window.swapDuel` in the browser console gives the current game, `home()` and `map()` (the home screen and the world map behind its Play tile), the view (and
`themView`, the other player's small board in Race), `versus` (the two-player match: `move`, `busyInput`, `touches`), `friends` (the friends list and their statuses; dev only), `start(levelId)` to jump to any level,
`song(id)` to hear any tune (`SongId` in `src/client/audio.ts`; each world's map and levels play its
own, matches the match tune, the two-player room the home tune), and `swipe(a, b)` / `tap(p)`: a
finger on the board as pointer events, through the board's own input (pieces in play refused; in
Scramble, the pieces shown sent). Drive touches with those; `versus.move` and `game().moveAt` skip that input.

## Ways to hurt yourself here

- The game logic must stay deterministic (seeded random, no `Math.random()` or time in the rules):
  client and server run it separately and must agree on every board. A rule change also changes
  `rulesFingerprint()` (`src/logic/fingerprint.ts`) by itself, so the server turns away old copies of
  the page; a protocol change it can't see needs its `PROTOCOL` number bumped.
- The server is the authority in multiplayer; never trust a move just because a client sent it.
- A browser test only counts if it ran the way a person plays: `swapDuel.swipe` / `tap` throw when the
  tab is hidden, the board isn't drawing or is under 30 fps, or something covers it. Don't work around
  the refusal (no `versus.move`, no events of your own on the canvas): show the page, start the level,
  close what covers it. A probe is trusted once it has caught one real event, not only a staged one.
- Restarting the server ends matches in progress; rooms come back only if `ROOMS_FILE` is set.

## Before you call it done

- A change to the rules passes `npm test`, and level balance is rechecked with the balance script.
- A change to the rules or protocol passes the server tests, and `scripts/two-phones.ts` and
  `scripts/mcp-player-check.ts` against a running server. A change to sync, prediction or move order
  also passes them against a server reached over the internet: a local one has no latency and hides ordering bugs.
- A visual or feel change is checked on a real phone, not only a desktop browser.
- A script that counts or measures something drives the game through the client's own path (Node:
  `makeMove`/`makeBoost` in `scripts/sim.ts`, `MatchCopy`; browser: `swapDuel.swipe`/`tap`), and
  reproduces one real client event (the same move giving the same board, a touch doing what a finger
  does) before its numbers are trusted. Twice a script's own copy of the path gave wrong numbers.

## Rules

- No private data in code, tests or fixtures: no real names, emails, home paths, tokens.
- Don't open a pull request unless the developer asks for one.
