// tools/research/ph-feeds.js — check PH GTFS feed availability
'use strict';
(async () => {
  // 1) MobilityDatabase API (public, no key needed for basic search)
  try {
    const r = await fetch('https://api.mobilitydatabase.org/v1/feeds?country_code=PH&limit=50');
    if (r.ok) {
      const j = await r.json();
      const feeds = j.feeds || [];
      console.log('MobilityDatabase PH feeds:', feeds.length);
      for (const f of feeds) {
        const rt = f.feed_format ? ` [${f.feed_format}]` : '';
        console.log(' ', f.stable_id || f.id, '|', f.provider, '|', (f.urls || {}).direct_latest_rt || 'no-rt-url', rt);
      }
    } else {
      console.log('mobilitydb status:', r.status);
    }
  } catch (e) { console.log('mobilitydb error:', e.message); }

  // 2) The known DOTr Cebu GTFS static feed from Transitland
  try {
    const r2 = await fetch('https://transit.land/api/v1/feeds/f-wcb4-cebu~dotc.json');
    console.log('transit.land cebu feed:', r2.status);
    if (r2.ok) {
      const j2 = await r2.json();
      console.log('  onestop:', j2.onestop_id);
      console.log('  url:', (j2.urls || {}).gtfs || j2.url);
      console.log('  rt feeds:', JSON.stringify((j2.urls || {}).gtfs_rt || 'none'));
    }
  } catch (e) { console.log('transit.land error:', e.message); }
})();
