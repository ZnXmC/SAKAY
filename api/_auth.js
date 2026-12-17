// api/_auth.js — shared auth core for accounts + verification + admin.
//
// Zero-dependency by design (Vercel serverless, no build step):
//   - passwords: Node crypto.scrypt (salted, memory-hard; never stored plain)
//   - sessions: hand-rolled HS256 JWT (header.payload.signature, exp claim)
//   - admin: hardcoded username + password from server env vars
//
// Env vars (Vercel → Settings → Environment Variables):
//   SAKAY_ADMIN_USER / SAKAY_ADMIN_PASS  (student admin login; no defaults
//     are usable in prod — local dev falls back to admin/admin123 with a
//     loud console warning)
//   SAKAY_JWT_SECRET (session signing; local dev falls back to a constant)
'use strict';

var crypto = require('crypto');
var utils = require('./_utils.js');

// Fail closed in production: never fall back to built-in credentials or a
// hardcoded JWT secret when VERCEL_ENV/NODE_ENV says production. Local dev
// and the test suite (NODE_ENV unset or 'test') keep the loud dev fallbacks.
var IS_PRODUCTION = process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
var MISSING_SECRETS = [];
if (!process.env.SAKAY_JWT_SECRET) MISSING_SECRETS.push('SAKAY_JWT_SECRET');
if (!process.env.SAKAY_ADMIN_USER) MISSING_SECRETS.push('SAKAY_ADMIN_USER');
if (!process.env.SAKAY_ADMIN_PASS) MISSING_SECRETS.push('SAKAY_ADMIN_PASS');
if (!process.env.SAKAY_ADMIN_PIN) MISSING_SECRETS.push('SAKAY_ADMIN_PIN');
var CONFIG_ERROR = (IS_PRODUCTION && MISSING_SECRETS.length)
  ? ('missing required production env vars: ' + MISSING_SECRETS.join(', '))
  : '';
var JWT_SECRET = process.env.SAKAY_JWT_SECRET || (IS_PRODUCTION ? '' : 'sakay-dev-only-secret');
var ADMIN_USER = process.env.SAKAY_ADMIN_USER || (IS_PRODUCTION ? '' : 'admin');
var ADMIN_PASS = process.env.SAKAY_ADMIN_PASS || (IS_PRODUCTION ? '' : 'admin123');
var ADMIN_PIN = process.env.SAKAY_ADMIN_PIN || (IS_PRODUCTION ? '' : '1234');
var ADMIN_CONFIGURED = !!(process.env.SAKAY_ADMIN_USER && process.env.SAKAY_ADMIN_PASS);
var JWT_READY = !!process.env.SAKAY_JWT_SECRET || !IS_PRODUCTION;
var ADMIN_READY = ADMIN_CONFIGURED || !IS_PRODUCTION;
var PIN_READY = !!process.env.SAKAY_ADMIN_PIN || !IS_PRODUCTION;
var AUTH_READY = JWT_READY && ADMIN_READY && PIN_READY && !CONFIG_ERROR;
if (CONFIG_ERROR) {
  console.error('sakay-auth: FATAL production configuration error — ' + CONFIG_ERROR + '. Refusing dev fallback credentials/secrets/PIN.');
} else if (!process.env.SAKAY_JWT_SECRET || !ADMIN_CONFIGURED || !process.env.SAKAY_ADMIN_PIN) {
  console.warn('sakay-auth: using dev fallback credentials/secrets/PIN — set SAKAY_ADMIN_USER, SAKAY_ADMIN_PASS, SAKAY_ADMIN_PIN, SAKAY_JWT_SECRET in prod');
}

// Redis key namespaces (shared by accounts.js / verify.js / share.js).
var K = {
  USERS: 'sakay:users',       // hash uid -> user JSON
  UNAMES: 'sakay:usernames',  // hash lower(username) -> uid
  EMAILS: 'sakay:emails',     // hash lower(email) -> uid
  DISPLAY: 'sakay:display',   // hash uid -> {nick,v} (joined into the live feed)
  VERIFS: 'sakay:verifs',   // hash uid -> verification record JSON
  DOCS: 'sakay:docs',        // hash uid:key -> image data URL (fetched one at a time)
  META: 'sakay:meta'          // hash meta field -> scalar (admin token version)
};

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s) {
  s = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64');
}

function jwtSign(payload, expSec) {
  if (!JWT_SECRET) throw new Error('AUTH_NOT_CONFIGURED');
  var header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  var body = b64url(JSON.stringify(Object.assign({}, payload, { exp: Math.floor(Date.now() / 1000) + expSec })));
  var sig = b64url(crypto.createHmac('sha256', JWT_SECRET).update(header + '.' + body).digest());
  return header + '.' + body + '.' + sig;
}
function jwtVerify(token) {
  try {
    if (!JWT_SECRET) return null;
    if (typeof token !== 'string') return null;
    var parts = token.split('.');
    if (parts.length !== 3) return null;
    var expect = b64url(crypto.createHmac('sha256', JWT_SECRET).update(parts[0] + '.' + parts[1]).digest());
    var a = Buffer.from(expect), b = Buffer.from(parts[2]);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    var payload = JSON.parse(unb64url(parts[1]).toString('utf8'));
    if (!payload || typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch (e) { return null; }
}

// Revocation: every user record carries tokenVersion (default 0) and every
// admin token carries tv = the shared admin token version. A mismatch means
// the token was revoked (password change / logout / delete / admin logout).
function tokenMatches(payload, rec) {
  if (!payload || !rec || rec.deleted) return false;
  return (Number(payload.tv) || 0) === (Number(rec.tokenVersion) || 0);
}

// Async admin check: signature + exp + current shared admin token version.
// Optional usersStore lets callers/tests pass their handler's store.
async function adminTokenFromReq(req, usersStore) {
  var p = jwtVerify(bearerToken(req));
  if (!p || p.role !== 'student_admin') return null;
  try {
    var dbm = require('./_db.js');
    var tv = await (usersStore || dbm.users()).getAdminTokenVersion();
    if ((Number(p.tv) || 0) !== (Number(tv) || 0)) return null;
    return p;
  } catch (e) { return null; }
}

function bearerToken(req) {
  var h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  var m = /^Bearer\s+(.+)$/.exec(String(h).trim());
  return m ? m[1] : null;
}
function userFromReq(req) {
  var p = jwtVerify(bearerToken(req));
  if (!p || !p.uid || (p.role !== 'driver' && p.role !== 'passenger')) return null;
  return p;
}
// Backwards-compatible alias: always performs the revocation-aware check.
async function adminFromReq(req, usersStore) {
  return adminTokenFromReq(req, usersStore);
}
function isAdminLogin(user, pass) {
  if (!AUTH_READY || !ADMIN_READY || !ADMIN_USER || !ADMIN_PASS) return false;
  // Hash-then-timingSafeEqual: constant time, length never leaks (was
  // short-circuiting on mismatched lengths before comparing).
  var userOk = utils.safeEqual(String(user || ''), String(ADMIN_USER));
  var passOk = utils.safeEqual(String(pass || ''), String(ADMIN_PASS));
  return userOk && passOk;
}

// Fail closed with a generic JSON response when production secrets are
// missing. Other endpoints call this before doing any auth work.
function requireConfigured(res) {
  if (AUTH_READY) return true;
  utils.sendJson(res, 503, { error: 'service unavailable' });
  return false;
}

// scrypt password hashing. Stored format:
//   scrypt$N$r$p$salthex$keyhex   (N=16384, r=8, p=1)
function hashPassword(pw) {
  var salt = crypto.randomBytes(16);
  var key = crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1 });
  return 'scrypt$16384$8$1$' + salt.toString('hex') + '$' + key.toString('hex');
}
function verifyPassword(pw, stored) {
  try {
    var parts = String(stored).split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    var N = parseInt(parts[1], 10), r = parseInt(parts[2], 10), p = parseInt(parts[3], 10);
    if (!(N > 0 && r > 0 && p > 0)) return false;
    var key = crypto.scryptSync(String(pw), Buffer.from(parts[4], 'hex'), 64, { N: N, r: r, p: p });
    var expect = Buffer.from(parts[5], 'hex');
    return key.length === expect.length && crypto.timingSafeEqual(key, expect);
  } catch (e) { return false; }
}

// Minimal Upstash REST client (same body-style API as api/share.js).
function makeRedis(url, token) {
  url = String(url).replace(/\/+$/, '');
  return {
    cmd: function (arr) {
      return fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(arr),
        signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(8000) : undefined
      }).then(function (r) { return r.json(); }).then(function (j) {
        if (j && j.error) throw new Error(j.error);
        return j ? j.result : null;
      });
    }
  };
}
function hasRedisEnv() {
  return !!(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

// Field validation shared by signup/update.
function cleanUsername(u) { return String(u == null ? '' : u).trim(); }
function validUsername(u) { return /^[A-Za-z0-9_]{3,20}$/.test(cleanUsername(u)); }
function validEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e == null ? '' : e).trim()); }
function validNick(n) {
  var s = String(n == null ? '' : n).trim();
  return s.length >= 2 && s.length <= 24;
}
function cleanNick(n) {
  return String(n == null ? '' : n).trim().replace(/[<>&"']/g, '').slice(0, 24);
}
// Image data URLs only (client downscales before upload). Caps keep the
// Redis hash fields small: PFP ~128px JPEG, documents ~1024px JPEG.
function validImageURL(s, maxBytes) {
  if (typeof s !== 'string') return false;
  if (s.length > maxBytes) return false;
  return /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s);
}

module.exports = {
  K: K,
  JWT_SECRET: JWT_SECRET,
  IS_PRODUCTION: IS_PRODUCTION,
  CONFIG_ERROR: CONFIG_ERROR,
  AUTH_READY: AUTH_READY,
  ADMIN_CONFIGURED: ADMIN_CONFIGURED,
  ADMIN_PIN: ADMIN_PIN,
  jwtSign: jwtSign,
  jwtVerify: jwtVerify,
  bearerToken: bearerToken,
  userFromReq: userFromReq,
  adminFromReq: adminFromReq,
  adminTokenFromReq: adminTokenFromReq,
  tokenMatches: tokenMatches,
  isAdminLogin: isAdminLogin,
  requireConfigured: requireConfigured,
  hashPassword: hashPassword,
  verifyPassword: verifyPassword,
  makeRedis: makeRedis,
  hasRedisEnv: hasRedisEnv,
  cleanUsername: cleanUsername,
  validUsername: validUsername,
  validEmail: validEmail,
  validNick: validNick,
  cleanNick: cleanNick,
  validImageURL: validImageURL
};
