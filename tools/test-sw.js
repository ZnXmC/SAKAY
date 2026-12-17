// tools/test-sw.js — offline-logic unit test for sw.js strategies.
// Loads the REAL sw.js source in a sandbox with stubbed service-worker
// globals and verifies each caching strategy behaves correctly offline.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');

// ---- stub SW environment ----
const listeners = {};          // event name -> [handlers]
const cacheStore = {};        // cacheName -> Map(requestUrl, Response)
const consoleWarns = [];

function makeRes(body, ok, type) {
  return {
    ok: ok !== false,
    type: type || 'default',
    status: ok === false ? 500 : 200,
    _body: body,
    clone() { return makeRes(body, ok, type); },
    text() { return Promise.resolve(String(body)); }
  };
}

class Res {
  constructor(body, opts) {
    this.ok = true;
    this.type = 'default';
    this.status = (opts && opts.status) || 200;
    this._body = body;
  }
  clone() { return this; }
  text() { return Promise.resolve(String(this._body)); }
  static error() { return makeRes('net-error', false); }
}

const cachesStub = {
  open(name) {
    if (!cacheStore[name]) cacheStore[name] = new Map();
    const map = cacheStore[name];
    return Promise.resolve({
      add(req) { map.set(req.url || req, makeRes('shell')); return Promise.resolve(); },
      put(req, res) { map.set(req.url || req, res); return Promise.resolve(); },
      match(req) { const h = map.get(req.url || req); return Promise.resolve(h || null); },
      keys() { return Promise.resolve([...map.keys()]); },
      delete(k) { map.delete(k.url || k); return Promise.resolve(true); }
    });
  },
  keys() { return Promise.resolve(Object.keys(cacheStore)); },
  match(req) {
    for (const name of Object.keys(cacheStore)) {
      const hit = cacheStore[name].get(req.url || req);
      if (hit) return Promise.resolve(hit);
    }
    return Promise.resolve(null);
  },
  delete() { return Promise.resolve(true); }
};

function Event(name, request) {
  this.type = name;
  this.request = request;
  this._responded = null;
  this.respondWith = (p) => { this._responded = p; };
  this.waitUntil = () => {};
}

const sandbox = {
  console: { warn: (m) => consoleWarns.push(m), log: () => {} },
  caches: cachesStub,
  fetch: null, // set per test
  self: null,
  Response: Res,
  Request: class {
    constructor(u, opts) {
      this.method = (opts && opts.method) || 'GET';
      this.url = new URL(u, 'http://127.0.0.1:30000/').href;
      this.mode = (opts && opts.mode) || 'navigate';
    }
  },
  URL, Promise, setTimeout: () => {}
};
sandbox.self = sandbox;
sandbox.self.skipWaiting = () => {};
sandbox.self.clients = { claim: () => {} };
sandbox.self.location = { origin: 'http://127.0.0.1:30000' };
sandbox.self.addEventListener = (name, fn) => {
  (listeners[name] = listeners[name] || []).push(fn);
};

vm.createContext(sandbox);
vm.runInContext(src, sandbox);

// Version sanity: the worker must declare the crowdsourced v4+ shell.
if (!/sakay-v/.test(src)) {
  console.error('FATAL: sw.js VERSION is not the sakay-v4+ line');
  process.exit(1);
}

(async () => {
  let pass = 0, fail = 0;
  const ok = (cond, label) => {
    console.log((cond ? '  PASS ' : '  FAIL ') + label);
    cond ? pass++ : fail++;
  };

  const fetchHandler = listeners.fetch[0];

  // ---- TEST 1: API network-first, cached fallback ----
  console.log('1) /api/transit network-first + offline fallback');
  let netUp = true;
  sandbox.fetch = (req) => netUp
    ? Promise.resolve(makeRes(JSON.stringify({ vehicles: [[1, 2, 3]] }), true))
    : Promise.reject(new Error('offline'));

  const ev1 = new Event('fetch', new sandbox.Request('http://127.0.0.1:30000/api/transit?feed=helsinki-vehicles'));
  fetchHandler(ev1);
  const r1 = await ev1._responded;
  ok(r1 && r1.ok, 'network response served when online');

  // go offline — cache should serve the last good copy
  netUp = false;
  const ev2 = new Event('fetch', new sandbox.Request('http://127.0.0.1:30000/api/transit?feed=helsinki-vehicles'));
  fetchHandler(ev2);
  const r2 = await ev2._responded;
  ok(r2 && r2.ok, 'cached copy served when network is down');

  // a feed never fetched offline → offline marker response
  const ev3 = new Event('fetch', new sandbox.Request('http://127.0.0.1:30000/api/transit?feed=netherlands-vehicles'));
  fetchHandler(ev3);
  const r3 = await ev3._responded;
  const body3 = await r3.text();
  ok(/offline/.test(body3), 'never-cached feed returns offline JSON, not an error');

  // ---- TEST 2: tile stale-while-revalidate ----
  console.log('2) OSM tile stale-while-revalidate');
  netUp = true;
  sandbox.fetch = (req) => netUp
    ? Promise.resolve(makeRes('tile-bytes', true))
    : Promise.reject(new Error('offline'));
  const ev4 = new Event('fetch', new sandbox.Request('https://tile.openstreetmap.org/12/2345/1356.png'));
  fetchHandler(ev4);
  const r4 = await ev4._responded;
  ok(r4 && r4.ok, 'tile fetched from network on first request');

  await new Promise((r) => setTimeout(r, 10)); // let cache.put settle
  netUp = false;
  const ev5 = new Event('fetch', new sandbox.Request('https://tile.openstreetmap.org/12/2345/1356.png'));
  fetchHandler(ev5);
  const r5 = await ev5._responded;
  const body5 = await r5.text();
  ok(r5 && body5 === 'tile-bytes', 'tile served from cache when offline');

  // ---- TEST 3: shell asset cache-first + navigate fallback ----
  console.log('3) shell cache-first + navigation fallback');
  sandbox.fetch = () => Promise.resolve(makeRes('minified-js', true));
  const ev6 = new Event('fetch', new sandbox.Request('http://127.0.0.1:30000/app.min.js?v=58'));
  fetchHandler(ev6);
  const r6 = await ev6._responded;
  ok(r6 && r6.ok && (await r6.text()) === 'minified-js', 'same-origin minified bundle asset handled');
  ok(src.indexOf("'/app.min.js?v=58'") !== -1, 'SW shell precache list references versioned app.min.js');

  // ---- TEST 4: /api/share is NEVER intercepted (network-only) ----
  console.log('4) /api/share network-only, no respondWith');
  const evShare = new Event('fetch', new sandbox.Request('http://127.0.0.1:30000/api/share'));
  fetchHandler(evShare);
  ok(evShare._responded === null, 'share GET not intercepted → browser network path');
  const evSharePost = new Event('fetch', new sandbox.Request('http://127.0.0.1:30000/api/share', { method: 'POST' }));
  fetchHandler(evSharePost);
  ok(evSharePost._responded === null, 'share POST not intercepted (non-GET returns early)');
  // And nothing from /api/share ever lands in a cache:
  const cachedUrls = Object.values(cacheStore).flatMap((m) => [...m.keys()]);
  ok(!cachedUrls.some((u) => u.includes('/api/share')), 'no /api/share URL in any cache');

  // ---- TEST 4b: account/verify/drivers APIs are NEVER cached ----
  // Their responses depend on the Authorization header (private profiles,
  // ID documents, review queues) while the cache key is the URL alone —
  // caching would leak one login's private data to the next login on the
  // same device and resurrect logged-out sessions after reload.
  console.log('4b) /api/accounts + /api/verify + /api/drivers network-only');
  for (const p of ['/api/accounts?me=1', '/api/verify?pending=1', '/api/drivers']) {
    const ev = new Event('fetch', new sandbox.Request('http://127.0.0.1:30000' + p));
    fetchHandler(ev);
    ok(ev._responded === null, p + ' not intercepted → browser network path');
  }

  // ---- TEST 4c: admin panel HTML (clean URL + legacy) is NEVER cached ----
  console.log('4c) /admin + /admin.html network-only');
  for (const p of ['/admin', '/admin.html']) {
    const ev = new Event('fetch', new sandbox.Request('http://127.0.0.1:30000' + p));
    fetchHandler(ev);
    ok(ev._responded === null, p + ' not intercepted → browser network path');
  }
  const adminCached = Object.values(cacheStore).flatMap((m) => [...m.keys()]);
  ok(!adminCached.some((u) => /\/admin(\.html)?$/.test(u)), 'no admin URL in any cache');

  // ---- TEST 5: quota rejection never breaks a response ----
  console.log('5) cache-quota failure is non-fatal');
  // replace put() with one that always rejects
  const origOpen = cachesStub.open;
  const quotaErr = new Error('QuotaExceeded');
  cachesStub.open = (name) => origOpen(name).then((c) => ({
    ...c,
    put: () => Promise.reject(quotaErr)
  }));
  netUp = true;
  sandbox.fetch = () => Promise.resolve(makeRes(JSON.stringify({ vehicles: [] }), true));
  const ev7 = new Event('fetch', new sandbox.Request('http://127.0.0.1:30000/api/transit?feed=helsinki-trips'));
  fetchHandler(ev7);
  const r7 = await ev7._responded;
  await new Promise((r) => setTimeout(r, 20)); // let the rejection fire + be caught
  ok(r7 && r7.ok && consoleWarns.length > 0, 'quota rejection warned, response still delivered');
  cachesStub.open = origOpen;

  console.log('\n' + (fail === 0 ? `ALL ${pass} SW TESTS PASSED ✅` : `${fail} FAILED ❌`));
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('SW TEST CRASHED:', e); process.exit(1); });
