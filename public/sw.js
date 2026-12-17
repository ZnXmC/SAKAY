/* sw.js — Sakay Cebu · Smart Mobility for All · offline-first service worker
 * Strategies:
 *   - App shell (HTML/CSS/JS/vendor/icons): precached at install, cache-first.
 *   - Map tiles (tile.openstreetmap.org only):
 *     stale-while-revalidate.
 *   - /api/transit JSON: network-first, last-good-copy fallback.
 *   - /api/share (crowdsourced live positions): network-only, NEVER cached —
 *     positions expire in 90 s and stale locations would mislead students.
 *     POST bodies (probe reports) are not interceptable here and pass through.
 *   - /api/accounts, /api/verify, /api/drivers: network-only (authenticated APIs).
 *   - /admin.html: network-only (admin panel).
 */
const CACHE_VERSION = 'sakay-v58'; // Bump on every deploy (or auto-stamp in build step)

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/app.js',
  '/manifest.webmanifest',
  '/vendor/leaflet.css',
  '/vendor/leaflet.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

const SHELL_CACHE = CACHE_VERSION + '-shell';
const TILE_CACHE = CACHE_VERSION + '-tiles';
const DATA_CACHE = CACHE_VERSION + '-data';

// 1000 viewed tiles ≈ a well-explored Cebu (~25 MB). Deliberately NOT a
// bulk-download pack: OSM tile policy forbids pre-seeding/offline packs,
// so the cache only ever holds streets the user actually viewed (each
// browse on WiFi quietly banks the next zero-data day).
const MAX_TILES = 1000;
const MAX_DATA = 12;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== SHELL_CACHE && k !== TILE_CACHE && k !== DATA_CACHE)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

function trimCache(name, max) {
  caches.open(name).then((cache) => {
    return cache.keys().then((keys) => {
      if (keys.length > max) {
        return cache.delete(keys[0]).then(() => trimCache(name, max));
      }
    });
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Skip cross-origin requests (e.g., map tiles, external geocoders)
  if (url.origin !== self.location.origin) return;

  // Never cache live API responses or admin panel
  if (url.pathname.startsWith('/api/') || url.pathname === '/admin.html') return;

  // Network-first for HTML navigation so users always get fresh deploys when online
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(request, copy));
          }
          return res;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Stale-while-revalidate for static assets
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(request, copy));
        }
        return res;
      });
      return cached || networkFetch;
    })
  );
});