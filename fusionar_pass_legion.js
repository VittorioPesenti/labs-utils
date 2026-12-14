#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = 'pass_workers';
const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter(f => /^pass_legion_worker_\d+\.json$/.test(f)) : [];
const workers = files.map(f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));
const out = { generado: new Date().toISOString(), workers: workers.length, total: 0, ok: [], set: [], needsOld: [], fail: [] };
for (const w of workers) {
  out.total += w.total || 0;
  for (const n of (w.ok || [])) out.ok.push(n);
  for (const n of (w.set || [])) out.set.push(n);
  for (const x of (w.needsOld || [])) out.needsOld.push(x);
  for (const x of (w.fail || [])) out.fail.push(x);
}
fs.writeFileSync('pass_legion_status.json', JSON.stringify(out, null, 2));
console.log('workers ' + workers.length + ' | total ' + out.total + ' | ok ' + out.ok.length + ' | set ' + out.set.length + ' | needsOld ' + out.needsOld.length + ' | fail ' + out.fail.length);
if (out.needsOld.length) console.log('needsOld: ' + out.needsOld.map(x => x.name).join(', '));
if (out.fail.length) console.log('fail: ' + out.fail.slice(0, 30).map(x => x.name + ' (' + x.why + ')').join(' | '));
