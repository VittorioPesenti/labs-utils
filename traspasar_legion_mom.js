#!/usr/bin/env node
'use strict';
// Traspaso LEGION -> MOM/GODS con limite de 3 retos TOTALES por bruto (dar o recibir).
// Esquema (19-dic-2026):
//   1) Consolidacion interna LEGION con fusiones deterministas:
//      dos LEGION del mismo saldo B apuestan todo B -> gane quien gane, uno queda 0 y el otro 2B.
//      - 474x100 -> 237x200 (237 duelos)
//      - 24 de los 25x50 -> 12x100 -> 6x200 (12 + 6 duelos); sobra 1x50
//      - 190 de los 237x200 -> 95x400 (95 duelos); quedan 47x200 sin fusionar
//      Finalistas: 95x400 + 47x200 + 6x200 + 1x50 + 1x360 = 150 (49.010 monedas), max 2 retos internos.
//   2) Fase final: cada finalista apuesta TODO su saldo contra un MOM/GODS sano (54, se excluye
//      MOM_w5_wgla35 por debil y porque con 31c y 3 duelos no llega a 300).
//      Cada MOM puede participar como maximo 3 duelos en total. 54x3 = 162 cupos: 150 duelos
//      principales + 12 cupos de reintento. Los finalistas con retos libres que den un batacazo
//      reintentan all-in con el doble; los de 400/6x200 ya usaron 2 retos internos y solo tienen 1.
// Es resumible solo si no habia retos usados hoy: el script verifica duels[].t >= reset (22:00 Chile).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const DIR = __dirname;
const TOKENS = path.join(DIR, 'tokens_MOM_actions.json.enc');
const LEGIONFILE = path.join(DIR, 'legion_500.json');
const MOMFILE = path.join(DIR, 'mom_55.json');
const STATSFILE = path.join(DIR, 'stats_555.json');
const OUT = path.join(DIR, 'traspaso_monedas.json');
const PASS = process.env.ESTADO_PASS || '';
const DRY = process.env.TRASPASO_DRY === '1';
const DELAY = Number(process.env.TRASPASO_DELAY || 2000);
const EXCLUDE_MOM = 'MOM_w5_wgla35';
const MAX_RETOS = 3;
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
function lastResetMs(nowMs = Date.now()) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const parts = {}; for (const p of fmt.formatToParts(new Date(nowMs))) if (p.type !== 'literal') parts[p.type] = p.value;
  const y = Number(parts.year), mo = Number(parts.month), d = Number(parts.day), h = Number(parts.hour), mi = Number(parts.minute), s = Number(parts.second);
  const secNow = Math.floor(nowMs / 1000) * 1000;
  const localAsUtc = Date.UTC(y, mo - 1, d, h, mi, s);
  const offsetMs = localAsUtc - secNow; // Chile local - UTC (negativo, ej -3h)
  let target = Date.UTC(y, mo - 1, d, 22, 0, 0);
  if (h < 22) target -= 86400000;
  return target - offsetMs;
}
function countDuelsToday(st, resetMs) {
  const arr = Array.isArray(st.duels) ? st.duels : [];
  return arr.filter(x => Number(x.t) >= resetMs).length;
}
function pendingOf(st) {
  const inc = (st.incoming || []).filter(x => !x.status || x.status === 'pending');
  const out = (st.outgoing || []).filter(x => !x.status || x.status === 'pending');
  return { inc, out };
}
async function rawPost(p, body, token) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers['X-Token'] = token;
  const r = await fetch(API + p, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
  const text = await r.text(); let j = {};
  try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
  return { status: r.status, json: j };
}
async function req(method, p, body, token) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Token'] = token;
  for (let a = 0; a < 7; a++) {
    let r;
    try {
      r = await fetch(API + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(25000) });
    } catch (e) { await sleep(1500 + a * 1000); continue; }
    const text = await r.text(); let j = {};
    try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
    if (r.ok) return { status: r.status, json: j };
    if (r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504) {
      const msg = String(j.error || '');
      if (r.status === 429) log('  HTTP 429 (' + msg.slice(0, 70) + '); espero y reintento (' + (a + 1) + '/7)');
      await sleep(5000 + a * 4000);
      continue;
    }
    return { status: r.status, json: j };
  }
  throw new Error('sin respuesta API ' + p);
}
(async () => {
  if (!PASS) throw new Error('Falta ESTADO_PASS');
  const STATS = JSON.parse(fs.readFileSync(STATSFILE, 'utf8'));
  const DEF_STATS = [340, 40, 55, 28, 25, 12];
  const MODEL = { intercept: 1.9484424992048528, coefs: [-0.3652486707133318, 0.001301645093970982, -0.08635330178880614, -0.35437813419771075, -0.2426255754328875, 0.0011714805845743767, -0.4362587567669221] };
  const statsOf = (n) => { const a = STATS[n] || DEF_STATS; return { h: a[0], s: a[1], a: a[2], p: a[3], e: a[4], k: a[5] }; };
  const pLeg = (mn, ml, ln, ll) => {
    const m = statsOf(mn), l = statsOf(ln);
    const f = [ml - ll, (m.h - l.h) / 100, (m.s - l.s) / 10, (m.a - l.a) / 20, (m.p - l.p) / 15, (m.e - l.e) / 15, (m.k - l.k) / 5];
    let z = MODEL.intercept; for (let j = 0; j < 7; j++) z += f[j] * MODEL.coefs[j];
    return 1 / (1 + Math.exp(-z));
  };
  const legNames = JSON.parse(fs.readFileSync(LEGIONFILE, 'utf8'));
  const momNames = JSON.parse(fs.readFileSync(MOMFILE, 'utf8'));
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const resetMs = lastResetMs();
  log('Reset diario Chile detectado (ms): ' + resetMs + ' (' + new Date(resetMs).toISOString() + ')');
  for (const n of [...legNames, ...momNames]) if (!map.get(String(n).toLowerCase())) throw new Error('Sin token para ' + n);

  const leg = new Map(), mom = new Map();
  async function stateOf(name) {
    const st = (await req('POST', 'coins/state', { name }, map.get(String(name).toLowerCase()))).json;
    if (typeof st.coins !== 'number') throw new Error('coins/state invalido para ' + name + ': ' + JSON.stringify(st).slice(0, 120));
    return st;
  }
  async function refresh(p) {
    const st = await stateOf(p.name);
    p.coins = st.coins; p.level = st.level || p.level;
    p.used = countDuelsToday(st, resetMs);
    return st;
  }
  // Escaneo inicial 555
  log('Escaneando estado inicial de 555 brutos...');
  const allNames = [...momNames, ...legNames];
  const initStates = new Map(); let idx = 0;
  async function scanW() {
    while (true) {
      const k = idx++; if (k >= allNames.length) break;
      const n = allNames[k];
      try { initStates.set(n, await stateOf(n)); } catch (e) { initStates.set(n, { error: e.message }); }
      await sleep(25);
    }
  }
  await Promise.all([scanW(), scanW(), scanW(), scanW()]);
  const out = { generado: new Date().toISOString(), resetMs, esquema: 'fusiones iguales LEGION + 150 finalistas vs 54 MOM (max 3 retos por bruto)', inicial: {}, duelos: [], fallos: [], final: {} };
  const save = () => { try { fs.writeFileSync(OUT, JSON.stringify(out, null, 2)); } catch (e) {} };
  const errScan = [...initStates.entries()].filter(([, s]) => s.error);
  if (errScan.length) { log('ERROR scan inicial: ' + errScan.slice(0, 8).map(([n, s]) => n + ':' + s.error).join(', ')); throw new Error('scan inicial incompleto (' + errScan.length + ')'); }
  let momTotal = 0, legTotal = 0; const dist = {}; let pend = 0, usedInitial = 0;
  for (const n of momNames) {
    const st = initStates.get(n);
    const p = { name: n, level: st.level || 0, coins: st.coins, used: countDuelsToday(st, resetMs), initialCoins: st.coins };
    mom.set(n, p); momTotal += p.coins; usedInitial += p.used;
    const pe = pendingOf(st); pend += pe.inc.length + pe.out.length;
  }
  for (const n of legNames) {
    const st = initStates.get(n);
    const p = { name: n, level: st.level || 0, coins: st.coins, used: countDuelsToday(st, resetMs), initialCoins: st.coins };
    leg.set(n, p); legTotal += p.coins; usedInitial += p.used;
    const pe = pendingOf(st); pend += pe.inc.length + pe.out.length;
    dist[p.coins] = (dist[p.coins] || 0) + 1;
  }
  out.inicial = { momTotal, legTotal, legDist: dist, pendientes: pend, retosUsadosHoy: usedInitial };
  log('Inicial: MOM ' + momTotal + 'c (' + mom.size + ') | LEGION ' + legTotal + 'c (' + leg.size + ') | dist ' + JSON.stringify(dist) + ' | retos usados hoy ' + usedInitial + ' | pendientes ' + pend);
  save();
  if (usedInitial !== 0 || pend !== 0) throw new Error('Ya hay retos usados hoy (' + usedInitial + ') o pendientes (' + pend + '); aborto para no exceder el tope de 3.');
  if (dist['100'] !== 474 || dist['50'] !== 25 || dist['360'] !== 1 || dist['360'] === undefined) {
    const esperado = (dist['100'] === 474 && dist['50'] === 25 && dist['360'] === 1);
    if (!esperado) throw new Error('Distribucion LEGION inesperada: ' + JSON.stringify(dist) + ' (esperaba 474x100, 25x50, 1x360)');
  }
  if (DRY) {
    log('DRY: precondiciones OK. No ejecuto duelos. (Se ejecutarian 350 fusiones internas + 150 finales)');
    return;
  }

  let nDuelo = 0;
  const sleepD = () => sleep(DELAY + Math.floor(Math.random() * 600));
  async function cancelPend(L, target) {
    try {
      const st = await stateOf(L.name);
      const x = (st.outgoing || []).find(o => String(o.rival || '').toLowerCase() === target.toLowerCase() && (!o.status || o.status === 'pending'));
      if (x) { await rawPost('coins/cancel', { name: L.name, id: x.id }, map.get(L.name.toLowerCase())); log('  reto pendiente ' + x.id + ' de ' + L.name + ' cancelado'); await sleep(500); return true; }
    } catch (e) {}
    return false;
  }
  async function retar(L, target, stake) {
    for (let a = 0; a < 8; a++) {
      let r;
      try { r = await rawPost('coins/challenge', { name: L.name, to: target.name, stake }, map.get(L.name.toLowerCase())); }
      catch (e) { await sleep(2000 + a * 1500); continue; }
      if (r.status === 200) return r.json;
      const msg = String(r.json.error || JSON.stringify(r.json));
      if (r.status === 409 && msg.includes('reto pendiente')) { await cancelPend(L, target.name); await sleep(800); continue; }
      if (r.status === 429 || r.status >= 500) { log('  challenge ' + r.status + ' (' + msg.slice(0, 70) + ') espero...'); await sleep(10000 + a * 5000); continue; }
      const err = new Error('challenge HTTP ' + r.status + ' ' + msg.slice(0, 140)); err.body = r.json; throw err;
    }
    throw new Error('challenge sin respuesta tras reintentos');
  }
  async function jugarDuelo(L, target, stake, fase) {
    if (L.used >= MAX_RETOS) throw new Error(L.name + ' ya uso ' + L.used + ' retos hoy');
    if (target.used >= MAX_RETOS) throw new Error(target.name + ' ya uso ' + target.used + ' retos hoy');
    if (L.coins < stake || target.coins < stake) throw new Error('saldo insuficiente para apuesta ' + stake + ': ' + L.name + ' ' + L.coins + ' vs ' + target.name + ' ' + target.coins);
    const beforeL = L.coins, beforeT = target.coins;
    let incId = null, winner = null;
    try {
      let lastErr = null;
      for (let intento = 0; intento < 3 && incId === null; intento++) {
        await retar(L, target, stake);
        for (let k = 0; k < 9 && !incId; k++) {
          await sleep(k === 0 ? 450 : 550);
          const ms = await stateOf(target.name);
          const inc = (ms.incoming || []).find(x => String(x.rival || '').toLowerCase() === L.name.toLowerCase() && (!x.status || x.status === 'pending'));
          if (inc) { incId = inc.id; break; }
        }
        if (!incId) { lastErr = new Error('el reto no llego a ' + target.name); await cancelPend(L, target.name); await sleep(1000); }
      }
      if (!incId) throw lastErr || new Error('sin id de reto entrante');
      let ans = null;
      for (let a = 0; a < 6; a++) {
        ans = await rawPost('coins/answer', { name: target.name, id: incId, accept: true }, map.get(target.name.toLowerCase()));
        if (ans.status === 200) break;
        if (ans.status === 409) break; // ya respondido / resuelto
        if (ans.status === 429 || ans.status >= 500) { await sleep(5000 + a * 3000); continue; }
        throw new Error('answer HTTP ' + ans.status + ' ' + JSON.stringify(ans.json).slice(0, 120));
      }
      for (let k = 0; k < 10 && !winner; k++) {
        await sleep(k === 0 ? 300 : 400);
        try { const d = await req('GET', 'coins/duel?id=' + encodeURIComponent(incId), undefined, map.get(target.name.toLowerCase())); winner = d.json.winner || null; } catch (e) {}
      }
      await sleep(350);
      await refresh(L); await refresh(target);
      // Verificar si quedo algo pendiente (por si answer no se proceso)
      if (L.coins === beforeL && target.coins === beforeT) {
        const stT = await stateOf(target.name);
        const still = (stT.incoming || []).find(x => x.id === incId && (!x.status || x.status === 'pending'));
        if (still) { await rawPost('coins/answer', { name: target.name, id: incId, accept: true }, map.get(target.name.toLowerCase())); await sleep(800); await refresh(L); await refresh(target); }
      }
      nDuelo++;
      const rec = { n: nDuelo, fase, retador: L.name, rival: target.name, stake, winner: winner || (L.coins > beforeL ? L.name : (target.coins > beforeT ? target.name : '?')), coinsRetador: L.coins, coinsRival: target.coins, usados: [L.used, target.used] };
      out.duelos.push(rec); save();
      if (nDuelo % 10 === 0 || nDuelo <= 6 || L.coins > 0 && fase === 'final') log('#' + nDuelo + ' [' + fase + '] ' + L.name + '(' + beforeL + ') vs ' + target.name + '(' + beforeT + ') apuesta ' + stake + ' -> ' + rec.winner + ' | quedan ' + L.coins + ' / ' + target.coins + ' | usados ' + L.used + '/' + target.used);
      await sleepD();
      return rec;
    } catch (e) {
      out.fallos.push({ n: nDuelo + 1, fase, retador: L.name, rival: target.name, stake, why: e.message }); save();
      log('FALLO [' + fase + '] ' + L.name + ' vs ' + target.name + ' (' + stake + '): ' + e.message);
      throw e;
    }
  }

  // ============ FASE 1: CONSOLIDACION INTERNA LEGION ============
  log('=== FASE 1: fusiones deterministas intra-LEGION ===');
  const byCoins = (c) => [...leg.values()].filter(x => x.coins === c).map(x => x.name).sort();
  const leg100 = byCoins(100), leg50 = byCoins(50), leg360 = byCoins(360);
  if (leg100.length !== 474 || leg50.length !== 25 || leg360.length !== 1) throw new Error('Distribucion cambio antes de fase 1');
  // 1a) 474x100 -> 237x200
  const surv200a = [];
  for (let i = 0; i < leg100.length; i += 2) {
    const A = leg.get(leg100[i]), B = leg.get(leg100[i + 1]);
    const r = await jugarDuelo(A, B, 100, 'int-100');
    const w = leg.get(r.winner);
    if (!w || w.coins !== 200) throw new Error('Fusion 100 inesperada: ' + JSON.stringify(r));
    surv200a.push(w.name);
  }
  log('1a OK: ' + leg100.length + 'x100 -> ' + surv200a.length + 'x200');
  // 1b) 24 de 25x50 -> 12x100 -> 6x200
  const p50 = leg50.slice(0, 24), leftover50 = leg.get(leg50[24]);
  const surv100b = [];
  for (let i = 0; i < p50.length; i += 2) {
    const A = leg.get(p50[i]), B = leg.get(p50[i + 1]);
    const r = await jugarDuelo(A, B, 50, 'int-50');
    const w = leg.get(r.winner);
    if (!w || w.coins !== 100) throw new Error('Fusion 50 inesperada: ' + JSON.stringify(r));
    surv100b.push(w.name);
  }
  const surv200b = [];
  for (let i = 0; i < surv100b.length; i += 2) {
    const A = leg.get(surv100b[i]), B = leg.get(surv100b[i + 1]);
    const r = await jugarDuelo(A, B, 100, 'int-100b');
    const w = leg.get(r.winner);
    if (!w || w.coins !== 200) throw new Error('Fusion 100b inesperada: ' + JSON.stringify(r));
    surv200b.push(w.name);
  }
  log('1b OK: 24x50 -> 12x100 -> ' + surv200b.length + 'x200 (sobra ' + leftover50.name + ' 50c)');
  // 1c) 190 de los 237x200 -> 95x400; quedan 47x200
  const usar = surv200a.slice(0, 190), resto200 = surv200a.slice(190);
  const surv400 = [];
  for (let i = 0; i < usar.length; i += 2) {
    const A = leg.get(usar[i]), B = leg.get(usar[i + 1]);
    const r = await jugarDuelo(A, B, 200, 'int-200');
    const w = leg.get(r.winner);
    if (!w || w.coins !== 400) throw new Error('Fusion 200 inesperada: ' + JSON.stringify(r));
    surv400.push(w.name);
  }
  log('1c OK: 190x200 -> ' + surv400.length + 'x400 | quedan ' + resto200.length + 'x200 sin fusionar');
  const finalists = [
    ...surv400.map(n => leg.get(n)),
    ...resto200.map(n => leg.get(n)),
    ...surv200b.map(n => leg.get(n)),
    leg.get(leg360[0]),
    leftover50,
  ];
  const sumFin = finalists.reduce((a, x) => a + x.coins, 0);
  log('Finalistas: ' + finalists.length + ' | monedas ' + sumFin + ' | esperado 150 / 49010');
  if (finalists.length !== 150 || sumFin !== 49010) throw new Error('Finalistas inesperados: ' + finalists.length + ' / ' + sumFin);
  const finCount = {}; for (const f of finalists) { const k = f.coins + 'c/usados' + f.used; finCount[k] = (finCount[k] || 0) + 1; }
  log('Finalistas detalle: ' + JSON.stringify(finCount));
  out.fase1 = { finalistas: finalists.length, monedas: sumFin, detalle: finCount };
  save();

  // ============ FASE 2: FINALISTAS -> MOM/GODS ============
  log('=== FASE 2: 150 finalistas vs MOM/GODS (54 sanos; MOM_w5_wgla35 excluido) ===');
  const moms = [...mom.values()].filter(m => m.name !== EXCLUDE_MOM);
  const scoreMom = (m, f, penalty) => pLeg(m.name, m.level, f.name, f.level) * 100 + m.used * penalty + Math.max(0, m.coins - 900) * 0.001;
  function pickMom(f, penalty) {
    const cands = moms.filter(m => m.used < MAX_RETOS && m.coins >= f.coins);
    if (!cands.length) return null;
    cands.sort((a, b) => scoreMom(a, f, penalty) - scoreMom(b, f, penalty));
    return cands[0];
  }
  // Ordenar finalistas por apuesta descendente (400, 360, 200, 50) para asegurar liquidez de las grandes primero.
  const ordered = finalists.slice().sort((a, b) => b.coins - a.coins || a.name.localeCompare(b.name));
  const retryQueue = [], stuck = [];
  let mainDone = 0, mainUpsets = 0;
  for (const f of ordered) {
    if (f.coins <= 0) continue;
    if (f.used >= MAX_RETOS) { stuck.push(f.name); continue; }
    const m = pickMom(f, 1.5);
    if (!m) { log('SIN MOM DISPONIBLE para finalista ' + f.name + ' (' + f.coins + 'c, usados ' + f.used + ')'); stuck.push(f.name); continue; }
    const stake = f.coins;
    const r = await jugarDuelo(f, m, stake, 'final');
    mainDone++;
    if (f.coins > 0) {
      mainUpsets++;
      log('  UPSET final: ' + f.name + ' gano y queda con ' + f.coins + 'c (usados ' + f.used + '/3)');
      if (f.used < MAX_RETOS) retryQueue.push(f); else { stuck.push(f.name); log('  ' + f.name + ' sin retos para reintentar; queda ' + f.coins + 'c para manana'); }
    }
  }
  log('Fase 2 principal: ' + mainDone + ' duelos | upsets ' + mainUpsets + ' | reintentos en cola ' + retryQueue.length + ' | atrapados ' + stuck.length);
  out.fase2 = { principales: mainDone, upsets: mainUpsets, reintentos: retryQueue.length };
  save();
  // Reintentos all-in con cupos MOM restantes
  for (const f of retryQueue) {
    let guard = 0;
    while (f.coins > 0 && f.used < MAX_RETOS && guard < 4) {
      guard++;
      const m = pickMom(f, 0.5);
      if (!m) { log('SIN MOM para reintento de ' + f.name + ' (' + f.coins + 'c)'); break; }
      const stake = f.coins;
      await jugarDuelo(f, m, stake, 'reintento');
      if (f.coins > 0) log('  UPSET reintento: ' + f.name + ' quedo con ' + f.coins + 'c (usados ' + f.used + '/3)');
    }
    if (f.coins > 0) { if (!stuck.includes(f.name)) stuck.push(f.name); log('  ' + f.name + ' quedo atascado con ' + f.coins + 'c y ' + f.used + '/3 retos'); }
  }
  // ============ VERIFICACION FINAL ============
  log('=== VERIFICACION FINAL ===');
  const finStates = new Map(); let idx2 = 0;
  async function scanW2() {
    while (true) {
      const k = idx2++; if (k >= allNames.length) break;
      const n = allNames[k];
      try { finStates.set(n, await stateOf(n)); } catch (e) { finStates.set(n, { error: e.message }); }
      await sleep(25);
    }
  }
  await Promise.all([scanW2(), scanW2(), scanW2(), scanW2()]);
  const errFin = [...finStates.entries()].filter(([, s]) => s.error);
  let momTot = 0, legTot = 0, legCon = 0, legOverCap = 0, momOverCap = 0; const momVals = [], legLeft = [];
  for (const n of momNames) { const st = finStates.get(n); if (!st || st.error) continue; momTot += st.coins; momVals.push(st.coins); if (countDuelsToday(st, resetMs) > MAX_RETOS) momOverCap++; }
  for (const n of legNames) { const st = finStates.get(n); if (!st || st.error) continue; legTot += st.coins; if (st.coins > 0) { legCon++; legLeft.push(n + ':' + st.coins + 'c'); } if (countDuelsToday(st, resetMs) > MAX_RETOS) legOverCap++; }
  momVals.sort((a, b) => a - b);
  out.final = { momTotal: momTot, legTotal: legTot, legionConMonedas: legCon, legionRestos: legLeft.slice(0, 30), momMin: momVals[0], momMax: momVals[momVals.length - 1], momMenos300: momVals.filter(x => x < 300).length, stuck, erroresScan: errFin.length };
  save();
  log('FIN: MOM/GODS ' + momTot + 'c | LEGION ' + legTot + 'c en ' + legCon + ' brutos | MOM min ' + momVals[0] + ' max ' + momVals[momVals.length - 1] + ' | atrapados ' + stuck.length + ' [' + stuck.slice(0, 10).join(',') + '] | >3 retos: LEG ' + legOverCap + ' MOM ' + momOverCap + ' | errores scan ' + errFin.length);
  if (legLeft.length) log('LEGION con saldo: ' + legLeft.slice(0, 20).join(', '));
})().catch(e => { log('ERROR FATAL: ' + (e && e.stack || e)); process.exit(1); });
