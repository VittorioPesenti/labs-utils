#!/usr/bin/env node
'use strict';
// Crea N brutos bajo el maestro indicado en https://elbruto.my y calcula su futuro al nivel 100.
// Pensado para GitHub Actions: cada job (worker) sale con otra IP y su propio cupo.
// Salidas:
//   .trabajo/mom_worker_<id>.json          -> resultados SIN tokens (se puede publicar)
//   .trabajo/mom_worker_<id>_tokens.json   -> nombre + token (el workflow lo cifra)

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Kit = require(path.join(__dirname, 'scripts', 'kit.js'));

const API = 'https://elbruto.my/api/';
const WORKER = String(process.env.WORKER_ID || '1');
const COUNT = Math.max(1, Number(process.env.COUNT || 15));
const MASTER = process.env.MASTER || null; // null = sin maestro
const PREFIX = process.env.PREFIX || ('GUI_w' + WORKER + '_');
const COOLDOWN_MS = Number(process.env.COOLDOWN_MS || 5300);
const OUT_DIR = path.join(__dirname, '.trabajo');
const PLAIN = path.join(OUT_DIR, 'mom_worker_' + WORKER + '.json');
const TOKENS = path.join(OUT_DIR, 'mom_worker_' + WORKER + '_tokens.json');

const PERKS = ['Fuerza de Hércules','Agilidad felina','Golpe del rayo','Vitalidad','Inmortal','Maestro de Armas','Artes Marciales','6º sentido','Pugnaz','Tornado de golpes','Escudo','Armadura','Piel reforzada','Intocable','Sabotaje','Choque','Brazo fuerte','Implacable','Supervivencia'];
const PETS = ['perro A','perro B','perro C','pantera','oso'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function log(s) { console.log(s); }
function rand(seed) { let s = Math.abs(seed) + 131; return function (n) { s = s * 16807 % 2147483647; return (s & 0x3FFFFFFF) % n; }; }
function nameLook(name) {
  const n = String(name).toLowerCase(); let h = 0;
  for (let i = 0; i < n.length; i++) { const c = n.charCodeAt(i); h ^= c; h &= 16777215; h *= c; }
  const r = rand(h); r(1073741823);
  const out = [r(2), 0];
  for (let i = 0; i < 14; i++) out.push(r(100));
  return out.join(';');
}
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
function randomSuffix(len) { let s = ''; for (let i = 0; i < len; i++) s += ALPHABET[crypto.randomInt(0, ALPHABET.length)]; return s; }
async function req(method, p, body) {
  const r = await fetch(API + p, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const text = await r.text();
  let j = {};
  try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
  return { status: r.status, ok: r.ok, json: j };
}
function futureOf(id) {
  const ser = Kit.series(id, 1000);
  const s = ser[100];
  const has13 = s.perks.includes(13), has17 = s.perks.includes(17);
  let osoNivel = null, panteraNivel = null, intocableNivel = null, herculesNivel = null, agilidadNivel = null, implacableNivel = null;
  for (let L = 1; L <= 1000; L++) {
    const p = ser[L].perks, pets = ser[L].pets;
    if (osoNivel === null && pets.includes(4)) osoNivel = L;
    if (panteraNivel === null && pets.includes(3)) panteraNivel = L;
    if (intocableNivel === null && p.includes(13)) intocableNivel = L;
    if (herculesNivel === null && p.includes(0)) herculesNivel = L;
    if (agilidadNivel === null && p.includes(1)) agilidadNivel = L;
    if (implacableNivel === null && p.includes(17)) implacableNivel = L;
    if (osoNivel !== null && panteraNivel !== null && intocableNivel !== null && herculesNivel !== null && agilidadNivel !== null && implacableNivel !== null) break;
  }
  return {
    hp100: s.hp, str100: s.str, agi100: s.agi, spd100: s.spd, end100: s.end,
    perkIds100: s.perks.slice(), perkNames100: s.perks.map(i => PERKS[i] || ('#' + i)),
    petIds100: s.pets.slice(), petNames100: s.pets.map(i => PETS[i] || ('#' + i)),
    intocable: has13, implacable: has17, ambos: has13 && has17, mascotas: s.pets.length,
    hercules: s.perks.includes(0),
    oso: s.pets.includes(4), perro: s.pets.some(i => i <= 2), pantera: s.pets.includes(3),
    osoNivel, panteraNivel, intocableNivel, herculesNivel, agilidadNivel, implacableNivel,
    good: has13 && s.pets.length >= 1 && s.agi >= 45,
    excellent: has13 && s.pets.length >= 2 && s.agi >= 50,
  };
}
async function getIp() {
  try { const r = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(8000) }); const j = await r.json(); return j.ip || '?'; }
  catch (e) { return '?'; }
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const ip = await getIp();
  const plain = { worker: WORKER, master: MASTER, ip, started: new Date().toISOString(), countTarget: COUNT, created: 0, cupo: false, errores: [], brutos: [] };
  const tokens = [];
  log('Worker ' + WORKER + ' | IP ' + ip + ' | objetivo ' + COUNT + (MASTER ? ' bajo ' + MASTER : ' sin maestro'));

  let cooldownUntil = 0;
  let attempts = 0;
  while (plain.created < COUNT && attempts < COUNT * 4) {
    attempts++;
    if (plain.cupo) break;
    // nombre libre
    let name = '', free = false;
    for (let t = 0; t < 25; t++) {
      name = PREFIX + randomSuffix(6);
      try {
        const c = await req('GET', 'name/' + encodeURIComponent(name));
        if (c.ok && c.json.valid && c.json.free) { free = true; break; }
      } catch (e) { /* reintento */ }
    }
    if (!free) { plain.errores.push('sin nombre libre'); break; }
    const look = nameLook(name);
    let res = null;
    for (let intento = 0; intento < 4; intento++) {
      const d = cooldownUntil - Date.now(); if (d > 0) await sleep(d);
      try { res = await req('POST', 'create', { name, look, master: MASTER, clone: null }); }
      catch (e) { plain.errores.push('red: ' + e.message); await sleep(2500); continue; }
      cooldownUntil = Date.now() + COOLDOWN_MS;
      if (res.ok) break;
      if (res.json && res.json.human) { plain.errores.push('verificación humana'); plain.cupo = true; break; }
      if (res.status === 429) {
        const msg = res.json.error || '';
        if (/Demasiados Brutos creados|Hoy ya se crearon muchos/i.test(msg)) {
          plain.cupo = true; plain.errores.push(msg); log('Cupo agotado: ' + msg); break;
        }
        const m = /Espera\s+(\d+)\s*s/i.exec(msg);
        await sleep((m ? Number(m[1]) : 5) * 1000 + 500);
        cooldownUntil = 0;
        continue;
      }
      if (res.status === 409) { plain.errores.push('nombre ocupado: ' + name); break; }
      plain.errores.push('HTTP ' + res.status + ': ' + (res.json.error || '')); await sleep(1500); break;
    }
    if (!res || !res.ok) continue;
    const b = res.json.brute, token = res.json.token || null;
    const f = futureOf(b.id);
    plain.brutos.push({
      name: b.name, id: b.id, master: b.master || null, level: b.level || 1, created: new Date().toISOString(),
      agi100: f.agi100, hp100: f.hp100, str100: f.str100, spd100: f.spd100, end100: f.end100,
      perks100: f.perkIds100, perkNames100: f.perkNames100,
      pets100: f.petIds100, petNames100: f.petNames100,
      intocable: f.intocable, implacable: f.implacable, ambos: f.ambos, mascotas: f.mascotas,
      hercules: f.hercules, oso: f.oso, perro: f.perro, pantera: f.pantera,
      osoNivel: f.osoNivel, panteraNivel: f.panteraNivel,
      intocableNivel: f.intocableNivel, herculesNivel: f.herculesNivel, agilidadNivel: f.agilidadNivel, implacableNivel: f.implacableNivel,
      good: f.good, excellent: f.excellent,
    });
    if (token) tokens.push({ name: b.name, token });
    plain.created++;
    const tag = f.excellent ? ' *** EXCELENTE ***' : f.good ? ' *** BUENO ***' : f.ambos ? ' (ambos)' : '';
    log('[' + plain.created + '/' + COUNT + '] ' + b.name + ' id=' + b.id + ' AGI100=' + f.agi100 + ' mascotas=' + f.mascotas +
      ' Intocable=' + (f.intocable ? 'sí' : 'no') + ' Oso=' + (f.oso ? 'sí(' + f.osoNivel + ')' : 'no') + ' Pantera=' + (f.pantera ? 'sí(' + f.panteraNivel + ')' : 'no') + tag);
  }
  plain.finished = new Date().toISOString();
  fs.writeFileSync(PLAIN, JSON.stringify(plain, null, 2));
  fs.writeFileSync(TOKENS, JSON.stringify(tokens, null, 2));
  const buenos = plain.brutos.filter(b => b.good || b.excellent);
  log('Worker ' + WORKER + ': creados ' + plain.created + '/' + COUNT + ', cupo=' + plain.cupo + ', buenos=' + buenos.length);
  // Resumen para GitHub Actions (sin tokens)
  if (process.env.GITHUB_STEP_SUMMARY) {
    let md = '### Worker ' + WORKER + ' — IP ' + ip + '\n\n';
    md += '- Creados: **' + plain.created + '** / ' + COUNT + (plain.cupo ? ' (cupo agotado)' : '') + '\n';
    md += '- Con Intocable+Implacable al 100: **' + plain.brutos.filter(b => b.ambos).length + '**\n';
    md += '- Buenos (ambos + mascota + AGI≥45): **' + buenos.length + '**\n\n';
    if (plain.brutos.length) {
      md += '| Bruto | id | AGI100 | Mascotas | Intocable | Oso | Pantera |\n|---|---:|---:|---:|---|---|---|\n';
      plain.brutos.slice().sort((a, b) => (b.excellent - a.excellent) || (b.good - a.good) || (b.agi100 - a.agi100)).forEach(b => {
        md += '| ' + b.name + ' | ' + b.id + ' | ' + b.agi100 + ' | ' + b.mascotas + ' | ' + (b.intocable ? 'sí' : '—') + ' | ' + (b.oso ? 'sí (' + b.osoNivel + ')' : '—') + ' | ' + (b.pantera ? 'sí (' + b.panteraNivel + ')' : '—') + ' |\n';
      });
    }
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
  }
})();
