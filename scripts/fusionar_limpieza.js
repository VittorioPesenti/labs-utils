#!/usr/bin/env node
'use strict';
// Junta los resultados de los 20 workers de limpieza de guerra:
// - limpieza_clanes.json  (clanes, ids, jefes, miembros, estado)
// - limpieza_brutos.json  (lista plana de brutos creados para entrenar)
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const ART = path.join(ROOT, '.trabajo', 'artefactos');
const PLAN = JSON.parse(fs.readFileSync(path.join(ROOT, 'limpieza_plan.json'), 'utf8'));
const OUT_CLANES = path.join(ROOT, 'limpieza_clanes.json');
const OUT_BRUTOS = path.join(ROOT, 'limpieza_brutos.json');
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const files = walk(ART).filter(p => /limpieza_worker_\d+\.json$/i.test(p));
const hechos = new Map();
for (const f of files) {
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const w = Number(j.worker);
    if (!hechos.has(w)) hechos.set(w, j);
  } catch (e) { console.log('aviso ' + f + ': ' + e.message); }
}
const clanes = PLAN.clanes.map(p => {
  const h = hechos.get(Number(p.worker)) || {};
  const detalle = Array.isArray(h.members) ? h.members.map(m => ({
    name: m.name, id: m.id || null, level: m.level || null,
    protected: m.protected === true, clanId: m.clanId || null,
  })) : [];
  const nombres = detalle.length ? detalle.map(m => m.name) : [];
  const ver = h.verificado || {};
  const completo = h.ok === true && !!h.clanId && nombres.length === 3 && ver.membersCount === 3 && ver.allProtected === true && ver.allIn === true;
  return {
    worker: p.worker, name: p.clanName, clanId: h.clanId || null, leader: p.leader,
    members: completo ? p.members.slice() : nombres,
    detalleMiembros: detalle,
    estado: completo ? 'completo' : 'incompleto',
    fallos: Array.isArray(h.fails) ? h.fails : [],
    creado: h.fin || null,
    verificado: h.verificado || null,
  };
});
const ok = clanes.every(c => c.estado === 'completo');
const brutos = clanes.flatMap(c => c.members);
const resumen = {
  generado: new Date().toISOString(), ok, total: clanes.length,
  completos: clanes.filter(c => c.estado === 'completo').length,
  brutos: brutos.length, clanes,
};
fs.writeFileSync(OUT_CLANES, JSON.stringify(resumen, null, 2));
fs.writeFileSync(OUT_BRUTOS, JSON.stringify(brutos, null, 2));
console.log('LIMPIEZA: ' + resumen.completos + '/' + resumen.total + ' clanes completos | ' + brutos.length + ' brutos | ok=' + ok);
for (const c of clanes) console.log('  [' + c.worker + '] ' + c.name + ' #' + (c.clanId || '?') + ' | jefe ' + c.leader + ' | ' + c.members.length + '/3 | ' + c.estado + (c.fallos.length ? ' | ' + c.fallos.join('; ') : ''));
