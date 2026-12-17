// tools/sim-share.js — two-device share simulation (antipode proof).
//
// Spawns a local dev server, then plays TWO simulated sharers end to end:
//   A: mobile driver MOVING in Cebu (GPS speed, 3 s cadence)
//   B: desktop passenger STILL at the exact antipode (speed null, WiFi fix)
// and asserts, from a viewer polling like the app does every 2 s, that each
// device sees the other across role flips, stop/start storms and a 90 s+
// stationary stretch. Localhost ONLY: simulated probes must never touch the
// production feed (every sim probe is demo-flagged regardless).
//
// Usage: node tools/sim-share.js [--fast] [--port=8877]
//   --fast  skips the ~100 s stationary-longevity leg (CI-friendly).
// Exit code 0 = all phases pass, 1 = any failure. Always stops both sim
// sharers and kills the child server, even on failure.
'use strict';
const { spawn } = require('child_process');
const path = require('path');

const ARGV = process.argv.slice(2);
const FAST = ARGV.indexOf('--fast') !== -1;
let PORT = 8787 + 7;
ARGV.forEach(function (a) {
  const m = /^--port=(\d+)$/.exec(a);
  if (m) PORT = parseInt(m[1], 10);
});
const BASE = 'http://127.0.0.1:' + PORT;

// SM City Cebu + its exact antipode (lat negated, lon shifted 180).
const CEBU = { lat: 10.3157, lon: 123.87725 };
const ANTIPODE = { lat: -10.3157, lon: -56.12275 };

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function getFeed() {
  const r = await fetch(BASE + '/api/share', { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error('GET /api/share -> HTTP ' + r.status);
  return r.json();
}

async function postReport(token, role, lat, lon, speed) {
  const r = await fetch(BASE + '/api/share', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, role, lat, lon, speedKph: speed, heading: null, label: 'SIM', demo: true })
  });
  if (!r.ok) throw new Error('POST /api/share -> HTTP ' + r.status);
  return r.json();
}

async function stopTrip(token) {
  const r = await fetch(BASE + '/api/share', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'stop', token })
  });
  if (!r.ok) throw new Error('POST stop -> HTTP ' + r.status);
  return r.json();
}

function byPid(feed) {
  const m = {};
  (feed.probes || []).forEach(function (row) { m[row[0]] = row; });
  return m;
}

// Poll GET until cond(feed) is true or deadline passes.
async function pollUntil(label, cond, timeoutMs) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await getFeed();
    if (cond(last)) return last;
    await sleep(1000);
  }
  throw new Error('timeout waiting: ' + label);
}

const results = [];
function pass(label) { results.push(['PASS', label]); console.log('  PASS ' + label); }
function fail(label, detail) {
  results.push(['FAIL', label + (detail ? ' -- ' + detail : '')]);
  console.log('  FAIL ' + label + (detail ? ' -- ' + detail : ''));
}

// Haversine with the same antipode clamp as public/app.js distKm.
function distKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const s1 = Math.sin(dLat / 2) * Math.sin(dLat / 2);
  const s2 = Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(s1 + s2)));
}

function near(a, b) { return Math.abs(a - b) < 2e-6; }

async function main() {
  console.log('sim-share: antipode two-device simulation (local only, ' + BASE + ')');
  const d = distKm(CEBU, ANTIPODE);
  console.log('  antipode separation: ' + d.toFixed(1) + ' km');
  if (d > 19900 && d < 20100) pass('devices on opposite sides of the world (~20000 km)');
  else fail('antipode separation sane', d.toFixed(1) + ' km');

  // Phase 0: clean feed.
  let feed = await pollUntil('clean feed', (f) => f.count === 0, 8000).catch(() => null);
  feed = await getFeed();
  if (feed.count === 0) pass('feed starts empty');
  else fail('feed starts empty', 'count=' + feed.count);
  if (feed.backend === 'memory' && feed.degraded === false) pass('transparency fields (memory, not degraded)');
  else fail('transparency fields', JSON.stringify({ backend: feed.backend, degraded: feed.degraded }));

  const stamp = Date.now().toString(36);
  const tokA = 'simA-' + stamp + 'x1';
  const tokB = 'simB-' + stamp + 'x2';

  // Phase 1: both start (mobile driver moving in Cebu, desktop passenger still at antipode).
  let latA = CEBU.lat, lonA = CEBU.lon;
  const rA = await postReport(tokA, 'driver', latA, lonA, 22);
  const rB = await postReport(tokB, 'passenger', ANTIPODE.lat, ANTIPODE.lon, null);
  if (rA.ok && rB.ok && rA.pid && rB.pid && rA.pid !== rB.pid) pass('both trips accepted, distinct pids');
  else fail('both trips accepted', JSON.stringify({ rA, rB }));

  feed = await pollUntil('both rows live', (f) => f.count === 2, 10000);
  const rows = byPid(feed);
  const okA = rows[rA.pid] && rows[rA.pid][1] === 'driver' && near(rows[rA.pid][2], latA) && rows[rA.pid][8] === true;
  const okB = rows[rB.pid] && rows[rB.pid][1] === 'passenger' && near(rows[rB.pid][2], ANTIPODE.lat) && rows[rB.pid][8] === true;
  if (okA && okB) pass('rows carry role, coords (6dp) and demo flag');
  else fail('row contents', JSON.stringify(feed.probes));

  // Phase 2: mutual visibility (each device polls like the app: sees BOTH).
  feed = await getFeed();
  const seen = byPid(feed);
  if (seen[rA.pid] && seen[rB.pid]) pass('A sees B and B sees A across antipodes');
  else fail('mutual visibility', 'count=' + feed.count);

  // Keep A moving like a phone (drift + repost every 3 s during active legs).
  let timerA = setInterval(async () => {
    try { latA += 0.0001; lonA += 0.0001; await postReport(tokA, 'driver', latA, lonA, 22); } catch (e) {}
  }, 3000);

  // Phase 3: role permutations (flip A to passenger, B to driver).
  await stopTrip(tokA);
  const tokA2 = 'simA-' + stamp + 'x3';
  await postReport(tokA2, 'passenger', latA, lonA, null);
  clearInterval(timerA);
  feed = await pollUntil('A old pid gone, new passenger row up', (f) => {
    const m = byPid(f);
    const rest = Object.keys(m).filter((pid) => pid !== rB.pid);
    return !m[rA.pid] && rest.length === 1 && m[rest[0]][1] === 'passenger';
  }, 12000).catch(() => null);
  feed = await getFeed();
  const m3 = byPid(feed);
  const newA = Object.keys(m3).filter((pid) => pid !== rB.pid);
  if (!m3[rA.pid] && newA.length === 1 && m3[newA[0]][1] === 'passenger') pass('role flip A->passenger: single row, old pid gone');
  else fail('role flip A', JSON.stringify(feed.probes));
  const pidA2 = newA[0];

  await stopTrip(tokB);
  const tokB2 = 'simB-' + stamp + 'x4';
  await postReport(tokB2, 'driver', ANTIPODE.lat, ANTIPODE.lon, 18);
  feed = await pollUntil('B old pid gone, new driver row up', (f) => {
    const m = byPid(f);
    const rest = Object.keys(m).filter((pid) => pid !== pidA2);
    return !m[rB.pid] && rest.length === 1 && m[rest[0]][1] === 'driver';
  }, 12000).catch(() => null);
  feed = await getFeed();
  const m4 = byPid(feed);
  const newB = Object.keys(m4).filter((pid) => pid !== pidA2);
  if (!m4[rB.pid] && newB.length === 1 && m4[newB[0]][1] === 'driver') pass('role flip B->driver: single row, old pid gone');
  else fail('role flip B', JSON.stringify(feed.probes));
  const pidB2 = newB[0];

  // Phase 4: stop/start storm on A (the reported duplicate repro).
  await stopTrip(tokA2);
  const tokA3 = 'simA-' + stamp + 'x5';
  await postReport(tokA3, 'passenger', latA, lonA, null);
  let maxA = 0, ok = true;
  for (let i = 0; i < 6; i++) {
    await sleep(2000);
    feed = await getFeed();
    const m = byPid(feed);
    const aRows = Object.keys(m).filter((pid) => pid !== pidB2);
    maxA = Math.max(maxA, aRows.length);
    if (aRows.length > 1) ok = false;
  }
  if (ok && maxA === 1) pass('stop/start storm: never more than one A row (6 polls)');
  else fail('stop/start storm', 'max A rows seen=' + maxA);
  const pidA3 = Object.keys(byPid(await getFeed())).filter((pid) => pid !== pidB2)[0];

  // Phase 5: stationary longevity (desktop stillness: repost every 30 s must
  // cover the 90 s TTL without a single blink). Skipped with --fast.
  if (!FAST) {
    console.log('  longevity leg: B reposts every 30 s for ~100 s…');
    let seen = 0, polls = 0;
    const t0 = Date.now();
    await postReport(tokB2, 'driver', ANTIPODE.lat, ANTIPODE.lon, 18);
    while (Date.now() - t0 < 100000) {
      await sleep(10000);
      feed = await getFeed();
      polls++;
      if (byPid(feed)[pidB2]) seen++;
      if ((Date.now() - t0) % 30000 < 10000) {
        try { await postReport(tokB2, 'driver', ANTIPODE.lat, ANTIPODE.lon, 18); } catch (e) {}
      }
    }
    if (seen === polls && polls >= 9) pass('stationary desktop visible in ' + seen + '/' + polls + ' polls over 100 s');
    else fail('stationary longevity', seen + '/' + polls);
  } else {
    console.log('  longevity leg skipped (--fast)');
  }

  // Phase 6: cleanup to empty.
  await stopTrip(tokA3);
  await stopTrip(tokB2);
  feed = await pollUntil('feed empty after stops', (f) => f.count === 0, 15000);
  pass('both stops land, feed back to empty');
}

let child = null;
async function run() {
  const serverPath = path.join(__dirname, 'serve-local.js');
  child = spawn(process.execPath, [serverPath], {
    env: Object.assign({}, process.env, { PORT: String(PORT) }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let childOut = '';
  child.stdout.on('data', (c) => { childOut += c; });
  child.stderr.on('data', (c) => { childOut += c; });
  // Wait for readiness.
  const t0 = Date.now();
  for (;;) {
    try {
      const r = await fetch(BASE + '/api/share');
      if (r.ok) break;
    } catch (e) {}
    if (Date.now() - t0 > 15000) throw new Error('dev server never became ready on ' + PORT + ' :: ' + childOut.slice(-500));
    await sleep(250);
  }
  await main();
}

let failed = false;
run().then(() => {
  const bad = results.filter((r) => r[0] === 'FAIL');
  console.log('\nsim-share: ' + (results.length - bad.length) + '/' + results.length + ' phases pass' + (FAST ? ' (--fast)' : ''));
  failed = bad.length > 0;
}).catch((e) => {
  console.log('  FAIL engine error: ' + (e && e.message));
  failed = true;
}).then(() => {
  if (child) child.kill();
  process.exit(failed ? 1 : 0);
});
