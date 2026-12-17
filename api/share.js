// api/share.js — Sakay Cebu · crowdsourced floating-car data endpoint
//
// REAL data only. Drivers and travelling passengers who opt in POST their
// GPS position; everyone can GET the live picture. No simulation.
//
// Storage architecture (two stores, one interface):
//   - Primary: Upstash Redis (serverless, HTTP REST) when env vars
//     UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN are set. Redis is
//     SHARED across every Vercel lambda instance, so every user sees every
//     other user — the cross-instance visibility fix. One hash holds all
//     live probes (HSET per contributor = natural upsert by pseudonym).
//   - Fallback: the original per-instance in-memory store (also the local
//     dev + test path when no env vars are set). If Redis is unreachable
//     or its free-tier quota is exceeded, requests degrade to it for 10 s
//     at a time — the app keeps working; worst case equals the old
//     per-instance behavior.
//
// Privacy architecture (research Ch. 3) — unchanged:
//   - No accounts, no cookies, no identifiers stored.
//   - The client generates a random session token per trip (crypto random,
//     stored only in the page). The server NEVER sees the token itself —
//     it hashes it with a salt that ROTATES every 5 minutes. The salt is
//     kept in Redis (shared by all instances) so pseudonyms are consistent
//     across lambdas, which makes Stop Sharing and upserts work reliably
//     cross-instance; the salt still rotates every 5 minutes, so no
//     journey can be reconstructed by anyone, including this server.
//   - Positions are held for 90 seconds (logical expiry, pruned at read
//     time) and never written to persistent disk — Upstash free tier
//     keeps Redis data in memory only, no backups.
//   - Viewers (students checking for a jeep) transmit nothing.
//
// Vercel serverless (Node runtime): export default async (req, res).
// GET responses carry `s-maxage=2` so the Vercel edge caches the feed for
// 2 s — 100 viewers cost the same as one origin hit (free-tier friendly).
'use strict';

var auth = require('./_auth.js');
var utils = require('./_utils.js');
var db = null;
try { db = require('./_db.js'); } catch (e) { db = null; }

var HASH_KEY = 'sakay:probes';
var SALT_KEY = 'sakay:salt';
var MAX_AGE_MS = 90 * 1000;        // a probe is "live" for 90 seconds
var MAX_PROBES = 600;              // hard cap for memory safety (fallback store)
var SALT_TTL_MS = 5 * 60 * 1000;   // rotate every 5 minutes (research Ch. 3)
var SALT_CACHE_MS = 4 * 60 * 1000; // instance cache, comfortably < salt TTL
var DEGRADED_MS = 10 * 1000;       // cool-off before retrying a failing Redis
var FEED_CACHE = 'public, max-age=0, s-maxage=2, must-revalidate';

// ---- validation ----
// Null-prototype map so inherited keys ('constructor', 'toString', …) are
// never mistaken for valid roles.
var ROLES = Object.create(null);
ROLES.driver = 1;
ROLES.passenger = 1;

function validReport(body) {
  if (!body || typeof body !== 'object') return { err: 'body must be an object' };
  var role = body.role;
  if (typeof role !== 'string' || !ROLES[role]) {
    return { err: 'role must be "driver" or "passenger"' };
  }
  // Number(null) and Number('') are 0 — reject missing/blank coordinates
  // instead of silently pinning a probe to (0, 0) in the Gulf of Guinea.
  if (body.lat == null || body.lat === '' || body.lon == null || body.lon === '') {
    return { err: 'lat and lon are required' };
  }
  var lat = Number(body.lat);
  var lon = Number(body.lon);
  if (!isFinite(lat) || lat < -90 || lat > 90) return { err: 'lat out of range' };
  if (!isFinite(lon) || lon < -180 || lon > 180) return { err: 'lon out of range' };
  var speed = body.speedKph == null ? null : Number(body.speedKph);
  if (speed != null && (!isFinite(speed) || speed < 0 || speed > 200)) {
    return { err: 'speedKph out of range (0-200)' };
  }
  var heading = body.heading == null ? null : Number(body.heading);
  if (heading != null && (!isFinite(heading) || heading < 0 || heading >= 360)) {
    return { err: 'heading out of range (0-360)' };
  }
  var token = body.token;
  if (typeof token !== 'string' || token.length < 8 || token.length > 64) {
    return { err: 'token must be a 8-64 char string' };
  }
  // Optional honest labeling: free-text route/vehicle label (max 24 chars,
  // sanitized to safe display chars) and a demo flag for test vehicles.
  var label = '';
  if (body.label != null) {
    label = String(body.label).replace(/[^\w\s\-.()/]/g, '').slice(0, 24);
  }
  var demo = body.demo === true;
  // Optional account link: a short-lived JWT the logged-in client attaches
  // so the server can stamp uid+nick onto THAT account's rows (verified
  // badge + nickname in popups). Absent or invalid = anonymous probe, as
  // before — a bad link never fails the report.
  var link = typeof body.link === 'string' ? body.link.slice(0, 600) : '';
  return {
    ok: 1,
    role: role,
    lat: +lat.toFixed(6),
    lon: +lon.toFixed(6),
    speedKph: speed == null ? null : Math.round(speed),
    heading: heading == null ? null : Math.round(heading),
    token: token,
    label: label,
    demo: demo,
    link: link
  };
}

// Pseudonym hash (SHA-256, truncated to 16 hex chars): deterministic within
// a salt window, same 16-char interface as before. The old FNV "two-pass"
// construction derived the second half from the already-updated first half,
// adding almost no entropy over plain 32-bit FNV — SHA-256 gives the full
// 64 bits the field width promises. Node runtime only (Vercel + tests).
var crypto = require('crypto');
function pseudonymize(token, saltVal) {
  return crypto.createHash('sha256')
    .update(String(token) + '|' + saltVal)
    .digest('hex').slice(0, 16);
}

function randomSalt() {
  try {
    var c = require('crypto');
    return c.randomBytes(16).toString('hex');
  } catch (e) {
    return String(Math.random()) + String(Date.now());
  }
}

/* ================= in-memory store (per instance) =================
 * The original store: exact same semantics as the research build.
 * Used directly when no Upstash env vars are set (local dev, tests)
 * and as the fallback when Redis is unavailable or quota-limited. */

function MemoryStore() {
  this.probes = [];
  this.salt = null;
  this.saltAt = 0;
  this.backend = 'memory';
  this.degraded = false;
}

MemoryStore.prototype.currentSalt = function () {
  var now = Date.now();
  if (!this.salt || now - this.saltAt > SALT_TTL_MS) {
    this.salt = randomSalt();
    this.saltAt = now;
  }
  return this.salt;
};

MemoryStore.prototype.derivePid = function (token) {
  return pseudonymize(token, this.currentSalt());
};

MemoryStore.prototype.report = function (probe) {
  var now = Date.now();
  this.prune(now);
  var idx = this.probes.findIndex(function (p) { return p.pid === probe.pid; });
  if (idx !== -1) this.probes[idx] = probe;
  else this.probes.push(probe);
  return Promise.resolve({ pid: probe.pid, live: this.probes.length });
};

MemoryStore.prototype.stop = function (pid) {
  var before = this.probes.length;
  for (var i = this.probes.length - 1; i >= 0; i--) {
    if (this.probes[i].pid === pid) this.probes.splice(i, 1);
  }
  return Promise.resolve({ removed: before - this.probes.length, live: this.probes.length });
};

MemoryStore.prototype.list = function () {
  this.prune(Date.now());
  return Promise.resolve(this.probes.slice());
};

MemoryStore.prototype.prune = function (now) {
  var cutoff = now - MAX_AGE_MS;
  // Full filter, not front-shift: upserts keep their old slot with a fresh
  // ts, so the array is NOT time-ordered — the old shift loop leaked stale
  // probes forever (they rode past the 90 s expiry and showed as live).
  if (this.probes.length) {
    this.probes = this.probes.filter(function (p) { return p.ts >= cutoff; });
  }
  if (this.probes.length > MAX_PROBES) {
    // Evict true-oldest by timestamp, not by slot.
    this.probes.sort(function (a, b) { return a.ts - b.ts; });
    this.probes.splice(0, this.probes.length - MAX_PROBES);
  }
};

/* ================= Upstash Redis REST client =================
 * Body-style REST API: POST a JSON array of command + args.
 * https://upstash.com/docs/redis/features/restapi */

function UpstashClient(url, token) {
  this.url = String(url).replace(/\/+$/, '');
  this.token = String(token);
}

UpstashClient.prototype._post = function (path, body) {
  var self = this;
  return fetch(self.url + path, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + self.token,
      'Content-Type': 'application/json'
    },
    signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(8000) : undefined,
    body: JSON.stringify(body)
  }).then(function (r) {
    return r.json().catch(function () { return null; }).then(function (j) {
      if (!r.ok || (j && j.error)) {
        throw new Error('upstash: ' + ((j && j.error) || ('HTTP ' + r.status)));
      }
      return (j && typeof j === 'object' && ('result' in j)) ? j.result : j;
    });
  });
};

UpstashClient.prototype.cmd = function (arr) {
  return this._post('', arr);
};

UpstashClient.prototype.pipeline = function (arrs) {
  return this._post('/pipeline', arrs);
};

// Pipeline items arrive either as raw values or as {result}/{error}
// objects depending on endpoint version — normalize both.
function normPipe(arr) {
  if (!Array.isArray(arr)) throw new Error('upstash: bad pipeline response');
  return arr.map(function (item) {
    if (item && typeof item === 'object' && !Array.isArray(item) && ('result' in item || 'error' in item)) {
      if (item.error) throw new Error('upstash: ' + item.error);
      return item.result;
    }
    return item;
  });
}

// HGETALL arrives either as an object {field: value} or a flat
// [field, value, ...] array depending on endpoint version — parse both.
function parseHgetall(raw) {
  var out = [];
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (var i = 0; i + 1 < raw.length; i += 2) out.push([String(raw[i]), String(raw[i + 1])]);
    return out;
  }
  if (typeof raw === 'object') {
    Object.keys(raw).forEach(function (f) { out.push([String(f), String(raw[f])]); });
  }
  return out;
}

/* ================= Redis store (shared across instances) ================= */

function RedisStore(client) {
  this.client = client;
  this.saltVal = null;
  this.saltUntil = 0;
}

// Shared salt: one value in Redis per 5-minute window, so every lambda
// instance derives the SAME pseudonym for the same token (cross-instance
// upsert + stop). Instance-side cache (4 min) keeps salt lookups rare.
RedisStore.prototype._salt = function () {
  var self = this;
  var now = Date.now();
  if (self.saltVal && now < self.saltUntil) return Promise.resolve(self.saltVal);
  return self.client.cmd(['GET', SALT_KEY]).then(function (got) {
    if (got != null) return got;
    var mine = randomSalt();
    // NX: if another instance created it first, theirs wins — then read it.
    return self.client.cmd(['SET', SALT_KEY, mine, 'NX', 'EX', String(Math.round(SALT_TTL_MS / 1000))])
      .then(function () { return self.client.cmd(['GET', SALT_KEY]); })
      .then(function (again) { return again != null ? again : mine; });
  }).then(function (salt) {
    self.saltVal = salt;
    self.saltUntil = Date.now() + SALT_CACHE_MS;
    return salt;
  });
};

RedisStore.prototype.derivePid = function (token) {
  var self = this;
  return self._salt().then(function (s) { return pseudonymize(token, s); });
};

RedisStore.prototype.report = function (probe) {
  // Single command per report (HSET upserts by pid). No HLEN round-trip:
  // halving sharer command cost matters on the 500K/month free tier, and
  // the client never used the live count from POST responses anyway.
  return this.client.cmd(['HSET', HASH_KEY, probe.pid, JSON.stringify(probe)])
    .then(function () { return { live: 0 }; });
};

RedisStore.prototype.stop = function (pid) {
  return this.client.pipeline([
    ['HDEL', HASH_KEY, pid],
    ['HLEN', HASH_KEY]
  ]).then(function (res) {
    var out = normPipe(res);
    return { removed: Number(out[0]) || 0, live: Number(out[1]) || 0 };
  });
};

RedisStore.prototype.list = function () {
  var self = this;
  return self.client.cmd(['HGETALL', HASH_KEY]).then(function (raw) {
    var entries = parseHgetall(raw);
    var cutoff = Date.now() - MAX_AGE_MS;
    var liveRows = [];
    var dead = [];
    for (var i = 0; i < entries.length; i++) {
      var f = entries[i][0];
      var p = null;
      try { p = JSON.parse(entries[i][1]); } catch (e) { p = null; }
      if (!p || typeof p.ts !== 'number' || !p.role) { dead.push(f); continue; }
      if (p.ts < cutoff) { dead.push(f); continue; }
      liveRows.push({
        pid: f,
        role: p.role,
        lat: p.lat,
        lon: p.lon,
        speedKph: p.speedKph,
        heading: p.heading,
        label: p.label || '',
        demo: p.demo === true,
        uid: typeof p.uid === 'string' ? p.uid : '',
        nick: typeof p.nick === 'string' ? p.nick : '',
        v: p.v ? 1 : 0,
        ts: p.ts
      });
    }
    // Read-time pruning: stale and corrupt fields are removed server-side
    // so dead data never lingers past the next read (the feed itself is
    // already filtered by ts regardless).
    if (dead.length) {
      self.client.cmd(['HDEL', HASH_KEY].concat(dead)).catch(function () { /* feed already filtered */ });
    }
    liveRows.sort(function (a, b) { return a.ts - b.ts || (a.pid < b.pid ? -1 : 1); });
    return liveRows;
  });
};

/* ================= resilient wrapper =================
 * Primary = Redis, fallback = memory. A Redis error (network or free-tier
 * quota) degrades this instance to memory for 10 s, then retries Redis.
 * Honest worst case: per-instance visibility until Redis recovers — the
 * same behavior as the original build, never a broken app. */

function ResilientStore(primary, fallback) {
  this.primary = primary;
  this.fallback = fallback;
  this.degradedUntil = 0;
  this.backend = (primary && primary.backend) || 'redis';
  this.degraded = false;
}

ResilientStore.prototype._op = function (name, arg) {
  var self = this;
  if (Date.now() < self.degradedUntil) return self.fallback[name](arg);
  return self.primary[name](arg).then(function (out) {
    // A success DURING the cool-off proves Redis is back: clear the window
    // immediately, else ops keep routing to memory (and GET rows come from
    // memory) while degraded reads false — a transparency lie.
    self.degradedUntil = 0;
    self.degraded = false;
    return out;
  }).catch(function (err) {
    self.degradedUntil = Date.now() + DEGRADED_MS;
    self.degraded = true;
    // Visible in Vercel function logs; single line, no token material ever logged.
    console.error('sakay: redis degraded -> memory fallback (' + name + '):', err && err.message ? err.message : err);
    return self.fallback[name](arg);
  });
};

ResilientStore.prototype.derivePid = function (t) { return this._op('derivePid', t); };
ResilientStore.prototype.report = function (p) { return this._op('report', p); };
ResilientStore.prototype.stop = function (p) { return this._op('stop', p); };
ResilientStore.prototype.list = function () { return this._op('list'); };

/* ================= wiring ================= */

function makeDefaultStore() {
  var url = process.env.UPSTASH_REDIS_REST_URL;
  var token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    return new ResilientStore(new RedisStore(new UpstashClient(url, token)), new MemoryStore());
  }
  return new MemoryStore();
}

// JSON helpers
function send(res, status, obj, cache) {
  return utils.sendJson(res, status, obj, cache || 'no-store');
}

// Per-instance, per-IP report bucket: the 4 s client cadence is advisory,
// and without it anyone with curl can burn the Upstash free-tier quota.
// Real clients POST at most ~1 per 2.5 s (24/min); 60/min leaves headroom
// for two tabs on one IP while stopping hammer loops. (Per-instance on
// serverless, so it is a speed bump, not a wall — the quota survives.)
var rateLimited = utils.makeRateLimiter(60, 'share');

function createHandler(store) {
  var h = async function (req, res) {
    // CORS-free same-origin design; still pin basic headers for safety.
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (req.method === 'POST') {
      if (await rateLimited(req)) return send(res, 429, { error: 'too many reports; slow down' });
      // Parse JSON body (Vercel gives req.body parsed; local server gives raw)
      var body = req.body;
      // sendBeacon posts text/plain: Vercel leaves it a STRING — parse it
      // or exit-time stops would be silently ignored (ghost probes).
      if (typeof body === 'string') {
        try { body = JSON.parse(body); }
        catch (e) { return send(res, 400, { error: 'invalid JSON body' }); }
      }
      if (body == null && req.stream) {
        try {
          body = await req.stream();
        } catch (e) {
          return send(res, 400, { error: 'invalid JSON body' });
        }
      }

      // Explicit stop action: "Stop Sharing" must remove the contributor's
      // probe immediately instead of letting it linger for the full 90 s
      // decay window. The client sends the same session token it used to
      // report; we re-derive the pseudonym and drop that row. With the
      // shared Redis salt this works across instances; if the salt rotated
      // since the last report (sharer idle 5+ min), the derived pid differs
      // and the probe simply decays within 90 s — no worse than not sending.
      if (body && typeof body === 'object' && body.action === 'stop') {
        var tok = body.token;
        if (typeof tok !== 'string' || tok.length < 8 || tok.length > 64) {
          return send(res, 400, { error: 'token must be a 8-64 char string' });
        }
        var stopPid = await store.derivePid(tok);
        var st = await store.stop(stopPid);
        return send(res, 200, {
          ok: true, stopped: true, removed: st.removed, live: st.live
        });
      }

      var v = validReport(body);
      if (v.err) return send(res, 400, { error: v.err });

      // Resolve the account link (anonymous fallback on any failure).
      var linkUid = '';
      var lp = null;
      if (v.link) {
        lp = auth.jwtVerify(v.link);
        if (lp && lp.link === 1 && typeof lp.uid === 'string') linkUid = lp.uid.slice(0, 40);
      }
      // Stamp nickname + verified badge AT WRITE TIME from the account's
      // display row (one HGET, only for linked posts — anonymous posts cost
      // nothing extra). Rows then carry their own identity: the feed needs
      // no join, no cross-instance cache, and approval shows on the very
      // next post (≤4 s moving, ≤30 s stationary) instead of whenever a
      // shared cache expires. A failed read posts anonymous-looking and
      // self-heals on the next report; deleted accounts fade with the 90 s
      // TTL like every other stopped probe.
      var linkNick = '';
      var linkV = 0;
      if (linkUid && db) {
        try {
          // Revoked link tokens (logout/password change/delete bumps the
          // account's tokenVersion) fall back to anonymous.
          var lu = await db.users().getUser(linkUid);
          if (!lu || !auth.tokenMatches(lp, lu)) {
            linkUid = '';
          } else {
            var dd = await db.users().getDisplay(linkUid);
            if (dd) { linkNick = String(dd.nick || ''); linkV = dd.v ? 1 : 0; }
          }
        } catch (e) { /* anonymous-looking until the next post */ }
      }
      var probe = {
        pid: await store.derivePid(v.token),
        role: v.role,
        lat: v.lat,
        lon: v.lon,
        speedKph: v.speedKph,
        heading: v.heading,
        label: v.label,
        demo: v.demo,
        uid: linkUid,
        nick: linkNick,
        v: linkV,
        ts: Date.now()
      };
      var rp = await store.report(probe);
      return send(res, 200, { ok: true, pid: probe.pid, live: rp.live, ttlMs: MAX_AGE_MS });
    }

    if (req.method === 'GET') {
      var probes = await store.list();
      // Identity rides on the rows themselves (stamped at POST time), so
      // the feed is a straight map with no join and no shared cache.
      var rows = probes.map(function (p) {
        return [p.pid, p.role, p.lat, p.lon, p.speedKph, p.heading, p.ts, p.label || '', p.demo === true,
          p.uid || '', p.nick || '', p.v ? 1 : 0];
      });
      return send(res, 200, {
        schema: ['pid', 'role', 'lat', 'lon', 'speedKph', 'heading', 'ts', 'label', 'demo', 'uid', 'nick', 'v'],
        probes: rows,
        count: rows.length,
        drivers: probes.filter(function (p) { return p.role === 'driver' && !p.demo; }).length,
        passengers: probes.filter(function (p) { return p.role === 'passenger' && !p.demo; }).length,
        demo: probes.filter(function (p) { return p.demo === true; }).length,
        // Sync transparency: which store answered, and whether it is the
        // degraded memory fallback (per-instance view) rather than shared
        // Redis. Lets anyone curl-diagnose a cross-device visibility report.
        backend: store.backend || 'memory',
        degraded: !!store.degraded,
        serverTime: Date.now()
      }, FEED_CACHE); // edge-cacheable 2 s: N viewers = 1 origin hit
    }

    return send(res, 405, { error: 'method not allowed' });
  };
  h.store = store;
  var wrapped = utils.withErrorHandling(h);
  wrapped.store = store;
  return wrapped;
}

var defaultStore = makeDefaultStore();
var handler = createHandler(defaultStore);

module.exports = handler;
module.exports.handler = handler;
module.exports.createHandler = createHandler;
module.exports.MemoryStore = MemoryStore;
module.exports.RedisStore = RedisStore;
module.exports.ResilientStore = ResilientStore;
module.exports.UpstashClient = UpstashClient;
module.exports.validReport = validReport;
module.exports.pseudonymize = pseudonymize;
// Memory-path helpers kept for tools/test.js (operate on the default store;
// meaningful when no Upstash env vars are set — tests enforce that).
module.exports.prune = function (now) { defaultStore.prune(now); };
module.exports.reset = function () { defaultStore.probes = []; };
module.exports.currentSalt = function () { return defaultStore.currentSalt(); };
module.exports._probes = function () { return defaultStore.probes; };
