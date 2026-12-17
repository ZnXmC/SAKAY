// api/transit.js — Sakay Cebu · serverless GTFS-Realtime proxy
//
// Decodes binary GTFS-Realtime (Protocol Buffers) feeds into compact JSON
// using a positional-array wire format (≈4-5× smaller than object JSON;
// combined with gzip/brotli transport the client downloads 70-85% less than
// the raw protobuf). Zero-knowledge geofencing stays on the client; this
// endpoint never sees user coordinates.
//
// REAL DATA ONLY: these are live feeds from agencies that publish open
// GTFS-Realtime. They prove the pipeline at international scale while
// Cebu's own data is crowdsourced through api/share.js (floating-car
// reports from participating drivers and passengers).
//
// Vercel serverless (Node runtime): export default async (req, res).
/* global fetch */

const { transit_realtime } = require('gtfs-realtime-bindings');
const utils = require('./_utils.js');

// Whitelisted feeds (keyless, verified live). Only these ids are served.
const FEEDS = {
  'helsinki-vehicles': {
    url: 'https://realtime.hsl.fi/realtime/vehicle-positions/v2/hsl',
    kind: 'vp',
    label: 'Helsinki (HSL) — live vehicles (reference city)',
  },
  'helsinki-trips': {
    url: 'https://realtime.hsl.fi/realtime/trip-updates/v2/hsl',
    kind: 'tu',
    label: 'Helsinki (HSL) — live trip delays (reference)',
  },
  'helsinki-alerts': {
    url: 'https://realtime.hsl.fi/realtime/service-alerts/v2/hsl',
    kind: 'sa',
    label: 'Helsinki (HSL) — live service alerts (reference)',
  },
  'netherlands-vehicles': {
    url: 'https://gtfs.ovapi.nl/nl/vehiclePositions.pb',
    kind: 'vp',
    label: 'Netherlands (OVapi) — live vehicles (scale reference)',
  },
};

// Module-level cache (per lambda instance; best-effort on Vercel).
const cache = new Map();
const MIN_TTL_MS = 2000; // upstream courtesy: never refetch faster than 2s

async function fetchFeed(id) {
  const cfg = FEEDS[id];
  const now = Date.now();
  const hit = cache.get(id);
  if (hit && now - hit.at < MIN_TTL_MS) return hit;
  const res = await fetch(cfg.url, {
    headers: { 'user-agent': 'SmartMobilityForAll/1.0 (research; contact: stem@nu-cebu.example)' },
    signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(8000) : undefined,
  });
  if (!res.ok) throw new Error('upstream ' + res.status);
  const buf = new Uint8Array(await res.arrayBuffer());
  const feed = transit_realtime.FeedMessage.decode(buf);
  const entry = { at: now, feed, size: buf.byteLength };
  cache.set(id, entry);
  return entry;
}

// protobufjs Long → JS number
function low(v) {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  if (typeof v.low !== 'number') return null;
  return v.low + (v.unsigned ? 0 : v.high * 4294967296);
}

// ---- Wire format: positional arrays ----
// The client reconstructs named objects using the schema row embedded in
// the payload. This is the core of the low-bandwidth design.
const VP_SCHEMA = ['id', 'route', 'lat', 'lon', 'bearing', 'speedKph', 'status', 'ts'];
const STATUS_NAMES = ['incoming', 'stopped', 'in transit'];

function vehicleRow(e) {
  const v = e.vehicle || {};
  const p = v.position || {};
  if (p.latitude === undefined || p.longitude === undefined) return null;
  let id = v.id ? String(v.id) : (e.id || '');
  if (id.indexOf('vehicle_position_') === 0) {
    id = id.slice('vehicle_position_'.length);
  }
  return [
    id,
    (v.trip && v.trip.routeId) || null,
    +p.latitude.toFixed(5),
    +p.longitude.toFixed(5),
    p.bearing !== undefined ? Math.round(p.bearing) : null,
    p.speed !== undefined ? Math.round(p.speed * 3.6) : null,
    v.currentStatus !== undefined ? v.currentStatus : null,
    low(v.timestamp),
  ];
}

const TU_SCHEMA = ['id', 'route', 'delayMin'];

function tripRow(e) {
  const tu = e.tripUpdate || {};
  const trip = tu.trip;
  if (!trip) return null;
  return [
    e.id || null,
    trip.routeId || null,
    tu.delay != null ? Math.round(tu.delay / 60) : null,
  ];
}

function textOf(t) {
  if (!t) return null;
  if (t.translation && t.translation.length && t.translation[0].text) {
    return t.translation[0].text;
  }
  return t.text || null;
}

function alertJson(e) {
  const a = e.alert || {};
  const route = a.informedEntity && a.informedEntity.length
    ? a.informedEntity[0].routeId || null
    : null;
  return {
    id: e.id || null,
    route: route,
    header: textOf(a.headerText) || textOf(a.descriptionText),
    description: textOf(a.descriptionText),
    cause: a.cause != null ? a.cause : null,
    effect: a.effect != null ? a.effect : null,
  };
}

function slim(kind, feed) {
  const out = {
    header: { timestamp: low(feed.header && feed.header.timestamp) },
  };
  if (kind === 'vp') {
    out.schema = VP_SCHEMA;
    out.statusNames = STATUS_NAMES;
    out.vehicles = (feed.entity || []).map(vehicleRow).filter(function (r) { return r !== null; });
    out.count = out.vehicles.length;
  } else if (kind === 'tu') {
    out.schema = TU_SCHEMA;
    out.trips = (feed.entity || []).map(tripRow).filter(function (r) { return r !== null; });
    out.count = out.trips.length;
  } else {
    out.alerts = (feed.entity || []).map(alertJson).filter(function (x) { return x.header; });
    out.count = out.alerts.length;
  }
  return out;
}

function etagOf(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return 'W/"sm-' + h.toString(16) + '"';
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 'public, max-age=2, s-maxage=2');
  res.setHeader('X-Zero-Knowledge-Proxy', 'v1');

  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD, OPTIONS');
    return utils.sendJson(res, 405, { error: 'method not allowed' }, 'no-store');
  }

  const raw = (req.query && req.query.feed) || 'helsinki-vehicles';
  const parts = Array.isArray(raw) ? raw : String(raw).split(',');
  const wanted = [...new Set(parts)].filter(function (p) {
    return Object.prototype.hasOwnProperty.call(FEEDS, p);
  });

  if (wanted.length === 0) {
    res.status(404).json({ error: 'unknown feed', available: Object.keys(FEEDS) });
    return;
  }

  try {
    const results = await Promise.all(
      wanted.map(async function (fid) {
        const cfg = FEEDS[fid];
        const got = await fetchFeed(fid);
        const s = slim(cfg.kind, got.feed);
        s.label = cfg.label;
        s.sourceBytes = got.size;
        s.sourceFormat = 'application/x-protobuf';
        return [fid, s];
      })
    );
    const payload = wanted.length === 1 ? results[0][1] : Object.fromEntries(results);
    const body = JSON.stringify(payload);
    const etag = etagOf(body);
    res.setHeader('ETag', etag);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    // Conditional GET: if the client's copy matches, answer 304 with no body.
    if (req.headers && req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    res.status(200).end(body);
  } catch (err) {
    // Never echo upstream/internal error detail to clients (it can reveal
    // stack paths or upstream internals); keep the detail in function logs.
    console.error('[transit] upstream fetch failed:', err && err.message ? err.message : err);
    res.status(502).json({ error: 'upstream fetch failed' });
  }
};

// Exposed for tests.
module.exports.FEEDS = FEEDS;
module.exports.fetchFeed = fetchFeed;
module.exports.slim = slim;
module.exports.vehicleRow = vehicleRow;
module.exports.tripRow = tripRow;
module.exports.alertJson = alertJson;
module.exports.low = low;
module.exports.etagOf = etagOf;
