// api/drivers.js — Sakay Cebu · driver identity management
//
// Stores driver registrations in Upstash Redis (shared across instances).
// Each driver is keyed by license plate number. Manual verification by
// admin via the /admin.html panel against ltotrackeronline.ph.
//
// GET  → list all drivers (admin only, requires x-admin-pin header)
// POST → register / update a driver (public, but status defaults to 'pending')
//
// Privacy: license plates and names are stored server-side only for
// verification. During live sharing, drivers are still pseudonymous —
// the server never reveals driver identity to viewers.
'use strict';

var DRIVERS_KEY = 'sakay:drivers';
var ADMIN_PIN = process.env.SAKAY_ADMIN_PIN || '1234'; // change in prod!

function makeDefaultStore() {
  var url = process.env.UPSTASH_REDIS_REST_URL;
  var token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return new RedisDriverStore(url, token);
  return new MemoryDriverStore();
}

function MemoryDriverStore() {
  this.drivers = {};
}
MemoryDriverStore.prototype.getAll = function () { return Promise.resolve(this.drivers); };
MemoryDriverStore.prototype.get = function (plate) { return Promise.resolve(this.drivers[plate] || null); };
MemoryDriverStore.prototype.set = function (plate, data) { this.drivers[plate] = data; return Promise.resolve(); };
MemoryDriverStore.prototype.remove = function (plate) { delete this.drivers[plate]; return Promise.resolve(); };

function RedisDriverStore(url, token) {
  this.url = String(url).replace(/\/+$/, '');
  this.token = String(token);
}
RedisDriverStore.prototype._cmd = function (arr) {
  return fetch(this.url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(arr),
    signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(8000) : undefined
  }).then(function (r) { return r.json(); }).then(function (j) {
    if (j.error) throw new Error(j.error);
    return j.result;
  });
};
RedisDriverStore.prototype.getAll = function () {
  return this._cmd(['HGETALL', DRIVERS_KEY]).then(function (raw) {
    if (!raw) return {};
    if (Array.isArray(raw)) {
      var out = {};
      for (var i = 0; i + 1 < raw.length; i += 2) {
        try { out[raw[i]] = JSON.parse(raw[i + 1]); } catch (e) { out[raw[i]] = raw[i + 1]; }
      }
      return out;
    }
    var out2 = {};
    Object.keys(raw).forEach(function (k) {
      try { out2[k] = JSON.parse(raw[k]); } catch (e) { out2[k] = raw[k]; }
    });
    return out2;
  });
};
RedisDriverStore.prototype.get = function (plate) {
  var self = this;
  return self._cmd(['HGET', DRIVERS_KEY, plate]).then(function (v) {
    if (!v) return null;
    try { return JSON.parse(v); } catch (e) { return null; }
  });
};
RedisDriverStore.prototype.set = function (plate, data) {
  return this._cmd(['HSET', DRIVERS_KEY, plate, JSON.stringify(data)]);
};
RedisDriverStore.prototype.remove = function (plate) {
  return this._cmd(['HDEL', DRIVERS_KEY, plate]);
};

var crypto = require('crypto');
var auth = null;
try { auth = require('./_auth.js'); } catch (e) { auth = null; }
var utils = require('./_utils.js');
// Public registration is anonymous → throttle per IP so nobody can spam Redis.
var registerLimited = utils.makeRateLimiter(30);
function isAdmin(req) {
  // Admin JWT (hardcoded env login) is accepted alongside the legacy PIN
  // header so the admin panel can use one login for everything.
  if (auth) {
    var p = auth.jwtVerify(auth.bearerToken(req));
    if (p && p.role === 'student_admin') return true;
  }
  var pin = (req.headers || {})['x-admin-pin'];
  if (typeof pin !== 'string' || !pin) return false;
  // Timing-safe compare so PIN guessing gains nothing from response timing.
  return utils.safeEqual(pin, String(ADMIN_PIN));
}

function send(res, status, obj) {
  return utils.sendJson(res, status, obj);
}

var store = makeDefaultStore();

module.exports = utils.withErrorHandling(async function handler(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'GET') {
    if (!isAdmin(req)) return send(res, 401, { error: 'Admin PIN required' });
    var all = await store.getAll();
    var list = [];
    Object.keys(all).forEach(function (plate) {
      var d = all[plate];
      list.push({ plate: plate, name: d.name, phone: d.phone || '', status: d.status || 'pending', registeredAt: d.registeredAt || 0, verifiedAt: d.verifiedAt || 0, notes: d.notes || '' });
    });
    list.sort(function (a, b) { return (b.registeredAt || 0) - (a.registeredAt || 0); });
    return send(res, 200, { drivers: list });
  }

  if (req.method === 'POST') {
    var body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { return send(res, 400, { error: 'invalid JSON' }); } }
    if (!body || typeof body !== 'object') return send(res, 400, { error: 'body required' });

    // Admin actions: approve / reject / delete. An action WITHOUT a valid
    // PIN is rejected outright — it must never fall through into the public
    // registration path (that silently created records from failed admin calls).
    if (body.action) {
      if (!isAdmin(req)) return send(res, 401, { error: 'Admin PIN required' });
      var plate = String(body.plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
      if (!plate) return send(res, 400, { error: 'plate required' });
      if (body.action === 'approve') {
        var d = await store.get(plate);
        if (!d) return send(res, 404, { error: 'driver not found' });
        d.status = 'verified';
        d.verifiedAt = Date.now();
        await store.set(plate, d);
        return send(res, 200, { ok: true, plate: plate, status: 'verified' });
      }
      if (body.action === 'reject') {
        var d2 = await store.get(plate);
        if (!d2) return send(res, 404, { error: 'driver not found' });
        d2.status = 'rejected';
        d2.verifiedAt = Date.now();
        d2.notes = String(body.notes || d2.notes || '').slice(0, 200);
        await store.set(plate, d2);
        return send(res, 200, { ok: true, plate: plate, status: 'rejected' });
      }
      if (body.action === 'delete') {
        await store.remove(plate);
        return send(res, 200, { ok: true, deleted: plate });
      }
      return send(res, 400, { error: 'unknown action' });
    }

    // Public registration (anonymous — rate-limited against spam)
    if (registerLimited(req)) return send(res, 429, { error: 'too many registrations; slow down' });
    var plate = String(body.plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    var name = String(body.name || '').trim().slice(0, 80);
    var phone = String(body.phone || '').replace(/[^0-9+\-\s]/g, '').slice(0, 20);
    if (!plate || plate.length < 4) return send(res, 400, { error: 'Valid license plate required (min 4 chars)' });
    if (!name || name.length < 2) return send(res, 400, { error: 'Driver name required' });

    var existing = await store.get(plate);
    if (existing && existing.status === 'verified') {
      return send(res, 409, { error: 'This plate is already verified', status: 'verified' });
    }

    var driver = {
      name: name,
      phone: phone,
      status: 'pending',
      registeredAt: existing ? existing.registeredAt : Date.now(),
      verifiedAt: 0,
      notes: ''
    };
    await store.set(plate, driver);
    return send(res, 200, { ok: true, plate: plate, status: 'pending', message: 'Registration submitted. Admin will verify against LTO records.' });
  }

  return send(res, 405, { error: 'method not allowed' });
});
