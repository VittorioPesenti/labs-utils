#!/usr/bin/env node
'use strict';
// Crea 6 brutos nuevos con nombres random (no vinculados), forma 2 clanes pequeños
// con nombres raros, los hace jugar 1 guerra entre ellos (2 batallas) y los disuelve.
// Todo desde una IP de runner de GitHub distinta por worker. No guarda tokens.
const fs = require('fs');
const API = 'https://elbruto.my/api/';
const WORKER = Number(process.env.WORKER || 0);
const PLAN = JSON.parse(fs.readFileSync('decoy2_plan.json', 'utf8'));
const OUT = 'decoy2_worker_' + WORKER + '.json';
const COOLDOWN_MS = 5400;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' [D2-' + WORKER + '] ' + s); }
function rand(seed) { let s = Math.abs(seed) + 131; return function (n) { s = s * 16807 % 2147483647; return (s & 0x3FFFFFFF) % n; }; }
function nameLook(name) {
  const n = String(name).toLowerCase(); let h = 0;
  for (let i = 0; i < n.length; i++) { const c = n.charCodeAt(i); h ^= c; h &= 16777215; h *= c; }
  const r = rand(h); r(1073741823);
  const out = [r(2), 0];
  for (let i = 0; i < 14; i++) out.push(r(100));
  return out.join(';');
}
async function raw(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers['X-Token'] = token;
  const r = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  const text = await r.text(); let j = {};
  try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
  return { status: r.status, json: j };
}
async function req(method, p, body, token, tries = 5) {
  let last = { status: 0, json: { error: 'sin respuesta' } };
  for (let a = 0; a < tries; a++) {
    try { last = await raw(method, p, body, token); } catch (e) { last = { status: 0, json: { error: e.message } }; }
    if (last.status === 200) return last;
    if (last.status === 429) { log('  429 en ' + p + ': ' + (last.json.error || '') + ' -> espero 5s'); await sleep(5000); continue; }
    if (last.status === 0 || last.status === 502 || last.status === 503) { await sleep(1800 + a * 1000); continue; }
    return last;
  }
  return last;
}
async function getBrute(name, token) { const r = await req('GET', 'brute/' + encodeURIComponent(name), undefined, token); return r.json.brute || null; }
async function createBrute(name) {
  const chk = await raw('GET', 'name/' + encodeURIComponent(name));
  if (!(chk.json && chk.json.valid && chk.json.free)) throw new Error('nombre no disponible: ' + name + ' ' + JSON.stringify(chk.json));
  const look = nameLook(name);
  for (let a = 0; a < 6; a++) {
    let r;
    try { r = await raw('POST', 'create', { name, look, master: null, clone: null }); }
    catch (er) { r = { status: 0, json: { error: er.message } }; }
    if (r.status === 200 && r.json.brute && r.json.token) {
      log('  creado ' + name + ' id=' + r.json.brute.id + ' L' + r.json.brute.level);
      await sleep(COOLDOWN_MS);
      return { name, id: r.json.brute.id, level: r.json.brute.level, token: r.json.token };
    }
    const msg = JSON.stringify(r.json || {});
    log('  create ' + name + ' intento ' + (a + 1) + ': HTTP ' + r.status + ' ' + msg.slice(0, 140));
    if (r.status === 429 && /Espera\s+(\d+)\s*s/i.test(msg)) {
      const m = /Espera\s+(\d+)\s*s/i.exec(msg); await sleep((Number(m[1]) + 1) * 1000); continue;
    }
    if (r.status === 429 || r.status === 0) { await sleep(8000 + a * 3000); continue; }
    break;
  }
  throw new Error('no pude crear ' + name);
}
async function crearClan(clanName, brs) {
  const leader = brs[0];
  let clanId = null;
  for (let a = 0; a < 6 && !clanId; a++) {
    let r;
    try { r = await raw('POST', 'clan/create', { name: leader.name, clanName }, leader.token); }
    catch (er) { r = { status: 0, json: { error: er.message } }; }
    log('  clan/create ' + clanName + ' intento ' + (a + 1) + ': HTTP ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 120));
    if (r.status === 200 && r.json.clan && r.json.clan.id) { clanId = Number(r.json.clan.id); break; }
    if (r.status === 429 || r.status === 0) { await sleep(65000); continue; }
    break;
  }
  if (!clanId) throw new Error('no pude crear clan ' + clanName);
  await sleep(400);
  for (const m of brs.slice(1)) {
    let joined = false, lastErr = '';
    for (let a = 0; a < 4 && !joined; a++) {
      const j = await req('POST', 'clan/join', { name: m.name, clan: clanId }, m.token);
      if (j.status === 200) {
        const an = await req('POST', 'clan/answer', { name: leader.name, who: m.name, accept: true }, leader.token);
        if (an.status === 200) joined = true; else lastErr = 'answer ' + an.status;
      } else lastErr = 'join ' + j.status + ' ' + JSON.stringify(j.json).slice(0, 80);
      if (!joined) await sleep(800);
    }
    if (!joined) throw new Error('no pude unir ' + m.name + ' a ' + clanName + ': ' + lastErr);
    await sleep(250);
  }
  return clanId;
}
(async () => {
  const pair = PLAN.pares.find(x => x.worker === WORKER);
  if (!pair) throw new Error('worker no esta en el plan');
  log('Par ' + pair.a.clanName + ' vs ' + pair.b.clanName + ' | 6 brutos nuevos');
  const brsA = [], brsB = [];
  for (const n of pair.a.members) brsA.push(await createBrute(n));
  for (const n of pair.b.members) brsB.push(await createBrute(n));
  const clanA = await crearClan(pair.a.clanName, brsA);
  log(pair.a.clanName + ' #' + clanA + ' listo');
  const clanB = await crearClan(pair.b.clanName, brsB);
  log(pair.b.clanName + ' #' + clanB + ' listo');
  await sleep(500);
  const wars = [];
  for (const [who, myClan, myBrs, target] of [['A', clanA, brsA, clanB], ['B', clanB, brsB, clanA]]) {
    const leader = myBrs[0];
    let ch = null;
    for (let a = 0; a < 4 && !ch; a++) {
      const r = await req('POST', 'war/challenge', { name: leader.name, clan: target, team: myBrs.map(x => x.name) }, leader.token);
      if (r.status === 200 && r.json.id) ch = r.json.id;
      else { log('  challenge ' + pair[who.toLowerCase()].clanName + ' HTTP ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 120)); await sleep(1200 + a * 800); }
    }
    if (!ch) throw new Error('no pude retar clan ' + target);
    await sleep(650);
    const b = await (await fetch(API + 'war/battle?id=' + ch)).json();
    wars.push({ id: ch, attacker: b.attacker, defender: b.defender, won: b.won, draw: b.draw, coins: b.coins, team: myBrs.map(x => x.name) });
    log('  GUERRA #' + ch + ': ' + b.attacker + ' -> ' + b.defender + ' | ' + (b.draw ? 'EMPATE' : b.won ? 'GANO' : 'PERDIO') + ' | coins ' + b.coins);
    await sleep(1000);
  }
  // Disolver ambos clanes (todos salen)
  const deleted = [];
  for (const [clanName, id, brs] of [[pair.a.clanName, clanA, brsA], [pair.b.clanName, clanB, brsB]]) {
    let leaves = 0;
    for (const m of brs) {
      for (let a = 0; a < 3; a++) {
        const b = await getBrute(m.name, m.token);
        if (b && !b.clan) { leaves++; break; }
        if (b && b.clan && Number(b.clan.id) !== id) { leaves++; break; }
        const lv = await req('POST', 'clan/leave', { name: m.name }, m.token);
        if (lv.status === 200) { leaves++; break; }
        await sleep(1000);
      }
      await sleep(150);
    }
    await sleep(300);
    const c = await req('GET', 'clan/' + id, undefined, undefined, 3);
    const existe = !!(c.json && c.json.clan);
    deleted.push({ clanName, clanId: id, leaves, existe });
    log('  disuelto ' + clanName + '#' + id + ' | salieron ' + leaves + '/3 | existe=' + existe);
  }
  const ok = wars.length === 2 && deleted.every(d => d.leaves === 3 && !d.existe);
  fs.writeFileSync(OUT, JSON.stringify({ worker: WORKER, pares: [{ name: pair.a.clanName, id: clanA, members: pair.a.members }, { name: pair.b.clanName, id: clanB, members: pair.b.members }], wars, deleted, ok, finished: new Date().toISOString() }, null, 2));
  log('FIN OK=' + ok + ' | guerras ' + wars.length + '/2 | clanes disueltos ' + deleted.filter(d => !d.existe).length + '/2');
})().catch(e => { log('ERROR FATAL: ' + (e && e.stack || e)); process.exit(1); });
