/* sw.js — Sakay Cebu · Smart Mobility for All · offline-first service worker
 * Strategies:
 *   - App shell (HTML/CSS/JS/vendor/icons): precached at install, cache-first.
 *   - Map tiles (tile.openstreetmap.org only):
 *     stale-while-revalidate.
 *   - /api/transit JSON: network-first, last-good-copy fallback.
 *   - /api/share (crowdsourced live positions): network-only, NEVER cached —
 *     positions expire in 90 s and stale locations would mislead students.
 *     POST bodies (probe reports) are not interceptable here and pass through.
 */
var VERSION = 'sakay-v58';
var SHELL_CACHE = VERSION + '-shell';
var TILE_CACHE = VERSION + '-tiles';
var DATA_CACHE = VERSION + '-data';
// 1000 viewed tiles ≈ a well-explored Cebu (~25 MB). Deliberately NOT a
// bulk-download pack: OSM tile policy forbids pre-seeding/offline packs,
// so the cache only ever holds streets the user actually viewed (each
// browse on WiFi quietly banks the next zero-data day).
var MAX_TILES = 1000;
var MAX_DATA = 12;

// NOTE: keep '/app.min.js?v=N' in sync with the script tag in index.html — the
// page requests the versioned URL, and only an exact-match entry makes the
// precache hit (query strings are part of the cache key).
var SHELL_ASSETS = [
  '/',
  '/index.html',
  '/app.min.js?v=58',
  '/vendor/leaflet.js',
  '/vendor/leaflet.css',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/maskable-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      // addAll fails atomically; add each asset individually so a missing
      // icon never blocks the whole install.
      return Promise.all(SHELL_ASSETS.map(function (asset) {
        return cache.add(new Request(asset, { cache: 'reload' })).catch(function (e) {
          console.warn('precache skipped:', asset, e && e.message);
        });
      }));
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key.indexOf(VERSION) !== 0) return caches.delete(key);
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function trimCache(name, max) {
  caches.open(name).then(function (cache) {
    return cache.keys().then(function (keys) {
      if (keys.length > max) {
        return cache.delete(keys[0]).then(function () {
          return trimCache(name, max);
        });
      }
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  // 1a) Crowdsourced live positions — network-only, never cached. If the
  // network is down the UI shows its empty/roadmap state; a stale position
  // would be actively harmful (student walks to where a jeep no longer is).
  if (url.origin === self.location.origin && url.pathname === '/api/share') {
    // No respondWith: the browser's default network handling applies.
    return;
  }

  // 1a2) Account / verification / admin APIs — network-only, NEVER cached.
  // These responses depend on the Authorization header (private profiles,
  // ID documents, review queues), but the cache key is the URL alone: a
  // cached copy would leak one login's private data to the next login on
  // the same device — and resurrect a logged-out session after reload
  // (wrong nickname, wrong panel, private email exposed).
  if (url.origin === self.location.origin &&
      (url.pathname === '/api/accounts' || url.pathname === '/api/verify' || url.pathname === '/api/drivers')) {
    // No respondWith: the browser's default network handling applies.
    return;
  }

  // 1a2b) Admin panel HTML - network-only, NEVER cached (privileged UI).
  // cleanUrls serves the panel at /admin, so match both the clean URL and
  // the legacy .html path.
  if (url.origin === self.location.origin &&
      (url.pathname === '/admin' || url.pathname === '/admin.html')) {
    // No respondWith: the browser's default network handling applies.
    return;
  }

  // 1b) Transit JSON API — network first, cached fallback.
  if (url.origin === self.location.origin && url.pathname === '/api/transit') {
    event.respondWith(
      fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(DATA_CACHE).then(function (cache) {
            return cache.put(req, copy);
          }).then(function () {
            trimCache(DATA_CACHE, MAX_DATA);
          }).catch(function (e) {
            // Storage quota or write failure must never break the response.
            console.warn('data cache write skipped:', e && e.message);
          });
        }
        return res;
      }).catch(function () {
        return caches.match(req).then(function (hit) {
          if (hit) return hit;
          return new Response(
            JSON.stringify({ error: 'offline', message: 'No cached data yet.' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        });
      })
    );
    return;
  }

  // 2) Map tiles — stale-while-revalidate. Single OSM source only.
  if (url.hostname === 'tile.openstreetmap.org') {
    event.respondWith(
      caches.open(TILE_CACHE).then(function (cache) {
        return cache.match(req).then(function (hit) {
          var network = fetch(req).then(function (res) {
            if (res && (res.ok || res.type === 'opaque')) {
              // Opaque responses carry padded storage accounting; a quota
              // rejection here is non-fatal by design.
              cache.put(req, res.clone()).then(function () {
                trimCache(TILE_CACHE, MAX_TILES);
              }).catch(function (e) {
                console.warn('tile cache write skipped:', e && e.message);
              });
            }
            return res;
          }).catch(function () {
            return hit || Response.error();
          });
          return hit || network;
        });
      })
    );
    return;
  }

  // 3) Same-origin assets — cache-first with runtime fill.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then(function (hit) {
        // HTML documents: network-first so UI updates always arrive.
        // (A stale cached shell once left users without new controls.)
        if (req.mode === 'navigate' || (/\.html($|\?)/.test(url.pathname))) {
          return fetch(req).then(function (res) {
            if (res && res.ok) {
              var copy = res.clone();
              caches.open(SHELL_CACHE).then(function (cache) { cache.put(req, copy); });
            }
            return res;
          }).catch(function () {
            return hit || caches.match('/index.html');
          });
        }
        // Other same-origin assets: cache-first with runtime fill.
        if (hit) return hit;
        return fetch(req).then(function (res) {
          if (res && res.ok) {
            var copy2 = res.clone();
            caches.open(SHELL_CACHE).then(function (cache) { cache.put(req, copy2); });
          }
          return res;
        }).catch(function () {
          // Navigation requests never reach here (the network-first branch
          // above already owns them), so this is a plain error response
          // for failed asset fetches.
          return Response.error();
        });
      })
    );
  }
});
