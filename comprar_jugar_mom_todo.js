#!/usr/bin/env node
'use strict';
// Todos los MOM/GODS/GODS2 compran el maximo de combates extra que pueden hoy (hasta 3 = 300 monedas)
// y juegan TODOS los combates que les queden (extras comprados + sobrantes de recompensas)
// para subir de nivel. Si no llegan a 100 monedas, no compran.
// El resto de clanes de soporte NO compra extras: solo se entrena y reclama recompensas.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const DIR = __dirname;
const TOKENS = path.join(DIR, 'tokens_MOM_actions.json.enc');
const TODOS = path.join(DIR, 'reclamar_todos.json');
const LEGION = path.join(DIR, 'legion_500.json');
const OUT = path.join(DIR, 'comprar_jugar_mom_todo.json');
// Miembros actuales de GODS (817) y GODS2 (1561): mismo ciclo completo que MOM
// (10 diarios + 3 extras comprados + recompensa), sin torneo. Se leen del clan.
const CLANES_GODS = [817, 1561];
const PASS = process.env.ESTADO_PASS || '';
const MIN_COINS = Number(process.env.MOM_MIN_COINS || 700); // piso que se conserva despues de comprar extras
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function cargarListaNegra() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DIR, 'evitar_batallas.json'), 'utf8'));
    return new Set((j.nombres || []).map(x => String(x).toLowerCase()));
  } catch (e) { return new Set(); }
}
const LISTA_NEGRA = cargarListaNegra();
function cargarPropios() {
  const set = new Set();
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DIR, 'nuestros_brutos.json'), 'utf8'));
    for (const x of (j.nombres || [])) set.add(String(x).toLowerCase());
  } catch (e) {}
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DIR, 'evitar_batallas.json'), 'utf8'));
    for (const x of (j.propios || [])) set.add(String(x).toLowerCase());
  } catch (e) {}
  return set;
}
const MAX_REROLLS = Number(process.env.MAX_ARENA_REROLLS || 8);
const PROPIOS = cargarPropios();
function esRivalValido(r) {
  const n = String(r && r.name || '').toLowerCase();
  return !!n && !LISTA_NEGRA.has(n) && !PROPIOS.has(n);
}
let Kit = null;
try { Kit = require(path.join(DIR, 'kit.js')); } catch (e) { Kit = null; }
const POWER_CACHE = new Map();
function poderRival(r) {
  try {
    if (!Kit || r.id == null) return 0;
    const key = r.id + '@' + r.level;
    if (POWER_CACHE.has(key)) return POWER_CACHE.get(key);
    const s = Kit.stats(r.id, r.level);
    const score = s.agi * 3 + s.str * 2 + s.spd + s.hp * 0.1 + s.end * 0.1 +
      s.skillIds.length * 8 + s.pets.length * 6 + s.perks.length * 2 + s.weaponIds.length * 1.5;
    POWER_CACHE.set(key, score);
    return score;
  } catch (e) { return 0; }
}
function pickArenaRow(rows) {
  return (rows || []).find(esRivalValido) || null;
}
// Recorremos los sorteos de arena y elegimos al rival externo MÁS DÉBIL
// (menor nivel y, a igual nivel, menor poder estimado con el Kit).
async function buscarRival(name, token) {
  let best = null, bestPower = Infinity;
  for (let n = 0; n <= MAX_REROLLS; n++) {
    let pair;
    try { pair = await req('GET', 'arena/' + encodeURIComponent(name) + (n ? '?n=' + n : ''), null, token); }
    catch (e) { continue; }
    for (const row of ((pair.json && pair.json.rows) || [])) {
      if (!esRivalValido(row)) continue;
      const lv = Number(row.level) || 0;
      const bestLv = best ? (Number(best.level) || 0) : Infinity;
      if (lv < bestLv) {
        best = row; bestPower = poderRival(row);
      } else if (lv === bestLv) {
        const pw = poderRival(row);
        if (pw < bestPower) { best = row; bestPower = pw; }
      }
    }
    if (n < MAX_REROLLS) await sleep(80 + n * 25);
  }
  return best;
}
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' ' + s); }
function decryptTokens() {
  const raw = fs.readFileSync(TOKENS, 'utf8').replace(/\s+/g, '');
  const buf = Buffer.from(raw, 'base64');
  if (buf.slice(0, 8).toString('latin1') !== 'Salted__') throw new Error('Formato de tokens no esperado');
  const salt = buf.slice(8, 16), ct = buf.slice(16);
  const keyiv = crypto.pbkdf2Sync(PASS, salt, 200000, 48, 'sha256');
  const d = crypto.createDecipheriv('aes-256-cbc', keyiv.slice(0, 32), keyiv.slice(32, 48));
  return JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString('utf8'));
}
async function req(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers['X-Token'] = token;
  for (let a = 0; a < 4; a++) {
    let r;
    try { r = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(25000) }); }
    catch (e) { await sleep(1500 + a * 1000); continue; }
    const text = await r.text();
    let j = {};
    try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
    if (r.ok) return { status: r.status, json: j };
    if (r.status === 429 || r.status === 502 || r.status === 503) { await sleep(2500 + a * 1800); continue; }
    return { status: r.status, json: j };
  }
  throw new Error('sin respuesta');
}
const brute = async (name, token) => (await req('GET', 'brute/' + encodeURIComponent(name), null, token)).json.brute;
async function fightAll(name, token) {
  let b = await brute(name, token);
  if (!b) return { name, done: 0, error: 'sin brute' };
  const startFights = Number(b.fightsLeft) || 0;
  let done = 0;
  while (done < startFights) {
    const row = await buscarRival(name, token);
    if (!row) { log(name + ': sin rival externo en arena; salto combate'); break; }
    let start;
    try { start = await req('POST', 'fight/start', { name, opp: { name: row.name, level: row.level, look: row.look, real: true } }, token); } catch (e) { log(name + ': fight/start error ' + e.message); break; }
    if (!start.json.fightId) { log(name + ': sin fightId ' + JSON.stringify(start.json).slice(0, 100)); break; }
    try { await req('POST', 'fight/abandon', { fightId: start.json.fightId }, token); } catch (e) {}
    for (let i = 0; i < 5; i++) { try { const f = await req('GET', 'fight/' + encodeURIComponent(start.json.fightId), null, token); if (f.json.ended) break; } catch (e) {} await sleep(250); }
    done++;
    try { b = await brute(name, token); } catch (e) {}
    await sleep(1400 + Math.random() * 800);
  }
  try { b = await brute(name, token); } catch (e) {}
  return { name, done, total: startFights, level: b ? b.level : null, fightsLeft: b ? b.fightsLeft : null };
}
(async () => {
  if (!PASS) throw new Error('Falta ESTADO_PASS');
  const todos = JSON.parse(fs.readFileSync(TODOS, 'utf8'));
  const legSet = new Set(JSON.parse(fs.readFileSync(LEGION, 'utf8')).map(x => x.toLowerCase()));
  const names = todos.filter(x => !legSet.has(x.toLowerCase())); // MOM (50) + 5 GODS originales
  // Agregar a todos los miembros actuales de GODS y GODS2 (los promovidos que siguen en legion_500 no estaban)
  const seen = new Set(names.map(x => x.toLowerCase()));
  for (const clanId of CLANES_GODS) {
    try {
      const first = (await req('GET', 'clan/' + clanId + '?page=1')).json;
      const pages = first.pages || 1;
      for (let page = 1; page <= pages; page++) {
        const data = page === 1 ? first : (await req('GET', 'clan/' + clanId + '?page=' + page)).json;
        for (const row of data.rows || []) {
          if (!row || !row.name) continue;
          const k = String(row.name).toLowerCase();
          if (seen.has(k)) continue;
          seen.add(k); names.push(row.name);
        }
      }
    } catch (e) { log('No se pudo leer el clan ' + clanId + ' (GODS/GODS2): ' + e.message); }
  }
  const tokens = decryptTokens();
  for (const t of tokens) PROPIOS.add(String(t.name).toLowerCase());
  const map = new Map(tokens.map(t => [String(t.name).toLowerCase(), t.token]));
  const out = { generado: new Date().toISOString(), total: names.length, comprados: [], sinMonedas: [], jugadas: [], fail: [] };
  const save = () => fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  log('=== COMPRAR COMBATES EXTRA MOM/GODS (' + names.length + ') ===');
  for (const name of names) {
    const token = map.get(name.toLowerCase());
    if (!token) { out.fail.push({ name, fase: 'buy', why: 'sin token' }); continue; }
    try {
      const st = (await req('POST', 'coins/state', { name }, token)).json;
      const price = st.price || 100;
      const affordable = Math.floor(Math.max(0, (st.coins || 0) - MIN_COINS) / price);
      const n = Math.min(3, Number(st.canBuy) || 0, affordable);
      if (n >= 1) {
        const r = await req('POST', 'coins/buy', { name, n }, token);
        if (r.status !== 200) throw new Error('buy HTTP ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 100));
        const s = r.json;
        out.comprados.push({ name, n, costo: n * price, coinsAntes: st.coins, coinsDespues: s.coins, fightsLeft: s.fightsLeft, extra: s.extra, canBuy: s.canBuy, nivelAntes: st.level });
        log('COMPRA ' + name + ' (L' + st.level + '): +' + n + ' combate(s) por ' + (n * price) + ' -> coins ' + s.coins + ' | fightsLeft ' + s.fightsLeft);
      } else {
        out.sinMonedas.push({ name, coins: st.coins, level: st.level });
        log('SIN COMPRA ' + name + ': coins ' + st.coins + ' (piso ' + MIN_COINS + ' / canBuy ' + st.canBuy + ') | L' + st.level);
      }
    } catch (e) { out.fail.push({ name, fase: 'buy', why: e.message }); log('FALLO COMPRA ' + name + ': ' + e.message); }
    await sleep(300);
  }
  save();
  const totalComprados = out.comprados.reduce((a, x) => a + x.n, 0);
  const totalCosto = out.comprados.reduce((a, x) => a + x.costo, 0);
  log('=== COMPRAS: ' + out.comprados.length + ' brutos, ' + totalComprados + ' combates, ' + totalCosto + ' monedas | sin monedas ' + out.sinMonedas.length + ' | fail ' + out.fail.length + ' ===');
  const aJugar = names;
  let i = 0;
  async function worker() {
    while (true) {
      const idx = i++;
      if (idx >= aJugar.length) break;
      const name = aJugar[idx];
      try {
        const r = await fightAll(name, map.get(name.toLowerCase()));
        if (r.total > 0 || r.error) { out.jugadas.push(r); log('JUGADO ' + name + ': ' + r.done + '/' + r.total + ' | nivel ' + r.level + ' | quedan ' + r.fightsLeft); }
      } catch (e) { out.fail.push({ name, fase: 'play', why: e.message }); log('FALLO JUEGO ' + name + ': ' + e.message); }
      save();
    }
  }
  await Promise.all(Array.from({ length: 8 }, () => worker()));
  save();
  let coinsTotal = 0; const detalle = []; const lvSubidos = [];
  for (const name of names) {
    try {
      const st = (await req('POST', 'coins/state', { name }, map.get(name.toLowerCase()))).json;
      coinsTotal += st.coins || 0;
      const antes = out.comprados.find(x => x.name === name);
      detalle.push({ name, coins: st.coins, level: st.level, fightsLeft: st.fightsLeft, canBuy: st.canBuy });
      if (antes && antes.nivelAntes != null) lvSubidos.push(name + ' L' + antes.nivelAntes + '->' + st.level);
    } catch (e) {}
    await sleep(80);
  }
  out.estadoFinal = detalle;
  save();
  const ok = out.jugadas.filter(x => x.done === x.total).length;
  const totalJugados = out.jugadas.reduce((a, x) => a + (x.done || 0), 0);
  log('FIN: comprados ' + out.comprados.length + ' (' + totalComprados + ' combates, ' + totalCosto + ' monedas) | jugados ' + totalJugados + ' combates (' + ok + '/' + out.jugadas.length + ' brutos completos) | fail ' + out.fail.length);
  log('MONEDAS MOM/GODS restantes: ' + coinsTotal + ' | fightsLeft sum ' + detalle.reduce((a, x) => a + (x.fightsLeft || 0), 0));
  log('SUBIDAS DE NIVEL (' + lvSubidos.length + '): ' + lvSubidos.join(' | '));
})().catch(e => { log('ERROR FATAL: ' + e.message); process.exit(1); });
