#!/usr/bin/env node
'use strict';
// Traspaso de monedas LEGION -> MOM/GODS con duelos con apuesta.
// Cada LEGION con monedas reta apostando TODO su saldo a un top MOM/GODS (los de mayor nivel).
// El MOM/GODS acepta el reto inmediatamente y se resuelve el duelo: el ganador se lleva las dos apuestas.
// Si gana el LEGION, queda con el doble y vuelve a retar en la siguiente ronda hasta quedar en 0.
// Ritmo lento (1 duelo a la vez, 3.5 s por defecto) para no saturar el servidor.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const DIR = __dirname;
const TOKENS = path.join(DIR, 'tokens_MOM_actions.json.enc');
const LEGIONFILE = path.join(DIR, 'legion_500.json');
const TODOSFILE = path.join(DIR, 'reclamar_todos.json');
const OUT = path.join(DIR, 'traspaso_monedas.json');
const PASS = process.env.ESTADO_PASS || '';
const DELAY = Number(process.env.TRASPASO_DELAY || 3500);
const MAX_ROUNDS = Number(process.env.TRASPASO_MAX_ROUNDS || 30);
const MIN_STAKE = 10;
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
  const legión = JSON.parse(fs.readFileSync(LEGIONFILE, 'utf8'));
  const legSet = new Set(legión.map(x => String(x).toLowerCase()));
  const todos = JSON.parse(fs.readFileSync(TODOSFILE, 'utf8'));
  const momNames = todos.filter(x => !legSet.has(String(x).toLowerCase()));
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const stateOf = async (n) => {
    const t = map.get(n.toLowerCase());
    if (!t) throw new Error('sin token ' + n);
    return (await req('POST', 'coins/state', { name: n }, t)).json;
  };
  log('=== TRASPASO LEGION -> MOM/GODS | ' + legión.length + ' LEGION | ' + momNames.length + ' MOM/GODS | delay ' + DELAY + 'ms ===');
  // 1) Saldos iniciales LEGION y niveles de MOM/GODS
  const balance = new Map();
  {
    let i = 0;
    async function w() {
      while (true) {
        const idx = i++;
        if (idx >= legión.length) break;
        const n = legión[idx];
        try { const s = await stateOf(n); balance.set(n, s.coins || 0); } catch (e) { balance.set(n, -1); }
        await sleep(60);
      }
    }
    await Promise.all([w(), w(), w()]);
  }
  const conSaldo = [...balance.entries()].filter(([, c]) => c >= MIN_STAKE);
  const errIni = [...balance.entries()].filter(([, c]) => c < 0).map(([n]) => n);
  if (errIni.length) for (const n of errIni) { try { const s = await stateOf(n); balance.set(n, s.coins || 0); } catch (e) {} }
  log('LEGION con monedas >= ' + MIN_STAKE + ': ' + conSaldo.length + ' | total LEGION ' + [...balance.values()].filter(c => c > 0).reduce((a, b) => a + b, 0) + ' | errores saldo ' + errIni.length);
  const momInfo = [];
  for (const n of momNames) {
    try { const s = await stateOf(n); momInfo.push({ name: n, level: s.level || 0, coins: s.coins || 0, token: map.get(n.toLowerCase()) }); }
    catch (e) { log('MOM sin estado ' + n + ': ' + e.message); }
  }
  momInfo.sort((a, b) => b.level - a.level || b.coins - a.coins);
  log('MOM/GODS ordenados por nivel: ' + momInfo.slice(0, 8).map(x => x.name + ' L' + x.level).join(' | '));
  const out = { generado: new Date().toISOString(), legionConSaldoInicial: conSaldo.length, rondas: [], duelos: [], fail: [], resumen: {} };
  const save = () => fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  save();
  let rr = 0, totalDuelos = 0, momWins = 0, legWins = 0;
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const activos = [...balance.entries()].filter(([, c]) => c >= MIN_STAKE).map(([n]) => n);
    const totalLeg = [...balance.values()].filter(c => c > 0).reduce((a, b) => a + b, 0);
    log('=== RONDA ' + round + ' | activos ' + activos.length + ' | monedas LEGION ' + totalLeg + ' ===');
    if (!activos.length) break;
    let rMom = 0, rLeg = 0, rFail = 0;
    for (const leg of activos) {
      let stake = balance.get(leg) || 0;
      // saldo real por si acaso
      try { const sl = await stateOf(leg); stake = sl.coins || 0; balance.set(leg, stake); } catch (e) { out.fail.push({ ronda: round, leg, why: 'state: ' + e.message }); rFail++; await sleep(DELAY); continue; }
      if (stake < MIN_STAKE) continue;
      const legT = map.get(leg.toLowerCase());
      // elegir MOM/GODS con monedas suficientes, priorizando mayor nivel (rueda)
      let mom = null, sm = null;
      for (let k = 0; k < momInfo.length; k++) {
        const cand = momInfo[(rr + k) % momInfo.length];
        try {
          const s = await stateOf(cand.name);
          if ((s.coins || 0) >= stake) { mom = cand.name; sm = s; rr = (rr + k + 1) % momInfo.length; break; }
        } catch (e) {}
        await sleep(150);
      }
      if (!mom) { out.fail.push({ ronda: round, leg, stake, why: 'sin MOM con monedas suficientes' }); rFail++; await sleep(DELAY); continue; }
      const momT = map.get(mom.toLowerCase());
      try {
        const ch = await req('POST', 'coins/challenge', { name: leg, to: mom, stake }, legT);
        if (ch.status !== 200) throw new Error('challenge HTTP ' + ch.status + ' ' + JSON.stringify(ch.json).slice(0, 100));
        let inc = null;
        for (let k = 0; k < 6 && !inc; k++) {
          await sleep(k === 0 ? 500 : 800);
          const ms = await stateOf(mom);
          inc = (ms.incoming || []).find(x => String(x.rival || '').toLowerCase() === leg.toLowerCase() && (!x.status || x.status === 'pending'));
        }
        if (!inc) throw new Error('no llegó reto a ' + mom);
        const ans = await req('POST', 'coins/answer', { name: mom, id: inc.id, accept: true }, momT);
        if (ans.status !== 200) throw new Error('answer HTTP ' + ans.status + ' ' + JSON.stringify(ans.json).slice(0, 100));
        let winner = null;
        try { const d = await req('GET', 'coins/duel?id=' + encodeURIComponent(inc.id), null, momT); winner = d.json.winner || null; } catch (e) {}
        await sleep(250);
        const sl2 = await stateOf(leg);
        const sm2 = await stateOf(mom);
        const coinsAfter = sl2.coins || 0;
        balance.set(leg, coinsAfter);
        if (winner === mom) rMom++; else if (winner === leg) rLeg++;
        totalDuelos++; if (winner === mom) momWins++; else if (winner === leg) legWins++;
        out.duelos.push({ ronda: round, leg, mom, stake, winner, duel: inc.id, legCoins: coinsAfter, momCoins: sm2.coins });
        if (totalDuelos % 25 === 0) log('progreso: ' + totalDuelos + ' duelos | MOM ' + momWins + ' | LEGION ' + legWins + ' | fail ' + out.fail.length + ' | ronda ' + round + ' ' + leg + ' ' + stake + ' vs ' + mom + ' -> ' + winner + ' | LEGION ' + coinsAfter);
      } catch (e) {
        rFail++;
        out.fail.push({ ronda: round, leg, mom, stake, why: e.message });
        log('R' + round + ' FALLO ' + leg + ' (' + stake + ') vs ' + mom + ': ' + e.message);
        try { const sl2 = await stateOf(leg); balance.set(leg, sl2.coins || 0); } catch (e2) {}
      }
      save();
      await sleep(DELAY);
    }
    out.rondas.push({ ronda: round, activos: activos.length, momWins: rMom, legionWins: rLeg, fail: rFail, restanteLegion: [...balance.values()].filter(c => c > 0).reduce((a, b) => a + b, 0) });
    save();
    log('--- fin ronda ' + round + ': MOM ' + rMom + ' | LEGION ' + rLeg + ' | fail ' + rFail + ' | monedas LEGION restantes ' + [...balance.values()].filter(c => c > 0).reduce((a, b) => a + b, 0) + ' ---');
  }
  // Resumen final con consulta en vivo
  let legTotal = 0, momTotal = 0; const legRest = [];
  for (const n of legión) {
    try { const s = await stateOf(n); legTotal += s.coins || 0; if ((s.coins || 0) > 0) legRest.push({ name: n, coins: s.coins }); } catch (e) {}
    await sleep(50);
  }
  for (const n of momNames) {
    try { const s = await stateOf(n); momTotal += s.coins || 0; } catch (e) {}
    await sleep(50);
  }
  out.resumen = { totalDuelos, momWins, legWins, fail: out.fail.length, legionRestante: legTotal, legionConMonedas: legRest, momTotal };
  save();
  log('FIN: duelos ' + totalDuelos + ' | MOM gana ' + momWins + ' | LEGION gana ' + legWins + ' | fail ' + out.fail.length);
  log('MONEDAS FINALES: LEGION ' + legTotal + ' (en ' + legRest.length + ' brutos) | MOM/GODS ' + momTotal + ' | total ' + (legTotal + momTotal));
  if (legRest.length) log('LEGION con monedas restantes: ' + legRest.slice(0, 20).map(x => x.name + ':' + x.coins).join(', '));
})().catch(e => { log('ERROR FATAL: ' + e.message); process.exit(1); });
