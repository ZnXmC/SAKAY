// tools/research/geocode-cebu3.js — final pass for remaining corridor stops
'use strict';
const fs = require('fs');
const path = require('path');

const QUERIES = [
  { station: 'SIT/CIT', q: 'CIT University, Cebu City, Philippines' },
  { station: 'SM Arena', q: 'SM Seaside City Cebu Arena, Cebu City' },
  { station: 'City di Mare', q: 'City di Mare, South Road Properties, Cebu' },
  { station: 'El Pardo', q: 'Pardo, Cebu City, Philippines' },
  { station: 'Samar Loop', q: 'Samar Loop, Cebu City, Philippines' },
  { station: 'Luz', q: "Luz's, Mabolo, Cebu City, Philippines" },
  { station: 'Negros Road', q: 'Negros Road, Banilad, Cebu City, Philippines' },
  { station: 'Pag-IBIG Ayala', q: 'Pag-IBIG Fund Cebu, Archbishop Reyes Avenue, Cebu City' },
];

const OUT = path.join(__dirname, 'cebu-corridor-geocoded.json');

async function main() {
  const results = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  for (const item of QUERIES) {
    if (results.some((r) => r.station === item.station)) continue;
    const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&q='
      + encodeURIComponent(item.q);
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': 'SmartMobilityForAll-research/1.0 (Grade 12 STEM research)' }
      });
      const j = await r.json();
      if (j && j.length) {
        results.push({
          station: item.station,
          lat: parseFloat(j[0].lat),
          lon: parseFloat(j[0].lon),
          display: j[0].display_name
        });
        console.log('OK  ', item.station, j[0].lat, j[0].lon);
      } else { console.log('MISS', item.station); }
    } catch (e) { console.log('ERR ', item.station, e.message); }
    await new Promise((r) => setTimeout(r, 1100));
  }
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log('total stations:', results.length);
}
main();
