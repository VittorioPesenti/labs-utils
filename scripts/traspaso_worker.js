#!/usr/bin/env node
'use strict';
// Worker de GitHub Actions para el traspaso paralelo (10 runners/IPs distintas).
// Uso: node scripts/traspaso_worker.js fusion <ronda> <worker>
//      node scripts/traspaso_worker.js transfer 0 <worker>
// Lee su shard de paralelo/ y escribe su resultado en paralelo_resultado/.
// Limite real: 3 retos ENVIADOS y 3 RECIBIDOS por bruto/dia (separados).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const ROOT = process.cwd();
const TOKENS = path.join(ROOT, 'tokens_MOM_actions.json.enc');
const PASS = process.env.ESTADO_PASS || '';
const DELAY = Number(process.env.DELAY || 600);
const OUTDIR = path.join(ROOT, 'paralelo_resultado');
const MODE = process.argv[2] || '';
const RONDA = String(process.argv[3] || '1');
const WORKER = Number(process.argv[4] || 0);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const enc = encodeURIComponent;
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' [W' + WORKER + '] ' + s); }
function decryptTokens() {
  const raw = fs.readFileSync(TOKENS, 'utf8').replace(/\s+/g, '');
  const buf = Buffer.from(raw, 'base64');
  if (buf.slice(0, 8).toString('latin1') !== 'Salted__') throw new Error('Formato tokens inesperado');
  const salt = buf.slice(8, 16), ct = buf.slice(16);
  const keyiv = crypto.pbkdf2Sync(PASS, salt, 200000, 48, 'sha256');
  const d = crypto.createDecipheriv('aes-256-cbc', keyiv.slice(0, 32), keyiv.slice(32, 48));
  return JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString('utf8'));
}
const TOK = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
const tok = (name) => TOK.get(String(name).toLowerCase());
function lastResetMs(nowMs = Date.now()) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const parts = {}; for (const p of fmt.formatToParts(new Date(nowMs))) if (p.type !== 'literal') parts[p.type] = p.value;
  const y = Number(parts.year), mo = Number(parts.month), d = Number(parts.day), h = Number(parts.hour), mi = Number(parts.minute), s = Number(parts.second);
  const secNow = Math.floor(nowMs / 1000) * 1000;
  const localAsUtc = Date.UTC(y, mo - 1, d, h, mi, s);
  const offsetMs = localAsUtc - secNow;
  let target = Date.UTC(y, mo - 1, d, 22, 0, 0);
  if (h < 22) target -= 86400000;
  return target - offsetMs;
}
const RESET0 = lastResetMs();
function countsToday(st, resetMs = RESET0) {
  let sent = 0, recv = 0;
  for (const d of (st.duels || [])) { if (Number(d.t) < resetMs) continue; if (d.sent) sent++; else recv++; }
  return { sent, recv };
}
async function raw(method, p, body, token) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Token'] = token;
  const r = await fetch(API + p, { method, headers, body: body !== undefined && body !== null ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  const text = await r.text(); let j = {};
  try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
  return { status: r.status, json: j };
}
const rawPost = async (p, body, token) => await raw('POST', p, body, token);
async function req(method, p, body, token, tries = 6) {
  let last = { status: 0, json: { error: 'sin respuesta' } };
  for (let a = 0; a < tries; a++) {
    try { last = await raw(method, p, body, token); } catch (e) { last = { status: 0, json: { error: e.message } }; }
    if (last.status === 200) return last;
    if ([429, 0, 502, 503, 504].includes(last.status)) { await sleep(2000 + a * 1500 + Math.random() * 500); continue; }
    return last;
  }
  return last;
}
async function stateOf(name) {
  const r = await req('POST', 'coins/state', { name }, tok(name), 5);
  if (r.status !== 200 || typeof r.json.coins !== 'number') throw new Error('coins/state ' + name + ' HTTP ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 120));
  return r.json;
}
function applyState(acc, st) { acc.coins = st.coins; const c = countsToday(st); acc.sent = c.sent; acc.recv = c.recv; return acc; }
async function cancelPendingOutgoing(acc, rivalName) {
  try {
    const st = await stateOf(acc.name);
    const x = (st.outgoing || []).find(o => String(o.rival || '').toLowerCase() === rivalName.toLowerCase() && (!o.status || o.status === 'pending'));
    if (x) { await rawPost('coins/cancel', { name: acc.name, id: x.id }, tok(acc.name)); log('cancelo reto pendiente ' + x.id + ' de ' + acc.name); await sleep(400); return true; }
  } catch (e) {}
  return false;
}
async function retar(ch, tgName, stake) {
  for (let a = 0; a < 8; a++) {
    let r;
    try { r = await rawPost('coins/challenge', { name: ch.name, to: tgName, stake }, tok(ch.name)); }
    catch (e) { await sleep(2000 + a * 1500); continue; }
    if (r.status === 200) return r.json;
    const msg = String(r.json && r.json.error || JSON.stringify(r.json));
    if (r.status === 409 && /reto pendiente/i.test(msg)) { await cancelPendingOutgoing(ch, tgName); await sleep(700); continue; }
    if (r.status === 429 || r.status >= 500) { log('challenge ' + r.status + ' (' + msg.slice(0, 80) + ') espero...'); await sleep(8000 + a * 4000); continue; }
    const err = new Error('challenge HTTP ' + r.status + ' ' + msg.slice(0, 160)); err.body = r.json; throw err;
  }
  throw new Error('challenge sin respuesta tras reintentos');
}
async function jugarDuelo(ch, tg, stake) {
  if (!tok(ch.name) || !tok(tg.name)) throw new Error('sin token ' + ch.name + '/' + tg.name);
  const beforeCh = ch.coins, beforeTg = tg.coins;
  if ((3 - ch.sent) < 1) throw new Error(ch.name + ' ya envio 3 retos hoy');
  if ((3 - tg.recv) < 1) throw new Error(tg.name + ' ya recibio 3 retos hoy');
  if (ch.coins < stake || tg.coins < stake) throw new Error('saldo insuficiente ' + stake + ': ' + ch.name + '=' + ch.coins + ' ' + tg.name + '=' + tg.coins);
  if (stake < 10 || stake > 10000) throw new Error('stake fuera de rango ' + stake);
  let incId = null, winner = null, lastErr = null;
  for (let intento = 0; intento < 3 && incId === null; intento++) {
    await retar(ch, tg.name, stake);
    for (let k = 0; k < 10 && !incId; k++) {
      await sleep(k === 0 ? 350 : 420);
      const ms = await stateOf(tg.name);
      const inc = (ms.incoming || []).find(x => String(x.rival || '').toLowerCase() === ch.name.toLowerCase() && (!x.status || x.status === 'pending'));
      if (inc) { incId = inc.id; break; }
    }
    if (!incId) { lastErr = new Error('el reto no llego a ' + tg.name); await cancelPendingOutgoing(ch, tg.name); await sleep(900); }
  }
  if (!incId) throw lastErr || new Error('sin id de reto entrante');
  let answered = false;
  for (let a = 0; a < 6; a++) {
    let ans;
    try { ans = await rawPost('coins/answer', { name: tg.name, id: incId, accept: true }, tok(tg.name)); }
    catch (e) { await sleep(2500 + a * 1500); continue; }
    if (ans.status === 200) { answered = true; break; }
    if (ans.status === 409) { answered = true; break; }
    if (ans.status === 429 || ans.status >= 500) { log('answer ' + ans.status + ' espero...'); await sleep(5000 + a * 3000); continue; }
    throw new Error('answer HTTP ' + ans.status + ' ' + JSON.stringify(ans.json).slice(0, 140));
  }
  if (!answered) throw new Error('answer sin respuesta');
  for (let k = 0; k < 12 && !winner; k++) {
    await sleep(k === 0 ? 280 : 360);
    try { const d = await req('GET', 'coins/duel?id=' + enc(incId), null, tok(tg.name), 3); winner = d.json && d.json.winner ? d.json.winner : null; } catch (e) {}
  }
  await sleep(320);
  let stCh = await stateOf(ch.name), stTg = await stateOf(tg.name);
  applyState(ch, stCh); applyState(tg, stTg);
  if (ch.coins === beforeCh && tg.coins === beforeTg) {
    const still = ((stTg.incoming || []).find(x => x.id === incId && (!x.status || x.status === 'pending')));
    if (still) { await rawPost('coins/answer', { name: tg.name, id: incId, accept: true }, tok(tg.name)); await sleep(800); stCh = await stateOf(ch.name); stTg = await stateOf(tg.name); applyState(ch, stCh); applyState(tg, stTg); }
  }
  const winnerName = winner || (ch.coins > beforeCh ? ch.name : (tg.coins > beforeTg ? tg.name : '?'));
  await sleep(DELAY + Math.floor(Math.random() * 400));
  return { winner: winnerName, chCoins: ch.coins, tgCoins: tg.coins };
}

async function runFusion() {
  const file = path.join(ROOT, 'paralelo', 'fusion_r' + RONDA + '_w' + WORKER + '.json');
  const tasks = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = { modo: 'fusion', ronda: Number(RONDA), worker: WORKER, total: tasks.length, hechas: 0, errores: [], tareas: [] };
  log('FUSION r' + RONDA + ' W' + WORKER + ': ' + tasks.length + ' tareas');
  for (const t of tasks) {
    const ch = { name: t.ch.name, coins: t.ch.coins, sent: t.ch.sent, recv: t.ch.recv };
    const tg = { name: t.tg.name, coins: t.tg.coins, sent: t.tg.sent, recv: t.tg.recv };
    try {
      const r = await jugarDuelo(ch, tg, t.stake);
      out.hechas++;
      out.tareas.push({ id: t.id, ch: t.ch.name, tg: t.tg.name, stake: t.stake, winner: r.winner, chCoins: ch.coins, tgCoins: tg.coins });
      log(out.hechas + '/' + tasks.length + ' ' + ch.name + '(' + t.ch.coins + ')+' + tg.name + '(' + t.tg.coins + ') x' + t.stake + ' -> ' + r.winner);
    } catch (e) {
      out.errores.push({ id: t.id, ch: t.ch.name, tg: t.tg.name, stake: t.stake, error: e.message });
      log('ERROR tarea ' + t.id + ' ' + t.ch.name + '->' + t.tg.name + ': ' + e.message);
      await sleep(1200);
    }
  }
  fs.writeFileSync(path.join(OUTDIR, 'fusion_r' + RONDA + '_w' + WORKER + '.json'), JSON.stringify(out, null, 2));
  log('FIN FUSION ' + out.hechas + '/' + out.total + ' errores ' + out.errores.length);
}

async function runTransfer() {
  const file = path.join(ROOT, 'paralelo', 'transfer_w' + WORKER + '.json');
  const bundle = JSON.parse(fs.readFileSync(file, 'utf8'));
  const holders = bundle.holders, moms = bundle.moms;
  const out = { modo: 'transfer', worker: WORKER, errores: [], moms: [], holdersRestantes: [] };
  log('TRANSFER W' + WORKER + ': holders ' + holders.length + ' (' + holders.reduce((a, h) => a + h.coins, 0) + 'c) | moms ' + moms.length);
  for (const mom of moms) {
    const floor = Number(mom.floor != null ? mom.floor : 1000);
    let guard = 0, upset = false;
    while (mom.coins < mom.goal) {
      guard++;
      if (guard > 18) { log('SHORTFALL guard ' + mom.name + ' ' + mom.coins + '/' + mom.goal); break; }
      const rem = mom.goal - mom.coins;
      const momSlots = { sent: Math.max(0, 3 - mom.sent), recv: Math.max(0, 3 - mom.recv) };
      if (momSlots.sent < 1 && momSlots.recv < 1) break;
      let best = null;
      for (const h of holders) {
        if (h.coins < 10) continue;
        if (mom.coins < 10) break;
        const hSlots = { sent: Math.max(0, 3 - h.sent), recv: Math.max(0, 3 - h.recv) };
        const hLevel = Number(h.level || 38);
        const weak = hLevel <= 22;
        // Solo se arriesga fuerte contra holders debiles; contra el resto, apuesta minima.
        const riskCap = weak ? Math.floor(mom.coins * 0.60) : Math.min(100, Math.floor(mom.coins * 0.10));
        const maxRisk = Math.max(0, Math.min(riskCap, Math.floor(mom.coins * 0.60)));
        const maxStake = Math.min(h.coins, mom.coins, 10000, Math.max(rem, 10), maxRisk);
        if (maxStake < 10) continue;
        if (!weak && maxStake > 100) continue;
        const tier = weak ? 3 : (hLevel <= 35 ? 2 : 1);
        const score = tier * 1000000 + maxStake * 100 + (400 - (h.pow || 250)) * 0.5;
        if (hSlots.sent >= 1 && momSlots.recv >= 1) { if (!best || score > best.score) best = { h, dir: 'holder->mom', stake: maxStake, score }; }
        if (momSlots.sent >= 1 && hSlots.recv >= 1) { const score2 = score - 0.5; if (!best || score2 > best.score) best = { h, dir: 'mom->holder', stake: maxStake, score: score2 }; }
      }
      if (!best) { log('SIN CANDIDATO ' + mom.name + ' ' + mom.coins + '/' + mom.goal + ' floor ' + floor + ' mS' + momSlots.sent + ' mR' + momSlots.recv); break; }
      const { h, dir, stake } = best;
      const ch = dir === 'holder->mom' ? h : mom;
      const tg = dir === 'holder->mom' ? mom : h;
      try {
        const r = await jugarDuelo(ch, tg, stake);
        if (r.winner === h.name) {
          upset = true;
          log('UPSET ' + mom.name + ' vs ' + h.name + ' x' + stake + ' -> paro el bruto (no persigo la perdida) mom=' + mom.coins);
          break;
        } else log(mom.name + (mom.isTop ? ' TOP' : '') + ' ' + mom.coins + '/' + mom.goal + ' +' + stake + ' de ' + h.name + ' (' + dir + ')');
      } catch (e) {
        out.errores.push({ mom: mom.name, holder: h.name, stake, error: e.message });
        log('ERROR ' + mom.name + ' vs ' + h.name + ': ' + e.message);
        await sleep(1200);
      }
    }
    if (upset) log('STOP POR UPSET ' + mom.name + ' ' + mom.coins + '/' + mom.goal);
    if (mom.coins < mom.goal) log('SHORTFALL ' + mom.name + ' ' + mom.coins + '/' + mom.goal);
    out.moms.push({ name: mom.name, isTop: !!mom.isTop, goal: mom.goal, floor, coins: mom.coins, sent: mom.sent, recv: mom.recv, priority: mom.priority });
  }
  out.holdersRestantes = holders.filter(h => h.coins > 0).map(h => ({ name: h.name, coins: h.coins, sent: h.sent, recv: h.recv }));
  fs.writeFileSync(path.join(OUTDIR, 'transfer_w' + WORKER + '.json'), JSON.stringify(out, null, 2));
  log('FIN TRANSFER W' + WORKER + ' errores ' + out.errores.length + ' | ' + out.moms.filter(m => m.isTop).map(m => m.name + ':' + m.coins + '/' + m.goal).join(', '));
}

(async () => {
  if (!PASS) throw new Error('Falta ESTADO_PASS');
  fs.mkdirSync(OUTDIR, { recursive: true });
  if (MODE === 'fusion') return await runFusion();
  if (MODE === 'transfer') return await runTransfer();
  throw new Error('modo invalido: ' + MODE);
})().catch(e => { log('ERROR FATAL: ' + (e && e.stack || e)); process.exit(1); });
