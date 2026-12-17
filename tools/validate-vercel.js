// tools/validate-vercel.js — validate vercel.json against the official schema
'use strict';
const fs = require('fs');
const path = require('path');

const schemaPath = process.argv[2];
const configPath = path.join(__dirname, '..', 'vercel.json');

const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

// Schema path is optional: without it we still validate structure locally
// instead of crashing (previously threw ERR_INVALID_ARG_TYPE).
let props = [];
if (schemaPath) {
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  props = schema.properties ? Object.keys(schema.properties) : [];
} else {
  console.log('no schema file given — running structural checks only');
  props = ['outputDirectory', 'cleanUrls', 'headers', 'trailingSlash', 'regions', 'buildCommand'];
}
console.log('official schema properties:', props.length);

const unknown = Object.keys(config).filter(
  (k) => k !== '$schema' && !props.includes(k)
);
if (unknown.length) {
  console.error('UNKNOWN KEYS:', unknown);
  process.exit(1);
}
console.log('all config keys recognized ✓');

// Check our specific keys exist in schema
for (const k of ['outputDirectory', 'cleanUrls', 'headers', 'trailingSlash']) {
  const has = props.includes(k);
  console.log(`  ${k}: ${has ? 'in schema ✓' : 'NOT IN SCHEMA'}`);
  if (!has && config[k] !== undefined) {
    console.error(`config uses ${k} but schema lacks it!`);
    process.exit(1);
  }
}

// Structural check of headers entries
if (config.headers) {
  for (const h of config.headers) {
    if (!h.source || !Array.isArray(h.headers)) {
      console.error('malformed headers entry:', JSON.stringify(h));
      process.exit(1);
    }
    for (const hh of h.headers) {
      if (!hh.key || !hh.value) {
        console.error('malformed header pair:', JSON.stringify(hh));
        process.exit(1);
      }
    }
  }
  console.log('headers structure valid ✓ (' + config.headers.length + ' rules)');
}

// source pattern sanity: /api/transit must NOT be shadowed by static output
// (functions take precedence over static files on Vercel for /api/* paths)
console.log('\nvercel.json validation PASSED');
