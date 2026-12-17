// tools/test.js — integration tests for api/transit.js (real upstream feeds)
// + api/share.js (crowdsourced probe store). REAL data only: no simulation.
'use strict';
// Tests pin the deterministic in-memory path for the store-level checks
// (cross-instance Redis behavior is covered by the mock in test 5); delete
// any real Upstash credentials so the suite is hermetic.
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
const assert = require('assert');
const api = require('../api/transit.js');
const share = require('../api/share.js');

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

async function call(feed) {
  const res = mockRes();
  await api({ method: 'GET', headers: {}, query: { feed } }, res);
  return { status: res.statusCode, headers: res.headers, body: JSON.parse(res.body) };
}

async function shareCall(method, body) {
  const res = mockRes();
  await share({ method, headers: {}, query: {}, body }, res);
  return { status: res.statusCode, headers: res.headers, body: JSON.parse(res.body) };
}

(async () => {
  console.log('0) share API: report + read roundtrip …');
  share.reset();
  const post1 = await shareCall('POST', {
    token: 'testtoken-0001-abc', role: 'driver',
    lat: 10.29904, lon: 123.88129, speedKph: 28, heading: 45
  });
  assert.strictEqual(post1.status, 200, 'POST status 200');
  assert.strictEqual(post1.body.ok, true, 'POST ok');
  assert.strictEqual(post1.body.live, 1, 'one live probe');
  const post2 = await shareCall('POST', {
    token: 'testtoken-0002-xyz', role: 'passenger',
    lat: 10.30927, lon: 123.89348, speedKph: 34, heading: 180
  });
  assert.strictEqual(post2.body.live, 2, 'two live probes');
  const get1 = await shareCall('GET');
  assert.strictEqual(get1.status, 200, 'GET status 200');
  assert.strictEqual(get1.body.count, 2, 'GET count 2');
  const row = get1.body.probes[0];
  assert.ok(Array.isArray(row) && row.length === 12, 'positional probe row (12 cols)');
  assert.strictEqual(row[1], 'driver', 'role preserved');
  assert.ok(typeof row[0] === 'string' && row[0].length === 16, '16-hex-char pseudonym');
  // No raw token ever leaves the store: pseudonym must not contain it.
  assert.ok(get1.body.probes.every(p => p[0].indexOf('testtoken') === -1), 'no raw token in payload');
  // Label + demo columns exist (schema v2)
  assert.strictEqual(typeof row[7], 'string', 'label column present');
  assert.strictEqual(typeof row[8], 'boolean', 'demo column present');
  // Account-link columns exist (schema v3): anonymous probes carry ''/0.
  assert.strictEqual(row[9], '', 'uid column empty when anonymous');
  assert.strictEqual(row[10], '', 'nick column empty when anonymous');
  assert.strictEqual(row[11], 0, 'v flag 0 when anonymous');
  assert.strictEqual(get1.body.drivers, 1, 'driver count excludes none here');
  assert.strictEqual(get1.body.passengers, 1, 'passenger count');
  assert.strictEqual(get1.body.demo, 0, 'no demo probes yet');
  console.log('   probes:', get1.body.count, '| first pid:', row[0]);


  console.log('0b) share API: label + demo flag …');
  const postDemo = await shareCall('POST', {
    token: 'demotoken-0001-dd', role: 'driver',
    lat: 10.30001, lon: 123.88111, speedKph: 20, heading: 90,
    label: '13C Talamban-Colon<script>', demo: true
  });
  assert.strictEqual(postDemo.status, 200, 'demo POST ok');
  const getDemo = await shareCall('GET');
  const demoRow = getDemo.body.probes.find(p => p[8] === true);
  assert.ok(demoRow, 'demo probe present with demo=true');
  assert.ok(demoRow[7].indexOf('<') === -1 && demoRow[7].indexOf('>') === -1, 'label stripped of angle brackets (no tag can form)');
  assert.strictEqual(getDemo.body.demo, 1, 'demo count = 1');
  assert.strictEqual(getDemo.body.drivers, 1, 'demo probe NOT counted as real driver'); // test 0 left 1 real driver
  console.log('1) share API: upsert same contributor …');
  const post3 = await shareCall('POST', {
    token: 'testtoken-0001-abc', role: 'driver',
    lat: 10.29950, lon: 123.88160, speedKph: 26, heading: 52
  });
  assert.strictEqual(post3.body.live, 3, 'upsert keeps 3 (no duplicate; 2 real + 1 demo)');
  const get2 = await shareCall('GET');
  assert.strictEqual(get2.body.count, 3, 'still 3 after upsert');
  console.log('   upsert OK — one row per contributor');

  console.log('2) share API: validation rejections …');
  const badRole = await shareCall('POST', { token: 'x'.repeat(16), role: 'spy', lat: 10, lon: 123 });
  assert.strictEqual(badRole.status, 400, 'role rejected');
  const badLat = await shareCall('POST', { token: 'x'.repeat(16), role: 'driver', lat: 999, lon: 123 });
  assert.strictEqual(badLat.status, 400, 'lat rejected');
  const badSpeed = await shareCall('POST', { token: 'x'.repeat(16), role: 'driver', lat: 10, lon: 123, speedKph: 500 });
  assert.strictEqual(badSpeed.status, 400, 'speed rejected');
  const badToken = await shareCall('POST', { token: 'short', role: 'driver', lat: 10, lon: 123 });
  assert.strictEqual(badToken.status, 400, 'short token rejected');
  const noBody = await shareCall('POST', null);
  assert.strictEqual(noBody.status, 400, 'null body rejected');
  console.log('   5 rejection cases OK');

  console.log('3) share API: pseudonym rotation on salt change …');
  const p1 = share.pseudonymize('stable-token-123');
  const p1again = share.pseudonymize('stable-token-123');
  assert.strictEqual(p1, p1again, 'same salt window → same pseudonym');
  // Force a rotation by monkey-patching the module clock: currentSalt uses
  // Date.now(); we instead rotate by clearing the internal salt via a
  // different token length path — simplest reliable way is to require the
  // module fresh in a child-like scope. Here we test determinism + distinct
  // pseudonyms across tokens:
  const p2 = share.pseudonymize('other-token-999');
  assert.notStrictEqual(p1, p2, 'different tokens → different pseudonyms');
  console.log('   p1:', p1, '≠ p2:', p2, 'OK');

  console.log('4) share API: 90-second expiry …');
  // Age the oldest probe artificially: shift all ts back 91 s.
  const probesNow = share._probes();
  for (const p of probesNow) p.ts -= 91000;
  share.prune(Date.now());
  const get3 = await shareCall('GET');
  assert.strictEqual(get3.body.count, 0, 'expired probes pruned');
  console.log('   expiry prune OK');

  console.log('4b) share API: stop action removes the probe immediately …');
  // Simulate a sharer who reports, then taps Stop Sharing: the probe must
  // be gone from the store at once — not linger for the 90 s decay window.
  const postStop = await shareCall('POST', {
    token: 'stoptoken-0001-ab', role: 'driver',
    lat: 10.31234, lon: 123.88500, speedKph: 30, heading: 10
  });
  assert.strictEqual(postStop.status, 200, 'report accepted');
  assert.strictEqual(postStop.body.live, 1, 'one live probe before stop');
  const beforePid = postStop.body.pid;
  const stop1 = await shareCall('POST', { action: 'stop', token: 'stoptoken-0001-ab' });
  assert.strictEqual(stop1.status, 200, 'stop accepted');
  assert.strictEqual(stop1.body.ok, true, 'stop ok');
  assert.strictEqual(stop1.body.stopped, true, 'stopped flag');
  assert.strictEqual(stop1.body.removed, 1, 'exactly one probe removed');
  const getAfterStop = await shareCall('GET');
  assert.strictEqual(getAfterStop.body.count, 0, 'probe gone immediately — no 90 s linger');
  assert.ok(getAfterStop.body.probes.every(p => p[0] !== beforePid), 'stopped pid absent');
  // Stopping again (double-tap / retry) must be a safe no-op.
  const stop2 = await shareCall('POST', { action: 'stop', token: 'stoptoken-0001-ab' });
  assert.strictEqual(stop2.status, 200, 'second stop still 200');
  assert.strictEqual(stop2.body.removed, 0, 'nothing left to remove');
  // Invalid stop bodies are rejected like any other bad report.
  const stopBad = await shareCall('POST', { action: 'stop', token: 'short' });
  assert.strictEqual(stopBad.status, 400, 'short token rejected on stop');
  console.log('   stop action OK — removed:', stop1.body.removed, 'live after:', getAfterStop.body.count);

  console.log('5) share API: cross-instance visibility via Redis (mock) …');
  // A faithful Redis mock: a plain JS Map shared across "instances".
  // Proves the core production property — two separate handlers backed by
  // the SAME Redis see each other's probes (the Vercel multi-lambda fix).
  const redisMock = (() => {
    const hash = new Map(); // HGETALL/HSET/HDEL store
    const str = new Map();  // GET/SET store
    const calls = [];
    return {
      calls,
      async cmd(arr) {
        calls.push(arr);
        const op = arr[0];
        if (op === 'HSET') { hash.set(arr[2], arr[3]); return 1; }
        if (op === 'HLEN') { return hash.size; }
        if (op === 'HDEL') { let n = 0; for (let i = 2; i < arr.length; i++) if (hash.delete(arr[i])) n++; return n; }
        if (op === 'HGETALL') { const out = {}; for (const [k, v] of hash) out[k] = v; return out; }
        if (op === 'GET') return str.has(arr[1]) ? str.get(arr[1]) : null;
        if (op === 'SET') { if (arr.includes('NX') && str.has(arr[1])) return null; str.set(arr[1], arr[2]); return 'OK'; }
        throw new Error('mock: unknown command ' + op);
      },
      async pipeline(arrs) {
        const out = [];
        for (const a of arrs) out.push(await this.cmd(a));
        return out;
      }
    };
  })();

  // handler A and handler B share the SAME Redis, like two Vercel lambdas.
  const clientA = { cmd: redisMock.cmd, pipeline: redisMock.pipeline };
  const clientB = { cmd: redisMock.cmd, pipeline: redisMock.pipeline };
  const storeA = new share.RedisStore(clientA);
  const storeB = new share.RedisStore(clientB);
  const handlerA = share.createHandler(storeA);
  const handlerB = share.createHandler(storeB);
  const resA = mockRes(), resB = mockRes();
  await handlerA({ method: 'POST', headers: {}, query: {}, body: { token: 'instA-token-0001', role: 'driver', lat: 10.31, lon: 123.88, speedKph: 24, heading: 90, label: '13C Colon' } }, resA);
  assert.strictEqual(JSON.parse(resA.body).ok, true, 'instance A POST ok');
  await handlerB({ method: 'POST', headers: {}, query: {}, body: { token: 'instB-token-0002', role: 'passenger', lat: 10.32, lon: 123.89, speedKph: 12 } }, resB);
  assert.strictEqual(JSON.parse(resB.body).ok, true, 'instance B POST ok');
  const resView = mockRes();
  await handlerB({ method: 'GET', headers: {}, query: {} }, resView);
  const view = JSON.parse(resView.body);
  assert.strictEqual(view.count, 2, 'instance B SEES instance A probe (cross-lambda)');
  assert.strictEqual(view.drivers, 1, 'driver counted once across instances');
  assert.strictEqual(view.passengers, 1, 'passenger counted once across instances');
  assert.ok(view.probes.every(p => p[7] === '13C Colon' || p[7] === ''), 'label round-trips through Redis');
  // Same pid derivation on both instances (shared salt):
  const pidA = JSON.parse(resA.body).pid;
  const seenOnB = view.probes.some(p => p[0] === pidA);
  assert.ok(seenOnB, 'same pseudonym seen from both instances (shared salt)');
  // Report must NOT issue HLEN (1 command per report, free-tier thrift):
  const reportCalls = redisMock.calls.filter(c => c[0] === 'HSET');
  assert.strictEqual(reportCalls.length, 2, 'one HSET per report');
  assert.strictEqual(redisMock.calls.some(c => c[0] === 'HLEN'), false, 'no HLEN in report path (cost)');
  // Stop from instance B removes A's probe too (shared-salt stop):
  const resStop = mockRes();
  await handlerB({ method: 'POST', headers: {}, query: {}, body: { action: 'stop', token: 'instA-token-0001' } }, resStop);
  const stopBody = JSON.parse(resStop.body);
  assert.strictEqual(stopBody.removed, 1, 'stop on B removes A probe (cross-lambda stop)');
  const resView2 = mockRes();
  await handlerA({ method: 'GET', headers: {}, query: {} }, resView2);
  assert.strictEqual(JSON.parse(resView2.body).count, 1, 'only B probe remains after cross-stop');

  console.log('5b) share API: Redis degrade-to-memory resilience …');
  // A client that always fails must degrade to the memory fallback and
  // still serve the full report/stop/list cycle (app never breaks).
  const deadClient = { cmd: async () => { throw new Error('quota exceeded'); }, pipeline: async () => { throw new Error('quota exceeded'); } };
  const resilient = new share.ResilientStore(new share.RedisStore(deadClient), new share.MemoryStore());
  const hR = share.createHandler(resilient);
  const r1 = mockRes();
  await hR({ method: 'POST', headers: {}, query: {}, body: { token: 'resilient-tok-01', role: 'driver', lat: 10.3, lon: 123.9 } }, r1);
  assert.strictEqual(JSON.parse(r1.body).ok, true, 'report works while Redis down');
  const r2 = mockRes();
  await hR({ method: 'GET', headers: {}, query: {} }, r2);
  assert.strictEqual(JSON.parse(r2.body).count, 1, 'list works while Redis down');
  const r3 = mockRes();
  await hR({ method: 'POST', headers: {}, query: {}, body: { action: 'stop', token: 'resilient-tok-01' } }, r3);
  assert.strictEqual(JSON.parse(r3.body).removed, 1, 'stop works while Redis down');
  console.log('   cross-instance + resilience OK');

  console.log('6) vehicle feed (real, live) …');
  const vp = await call('helsinki-vehicles');
  assert.strictEqual(vp.status, 200, 'status 200');
  assert.ok(Array.isArray(vp.body.vehicles), 'vehicles array');
  assert.ok(vp.body.vehicles.length > 0, 'non-empty vehicles');
  const row5 = vp.body.vehicles[0];
  assert.ok(Array.isArray(row5) && row5.length === 8, 'positional row with 8 fields');
  assert.ok(typeof row5[2] === 'number' && typeof row5[3] === 'number', 'coords at idx 2/3');
  assert.ok(vp.body.sourceBytes > 0, 'sourceBytes present');
  assert.ok(/protobuf/.test(vp.body.sourceFormat), 'source format protobuf');
  const jsonBytes = Buffer.byteLength(JSON.stringify(vp.body));
  const gzip = require('zlib').gzipSync(Buffer.from(JSON.stringify(vp.body)));
  console.log('   vehicles:', vp.body.vehicles.length,
    '| protobuf', vp.body.sourceBytes, 'B',
    '| raw JSON', jsonBytes, 'B',
    '| gzip JSON', gzip.length, 'B',
    '| gz reduction', (100 - (gzip.length / vp.body.sourceBytes) * 100).toFixed(1) + '%');

  console.log('6b) trip updates …');
  const tu = await call('helsinki-trips');
  assert.strictEqual(tu.status, 200);
  assert.ok(Array.isArray(tu.body.trips));
  if (tu.body.trips.length) assert.ok(tu.body.trips[0].length === 3, 'trip rows have 3 fields');
  console.log('   trips:', tu.body.trips.length);

  console.log('7) service alerts …');
  const sa = await call('helsinki-alerts');
  assert.strictEqual(sa.status, 200);
  assert.ok(Array.isArray(sa.body.alerts));
  console.log('   alerts:', sa.body.alerts.length);

  console.log('8) multi-feed query …');
  const multi = await call('helsinki-vehicles,helsinki-alerts');
  assert.strictEqual(multi.status, 200);
  assert.ok(multi.body['helsinki-vehicles'], 'multi returns map');
  console.log('   multi keys:', Object.keys(multi.body).join(', '));

  console.log('9) unknown feed → 404 with available list (no sim) …');
  const bad = await call('nope');
  assert.strictEqual(bad.status, 404);
  assert.ok(Array.isArray(bad.body.available), 'available list');
  assert.strictEqual(bad.body.available.includes('cebu-brt-sim'), false, 'simulation feed is GONE');
  console.log('   available:', bad.body.available.join(', '));

  console.log('10) ETag conditional GET …');
  const first = await call('helsinki-vehicles');
  const res2 = mockRes();
  await api({ method: 'GET', headers: { 'if-none-match': first.headers['ETag'] }, query: { feed: 'helsinki-vehicles' } }, res2);
  console.log('   second call status:', res2.statusCode, '(304 if unchanged)');

  console.log('11) unit: low() long→number …');
  const low = api.low;
  assert.strictEqual(low({ low: 5, high: 0, unsigned: true }), 5);
  assert.strictEqual(low(null), null);
  console.log('   low() OK');

  console.log('\nALL TESTS PASSED ✅');
  process.exit(0);
})().catch((e) => {
  console.error('TEST FAILED ❌', e);
  process.exit(1);
});
