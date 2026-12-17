// api/_utils.js — shared API security & validation helpers
// Vercel treats _-prefixed files in api/ as internal modules (matching _auth.js, _db.js pattern).
// Written as CommonJS (your package.json does not set "type": "module").

const crypto = require('crypto');

/**
 * Constant-time string comparison (hashes both values to prevent length leaks).
 * Use for comparing tokens, passwords, or any secret values.
 */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Standard JSON response that never gets cached by browsers or CDNs.
 */
function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(JSON.stringify(payload));
}

/**
 * Strict CORS handler — avoids wildcard '*' when cookies/auth headers are used.
 * allowedOrigins should be an array of exact origin strings (e.g., ['https://sakay.vercel.app']).
 * If the request origin matches, CORS headers are set and OPTIONS preflight is handled.
 * Returns true if the request was an OPTIONS preflight (and was responded to), false otherwise.
 */
function applyCors(req, res, allowedOrigins = []) {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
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
    sendJson(res, 405, { error: 'Method not allowed' });
    return false;
  }
  return true;
}

/**
 * Safely parses JSON body with a hard size limit (default 64 KB).
 * Works with Vercel's req.body (already parsed) or streams the raw body.
 * Throws 'PAYLOAD_TOO_LARGE' if limit exceeded, SyntaxError for invalid JSON.
 */
async function readJsonBody(req, maxBytes = 64 * 1024) {
  // Vercel populates req.body for JSON content-type
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body) > maxBytes) throw new Error('PAYLOAD_TOO_LARGE');
    return JSON.parse(req.body);
  }
  // Fallback: stream the raw body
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

/**
 * Wraps route handlers to prevent unhandled rejections and stack-trace leaks.
 * Catches errors and returns appropriate JSON responses.
 * Usage: module.exports = withErrorHandling(async (req, res) => { ... });
 */
function withErrorHandling(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      if (err?.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, { error: 'Request payload too large' });
      }
      if (err instanceof SyntaxError) {
        return sendJson(res, 400, { error: 'Invalid JSON payload' });
      }
      console.error(`[API ERROR] ${req.method} ${req.url}:`, err);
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
  withErrorHandling,
};