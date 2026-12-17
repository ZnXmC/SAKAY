// smoke test: decode real HSL vehicle positions feed
const { transit_realtime } = require("gtfs-realtime-bindings");
(async () => {
  const res = await fetch("https://realtime.hsl.fi/realtime/vehicle-positions/v2/hsl");
  console.log("HTTP", res.status, "content-type:", res.headers.get("content-type"));
  const buf = await res.arrayBuffer();
  console.log("raw feed size:", buf.byteLength, "bytes");
  const feed = transit_realtime.FeedMessage.decode(new Uint8Array(buf));
  console.log("header:", JSON.stringify(feed.header));
  console.log("entity count:", feed.entity.length);
  const withPos = feed.entity.filter(e => e.vehicle && e.vehicle.position);
  console.log("with position:", withPos.length);
  const v = withPos[0] && withPos[0].vehicle;
  console.log("sample:", JSON.stringify({ id: withPos[0].id, route: v.trip && v.trip.routeId, lat: v.position.latitude, lon: v.position.longitude, bearing: v.position.bearing, speed: v.position.speed, ts: v.timestamp }));
})().catch(e => { console.error("FAIL", e); process.exit(1); });
