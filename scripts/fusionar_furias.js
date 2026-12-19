#!/usr/bin/env node
'use strict';
// Fusiona los resultados de los workers de creacion FURIA (tag FUR), elige 250 brutos
// y los reparte en 5 grupos/clanes inventados: FURIA-01 .. FURIA-05 (50 c/u).
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const ART = path.join(ROOT, '.trabajo', 'artefactos');
const OUT_NAMES = path.join(ROOT, 'furias_250.json');
const OUT_CLANES = path.join(ROOT, 'furias_clanes.json');
const OUT_INFO = path.join(ROOT, 'furias_info.json');

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = walk(ART).filter(p => /mom_worker_\d+\.json$/i.test(p) && !/_tokens\.json$/i.test(p));
const workers = [];
const all = [];
for (const f of files) {
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    workers.push({ worker: j.worker, ip: j.ip || '?', created: j.created || '', cupo: !!j.cupo, errores: (j.errores || []).slice(0, 5) });
    (j.brutos || []).forEach((b, idx) => {
      if (!b || !b.name) return;
      all.push({ ...b, worker: Number(j.worker) || 0, ip: j.ip || '?', orden: idx });
    });
  } catch (e) {
    workers.push({ worker: '?', error: e.message, file: path.basename(f) });
  }
}
workers.sort((a, b) => Number(a.worker) - Number(b.worker));
// dedupe por nombre
const byName = new Map();
for (const b of all) if (!byName.has(b.name)) byName.set(b.name, b);
const brutes = [...byName.values()].sort((a, b) => (a.worker - b.worker) || (a.orden - b.orden));
const totalCreados = brutes.length;
const falta = Math.max(0, 250 - totalCreados);
console.log('Workers con resultado: ' + workers.length + ' | brutos unicos creados: ' + totalCreados + ' | faltan para 250: ' + falta);

// repartir los 250 elegidos en 5 grupos round-robin por trabajador
const selected = brutes.slice(0, 250);
const buckets = Array.from({ length: 5 }, () => []);
selected.forEach((b, i) => buckets[i % 5].push(b));

const clanes = buckets.map((arr, idx) => {
  const allNames = arr.map(x => x.name);
  // lider de un worker distinto por clan si es posible
  let leader = arr.find(x => x.worker === idx + 1)?.name || allNames[0];
  const members = allNames.filter(n => n !== leader);
  return {
    index: idx + 1,
    name: 'FURIA-' + String(idx + 1).padStart(2, '0'),
    tag: 'FUR',
    leader,
    members,
    membersAll: allNames,
    clanId: null,
    estado: arr.length === 50 ? 'pendiente_nivel10' : 'incompleto',
    joined: 0,
  };
});

const names250 = selected.map(x => x.name);
const extras = brutes.slice(250).map(x => x.name);
const ok = selected.length === 250 && clanes.every(c => c.membersAll.length === 50);

fs.writeFileSync(OUT_NAMES, JSON.stringify(names250, null, 2));
fs.writeFileSync(OUT_CLANES, JSON.stringify({ generado: new Date().toISOString(), tag: 'FUR', total: names250.length, ok, clanes, extras }, null, 2));
fs.writeFileSync(OUT_INFO, JSON.stringify({
  generado: new Date().toISOString(),
  tag: 'FUR',
  ok,
  totalCreados,
  seleccionados: names250.length,
  faltan: falta,
  extras: extras.length,
  workers,
  clanes: clanes.map(c => ({ index: c.index, name: c.name, leader: c.leader, size: c.membersAll.length })),
  extrasNombres: extras.slice(0, 40),
  brutos: selected.map(b => ({ name: b.name, id: b.id, worker: b.worker, ip: b.ip, agi100: b.agi100, mascotas: b.mascotas, intocable: b.intocable, implacable: b.implacable })),
}, null, 2));
console.log('Clanes: ' + clanes.map(c => c.name + ' (' + c.membersAll.length + ') lider ' + c.leader).join(' | '));
console.log('Seleccionados: ' + names250.length + ' | extras: ' + extras.length + ' | ok=' + ok);
if (!ok) console.log('ATENCION: faltan brutos para completar 5x50; hay que crear una tanda extra.');
