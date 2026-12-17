// tools/bench.js — performance benchmark: protobuf vs slim-JSON payload,
// latency through the proxy, and the crowdsourced /api/share roundtrip.
// BASE_URL env var overrides the local server (default http://127.0.0.1:30000
// — Windows excluded-port ranges shift per reboot, start the server with the
// free port you probed, e.g. $env:PORT=30000; node tools/serve-local.js).
'use strict';
const api = require('../api/transit.js');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:30000';

function mockRes() {
  const r = {
    headers: {},
    statusCode: 200,
    body: null,
    setHeader(k, v) { r.headers[k] = v; },
    status(code) { r.statusCode = code; return { json(o) { r.body = JSON.stringify(o); }, end(b) { r.body = b || ''; } }; }
  };
  return r;
}

async function time(fn) {
  const t0 = Date.now();
  const out = await fn();
  return { ms: Date.now() - t0, out };
}

(async () => {
  console.log('=== Sakay Cebu — proxy + crowd-share benchmark ===');
  console.log('base:', BASE, '\n');

  // 0) /api/share roundtrip: POST a probe then GET the crowd (memory store)
  const sharePost = await time(async () => {
    const r = await fetch(BASE + '/api/share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'bench-token-0001', role: 'driver', lat: 10.29904, lon: 123.88129, speedKph: 28, heading: 45 })
    });
    return { status: r.status, json: await r.json() };
  });
  console.log('share POST:', sharePost.out.status, 'in', sharePost.ms + 'ms — live:', sharePost.out.json.live);

  const shareGet = await time(async () => {
    const r = await fetch(BASE + '/api/share');
    return { status: r.status, bytes: Buffer.byteLength(await r.text()) };
  });
  console.log('share GET:', shareGet.out.status, shareGet.out.bytes, 'bytes in', shareGet.ms + 'ms (crowd probe payload)');

  // 1) Direct protobuf fetch (what a client would download without the proxy)
  const direct = await time(async () => {
    const r = await fetch('https://realtime.hsl.fi/realtime/vehicle-positions/v2/hsl');
    return { bytes: (await r.arrayBuffer()).byteLength };
  });
  console.log('direct protobuf (Helsinki vehicles):', direct.out.bytes, 'bytes in', direct.ms + 'ms');

  // 2) Through the slim-JSON proxy (first, uncached call)
  const proxied = await time(async () => {
    const res = mockRes();
    await api({ method: 'GET', headers: {}, query: { feed: 'helsinki-vehicles' } }, res);
    return { bytes: Buffer.byteLength(res.body), status: res.statusCode };
  });
  console.log('slim JSON via proxy:', proxied.out.bytes, 'bytes in', proxied.ms + 'ms (status', proxied.out.status + ')');

  // 3) Cached (within 2s window) repeat call
  await new Promise((r) => setTimeout(r, 100));
  const cached = await time(async () => {
    const res = mockRes();
    await api({ method: 'GET', headers: {}, query: { feed: 'helsinki-vehicles' } }, res);
    return { bytes: Buffer.byteLength(res.body) };
  });
  console.log('cached proxy call:', cached.out.bytes, 'bytes in', cached.ms + 'ms');

  // 4) Compute payload reduction (whole-body, as the client would see it)
  const rawBytes = direct.out.bytes;
  const slimBytes = proxied.out.bytes;
  const reduction = (1 - slimBytes / rawBytes) * 100;
  const ratio = rawBytes / slimBytes;
  console.log('\npayload reduction:', reduction.toFixed(1) + '% (' + ratio.toFixed(2) + '× smaller)');

  // 5) Gzipped proxy body (what the client downloads over HTTP)
  const zlib = require('zlib');
  const resGz = mockRes();
  await api({ method: 'GET', headers: {}, query: { feed: 'helsinki-vehicles' } }, resGz);
  const gzBytes = zlib.gzipSync(Buffer.from(resGz.body)).length;
  const gzReduction = (1 - gzBytes / rawBytes) * 100;
  console.log('gzipped proxy body:', gzBytes, 'bytes (' + gzReduction.toFixed(1) + '% reduction vs protobuf)');

  // 6) Latency comparison: direct vs proxied (through the local server)
  const latDirect = [];
  for (let i = 0; i < 5; i++) {
    const d = await time(async () => {
      const r = await fetch('https://realtime.hsl.fi/realtime/vehicle-positions/v2/hsl');
      await r.arrayBuffer();
    });
    latDirect.push(d.ms);
  }
  const latProxy = [];
  for (let i = 0; i < 5; i++) {
    const d = await time(async () => (await fetch(BASE + '/api/transit?feed=helsinki-vehicles')).text());
    latProxy.push(d.ms);
  }
  const avg = (a) => Math.round(a.reduce((x, y) => x + y, 0) / a.length);
  console.log('direct latency avg (5x):', avg(latDirect) + 'ms | proxy latency avg (5x):', avg(latProxy) + 'ms');

  console.log('\n=== bench complete — numbers above are the paper Ch.4 metrics ===');
})().catch((e) => { console.error('BENCH FAILED', e); process.exit(1); });
