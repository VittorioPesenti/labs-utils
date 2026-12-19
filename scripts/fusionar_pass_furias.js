#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const ART = path.join(ROOT, '.trabajo', 'pass_artefactos');
const OUT = path.join(ROOT, 'pass_furias_status.json');
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const files = walk(ART).filter(p => /pass_furias_worker_\d+\.json$/i.test(p));
const res = { generado: new Date().toISOString(), workers: files.length, ok: [], set: [], fail: [] };
for (const f of files) {
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    res.ok.push(...(j.ok || []));
    res.set.push(...(j.set || []));
    res.fail.push(...(j.fail || []));
  } catch (e) { res.fail.push({ name: 'worker_file', why: path.basename(f) + ': ' + e.message }); }
}
res.ok.sort(); res.set.sort();
fs.writeFileSync(OUT, JSON.stringify(res, null, 2));
console.log('PASS FURIA: workers ' + res.workers + ' | ya ' + res.ok.length + ' | set ' + res.set.length + ' | fail ' + res.fail.length);
if (res.fail.length) console.log('fallos: ' + res.fail.slice(0, 15).map(x => x.name + ':' + x.why).join(' | '));
