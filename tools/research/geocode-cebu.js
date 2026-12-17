// tools/research/geocode-cebu.js — geocode the real CBRT Line 1 corridor
// stations via OSM Nominatim (1 req/sec per usage policy; results cached).
'use strict';
const fs = require('fs');
const path = require('path');

const QUERIES = [
  { station: 'IT Park', q: 'Cebu IT Park, Apas, Cebu City, Philippines' },
  { station: 'Ayala Center Cebu', q: 'Ayala Center Cebu, Cebu Business Park, Philippines' },
  { station: 'Sacred Heart', q: 'Sacred Heart School, Cebu City, Philippines' },
  { station: 'Capitol', q: 'Cebu Provincial Capitol, Osmeña Boulevard, Cebu City' },
  { station: 'Fuente', q: 'Fuente Osmeña Circle, Cebu City, Philippines' },
  { station: 'CNU', q: 'Cebu Normal University, Osmeña Boulevard, Cebu City' },
  { station: 'CSBT', q: 'Cebu South Bus Terminal, N. Bacalso Avenue, Cebu City' },
  { station: 'V. Rama', q: 'V. Rama Avenue, Cebu City, Philippines' },
  { station: 'SIT/CIT', q: 'Southern Institute of Technology, N. Bacalso Avenue, Cebu City' },
  { station: 'Mambaling', q: 'Mambaling, Cebu City, Philippines' },
  { station: 'SM Seaside', q: 'SM Seaside City Cebu, South Road Properties, Cebu' },
  { station: 'SM Arena', q: 'SMX Arena? or Cebu? skip if ambiguous — use SM Seaside area' },
  { station: 'Nustar', q: 'Nustar Resort and Casino, Kawit Island, Cebu City' },
  { station: 'Il Corso', q: 'Il Corso Lifemalls, South Road Properties, Cebu City' },
];

const OUT = path.join(__dirname, 'cebu-corridor-geocoded.json');

async function main() {
  const results = [];
  for (const item of QUERIES) {
    if (item.q.includes('skip')) continue;
    const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&q='
      + encodeURIComponent(item.q);
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': 'SmartMobilityForAll-research/1.0 (Grade 12 STEM research; contact via repo)' }
      });
      const j = await r.json();
      if (j && j.length) {
        results.push({
          station: item.station,
          lat: parseFloat(j[0].lat),
          lon: parseFloat(j[0].lon),
          display: j[0].display_name
        });
        console.log('OK  ', item.station, j[0].lat, j[0].lon, '|', j[0].display_name.slice(0, 60));
      } else {
        console.log('MISS', item.station);
      }
    } catch (e) {
      console.log('ERR ', item.station, e.message);
    }
    await new Promise((r) => setTimeout(r, 1100)); // 1 req/sec policy
  }
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log('\nsaved', results.length, 'stations ->', OUT);
}
main();
