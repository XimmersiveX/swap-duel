/**
 * Where the game server is, set when the game is built (VITE_SERVER in `.env`; see `.env.example`):
 * - unset: the server the page came from (`npm start`, `npm run dev`, the Docker image);
 * - `none`: no server. The game plays alone: levels, Endless and games against the computer, with no
 *   friends, play-a-friend, challenges or daily board (a copy on GitHub Pages);
 * - a `ws://` or `wss://` address: that server, which must allow the page's origin (ALLOWED_ORIGINS).
 */
const setting = (import.meta.env.VITE_SERVER ?? '').trim();

/** Whether this build has a game server at all. */
export const ONLINE = setting.toLowerCase() !== 'none';

/** The game server's WebSocket address. */
export function serverUrl(): string {
  if (setting && ONLINE) return setting;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}
