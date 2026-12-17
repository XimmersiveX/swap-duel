// Offline support. The page is fetched fresh when there's a network (so updates arrive) and from the
// cache when there isn't. Hashed bundles are cache-first; the rest (art, icons, manifest) is served
// from the cache at once and refreshed in the background, so redrawn art reaches installed players.
const CACHE = 'swap-duel-v1';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', './manifest.webmanifest'])));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});

/** Stores a good response; an error page never replaces a working copy. */
function keep(key, res) {
  if (res.ok) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(key, copy));
  }
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // Which build is newest (src/client/update.ts): always the network's answer, never a cached one.
  if (new URL(req.url).pathname.endsWith('/version.json')) return;
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => keep('./', res))
        .catch(() => caches.match('./')),
    );
    return;
  }
  // Vite's bundles have the content hash in their names, so a cached copy is never stale.
  if (new URL(req.url).pathname.includes('/assets/')) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => keep(req, res))));
    return;
  }
  e.respondWith(
    caches.match(req).then((hit) => {
      const fresh = fetch(req)
        .then((res) => keep(req, res))
        .catch(() => hit);
      return hit || fresh;
    }),
  );
});
