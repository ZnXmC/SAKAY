// api/_db.js — shared data layer for accounts + verification + feed join.
//
// One module, one backend: every API file requires this instead of owning
// its own store, so local-dev memory and Redis stay consistent across
// /api/accounts, /api/verify and /api/share. Method names are identical
// for the memory and Redis variants.
//
// Keys live in api/_auth.js (K.*). User JSON shape:
//   {uid, username, email, passHash, role, nick, pfp, verified, createdAt}
// Verification record shape:
//   {uid, kind, status, form, docKeys, note, history, createdAt, updatedAt}
'use strict';

var auth = require('./_auth.js');

// Process-singleton memory (local dev + tests). Resettable for tests.
var MEM = {
  users: {}, unames: {}, emails: {}, display: {},
  verifs: {}, docs: {}, meta: {}
};
function resetMem() {
  Object.keys(MEM).forEach(function (k) { MEM[k] = {}; });
}

var _rc = null;
function rc() {
  if (!_rc) {
    _rc = auth.makeRedis(process.env.UPSTASH_REDIS_REST_URL, process.env.UPSTASH_REDIS_REST_TOKEN);
  }
  return _rc;
}
function jparse(v) { try { return v == null ? null : JSON.parse(v); } catch (e) { return null; } }
// HGETALL arrives as object or flat array depending on endpoint version.
function hparse(raw) {
  var out = {};
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (var i = 0; i + 1 < raw.length; i += 2) { var d = jparse(raw[i + 1]); if (d !== null && d !== undefined) out[raw[i]] = d; }
  } else if (typeof raw === 'object') {
    Object.keys(raw).forEach(function (k) { var d = jparse(raw[k]); if (d !== null && d !== undefined) out[k] = d; });
  }
  return out;
}

/* ---------------- users ---------------- */

function MemoryUsers() {}
MemoryUsers.prototype.getUser = function (uid) { return Promise.resolve(MEM.users[uid] || null); };
MemoryUsers.prototype.setUser = function (u) { MEM.users[u.uid] = u; return Promise.resolve(); };
MemoryUsers.prototype.uidByName = function (n) { return Promise.resolve(MEM.unames[n] || null); };
MemoryUsers.prototype.uidByEmail = function (e) { return Promise.resolve(MEM.emails[e] || null); };
MemoryUsers.prototype.claimName = function (n, uid) {
  if (MEM.unames[n] && MEM.unames[n] !== uid) return Promise.resolve(false);
  MEM.unames[n] = uid; return Promise.resolve(true);
};
MemoryUsers.prototype.claimEmail = function (e, uid) {
  if (MEM.emails[e] && MEM.emails[e] !== uid) return Promise.resolve(false);
  MEM.emails[e] = uid; return Promise.resolve(true);
};
MemoryUsers.prototype.releaseName = function (n) { delete MEM.unames[n]; return Promise.resolve(); };
MemoryUsers.prototype.releaseEmail = function (e) { delete MEM.emails[e]; return Promise.resolve(); };
MemoryUsers.prototype.setDisplay = function (uid, d) { MEM.display[uid] = d; return Promise.resolve(); };
MemoryUsers.prototype.getDisplayMap = function () { return Promise.resolve(MEM.display); };
MemoryUsers.prototype.getDisplay = function (uid) { return Promise.resolve(MEM.display[uid] || null); };
MemoryUsers.prototype.getAdminTokenVersion = function () { return Promise.resolve(Number(MEM.meta.adminTokenVersion) || 0); };
MemoryUsers.prototype.bumpAdminTokenVersion = function () {
  MEM.meta.adminTokenVersion = (Number(MEM.meta.adminTokenVersion) || 0) + 1;
  return Promise.resolve(MEM.meta.adminTokenVersion);
};

function RedisUsers() {}
RedisUsers.prototype.getUser = function (uid) {
  return rc().cmd(['HGET', auth.K.USERS, uid]).then(jparse);
};
RedisUsers.prototype.setUser = function (u) {
  return rc().cmd(['HSET', auth.K.USERS, u.uid, JSON.stringify(u)]).then(function () {});
};
RedisUsers.prototype.uidByName = function (n) {
  return rc().cmd(['HGET', auth.K.UNAMES, n]);
};
RedisUsers.prototype.uidByEmail = function (e) {
  return rc().cmd(['HGET', auth.K.EMAILS, e]);
};
RedisUsers.prototype.claimName = function (n, uid) {
  return rc().cmd(['HSETNX', auth.K.UNAMES, n, uid]).then(function (took) {
    if (took === 1) return true;
    return rc().cmd(['HGET', auth.K.UNAMES, n]).then(function (owner) { return owner === uid; });
  });
};
RedisUsers.prototype.claimEmail = function (e, uid) {
  return rc().cmd(['HSETNX', auth.K.EMAILS, e, uid]).then(function (took) {
    if (took === 1) return true;
    return rc().cmd(['HGET', auth.K.EMAILS, e]).then(function (owner) { return owner === uid; });
  });
};
RedisUsers.prototype.releaseName = function (n) {
  return rc().cmd(['HDEL', auth.K.UNAMES, n]).then(function () {});
};
RedisUsers.prototype.releaseEmail = function (e) {
  return rc().cmd(['HDEL', auth.K.EMAILS, e]).then(function () {});
};
RedisUsers.prototype.setDisplay = function (uid, d) {
  return rc().cmd(['HSET', auth.K.DISPLAY, uid, JSON.stringify(d)]).then(function () {});
};
RedisUsers.prototype.getDisplayMap = function () {
  return rc().cmd(['HGETALL', auth.K.DISPLAY]).then(hparse);
};
RedisUsers.prototype.getDisplay = function (uid) {
  return rc().cmd(['HGET', auth.K.DISPLAY, uid]).then(jparse);
};
RedisUsers.prototype.getAdminTokenVersion = function () {
  return rc().cmd(['HGET', auth.K.META, 'adminTokenVersion']).then(function (v) { return Number(v) || 0; });
};
RedisUsers.prototype.bumpAdminTokenVersion = function () {
  return rc().cmd(['HINCRBY', auth.K.META, 'adminTokenVersion', 1]).then(function (v) { return Number(v) || 0; });
};

/* ---------------- verifications + docs ---------------- */

function MemoryVerifs() {}
MemoryVerifs.prototype.get = function (uid) { return Promise.resolve(MEM.verifs[uid] || null); };
MemoryVerifs.prototype.set = function (uid, rec) { MEM.verifs[uid] = rec; return Promise.resolve(); };
MemoryVerifs.prototype.all = function () { return Promise.resolve(MEM.verifs); };
MemoryVerifs.prototype.getDoc = function (f) { return Promise.resolve(MEM.docs[f] || null); };
MemoryVerifs.prototype.setDoc = function (f, v) { MEM.docs[f] = v; return Promise.resolve(); };
// Full erasure for account deletion: record + documents.
MemoryVerifs.prototype.forget = function (uid) {
  delete MEM.verifs[uid];
  Object.keys(MEM.docs).forEach(function (k) { if (k === uid || k.indexOf(uid + ':') === 0) delete MEM.docs[k]; });
  return Promise.resolve();
};

function RedisVerifs() {}
RedisVerifs.prototype.get = function (uid) {
  return rc().cmd(['HGET', auth.K.VERIFS, uid]).then(jparse);
};
RedisVerifs.prototype.set = function (uid, rec) {
  return rc().cmd(['HSET', auth.K.VERIFS, uid, JSON.stringify(rec)]).then(function () {});
};
RedisVerifs.prototype.all = function () {
  return rc().cmd(['HGETALL', auth.K.VERIFS]).then(hparse);
};
RedisVerifs.prototype.getDoc = function (f) {
  return rc().cmd(['HGET', auth.K.DOCS, f]);
};
RedisVerifs.prototype.setDoc = function (f, v) {
  return rc().cmd(['HSET', auth.K.DOCS, f, v]).then(function () {});
};
RedisVerifs.prototype.forget = function (uid) {
  // Documents are stored per uid:key field; list keys and delete matches.
  return rc().cmd(['HDEL', auth.K.VERIFS, uid]).then(function () {
    return rc().cmd(['HGETALL', auth.K.DOCS]);
  }).then(function (raw) {
    var fields = [];
    if (Array.isArray(raw)) {
      for (var i = 0; i < raw.length; i += 2) fields.push(String(raw[i]));
    } else if (raw && typeof raw === 'object') {
      fields = Object.keys(raw);
    }
    var mine = fields.filter(function (f) { return f === uid || f.indexOf(uid + ':') === 0; });
    var jobs = [];
    if (mine.length) jobs.push(rc().cmd(['HDEL', auth.K.DOCS].concat(mine)));
    return Promise.all(jobs);
  }).then(function () {});
};

function users() { return auth.hasRedisEnv() ? new RedisUsers() : new MemoryUsers(); }
function verifs() { return auth.hasRedisEnv() ? new RedisVerifs() : new MemoryVerifs(); }

module.exports = {
  users: users,
  verifs: verifs,
  MemoryUsers: MemoryUsers,
  RedisUsers: RedisUsers,
  MemoryVerifs: MemoryVerifs,
  RedisVerifs: RedisVerifs,
  resetMem: resetMem
};
