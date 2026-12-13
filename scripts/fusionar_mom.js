#!/usr/bin/env node
'use strict';
// Fusiona los .trabajo/mom_worker_*.json de la tanda actual con los resultados
// ya publicados en brutos_MOM_actions.json (acumulativo, sin duplicar ids).
// Objetivo: Intocable + mascotas + AGI alta; Oso / Perro-Lobo se marcan en la tabla.
const fs = require('fs');
const path = require('path');
const Kit = require(path.join(__dirname, 'kit.js'));

const ROOT = path.join(__dirname, '..');
const ART = path.join(ROOT, '.trabajo', 'artefactos');
const OUT_JSON = path.join(ROOT, 'brutos_MOM_actions.json');
const OUT_MD = path.join(ROOT, 'resumen_MOM_actions.md');
// GitHub rechaza archivos >100 MB. El archivo acumulativo crece ~1 KB por bruto;
// guardamos solo los últimos 30.000 (el histórico completo queda en los artefactos
// de Actions y en el dataset local).
const MAX_BRUTOS = Number(process.env.MAX_BRUTOS || 30000);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
function recalc(b) {
  const p = Array.isArray(b.perks100) ? b.perks100 : [];
  const pets = Array.isArray(b.pets100) ? b.pets100 : [];
  if (b.master === undefined) b.master = 'MOM';
  b.intocable = p.includes(13);
  b.implacable = p.includes(17);
  b.hercules = p.includes(0);
  b.oso = pets.includes(4);
  b.perro = pets.some(i => i <= 2);
  b.pantera = pets.includes(3);
  b.mascotas = pets.length || b.mascotas || 0;
  // Nivel exacto de oso (4) y pantera (3), hasta 1000.
  const ser = Kit.series(b.id, 1000);
  b.osoNivel = null;
  b.panteraNivel = null;
  for (let L = 1; L <= 1000; L++) {
    if (b.osoNivel === null && ser[L].pets.includes(4)) b.osoNivel = L;
    if (b.panteraNivel === null && ser[L].pets.includes(3)) b.panteraNivel = L;
    if (b.osoNivel !== null && b.panteraNivel !== null) break;
  }
  b.ambos = b.intocable && b.implacable;
  b.good = b.intocable && b.mascotas >= 1 && b.agi100 >= 45;
  b.excellent = b.intocable && b.mascotas >= 2 && b.agi100 >= 50;
  return b;
}

const files = walk(ART).filter(p => /mom_worker_[^\\/]*\.json$/i.test(p) && !/_tokens\.json$/i.test(p));
const workers = [];
const nuevos = [];
for (const f of files) {
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    workers.push({ worker: j.worker, ip: j.ip, created: j.created, cupo: !!j.cupo, errores: j.errores || [] });
    for (const b of (j.brutos || [])) nuevos.push({ ...b, worker: j.worker, ip: j.ip });
  } catch (e) {
    workers.push({ worker: '?', error: String(e && e.message || e), file: path.basename(f) });
  }
}
workers.sort((a, b) => String(a.worker).localeCompare(String(b.worker), 'es', { numeric: true }));

let previos = [];
try {
  if (fs.existsSync(OUT_JSON)) {
    const old = JSON.parse(fs.readFileSync(OUT_JSON, 'utf8'));
    previos = Array.isArray(old.brutos) ? old.brutos : [];
  }
} catch (e) { previos = []; }

const byId = new Map();
for (const b of previos) byId.set(String(b.id), b);
for (const b of nuevos) byId.set(String(b.id), b);
const brutos = [...byId.values()].map(recalc).slice(-MAX_BRUTOS);

const intocables = brutos.filter(b => b.intocable).sort((a, b) => (b.excellent - a.excellent) || (b.good - a.good) || (b.agi100 - a.agi100) || (b.mascotas - a.mascotas));
const buenos = brutos.filter(b => b.good || b.excellent);
const ambos = brutos.filter(b => b.ambos);
const data = {
  master: 'mixto',
  generated: new Date().toISOString(),
  total: brutos.length,
  sinMaestro: brutos.filter(b => !b.master).length,
  ultimaTanda: nuevos.length,
  intocables: intocables.length,
  ambos: ambos.length,
  buenos: buenos.length,
  excelentes: brutos.filter(b => b.excellent).length,
  hercules: brutos.filter(b => b.hercules).length,
  conOso: brutos.filter(b => b.oso).length,
  conPantera: brutos.filter(b => b.pantera).length,
  workers,
  brutos,
};
fs.writeFileSync(OUT_JSON, JSON.stringify(data, null, 2));

let md = '# Brutos — acumulado GitHub Actions\n\n';
md += 'Generado: ' + new Date().toISOString() + '\n\n';
md += '**Objetivo:** Intocable + mascotas + AGI alta al nivel 100. Se marca **Oso** y **Pantera (el “lobo”)** con el nivel en que se obtienen; Fuerza de Hércules = bonus.\n\n';
md += '**Ventana de retención:** últimos ' + MAX_BRUTOS + ' brutos (el histórico completo queda en los artefactos de Actions y en el dataset local).\n\n';
md += 'Las tandas nuevas se crean **sin maestro** (prefijo `SM_wN_`); las antiguas conservan MOM.\n\n';
md += '| Tanda | Creados | Intocables | Buenos | Excelentes |\n|---|---:|---:|---:|---:|\n';
md += '| Última (' + new Date().toISOString().slice(0, 16) + ') | ' + nuevos.length + ' | ' + nuevos.filter(b => b.intocable).length + ' | ' + nuevos.filter(b => b.good || b.excellent).length + ' | ' + nuevos.filter(b => b.excellent).length + ' |\n';
md += '| **Acumulado** | **' + brutos.length + '** | **' + intocables.length + '** | **' + buenos.length + '** | **' + data.excelentes + '** |\n\n';
md += 'Sin maestro: **' + data.sinMaestro + '** · Con Oso: **' + data.conOso + '** · Con Pantera: **' + data.conPantera + '** · Con F. Hércules: **' + data.hercules + '**\n\n';
md += '| Worker | IP | Creados esta tanda | Cupo agotado |\n|---:|---|---:|---|\n';
for (const w of workers) md += '| ' + w.worker + ' | `' + (w.ip || '?') + '` | ' + (w.created || '?') + ' | ' + (w.cupo ? 'sí' : 'no') + ' |\n';
md += '\n## Intocables (acumulado, por AGI y objetivo)\n\n';
if (!intocables.length) md += '_Ninguno._\n\n';
else {
  md += '| # | Bruto | Maestro | Worker | id | AGI100 | HP100 | Mascotas | Oso (nivel) | Pantera (nivel) | F. Hércules | Estado |\n|---:|---|---|---:|---:|---:|---:|---:|---|---|---|---|\n';
  intocables.forEach((b, i) => {
    const st = b.excellent ? '⭐ EXCELENTE' : b.good ? '✅ BUENO' : '';
    md += '| ' + (i + 1) + ' | ' + b.name + ' | ' + (b.master || '—') + ' | ' + (b.worker || '—') + ' | ' + b.id + ' | ' + b.agi100 + ' | ' + b.hp100 + ' | ' + b.mascotas + ' | ' + (b.oso ? 'sí (' + b.osoNivel + ')' : '—') + ' | ' + (b.pantera ? 'sí (' + b.panteraNivel + ')' : '—') + ' | ' + (b.hercules ? 'sí' : '—') + ' | ' + st + ' |\n';
  });
  md += '\n';
}
md += '## Mejor AGI al nivel 100\n\n';
md += '| # | Bruto | Worker | AGI100 | Mascotas | Intocable | Oso (nivel) | Pantera (nivel) |\n|---:|---|---:|---:|---:|---|---|---|\n';
brutos.slice().sort((a, b) => b.agi100 - a.agi100).slice(0, 15).forEach((b, i) => {
  md += '| ' + (i + 1) + ' | ' + b.name + ' | ' + (b.worker || '—') + ' | ' + b.agi100 + ' | ' + b.mascotas + ' | ' + (b.intocable ? 'sí' : '—') + ' | ' + (b.oso ? 'sí (' + b.osoNivel + ')' : '—') + ' | ' + (b.pantera ? 'sí (' + b.panteraNivel + ')' : '—') + ' |\n';
});
md += '\n> Los tokens se guardan cifrados en `tokens_MOM_actions.json.enc` (acumulativo).\n';
fs.writeFileSync(OUT_MD, md);
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
