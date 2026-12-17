#!/usr/bin/env node
// tools/audit-code.cjs — static security & quality audit for SAKAY
// Run: node tools/audit-code.cjs
// Scans api/ handlers, public/app.js, public/index.html, public/admin.html, and public/sw.js
// for common security flaws, broken references, and bloat.

const fs = require('fs');
const path = require('path');
const ROOT = process.cwd();
const findings = [];

function readIfExists(relPath) {
  const full = path.join(ROOT, relPath);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
}

function scanLines(relPath, content, rules) {
  const lines = content.split(/\r?\n/);
  lines.forEach((line, idx) => {
    for (const rule of rules) {
      if (rule.regex.test(line)) {
        findings.push({
          severity: rule.severity,
          file: `${relPath}:${idx + 1}`,
          issue: rule.message,
          snippet: line.trim().slice(0, 110),
        });
      }
    }
  });
}

// 1. Audit API endpoints
const apiDir = path.join(ROOT, 'api');
if (fs.existsSync(apiDir)) {
  const apiFiles = fs.readdirSync(apiDir).filter((f) => f.endsWith('.js'));
  for (const file of apiFiles) {
    const rel = `api/${file}`;
    const src = readIfExists(rel);
    if (!src) continue;
    const isHelper = file.startsWith('_');
    if (!isHelper) {
      if (!/req\.method/.test(src)) {
        findings.push({
          severity: 'MEDIUM',
          file: rel,
          issue: 'Handler does not check req.method (allows unintended HTTP methods)',
          snippet: '',
        });
      }
      if (!/_auth/.test(src) && file !== 'transit.js') {
        findings.push({
          severity: 'HIGH',
          file: rel,
          issue: 'Endpoint does not import _auth (verify whether public access is intended)',
          snippet: '',
        });
      }
    }
    scanLines(rel, src, [
      { severity: 'HIGH', regex: /Access-Control-Allow-Origin['"`\s,:=]+\*/i, message: 'Wildcard CORS header (*)' },
      { severity: 'HIGH', regex: /\b(SELECT|INSERT|UPDATE|DELETE)\b.*\$\{/i, message: 'Possible SQL injection via template literal' },
      { severity: 'HIGH', regex: /(api[_-]?key|secret|password|token)\s*[:=]\s*['"`][A-Za-z0-9_\-]{12,}['"`]/i, message: 'Hardcoded secret-like string' },
      { severity: 'MEDIUM', regex: /err\.stack|error\.stack/, message: 'Check that stack traces are not returned to API clients' },
      { severity: 'LOW', regex: /console\.log\(/, message: 'Debug console.log left in serverless handler' },
    ]);
  }
}

// 2. Audit frontend JS & HTML
for (const rel of ['public/app.js', 'public/index.html', 'public/admin.html']) {
  const src = readIfExists(rel);
  if (!src) continue;
  scanLines(rel, src, [
    { severity: 'HIGH', regex: /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/, message: 'Potential XSS sink (innerHTML/outerHTML/insertAdjacentHTML/document.write)' },
    { severity: 'HIGH', regex: /\b(eval\s*\(|new Function\s*\()/, message: 'Dynamic code execution (eval / new Function)' },
    { severity: 'MEDIUM', regex: /localStorage\.(setItem|getItem)\([^)]*(token|pass|secret|admin)/i, message: 'Sensitive data possibly stored in localStorage' },
  ]);
  if (rel.endsWith('.html')) {
    const styleBytes = [...src.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)]
      .reduce((n, m) => n + Buffer.byteLength(m[1]), 0);
    const scriptBytes = [...src.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
      .reduce((n, m) => n + Buffer.byteLength(m[1]), 0);
    console.log(`[SIZE] ${rel}: total=${Buffer.byteLength(src)}B | inline <style>=${styleBytes}B | inline <script>=${scriptBytes}B`);
  }
}

// 3. Audit Service Worker
const sw = readIfExists('public/sw.js');
if (sw) {
  scanLines('public/sw.js', sw, [
    { severity: 'MEDIUM', regex: /audit\.html|axe\.min\.js/, message: 'Dev audit asset referenced in Service Worker precache' },
  ]);
  if (!/\/api\//.test(sw)) {
    findings.push({
      severity: 'HIGH',
      file: 'public/sw.js',
      issue: 'No explicit /api/ bypass detected — verify API calls are never cached',
      snippet: '',
    });
  }
}

// Print report
const order = { HIGH: 0, MEDIUM: 1, LOW: 2 };
findings.sort((a, b) => order[a.severity] - order[b.severity]);

console.log(`\nAudit complete: ${findings.length} finding(s)\n`);
for (const f of findings) {
  console.log(`[${f.severity}] ${f.file} — ${f.issue}${f.snippet ? `\n > ${f.snippet}` : ''}`);
}