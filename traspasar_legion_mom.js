#!/usr/bin/env node
'use strict';
// Traspaso de monedas LEGION -> MOM/GODS con duelos con apuesta.
// Reparto "al mas pobre primero" con proteccion de los MOM/GODS debiles:
//   FASE A (fragiles): los MOM/GODS con poco saldo y nivel bajo (GUI_w3_ia7ze4, GUI_w5_f57xel, KIK_w19_dfplg2)
//      suben apostando 10 (apuesta minima, estilo timido) contra el LEGION mas debil segun un modelo
//      logistico de probabilidad de victoria (entrenado con los duelos reales de anoche).
//   FASE B (resto): siempre el MOM/GODS mas pobre; apuesta <= 20% de su saldo; meta 600 por bruto
//      (asi, tras comprar los 3 combates extra de 300, todos quedan con >= 300 monedas).
//      Mientras un bruto esta bajo 600 se elige el rival mas debil; cuando ya llego a 600 (sobrante)
//      se gasta el mas fuerte para reservar los debiles.
// Reglas: apuesta minima 10; el MOM/GODS debe tener >= apuesta para aceptar; si gana MOM suma la
// apuesta, si pierde la resta; el LEGION puede quedar en 0 (si gana, suma la apuesta a su saldo).
// Un duelo a la vez, pausa de 3.5 s. Guarda progreso tras cada duelo.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const DIR = __dirname;
const TOKENS = path.join(DIR, 'tokens_MOM_actions.json.enc');
const LEGIONFILE = path.join(DIR, 'legion_500.json');
const TODOSFILE = path.join(DIR, 'reclamar_todos.json');
const STATSFILE = path.join(DIR, 'stats_555.json');
const OUT = path.join(DIR, 'traspaso_monedas.json');
const PASS = process.env.ESTADO_PASS || '';
const DELAY = Number(process.env.TRASPASO_DELAY || 3500);
const MAX_DUELOS = Number(process.env.TRASPASO_MAX_DUELOS || 2600);
const MIN_STAKE = 10;
const META = 600;
const PROT = 150; // bajo este saldo: apuesta fija de 10 y rival mas debil
const FRAGILES = ['GUI_w3_ia7ze4', 'GUI_w5_f57xel', 'KIK_w19_dfplg2'];
// Modelo logistico P(gana LEGION) segun [dNivel, dHp/100, dStr/10, dAgi/20, dSpd/15, dEnd/15, dPerks/5] = MOM - LEGION
const MODEL = { intercept: 1.9484424992048528, coefs: [-0.3652486707133318, 0.001301645093970982, -0.08635330178880614, -0.35437813419771075, -0.2426255754328875, 0.0011714805845743767, -0.4362587567669221] };
const DEF_STATS = [340, 40, 55, 28, 25, 12];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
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
    catch (e) { await sleep(2500 + a * 1500); continue; }
    const text = await r.text();
    let j = {};
    try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
    if (r.ok) return { status: r.status, json: j };
    if (r.status === 429 || r.status === 502 || r.status === 503) { await sleep(3500 + a * 2000); continue; }
    return { status: r.status, json: j };
  }
  throw new Error('sin respuesta');
}
(async () => {
  if (!PASS) throw new Error('Falta ESTADO_PASS');
  const legNames = JSON.parse(fs.readFileSync(LEGIONFILE, 'utf8'));
  const legSet = new Set(legNames.map(x => String(x).toLowerCase()));
  const todos = JSON.parse(fs.readFileSync(TODOSFILE, 'utf8'));
  const momNames = todos.filter(x => !legSet.has(String(x).toLowerCase()));
  const STATS = JSON.parse(fs.readFileSync(STATSFILE, 'utf8'));
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const statsOf = (n) => { const a = STATS[n] || DEF_STATS; return { h: a[0], s: a[1], a: a[2], p: a[3], e: a[4], k: a[5] }; };
  const pLeg = (mn, ml, ln, ll) => {
    const m = statsOf(mn), l = statsOf(ln);
    const f = [ml - ll, (m.h - l.h) / 100, (m.s - l.s) / 10, (m.a - l.a) / 20, (m.p - l.p) / 15, (m.e - l.e) / 15, (m.k - l.k) / 5];
    let z = MODEL.intercept; for (let j = 0; j < 7; j++) z += f[j] * MODEL.coefs[j];
    return 1 / (1 + Math.exp(-z));
  };
  async function stateOf(n) {
    const t = map.get(n.toLowerCase());
    if (!t) throw new Error('sin token ' + n);
    return (await req('POST', 'coins/state', { name: n }, t)).json;
  }
  async function scan(names) {
    const res = new Map(); let i = 0;
    async function w() {
      while (true) {
        const k = i++; if (k >= names.length) break;
        const n = names[k];
        for (let a = 0; a < 4; a++) {
          try { const s = await stateOf(n); res.set(n, { name: n, coins: s.coins || 0, level: s.level || 0 }); break; }
          catch (e) { await sleep(1200 + a * 900); if (a === 3) res.set(n, { name: n, error: e.message }); }
        }
        await sleep(20);
      }
    }
    await Promise.all([w(), w(), w(), w()]);
    return res;
  }
  log('=== TRASPASO LEGION -> MOM/GODS (al mas pobre primero + proteccion fragiles; meta ' + META + ') ===');
  const START_WAIT_S = Number(process.env.START_WAIT_S || 0);
  if (START_WAIT_S > 0) { log('Esperando ' + START_WAIT_S + 's para enfriar el limite de retos...'); await sleep(START_WAIT_S * 1000); }
  const momScan = await scan(momNames);
  const legScan = await scan(legNames);
  const mom = new Map(), leg = new Map();
  for (const n of momNames) { const x = momScan.get(n) || {}; mom.set(n, { name: n, coins: x.coins || 0, level: x.level || 0 }); }
  for (const n of legNames) { const x = legScan.get(n) || {}; leg.set(n, { name: n, coins: x.coins || 0, level: x.level || 0, bloqueadoHasta: 0, turnoOk: 0 }); }
  const momTotal0 = [...mom.values()].reduce((a, x) => a + x.coins, 0);
  const legTotal0 = [...leg.values()].reduce((a, x) => a + x.coins, 0);
  log('Inicial: MOM ' + momTotal0 + ' monedas (' + mom.size + ') | LEGION ' + legTotal0 + ' en ' + [...leg.values()].filter(x => x.coins >= MIN_STAKE).length + ' brutos');
  const out = { generado: new Date().toISOString(), meta: META, inicial: { momTotal: momTotal0, legTotal: legTotal0 }, duelos: [], fail: [], fases: {}, final: {} };
  const save = () => fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  save();

  let momWins = 0, legWins = 0, fails = 0, nDuelo = 0;
  const sleepD = () => sleep(DELAY + Math.floor(Math.random() * 400));
  // El servidor limita los retos seguidos POR BRUTO: HTTP 429 "Demasiados retos seguidos; espera un poco."
  // Ante 429 se marca ESE LEGION como bloqueado un rato y se elige otro (no se insiste con el mismo).
  async function retar(L, target, stake) {
    for (let a = 0; a < 4; a++) {
      let r;
      try {
        r = await fetch(API + 'coins/challenge', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Token': map.get(L.name.toLowerCase()) }, body: JSON.stringify({ name: L.name, to: target.name, stake }), signal: AbortSignal.timeout(25000) });
      } catch (e) { await sleep(2500 + a * 1500); continue; }
      const txt = await r.text();
      let j = {}; try { j = txt ? JSON.parse(txt) : {}; } catch (e) { j = { error: txt }; }
      if (r.status === 200) return j;
      if (r.status === 429) { const err = new Error('429 retos: ' + (j.error || '')); err.rate = true; throw err; }
      if (r.status === 409 && String(j.error || '').includes('reto pendiente')) {
        // habia un reto pendiente viejo de este LEGION hacia este MOM: lo cancelo y salto a otro LEGION
        try {
          const sl = await stateOf(L.name);
          const x = (sl.outgoing || []).find(o => String(o.rival || '').toLowerCase() === target.name.toLowerCase() && (!o.status || o.status === 'pending'));
          if (x) await req('POST', 'coins/cancel', { name: L.name, id: x.id }, map.get(L.name.toLowerCase()));
        } catch (e2) {}
        const err = new Error('409 reto pendiente viejo -> cancelado, salto LEGION'); err.skip = true; throw err;
      }
      if (r.status === 502 || r.status === 503) { await sleep(4000 + a * 2000); continue; }
      throw new Error('challenge HTTP ' + r.status + ' ' + JSON.stringify(j).slice(0, 100));
    }
    throw new Error('challenge sin respuesta tras reintentos de red');
  }
  async function jugar(target, L, stake, extra) {
    const legLow = target.coins < PROT;
    let incId = null;
    try {
      const ch = await retar(L, target, stake);
      if (!ch) throw new Error('challenge sin respuesta');
      let inc = null;
      for (let k = 0; k < 6 && !inc; k++) {
        await sleep(k === 0 ? 450 : 700);
        const ms = await stateOf(target.name);
        inc = (ms.incoming || []).find(x => String(x.rival || '').toLowerCase() === L.name.toLowerCase() && (!x.status || x.status === 'pending'));
      }
      if (!inc) throw new Error('no llego reto a ' + target.name);
      incId = inc.id;
      const ans = await req('POST', 'coins/answer', { name: target.name, id: inc.id, accept: true }, map.get(target.name.toLowerCase()));
      if (ans.status !== 200) throw new Error('answer HTTP ' + ans.status + ' ' + JSON.stringify(ans.json).slice(0, 100));
      let winner = null;
      try { const d = await req('GET', 'coins/duel?id=' + encodeURIComponent(inc.id), null, map.get(target.name.toLowerCase())); winner = d.json.winner || null; } catch (e) {}
      await sleep(200);
      const sl = await stateOf(L.name);
      const sm = await stateOf(target.name);
      L.coins = sl.coins || 0; L.level = sl.level || L.level;
      target.coins = sm.coins || 0; target.level = sm.level || target.level;
      nDuelo++;
      L.turnoOk = nDuelo + 6; // no reutilizar el mismo LEGION en los proximos 6 retos
      if (winner === target.name) momWins++; else if (winner === L.name) legWins++;
      out.duelos.push({ n: nDuelo, fase: extra.fase, leg: L.name, mom: target.name, stake, winner, legCoins: L.coins, momCoins: target.coins });
      if (winner === L.name || nDuelo % 20 === 0 || target.coins >= META || target.coins < MIN_STAKE || extra.forzar) {
        const vals = [...mom.values()].map(x => x.coins).sort((a, b) => a - b);
        log('#' + nDuelo + ' [' + extra.fase + '] ' + L.name + '(L' + L.level + ') ' + stake + ' vs ' + target.name + '(L' + target.level + ') -> ' + (winner === L.name ? 'LEGION' : 'MOM') + ' | MOM ' + target.coins + 'c | LEG ' + L.coins + 'c | min ' + vals[0] + ' max ' + vals[vals.length - 1] + ' | MOM ' + momWins + ' LEG ' + legWins + ' fail ' + fails);
      }
    } catch (e) {
      if (incId) { try { await req('POST', 'coins/cancel', { name: L.name, id: incId }, map.get(L.name.toLowerCase())); log('reto ' + incId + ' cancelado tras fallo'); } catch (e3) {} }
      if (e.skip) {
        L.turnoOk = nDuelo + 6;
        out.fail.push({ n: nDuelo + 1, fase: extra.fase, leg: L.name, mom: target.name, stake, why: e.message });
        log('SALTO ' + L.name + ': ' + e.message);
        await sleep(600);
      } else if (e.rate) {
        L.bloqueadoHasta = Date.now() + 30 * 60 * 1000;
        out.fail.push({ n: nDuelo + 1, fase: extra.fase, leg: L.name, mom: target.name, stake, why: e.message + ' (bloqueado 30 min)' });
        log('429 ' + L.name + ' bloqueado 30 min -> siguiente LEGION');
        await sleep(600);
      } else {
        fails++;
        out.fail.push({ n: nDuelo + 1, fase: extra.fase, leg: L.name, mom: target.name, stake, why: e.message });
        log('FALLO ' + L.name + ' vs ' + target.name + ' (' + stake + '): ' + e.message);
        try { const sl = await stateOf(L.name); L.coins = sl.coins || 0; L.level = sl.level || L.level; } catch (e2) {}
        try { const sm = await stateOf(target.name); target.coins = sm.coins || 0; target.level = sm.level || target.level; } catch (e2) {}
        await sleep(2000);
      }
    }
    save();
    await sleepD();
  }
  const legDisp = () => [...leg.values()].filter(x => x.coins >= MIN_STAKE);

  // FASE A: fragiles (en orden: primero el de peores probabilidades para que use los LEGION mas debiles)
  for (const fn of FRAGILES) {
    const t = mom.get(fn);
    if (!t) continue;
    const antes = t.coins;
    let dA = 0, esperas = 0;
    while (t.coins >= MIN_STAKE && t.coins < META && nDuelo < MAX_DUELOS) {
      const ahora = Date.now();
      const validos = legDisp().filter(l => l.coins >= 10 && ((l.coins - 10) === 0 || (l.coins - 10) >= MIN_STAKE));
      const noBloq = validos.filter(l => l.bloqueadoHasta <= ahora);
      if (!noBloq.length) {
        if (validos.length && esperas < 6) { esperas++; log('FASE A ' + fn + ': LEGION disponibles bloqueados por 429; espero 60s (' + esperas + '/6)'); await sleep(60000); continue; }
        log('FASE A ' + fn + ': sin LEGION disponibles; corto'); break;
      }
      const frescos = noBloq.filter(l => l.turnoOk <= nDuelo);
      const pool = frescos.length ? frescos : noBloq;
      let best = null, bp = 2;
      for (const l of pool) { const p = pLeg(t.name, t.level, l.name, l.level); if (p < bp) { bp = p; best = l; } }
      const antesD = nDuelo;
      await jugar(t, best, 10, { fase: 'A', forzar: (dA % 10 === 0) });
      if (nDuelo > antesD) dA++;
    }
    log('FASE A ' + fn + ': ' + antes + ' -> ' + t.coins + ' en ' + dA + ' duelos');
    out.fases['fragil_' + fn] = { antes, despues: t.coins, duelos: dA };
    save();
  }

  // FASE B: resto (al mas pobre primero, meta 600, apuesta <= 20% del saldo)
  let esperasB = 0;
  while (nDuelo < MAX_DUELOS) {
    const ahora = Date.now();
    const legsTodos = legDisp();
    if (!legsTodos.length) break;
    const legsD = legsTodos.filter(l => l.bloqueadoHasta <= ahora);
    if (!legsD.length) {
      if (esperasB < 6) { esperasB++; log('FASE B: todos los LEGION con monedas bloqueados por 429; espero 60s (' + esperasB + '/6)'); await sleep(60000); continue; }
      log('FASE B: LEGION bloqueados; corto'); break;
    }
    // No tocar MOM/GODS con menos de 100 monedas: ya compraron lo que podian y arriesgarlos en
    // duelos con apuestas de 10 puede dejarlos bajo 10 (sin poder recibir mas hasta la recompensa).
    const moms = [...mom.values()].filter(x => x.coins >= 100);
    if (!moms.length) break;
    moms.sort((a, b) => a.coins - b.coins);
    let target = null, elegido = null;
    for (const cand of moms) {
      const B = cand.coins;
      const cap = Math.max(10, Math.floor((B * 0.2) / 10) * 10);
      const d = B < META ? META - B : Infinity;
      const want = B < PROT ? 10 : Math.max(10, Math.min(cap, d === Infinity ? cap : Math.max(10, Math.floor(Math.min(d, cap) / 10) * 10)));
      const opts = [];
      for (const l of legsD) {
        const stake = l.coins >= want ? want : l.coins;
        if (!(stake >= MIN_STAKE && stake <= l.coins && stake <= B && ((l.coins - stake) === 0 || (l.coins - stake) >= MIN_STAKE))) continue;
        opts.push({ l, stake, p: pLeg(cand.name, cand.level, l.name, l.level) });
      }
      if (!opts.length) continue;
      const frescos = opts.filter(o => o.l.turnoOk <= nDuelo);
      const pool = frescos.length ? frescos : opts;
      // bajo 600: rival mas debil; ya en 600 (sobrante): gastar el mas fuerte
      const useWeak = B < META;
      const pick = useWeak ? pool.reduce((a, b) => (b.p < a.p ? b : a)) : pool.reduce((a, b) => (b.p > a.p ? b : a));
      target = cand; elegido = pick; break;
    }
    if (!target || !elegido) { log('Sin combinacion valida de apuesta; quedan ' + legsD.length + ' LEGION con monedas.'); break; }
    const antesD = nDuelo;
    await jugar(target, elegido.l, elegido.stake, { fase: 'B', forzar: false });
    if (nDuelo > antesD) esperasB = 0;
  }

  // Verificacion final
  log('=== VERIFICACION FINAL ===');
  const momFin = await scan(momNames);
  const legFin = await scan(legNames);
  const momVals = momNames.map(n => ({ name: n, coins: (momFin.get(n) || {}).coins || 0, level: (momFin.get(n) || {}).level || 0 }));
  const momTot = momVals.reduce((a, x) => a + x.coins, 0);
  const legTot = legNames.reduce((a, n) => a + ((legFin.get(n) || {}).coins || 0), 0);
  const legCon = legNames.filter(n => ((legFin.get(n) || {}).coins || 0) > 0).length;
  const vals = momVals.map(x => x.coins).sort((a, b) => a - b);
  out.final = {
    duelos: nDuelo, momWins, legWins, fail: fails,
    momTotal: momTot, legTotal: legTot, legionConMonedas: legCon,
    momMin: vals[0], momMax: vals[vals.length - 1],
    momMenosMeta: momVals.filter(x => x.coins < META).map(x => ({ name: x.name, coins: x.coins })),
    momMenos300: momVals.filter(x => x.coins < 300).map(x => ({ name: x.name, coins: x.coins })),
    mom: momVals,
  };
  save();
  log('FIN: duelos ' + nDuelo + ' | MOM gana ' + momWins + ' | LEGION gana ' + legWins + ' | fail ' + fails);
  log('LEGION: ' + legTot + ' monedas en ' + legCon + ' brutos');
  log('MOM/GODS: ' + momTot + ' monedas | min ' + vals[0] + ' | max ' + vals[vals.length - 1] + ' | <600: ' + out.final.momMenosMeta.length + ' | <300: ' + out.final.momMenos300.length + ' | total ' + (momTot + legTot));
  if (out.final.momMenosMeta.length) log('MOM/GODS <600: ' + out.final.momMenosMeta.slice(0, 20).map(x => x.name + ':' + x.coins).join(', '));
})().catch(e => { log('ERROR FATAL: ' + e.message); process.exit(1); });
