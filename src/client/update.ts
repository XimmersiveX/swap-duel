/**
 * Whether a newer build is out than the one running. An installed app left in the background keeps
 * running its old code until it is closed for good; this lets it say so. vite.config.ts stamps each
 * build into the page and writes version.json beside it, which the service worker never caches.
 */
const BUILD: string = import.meta.env.VITE_BUILD;
/** How often the server is asked at most: coming back to the app and going home both ask. */
const EVERY_MS = 60_000;

let newest: string | null = null;
let asked: string | null = null;
let lastAsk = -Infinity;

/** True when a newer build is out that the player hasn't been offered yet. */
export async function updateWaiting(): Promise<boolean> {
  if (!import.meta.env.PROD) return false;
  if (performance.now() - lastAsk >= EVERY_MS) {
    lastAsk = performance.now();
    try {
      const res = await fetch('version.json', { cache: 'no-store' });
      const build = res.ok ? ((await res.json()) as { build?: unknown }).build : null;
      if (typeof build === 'string' && build !== BUILD) newest = build;
    } catch {
      // Offline, or a server from before version.json: nothing to offer.
    }
  }
  return newest !== null && newest !== asked;
}

/** The player has seen the offer for the newest build (Later asks again only for a newer one). */
export function updateOffered() {
  asked = newest;
}
