# Swap Duel

A sparkling match-3 for phone browsers, installable as an app (PWA). Swap gems, make rockets, bombs,
propellers and prism orbs, combine them for bigger blasts, and clear each level's goals before the
moves run out, world by world (Dusk Orchard, Frost Hour with its frozen gems, Midnight Tide with its moons to bring down, Ember Watch with embers that spread unless you put one out, First Light with sun tiles that only a power-up's blast can light, Waking Meadow with bare turf that blooms when a match touches bloom; a chest of power-ups halfway through each and a constellation that lights up as you earn stars; wins pay Lumens to buy power-ups for a tray under the board, each landing on a random gem). Or send a friend a link and play together: **Take Turns** on one board (highest score
wins) or **Race** on boards of your own (first to collect the gems wins, and combos drop crates on
your friend's board) or **Scramble** (both on one board at once). You stay in a room together after
each match and pick the next game, until one of you leaves it. No friend handy? Play any of them
against the computer, no server needed.

## Play it

The copy on GitHub Pages plays in the browser with no server: every level, Endless, and games
against the computer. Playing friends, challenges and the daily board need a game server, so you'd
run your own (below).

## Run your own server

You need [Node.js](https://nodejs.org) 24 or newer (or Docker, further down).

```bash
git clone <this repo's address>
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

## Work on it

```bash
npm install
npm run dev
```

Then open the address Vite prints (port 5180), on a phone on the same network if you like.
For two-player games with a friend also run `npm run server` (the game server, port 8787); games
against the computer run in the page. `npm test` runs the rules' tests; `AGENTS.md` has the rest.

## How it's made

- `src/logic/`: the rules, with no browser code: board, matching, power-ups, gravity, levels. It is
  deterministic for a seed, so a server can run the same game and check every move.
- `src/client/`: the PixiJS board, animations, sound (made with Web Audio), and the HTML screens.
- `server/`: the game server: rooms, invite links, and checking every move (see `docs/adr/`).
- `public/art/`: the gem and power-up artwork (SVG).
- `tests/`: Vitest tests for the rules, including a bot that plays every level.
- `scripts/balance.ts`: plays each level many times with a bot to tune moves and star scores.
- `scripts/economy.ts`: simulated players earn and spend Lumens through the levels, to tune shop prices.
- `scripts/mcp-player.ts`: an MCP server that lets an AI assistant play you over the game server.

## License

MIT. See [LICENSE](LICENSE).
