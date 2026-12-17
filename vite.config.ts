import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { defineConfig } from 'vite';

// The game server's port as .env sets it (PORT), for forwarding /ws to it in development. Read from the
// file alone: PORT in the environment is often the dev server's own (tools set it), not the game server's.
const serverPort = (existsSync('.env') && parseEnv(readFileSync('.env', 'utf8')).PORT) || '8787';

// This build's stamp: the page carries it, and version.json beside the page names the newest, so an app
// left open across a ship can offer the update (src/client/update.ts).
const build = Date.now().toString(36);

export default defineConfig({
  define: { 'import.meta.env.VITE_BUILD': JSON.stringify(build) },
  plugins: [
    {
      name: 'version-file',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build }) });
      },
    },
  ],
  // Relative paths, so the built game works from any folder (a portal, a subpath, GitHub Pages).
  base: './',
  // In development the game server runs separately (npm run server); Vite forwards /ws to it.
  server: { host: true, port: 5180, proxy: { '/ws': { target: `ws://localhost:${serverPort}`, ws: true } } },
  preview: { host: true, port: 5180 },
});
