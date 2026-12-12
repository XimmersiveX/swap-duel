# Swap Duel

![Swap Duel: a sparkling match-3 you can play alone or against a friend](images/og-image.jpg)

A sparkling match-3 for phone browsers, made to be played against someone. Swap gems, chain
cascades into power-ups, and clear each level before the moves run out. Then send a friend a link
and play on the same board, or race on boards of your own while your combos drop crates on theirs.

### ▶ [Play Swap Duel](https://ximmersivex.github.io/swap-duel/)

Free, no sign-up, and it installs as an app on your phone (see below). The copy at that link plays
on its own: every level, Endless, and all three two-player games against the computer. Playing real
friends needs a game server, and you can [run your own](#run-your-own-server) in a few minutes.

<p>
  <img src="images/home.jpg" alt="Home: the next level, Daily, Endless, Multiplayer, Challenges, Shop and Stats" width="19%">
  <img src="images/level.jpg" alt="A Waking Meadow level, a rocket clearing a column mid-cascade" width="19%">
  <img src="images/race.jpg" alt="A Race against the computer: its small board above, yours below, a Spectacular combo" width="19%">
  <img src="images/map.jpg" alt="The world map of Waking Meadow, with its constellation and a chest halfway" width="19%">
  <img src="images/endless.jpg" alt="Endless: your best run and the stages it climbs" width="19%">
</p>

## Features

- **72 levels in six worlds**, each with its own twist: Dusk Orchard, Frost Hour with frozen gems,
  Midnight Tide with moons to bring down, Ember Watch with embers that spread unless you put one out,
  First Light with sun tiles only a blast can light, and Waking Meadow, where bare turf blooms when a
  match touches bloom. A chest waits halfway through each world, and a constellation lights up as you
  earn stars.
- **Power-ups you make and combine:** four in a line makes a rocket, an L or T a bomb, a 2x2 square a
  propeller, five in a line a prism orb. Swap two power-ups together for a bigger blast.
- **Two players, three games,** in a room you stay in between matches:
  - **Take Turns** on one board; the higher score wins.
  - **Race** on boards of your own; first to collect the gems wins, and your combos drop crates on
    the other board.
  - **Scramble:** both on one board at once, for a minute and a half.
- **A computer opponent** for every mode, which quietly finds your level and plays up to it.
- **Endless:** one board until the moves run out, moves earned back by power-ups and long cascades,
  stages that raise crates as you climb.
- **With friends** (on a server): see who's online, ask them to play, send a level you won as a
  challenge for them to beat, and compare the daily board and your best Endless runs.
- **A shop and a tray:** wins pay Lumens, which buy power-ups for a tray under the board.
- **Feels good on a phone:** animated in PixiJS, sound and music made in code, installable, and the
  single-player game plays offline.

## Install it as an app

- **Android (Chrome):** open the play link, then tap **⋮ → Add to Home screen** (or **Install app**).
- **iPhone / iPad (Safari):** open the play link, tap **Share**, then **Add to Home Screen**.
- **Desktop (Chrome or Edge):** click the install icon at the right end of the address bar.

## How to play

- **Swipe** a gem onto a neighbour to swap them. A swap has to make a line of three or a 2x2 square,
  unless a power-up is in it.
- Each level shows its **goals** and **moves** at the top: collect the gems or clear the tiles it asks
  for before the moves run out. You can move again while a cascade is still falling.
- Make **power-ups** (above) and set them off by tapping, matching or swapping them; two power-ups
  swapped together combine.
- **Stars** come from your score. Go back to a level for more of them; they light the world's
  constellation.

## Run your own server

You need [Node.js](https://nodejs.org) 24 or newer (or Docker, further down).

```bash
git clone https://github.com/XimmersiveX/swap-duel.git
cd swap-duel
npm install
npm start
```

`npm start` builds the game and serves it, and its matches, from one server on port 8787. Open
`http://<this computer's address>:8787` on phones on the same Wi-Fi (the server prints its port;
your computer's network settings show its address). Send a friend a room's link from the
Multiplayer screen and they join you.

Settings (the port, where rooms are saved, which pages may use the server) go in a `.env` file:
copy `.env.example` to `.env`; each setting is explained there. With no `.env` the defaults work.

**With Docker:** `docker compose up -d --build` runs the same server in a container that restarts
on its own and keeps rooms across restarts (`compose.yml`, Docker Compose 2.24 or newer; it reads
the same `.env`).

**Friends outside your network:** put the server behind an HTTPS reverse proxy (Caddy, nginx, a
tunnel service) that passes WebSockets through and keeps the `Host` header. HTTPS is also what lets
phones install the game as an app. The server only takes pages it served itself, so other copies of
the game can't use it unless you list them in `ALLOWED_ORIGINS`.

**Your own copy on GitHub Pages:** the `Pages` workflow in `.github/workflows/` publishes the game
with no server on every push to `main` (turn it on in the repo's Settings > Pages > Source: GitHub
Actions). To have it use your server instead, set `VITE_SERVER` in the workflow to your server's
`wss://` address and add the Pages address to the server's `ALLOWED_ORIGINS`.

## How it's made

TypeScript end to end: the same rules run on the phone and on the server.

- **The rules are deterministic.** `src/logic/` has no browser code and no hidden randomness: a seed
  and a list of moves always give the same board. So two phones and the server each play a match
  themselves and agree on every gem, and the server, not a phone, decides what counts.
- **A clocked engine.** Falls and cascades happen on a clock, so you can move again while a chain is
  still playing and your move joins it ([ADR 0002](docs/adr/0002-clocked-engine.md)). Two-player games
  run on the same clock, Scramble on the server's ([ADR 0003](docs/adr/0003-multiplayer-on-the-clock.md),
  [ADR 0004](docs/adr/0004-scramble-on-the-clock.md)).
- **One small server.** One Node process serves the game and runs rooms over WebSockets
  ([ADR 0001](docs/adr/0001-multiplayer-architecture.md)); phones that drop come back to their match.
- **Tested by bots.** The tests include a bot that plays every level to the end; scripts tune level
  difficulty, shop prices and the computer opponent by simulating players of different strengths, and
  two scripted phones play every mode against a running server.

| Folder | What it holds |
| --- | --- |
| `src/logic/` | The rules: board, matching, power-ups, the clock, levels, the two-player modes |
| `src/client/` | The PixiJS board and animations, sound made with Web Audio, the HTML screens |
| `src/net/` | The message format, rooms, friends, challenges, the daily board |
| `server/` | The game server: serves the game, runs matches, checks every move |
| `public/art/` | The gem, power-up and world artwork (SVG) |
| `tests/` | Vitest tests for the rules, the modes and the server's pieces |
| `scripts/` | Balance and economy simulations, scripted phones, a load test, and an MCP server that lets an AI assistant play you |
| `docs/adr/` | Why it's built the way it is |

## Work on it

```bash
npm install
npm run dev
```

Then open the address Vite prints (port 5180), on a phone on the same network if you like.
For two-player games with a friend also run `npm run server` (the game server, port 8787); games
against the computer run in the page. `npm test` runs the tests; `AGENTS.md` has the rest, and
[CONTRIBUTING.md](CONTRIBUTING.md) says how to report a bug or send a change.

## License

MIT. See [LICENSE](LICENSE).
