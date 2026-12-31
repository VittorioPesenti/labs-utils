#!/usr/bin/env node
'use strict';
// Fusiona los resultados planos (sin tokens) de los workers de una tanda FURY_ en
// fury_candidatos.json (acumulativo, publico y sin secretos) y genera fury_top.json
// + append a fury_top_historial.json. Los tokens se manejan aparte y van cifrados.
const fs = require('fs');
const path = require('path');
const Kit = require(path.join(__dirname, 'kit.js'));
const ROOT = path.join(__dirname, '..');
const ART = path.join(ROOT, '.trabajo', 'artefactos');
const TAG_FILE = process.env.TAG_FILE || 'fury';
const TAG_NAME = process.env.TAG_NAME || 'FURY_';
const CAND = path.join(ROOT, TAG_FILE + '_candidatos.json');
const TOP = path.join(ROOT, TAG_FILE + '_top.json');
const HIST = path.join(ROOT, TAG_FILE + '_top_historial.json');
const RUN_ID = process.env.GITHUB_RUN_ID || ('local-' + Date.now());

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
const files = walk(ART).filter(f => /^mom_worker_\d+\.json$/.test(path.basename(f)));
if (!files.length) { console.error('No hay resultados de workers en ' + ART); process.exit(1); }

let doc = { tag: TAG_NAME, actualizado: null, total: 0, tandas: [], brutos: [] };
doc.tag = TAG_NAME;
if (fs.existsSync(CAND)) {
  try { doc = JSON.parse(fs.readFileSync(CAND, 'utf8')); } catch (e) { console.error('No pude leer fury_candidatos.json: ' + e.message); process.exit(1); }
}
if (!Array.isArray(doc.brutos)) doc.brutos = [];
if (!Array.isArray(doc.tandas)) doc.tandas = [];
let excluidos = new Set();
try {
  const exPath = path.join(ROOT, TAG_FILE + '_excluidos.json');
  if (fs.existsSync(exPath)) { const arr = JSON.parse(fs.readFileSync(exPath, 'utf8')); if (Array.isArray(arr)) excluidos = new Set(arr.map(x => String(x).toLowerCase())); }
} catch (e) { console.error('aviso leyendo excluidos: ' + e.message); }

// Backfill: enriquecer registros antiguos que no tenian los campos nuevos (Vitalidad/Rayo/Herc/Agi/supers100)
let backfilled = 0;
for (const b of doc.brutos) {
  if (b.vitalidad === undefined || b.golpeRayo === undefined || b.supers100 === undefined || b.perks100Count === undefined || b.herculesNivel === undefined || b.agilidadNivel === undefined || b.inmortalNivel === undefined) {
    if (b.id == null) continue;
    const oldTanda = b.tanda;
    try { const e = enrich(b, b.worker); e.tanda = oldTanda; Object.assign(b, e); backfilled++; } catch (e) { console.error('backfill fallo ' + b.name + ': ' + e.message); }
  }
}
if (backfilled) console.log('backfill aplicado a ' + backfilled + ' registros previos');

const byName = new Map(doc.brutos.map(b => [String(b.name).toLowerCase(), b]));
const byId = new Map(doc.brutos.map(b => [String(b.id), b]));

function enrich(b, worker) {
  const ser = Kit.series(Number(b.id), 1000);
  const s200 = ser[200], s1000 = ser[1000];
  let intL = null, impL = null, inmortalL = null, golpeRayoL = null, vitalidadL = null, hercL = null, agiL = null;
  for (let L = 1; L <= 1000; L++) {
    const p = ser[L].perks;
    if (intL === null && p.includes(13)) intL = L;
    if (impL === null && p.includes(17)) impL = L;
    if (inmortalL === null && p.includes(4)) inmortalL = L;
    if (golpeRayoL === null && p.includes(2)) golpeRayoL = L;
    if (vitalidadL === null && p.includes(3)) vitalidadL = L;
    if (hercL === null && p.includes(0)) hercL = L;
    if (agiL === null && p.includes(1)) agiL = L;
  }
  const bothAt = (intL !== null && impL !== null) ? Math.max(intL, impL) : null;
  const s100 = ser[100];
  return {
    ...b,
    worker: worker != null ? worker : b.worker,
    tanda: RUN_ID,
    // Enriquecimiento determinista con Kit (sin tokens)
    intocableNivel: intL,
    implacableNivel: impL,
    bothAt,
    ambos1000: bothAt !== null,
    inmortalNivel: inmortalL,
    inmortal: inmortalL !== null,
    sinInmortal: inmortalL === null,
    golpeRayoNivel: golpeRayoL,
    golpeRayo: golpeRayoL !== null,
    sinGolpeRayo: golpeRayoL === null,
    vitalidadNivel: vitalidadL,
    vitalidad: vitalidadL !== null,
    herculesNivel: hercL,
    hercules: hercL !== null,
    agilidadNivel: agiL,
    agilidad: agiL !== null,
    supers100: s100.skillIds.length,
    perks100Count: s100.perks.length,
    agi200: s200.agi, hp200: s200.hp, str200: s200.str, spd200: s200.spd, end200: s200.end,
    agi1000: s1000.agi,
  };
}

let added = 0, dups = 0;
for (const f of files) {
  let j;
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { console.error('JSON invalido ' + f + ': ' + e.message); continue; }
  for (const b of (j.brutos || [])) {
    if (!b || !b.name || !b.id) continue;
    const key = String(b.name).toLowerCase();
    if (byName.has(key) || byId.has(String(b.id))) { dups++; continue; }
    const nb = enrich(b, j.worker);
    byName.set(key, nb); byId.set(String(nb.id), nb); doc.brutos.push(nb); added++;
  }
}
const yaTanda = doc.tandas.some(t => String(t.runId) === String(RUN_ID));
if (!yaTanda) doc.tandas.push({ runId: RUN_ID, at: new Date().toISOString(), workers: files.length, creados: added, cupos: files.filter(f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')).cupo; } catch (e) { return false; } }).length });

function conteos(brutos) {
  const c = {
    total: brutos.length,
    intocable100: 0, implacable100: 0, ambos100: 0, ambos1000: 0,
    good: 0, excellent: 0, mascotas2: 0, conOso: 0, conPantera: 0, hercules: 0,
    conInmortal: 0, sinInmortal: 0, conVitalidad: 0, sinGolpeRayo: 0,
    conHercules: 0, conAgilidad: 0,
    objetivoVitalidadSinRayo: 0, objetivoCompleto: 0,
    perfilAgi: 0, perfilAgiAmbos: 0, perfilAgiAmbosSinInmortal: 0,
    perfilCerca: 0, perfilCercaAmbos: 0, perfilCercaAmbosSinInmortal: 0,
  };
  let maxAgi100 = 0, maxAgi200 = 0;
  for (const b of brutos) {
    const sinInmortal = !b.inmortal;
    if (b.inmortal) c.conInmortal++; else c.sinInmortal++;
    if (b.vitalidad) c.conVitalidad++;
    if (!b.golpeRayo) c.sinGolpeRayo++;
    if (b.herculesNivel != null) c.conHercules++;
    if (b.agilidadNivel != null) c.conAgilidad++;
    if (b.agi100 >= 80 && b.agi200 >= 150 && b.bothAt != null && !b.inmortal && b.vitalidad && !b.golpeRayo) c.objetivoVitalidadSinRayo++;
    if (b.agi100 >= 80 && b.agi200 >= 150 && b.bothAt != null && !b.inmortal && b.vitalidad && !b.golpeRayo && b.herculesNivel != null && b.agilidadNivel != null && (b.mascotas || 0) >= 2 && (b.supers100 || 0) >= 4) c.objetivoCompleto++;
    if (b.intocable) c.intocable100++;
    if (b.implacable) c.implacable100++;
    if (b.ambos) c.ambos100++;
    if (b.bothAt !== null && b.bothAt !== undefined) c.ambos1000++;
    const tieneAmbos = b.bothAt !== null && b.bothAt !== undefined;
    if (b.agi100 >= 80 && b.agi200 >= 150) { c.perfilAgi++; if (tieneAmbos) c.perfilAgiAmbos++; if (tieneAmbos && sinInmortal) c.perfilAgiAmbosSinInmortal++; }
    if (b.agi100 >= 78 && b.agi200 >= 148) { c.perfilCerca++; if (tieneAmbos) c.perfilCercaAmbos++; if (tieneAmbos && sinInmortal) c.perfilCercaAmbosSinInmortal++; }
    if (b.good) c.good++;
    if (b.excellent) c.excellent++;
    if ((b.mascotas || 0) >= 2) c.mascotas2++;
    if (b.oso) c.conOso++;
    if (b.pantera) c.conPantera++;
    if (b.hercules) c.hercules++;
    if ((b.agi100 || 0) > maxAgi100) maxAgi100 = b.agi100;
    if ((b.agi200 || 0) > maxAgi200) maxAgi200 = b.agi200;
  }
  c.maxAgi100 = maxAgi100; c.maxAgi200 = maxAgi200;
  return c;
}
function compact(b) {
  return {
    name: b.name, id: b.id, agi100: b.agi100, agi200: b.agi200, agi1000: b.agi1000,
    str100: b.str100, spd100: b.spd100, hp100: b.hp100, mascotas: b.mascotas,
    intocable: !!b.intocable, implacable: !!b.implacable, ambos: !!b.ambos, bothAt: b.bothAt ?? null,
    intocableNivel: b.intocableNivel ?? null, implacableNivel: b.implacableNivel ?? null,
    inmortal: !!b.inmortal, inmortalNivel: b.inmortalNivel ?? null,
    vitalidad: !!b.vitalidad, vitalidadNivel: b.vitalidadNivel ?? null,
    golpeRayo: !!b.golpeRayo, golpeRayoNivel: b.golpeRayoNivel ?? null,
    hercules: !!b.hercules, herculesNivel: b.herculesNivel ?? null,
    agilidad: !!b.agilidad, agilidadNivel: b.agilidadNivel ?? null,
    supers100: b.supers100 ?? null, perks100Count: b.perks100Count ?? null,
    oso: !!b.oso, pantera: !!b.pantera, perro: !!b.perro,
    good: !!b.good, excellent: !!b.excellent,
  };
}
function scoreCombo(b) {
  return (b.agi100 || 0) * 6 + (b.agi200 || 0) * 0.4 + ((b.bothAt !== null && b.bothAt !== undefined) ? 150 : 0)
    + (b.intocable ? 30 : 0) + (b.implacable ? 25 : 0) + (b.excellent ? 25 : 0) + (b.good ? 10 : 0)
    + ((b.mascotas || 0) * 8) + (b.oso ? 10 : 0) + (b.pantera ? 6 : 0) + (b.hercules ? 5 : 0);
}
function scoreDeseo(b) {
  if (b.inmortal) return -1e9;
  let s = (b.agi100 || 0) * 4 + (b.agi200 || 0) * 1.0 + (b.agi1000 || 0) * 0.1;
  if (b.bothAt != null) { s += 160; if (b.bothAt <= 200) s += 60; else if (b.bothAt <= 400) s += 30; else if (b.bothAt > 700) s -= 30; }
  if (b.herculesNivel != null) s += 25;
  if (b.agilidadNivel != null) s += 15;
  if (b.vitalidad) s += 20;
  if (b.golpeRayo) s -= 50;
  s += (b.mascotas || 0) * 10 + (b.supers100 || 0) * 8 + (b.perks100Count || 0) * 3;
  return s;
}
doc.brutos.forEach(b => { b.comboScore = scoreCombo(b); b.deseoScore = scoreDeseo(b); });
doc.brutos.sort((a, b) => b.comboScore - a.comboScore || b.agi100 - a.agi100 || String(a.name).localeCompare(String(b.name)));
doc.actualizado = new Date().toISOString();
doc.total = doc.brutos.length;
doc.conteos = conteos(doc.brutos);
fs.writeFileSync(CAND, JSON.stringify(doc, null, 2));

const byCombo = doc.brutos.slice().sort((a, b) => b.comboScore - a.comboScore);
const byAgi100 = doc.brutos.slice().sort((a, b) => (b.agi100 - a.agi100) || (b.agi200 - a.agi200) || (b.mascotas - a.mascotas));
const byAgi200 = doc.brutos.slice().sort((a, b) => (b.agi200 - a.agi200) || (b.agi100 - a.agi100));
const bothAll = doc.brutos.filter(b => b.bothAt !== null && b.bothAt !== undefined);
const bothByAgi = bothAll.slice().sort((a, b) => (b.agi100 - a.agi100) || (b.agi200 - a.agi200) || (b.mascotas - a.mascotas));
const perfilAgi = doc.brutos.filter(b => b.agi100 >= 80 && b.agi200 >= 150).sort((a, b) => ((b.bothAt != null) - (a.bothAt != null)) || (b.agi100 - a.agi100) || (b.agi200 - a.agi200));
const objetivoVit = doc.brutos.filter(b => b.agi100 >= 80 && b.agi200 >= 150 && b.bothAt != null && !b.inmortal && b.vitalidad && !b.golpeRayo).sort((a, b) => b.agi100 - a.agi100 || b.agi200 - a.agi200);
const objetivoFull = doc.brutos.filter(b => b.agi100 >= 80 && b.agi200 >= 150 && b.bothAt != null && !b.inmortal && b.vitalidad && !b.golpeRayo && b.herculesNivel != null && b.agilidadNivel != null && (b.mascotas || 0) >= 2 && (b.supers100 || 0) >= 4).sort((a, b) => b.agi100 - a.agi100 || b.agi200 - a.agi200);
const perfilCerca = doc.brutos.filter(b => b.agi100 >= 78 && b.agi200 >= 148).sort((a, b) => ((b.bothAt != null) - (a.bothAt != null)) || (b.agi100 - a.agi100) || (b.agi200 - a.agi200));
const top = {
  actualizado: doc.actualizado, total: doc.total, conteos: doc.conteos,
  top_combo: byCombo.slice(0, 25).map(compact),
  top_agi100: byAgi100.slice(0, 25).map(compact),
  top_agi200: byAgi200.slice(0, 25).map(compact),
  top_ambos1000: bothAll.slice(0, 25).map(compact),
  top_agi100_ambos: bothByAgi.slice(0, 25).map(compact),
  top_agi100_ambos80: bothByAgi.filter(b => b.agi100 >= 80).slice(0, 25).map(compact),
  top_perfil_agi: perfilAgi.slice(0, 25).map(compact),
  top_perfil_agi_ambos: perfilAgi.filter(b => b.bothAt != null && b.bothAt !== undefined).slice(0, 25).map(compact),
  top_perfil_agi_ambos_sin_inmortal: perfilAgi.filter(b => b.bothAt != null && b.bothAt !== undefined && !b.inmortal).slice(0, 25).map(compact),
  top_objetivo_vitalidad_sin_rayo: objetivoVit.slice(0, 25).map(compact),
  top_objetivo_completo: objetivoFull.slice(0, 25).map(compact),
  top_cerca_agi: perfilCerca.slice(0, 25).map(compact),
  top_cerca_agi_ambos: perfilCerca.filter(b => b.bothAt != null && b.bothAt !== undefined).slice(0, 25).map(compact),
  top_cerca_agi_ambos_sin_inmortal: perfilCerca.filter(b => b.bothAt != null && b.bothAt !== undefined && !b.inmortal).slice(0, 25).map(compact),
  top_excelentes: doc.brutos.filter(b => b.excellent).slice(0, 25).map(compact),
  top_good: doc.brutos.filter(b => b.good).slice(0, 25).map(compact),
  excluidos: [...excluidos],
  top_fresh: doc.brutos.filter(b => !excluidos.has(String(b.name).toLowerCase()) && !b.inmortal)
    .sort((a, b) => (scoreDeseo(b) - scoreDeseo(a)) || ((b.agi200 || 0) - (a.agi200 || 0)) || ((b.agi100 || 0) - (a.agi100 || 0)))
    .slice(0, 25).map(b => ({ ...compact(b), deseoScore: Math.round(scoreDeseo(b) * 10) / 10 })),
};
fs.writeFileSync(TOP, JSON.stringify(top, null, 2));

let hist = [];
if (fs.existsSync(HIST)) { try { hist = JSON.parse(fs.readFileSync(HIST, 'utf8')); if (!Array.isArray(hist)) hist = []; } catch (e) { hist = []; } }
hist.push({ at: doc.actualizado, runId: RUN_ID, total: doc.total, conteos: doc.conteos, top_combo: byCombo.slice(0, 10).map(compact) });
fs.writeFileSync(HIST, JSON.stringify(hist, null, 2));

console.log(TAG_NAME + ' fusion: workers=' + files.length + ' nuevos=' + added + ' duplicados=' + dups + ' total=' + doc.total);
console.log('conteos=' + JSON.stringify(doc.conteos));
console.log('TOP3 combo=' + byCombo.slice(0, 3).map(b => b.name + '(AGI100 ' + b.agi100 + ', AGI200 ' + b.agi200 + ', pets ' + b.mascotas + ', ambos@' + (b.bothAt ?? '-') + ')').join(' | '));
