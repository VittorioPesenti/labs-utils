#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = 'reclamar_workers';
const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter(f => /^reclamar_worker_\d+\.json$/.test(f)) : [];
const workers = files.map(f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));
const out = { generado: new Date().toISOString(), workers: workers.length, total: 0, claimed: [], already: [], notReady: [], fail: [], coins: 0 };
for (const w of workers) {
  out.total += w.total || 0;
  for (const x of (w.claimed || [])) { out.claimed.push(x); out.coins += x.coins || 0; }
  for (const n of (w.already || [])) out.already.push(n);
  for (const x of (w.notReady || [])) out.notReady.push(x);
  for (const x of (w.fail || [])) out.fail.push(x);
}
fs.writeFileSync('reclamar_status.json', JSON.stringify(out, null, 2));
console.log('workers ' + workers.length + ' | total ' + out.total + ' | reclamadas ' + out.claimed.length + ' (+' + out.coins + ') | ya ' + out.already.length + ' | no listas ' + out.notReady.length + ' | fail ' + out.fail.length);
if (out.notReady.length) console.log('no listas: ' + out.notReady.slice(0, 20).map(x => x.name + ' (' + x.why + ')').join(' | '));
if (out.fail.length) console.log('fail: ' + out.fail.slice(0, 20).map(x => x.name + ' (' + x.why + ')').join(' | '));
