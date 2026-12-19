#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const ART = path.join(ROOT, '.trabajo', 'artefactos');
const PLAN = JSON.parse(fs.readFileSync(path.join(ROOT, 'lideres_normales_plan.json'), 'utf8'));
const OUT = path.join(ROOT, 'lideres_normales.json');
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const files = walk(ART).filter(p => /lider_normal_worker_\d+\.json$/i.test(p) && !/_tokens\.json$/i.test(p));
const hechos = new Map();
for (const f of files) {
  try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); hechos.set(Number(j.worker), j); }
  catch (e) { console.log('aviso: ' + f + ': ' + e.message); }
}
const lideres = PLAN.lideres.map(p => {
  const h = hechos.get(p.worker) || {};
  return {
    worker: p.worker, newName: p.newName, id: h.id || null, level: h.level || null,
    clanId: p.clanId, clanName: p.clanName, oldLeader: p.oldLeader,
    protected: h.protected === true, creado: !!h.id, estado: h.id ? 'creado' : 'pendiente',
  };
});
const ok = lideres.every(x => x.creado);
fs.writeFileSync(OUT, JSON.stringify({ generado: new Date().toISOString(), exClanName: PLAN.exClanName, total: lideres.length, ok, lideres }, null, 2));
console.log('LIDERES NORMALES: ' + lideres.filter(x => x.creado).length + '/' + lideres.length + ' creados | ok=' + ok);
for (const x of lideres) console.log('  ' + x.newName + ' id=' + x.id + ' -> ' + x.clanName + '#' + x.clanId + ' | protected=' + x.protected + ' | estado=' + x.estado);
