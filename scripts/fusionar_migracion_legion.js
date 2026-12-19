#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const ART = path.join(ROOT, '.trabajo', 'migracion_artefactos');
const CFG = path.join(ROOT, 'migracion_legion.json');
const OUT = path.join(ROOT, 'migracion_legion_resultado.json');
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const files = walk(ART).filter(p => /migracion_worker_\d+\.json$/i.test(p));
const workers = [];
for (const f of files) {
  try { workers.push(JSON.parse(fs.readFileSync(f, 'utf8'))); }
  catch (e) { workers.push({ worker: '?', error: e.message, file: path.basename(f) }); }
}
workers.sort((a, b) => Number(a.worker) - Number(b.worker));
const cfg = JSON.parse(fs.readFileSync(CFG, 'utf8'));
for (const w of workers) {
  const e = cfg.migraciones[w.worker - 1];
  if (!e) continue;
  if (w.newClanId) e.newClanId = w.newClanId;
  e.estado = w.ok ? 'migrado' : 'parcial';
  e.movedNow = w.movedNow; e.alreadyInNew = w.alreadyInNew; e.newMembersCount = w.newMembersCount;
  e.fails = (w.fails || []).slice(0, 20); e.oldClanMembersLeft = w.oldClanMembersLeft;
  e.actualizado = new Date().toISOString();
}
cfg.actualizado = new Date().toISOString();
fs.writeFileSync(CFG, JSON.stringify(cfg, null, 2));
const res = {
  generado: new Date().toISOString(),
  total: workers.length,
  ok: workers.filter(w => w.ok).length,
  migraciones: workers.map(w => ({ worker: w.worker, oldName: w.oldName, oldClanId: w.oldClanId, newName: w.newName, newClanId: w.newClanId, members: w.newMembersCount, movedNow: w.movedNow, alreadyInNew: w.alreadyInNew, oldClanMembersLeft: w.oldClanMembersLeft, fails: w.fails, ok: w.ok, error: w.error })),
};
fs.writeFileSync(OUT, JSON.stringify(res, null, 2));
console.log('MIGRACION LEGION: ' + res.ok + '/' + res.total + ' OK');
for (const m of res.migraciones) console.log('  ' + m.oldName + '#' + m.oldClanId + ' -> ' + m.newName + ' #' + m.newClanId + ' | ' + m.members + '/50 | viejos quedan ' + m.oldClanMembersLeft + ' | fallos ' + (m.fails ? m.fails.length : 0) + ' | ok=' + m.ok + (m.error ? ' ERR ' + m.error : ''));
