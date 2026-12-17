// tools/trace-deps.js — trace api/transit.js dependencies the same way
// Vercel's build does (node-file-trace), verifying the function will bundle.
'use strict';
const path = require('path');

(async () => {
  const { nodeFileTrace } = require('@vercel/nft');
  const entry = path.join(__dirname, '..', 'api', 'transit.js');
  const result = await nodeFileTrace([entry]);

  const files = [...result.fileList].map((f) => f.replace(/\\/g, '/'));
  console.log('traced files:', files.length);

  const reasons = result.reasons;
  const interesting = files.filter((f) =>
    /gtfs-realtime-bindings|protobufjs|node_modules/.test(f)
  );
  console.log('node_modules files pulled in:', interesting.length);

  // Critical: the gtfs-realtime-bindings main module MUST be traced
  const hasGtfs = files.some((f) => f.includes('gtfs-realtime-bindings'));
  console.log('gtfs-realtime-bindings traced:', hasGtfs ? 'YES ✓' : 'NO ✗');

  // Protobufjs is its dependency — required transitively
  const hasPbjs = files.some((f) => f.includes('protobufjs'));
  console.log('protobufjs traced:', hasPbjs ? 'YES ✓' : 'NO ✗');

  const errors = Object.entries(result.warnings || {});
  if (errors.length) {
    console.log('warnings:', errors.length);
    errors.slice(0, 5).forEach(([f, w]) => console.log('  !', f, String(w).slice(0, 100)));
  }

  process.exit(hasGtfs && hasPbjs ? 0 : 1);
})().catch((e) => {
  console.error('TRACE FAILED:', e);
  process.exit(1);
});
