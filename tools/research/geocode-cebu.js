// tools/research/geocode-cebu.js — geocode Cebu corridor stations via OSM Nominatim
// Consolidates all stations from the original iterative scripts (1 req/sec per usage policy; results cached).
'use strict';
const fs = require('fs');
const path = require('path');

const ALL_STATIONS = [
  // Original corridor (Line 1 + key terminals)
  { station: 'IT Park', q: 'Cebu IT Park, Apas, Cebu City, Philippines' },
  { station: 'Ayala Center Cebu', q: 'Ayala Center Cebu, Cebu Business Park, Philippines' },
  { station: 'Sacred Heart', q: 'Sacred Heart School, Cebu City, Philippines' },
  { station: 'Capitol', q: 'Cebu Provincial Capitol, Osmeña Boulevard, Cebu City' },
  { station: 'Fuente', q: 'Fuente Osmeña Circle, Cebu City, Philippines' },
  { station: 'CNU', q: 'Cebu Normal University, Osmeña Boulevard, Cebu City' },
  { station: 'CSBT', q: 'Cebu South Bus Terminal, N. Bacalso Avenue, Cebu City' },
  { station: 'V. Rama', q: 'V. Rama Avenue, Cebu City, Philippines' },
  { station: 'SIT/CIT', q: 'Cebu Institute of Technology University, N. Bacalso Avenue, Cebu City' },
  { station: 'Mambaling', q: 'Mambaling, Cebu City, Philippines' },
  { station: 'SM Seaside', q: 'SM Seaside City Cebu, South Road Properties, Cebu' },
  { station: 'SM City Cebu', q: 'SM City Cebu, North Reclamation Area, Cebu City' },
  { station: 'Nustar', q: 'Nustar Resort and Casino, Kawit Island, Cebu City' },
  { station: 'Il Corso', q: 'Il Corso Lifemalls, South Road Properties, Cebu City' },

  // Additional stations from final pass
  { station: 'City di Mare', q: 'City di Mare, South Road Properties, Cebu' },
  { station: 'El Pardo', q: 'Pardo, Cebu City, Philippines' },
  { station: 'Samar Loop', q: 'Samar Loop, Cebu City, Philippines' },
  { station: 'Luz', q: "Luz's, Mabolo, Cebu City, Philippines" },
  { station: 'Negros Road', q: 'Negros Road, Banilad, Cebu City, Philippines' },
  { station: 'Pag-IBIG Ayala', q: 'Pag-IBIG Fund Cebu, Archbishop Reyes Avenue, Cebu City' },
];

const OUT = path.join(__dirname, 'cebu-corridor-geocoded.json');

async function main() {
  // Load existing results if file exists (for incremental runs)
  let results = [];
  if (fs.existsSync(OUT)) {
    try {
      results = JSON.parse(fs.readFileSync(OUT, 'utf8'));
    } catch { results = []; }
  }
  const existing = new Set(results.map(r => r.station));

  for (const item of ALL_STATIONS) {
    if (existing.has(item.station)) continue;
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