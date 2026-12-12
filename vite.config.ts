import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { defineConfig } from 'vite';

// The game server's port as .env sets it (PORT), for forwarding /ws to it in development. Read from the
// file alone: PORT in the environment is often the dev server's own (tools set it), not the game server's.
const serverPort = (existsSync('.env') && parseEnv(readFileSync('.env', 'utf8')).PORT) || '8787';

export default defineConfig({
  // Relative paths, so the built game works from any folder (a portal, a subpath, GitHub Pages).
  base: './',
  // In development the game server runs separately (npm run server); Vite forwards /ws to it.
  server: { host: true, port: 5180, proxy: { '/ws': { target: `ws://localhost:${serverPort}`, ws: true } } },
  preview: { host: true, port: 5180 },
});
