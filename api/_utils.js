// api/_utils.js — shared API security & validation helpers
// Vercel treats _-prefixed files in api/ as internal modules (matching _auth.js, _db.js pattern).
// CommonJS (package.json sets "type": "commonjs").
'use strict';

const crypto = require('crypto');

/**
 * Constant-time string comparison (hashes both values so length is not leaked).
 * Use for comparing tokens, passwords, PINs, or any secret values.
 */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Standard JSON response that never gets cached by browsers or CDNs
 * unless an explicit cacheControl is passed (e.g. share GET feed cache).
 * Works with Vercel's res.status().json() and plain Node res.
 */
function sendJson(res, status, payload, cacheControl) {
  if (res.headersSent) return;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl || 'no-store, max-age=0');
  if (typeof res.status === 'function') {
    return res.status(status).json(payload);
  }
  res.statusCode = status;
  res.end(JSON.stringify(payload));
}

function endNoContent(res, status) {
  if (typeof res.status === 'function') {
    const s = res.status(status);
    if (s && typeof s.end === 'function') { s.end(); return; }
    if (typeof res.end === 'function') { res.end(); return; }
    return;
  }
  res.statusCode = status;
  if (typeof res.end === 'function') res.end();
}

/**
 * Strict CORS handler — avoids wildcard '*' when cookies/auth headers are used.
 * allowedOrigins should be an array of exact origin strings (e.g., ['https://sakay.vercel.app']).
 * If the request origin matches, CORS headers are set and OPTIONS preflight is handled.
 * Returns true if the request was an OPTIONS preflight (and was responded to), false otherwise.
 */
function applyCors(req, res, allowedOrigins) {
  const allowed = Array.isArray(allowedOrigins) ? allowedOrigins : [];
  const origin = req.headers && req.headers.origin;
  if (origin && allowed.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  if (req.method === 'OPTIONS') {
    endNoContent(res, 204);
    return true;
  }
  return false;
}

/**
 * Rejects unexpected HTTP methods with a proper Allow header.
 * Returns false if method not allowed (response already sent), true if allowed.
 */
function requireMethod(req, res, allowed) {
  const list = Array.isArray(allowed) ? allowed : [allowed];
  if (!list.includes(req.method)) {
    res.setHeader('Allow', list.join(', '));
    sendJson(res, 405, { error: 'method not allowed' });
    return false;
  }
  return true;
}

/**
 * Safely parses a JSON body with a hard size limit (default 64 KB).
 * Supports Vercel's pre-parsed req.body, a raw string body, req.stream(), or a
 * raw async-iterable request stream. Throws 'PAYLOAD_TOO_LARGE' or SyntaxError.
 */
async function readJsonBody(req, maxBytes = 64 * 1024) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body) > maxBytes) throw new Error('PAYLOAD_TOO_LARGE');
    return JSON.parse(req.body);
  }
  if (typeof req.stream === 'function') {
    const raw = await req.stream();
    if (raw == null) return {};
    if (typeof raw === 'string') {
      if (Buffer.byteLength(raw) > maxBytes) throw new Error('PAYLOAD_TOO_LARGE');
      return JSON.parse(raw);
    }
    return raw;
  }
  if (typeof req[Symbol.asyncIterator] === 'function') {
    let total = 0;
    const chunks = [];
    for await (const chunk of req) {
      total += chunk.length;
      if (total > maxBytes) throw new Error('PAYLOAD_TOO_LARGE');
      chunks.push(chunk);
    }
    if (total === 0) return {};
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  return {};
}

/**
 * Simple per-instance, per-IP rate limiter (fixed 60 s window).
 * Returns a function (req) => true when the caller should be throttled (429).
 * A speed bump on serverless; not a distributed wall.
 */
function makeRateLimiter(maxPerMin) {
  const state = { hits: Object.create(null), last: 0 };
  return function rateLimited(req) {
    const rawIp = ((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
    const ip = rawIp.slice(0, 64) || 'local';
    const now = Date.now();
    if (now - state.last > 60000) { state.hits = Object.create(null); state.last = now; }
    state.hits[ip] = (state.hits[ip] || 0) + 1;
    return state.hits[ip] > maxPerMin;
  };
}

/**
 * Wraps route handlers to prevent unhandled rejections and stack-trace leaks.
 * Catches errors and returns safe JSON responses.
 * Usage: module.exports = withErrorHandling(async (req, res) => { ... });
 */
function withErrorHandling(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      if (err && err.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, { error: 'Request payload too large' });
      }
      if (err instanceof SyntaxError) {
        return sendJson(res, 400, { error: 'Invalid JSON payload' });
      }
      console.error(`[API ERROR] ${req && req.method} ${req && req.url}:`, err && err.message ? err.message : err);
      return sendJson(res, 500, { error: 'Internal server error' });
    }
  };
}

module.exports = {
  safeEqual,
  sendJson,
  applyCors,
  requireMethod,
  readJsonBody,
  makeRateLimiter,
  withErrorHandling,
};
