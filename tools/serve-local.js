// tools/serve-local.js — dev server: static public/ + /api/transit +
// /api/share mounted from the real Vercel functions (no framework).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const api = require('../api/transit.js');
const share = require('../api/share.js');
const drivers = require('../api/drivers.js');
const accounts = require('../api/accounts.js');
const verify = require('../api/verify.js');

const ROOT = path.join(__dirname, '..', 'public');
const PORT = process.env.PORT || 8787;
const HOST = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function makeRes(res) {
  return {
    setHeader: (k, v) => res.setHeader(k, v),
    status: (code) => {
      res.statusCode = code;
      return {
        json: (obj) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); },
        end: (b) => res.end(b)
      };
    }
  };
}

// Parse a JSON request body (streamed) with a hard size cap.
function readBody(req, capBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > capBytes) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(null);
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/transit') {
    const q = {};
    url.searchParams.forEach((v, k) => { q[k] = v; });
    api({ method: req.method, headers: req.headers, query: q }, makeRes(res));
    return;
  }

  if (url.pathname === '/api/share') {
    try {
      const shaped = { method: req.method, headers: req.headers, query: {} };
      if (req.method === 'POST') {
        shaped.body = await readBody(req, 8 * 1024); // 8 KB cap
      }
      await share(shaped, makeRes(res));
    } catch (e) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
    return;
  }

  if (url.pathname === '/api/drivers') {
    try {
      const shaped = { method: req.method, headers: req.headers, query: {} };
      if (req.method === 'POST') {
        shaped.body = await readBody(req, 8 * 1024); // 8 KB cap
      }
      await drivers(shaped, makeRes(res));
    } catch (e) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
    return;
  }

  // Accounts + verification (profile pictures and ID photos travel as
  // downscaled data URLs, so these mounts allow a larger JSON body).
  async function mountJson(fn, capBytes) {
    try {
      const shaped = { method: req.method, headers: req.headers, query: {} };
      url.searchParams.forEach((v, k) => { shaped.query[k] = v; });
      if (req.method === 'POST') {
        shaped.body = await readBody(req, capBytes);
      }
      await fn(shaped, makeRes(res));
    } catch (e) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
  }

  if (url.pathname === '/api/accounts') {
    await mountJson(accounts, 512 * 1024);
    return;
  }

  if (url.pathname === '/api/verify') {
    await mountJson(verify, 2 * 1024 * 1024);
    return;
  }

  let p = url.pathname === '/' ? '/index.html' : url.pathname;
  p = p.replace(/\\/g, '/');
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT)) { res.statusCode = 403; return res.end('forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.statusCode = 404; return res.end('not found'); }
    res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
    res.end(data);
  });
});

server.listen(PORT, HOST, () => {
  console.log('Sakay Cebu — dev server');
  console.log('  http://' + HOST + ':' + PORT);
  console.log('  API:  http://' + HOST + ':' + PORT + '/api/transit?feed=helsinki-vehicles');
  console.log('  API:  http://' + HOST + ':' + PORT + '/api/share (POST report / GET live probes)');
});
