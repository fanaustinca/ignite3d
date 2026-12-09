// Ignite3D service worker (generated at build: scripts/build-sw.ts fills in the version and the app's file list).
// The app itself (page, code, physics engine, Draco decoder, icons) is kept here so Ignite3D opens with no internet.
// Part meshes / snap points / STEP data are NOT here: the app keeps those in its own IndexedDB store (filled as you
// use parts, or all at once from "Offline mode"), which it always reads before going to the network.
const VERSION = '__VERSION__';
const CACHE = `ignite3d-app-${VERSION}`;
const PRECACHE = __PRECACHE__;

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ignite3d-app-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Firebase, CDN parts, the CAD data site: straight to the network
  const path = url.pathname.slice(self.registration.scope.length - self.location.origin.length);
  // the page: newest from the network when online (so updates arrive), the kept copy when offline
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('./', copy));
          return res;
        })
        .catch(() => caches.match('./', { ignoreSearch: true }).then((r) => r || caches.match('index.html'))),
    );
    return;
  }
  // part files: the app has its own store; the network as usual (no copy here, it would double the space)
  if (path.startsWith('parts/') && !path.endsWith('index.json')) return;
  // everything else of the app (hashed bundles never change): kept copy first, then the network (and keep it)
  e.respondWith(
    caches.match(req, { ignoreSearch: path.endsWith('.json') ? false : true }).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok && (path.startsWith('assets/') || path.startsWith('draco/') || path.endsWith('index.json') || path.endsWith('catalog.json'))) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }),
    ),
  );
});
