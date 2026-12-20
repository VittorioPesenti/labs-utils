#!/usr/bin/env node
'use strict';
// Migra un clan FURIA viejo (FURIA-01..06) a un clan nuevo con nombre normal/creativo.
// El nuevo lider (bruto con nombre normal) crea el clan nuevo, se pasan los 49 miembros
// y el lider viejo (bot) queda libre para irse a La Vieja Guardia en el job de fusion.
const fs = require('fs');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const TOKENS = 'tokens_MOM_actions.json.enc';
const PLAN = JSON.parse(fs.readFileSync('furias_lideres_plan.json', 'utf8'));
const NUEVOS = JSON.parse(fs.readFileSync('furias_lideres_nuevos.json', 'utf8'));
const WORKER = Number(process.env.WORKER || 0);
const PASS = process.env.ESTADO_PASS || '';
const OUT = 'fur_migracion_worker_' + WORKER + '.json';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' [F' + WORKER + '] ' + s); }
function decryptTokens() {
  const raw = fs.readFileSync(TOKENS, 'utf8').replace(/\s+/g, '');
  const buf = Buffer.from(raw, 'base64');
  const salt = buf.slice(8, 16), ct = buf.slice(16);
  const keyiv = crypto.pbkdf2Sync(PASS, salt, 200000, 48, 'sha256');
  const d = crypto.createDecipheriv('aes-256-cbc', keyiv.slice(0, 32), keyiv.slice(32, 48));
  return JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString('utf8'));
}
async function raw(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers['X-Token'] = token;
  const r = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  const text = await r.text(); let j = {};
  try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
  return { status: r.status, json: j };
}
async function req(method, p, body, token, tries = 6) {
  let last = { status: 0, json: { error: 'sin respuesta' } };
  for (let a = 0; a < tries; a++) {
    try { last = await raw(method, p, body, token); } catch (e) { last = { status: 0, json: { error: e.message } }; }
    if (last.status === 200) return last;
    if (last.status === 429) { log('  429 en ' + p + ': ' + (last.json.error || '') + ' -> espero 5s'); await sleep(5000); continue; }
    if (last.status === 0 || last.status === 502 || last.status === 503) { await sleep(2000 + a * 1200); continue; }
    return last;
  }
  return last;
}
async function getBrute(name, token) { const r = await req('GET', 'brute/' + encodeURIComponent(name), undefined, token); return r.json.brute || null; }
async function getClan(id) { const r = await req('GET', 'clan/' + id, undefined, undefined, 4); return r.json.clan || null; }
async function findClanByName(name) {
  for (let page = 1; page <= 8; page++) {
    const r = await req('GET', 'clans?page=' + page + '&q=' + encodeURIComponent(name), undefined, undefined, 4);
    const rows = r.json.rows || [];
    const hit = rows.find(x => String(x.name || '').toLowerCase() === name.toLowerCase());
    if (hit) return hit;
    if (!rows.length || page >= (r.json.pages || 1)) break;
    await sleep(150);
  }
  return null;
}
async function clanMemberNames(id) {
  const names = [], seen = new Set();
  const first = await req('GET', 'clan/' + id + '?page=1', undefined, undefined, 4);
  if (!first.json.clan) return { names, clan: null };
  const pages = first.json.pages || 1;
  for (let page = 1; page <= pages; page++) {
    const d = page === 1 ? first : await req('GET', 'clan/' + id + '?page=' + page, undefined, undefined, 4);
    for (const row of (d.json.rows || [])) { const k = String(row.name || '').toLowerCase(); if (row.name && !seen.has(k)) { seen.add(k); names.push(row.name); } }
    if (page < pages) await sleep(180);
  }
  return { names, clan: first.json.clan };
}
(async () => {
  if (!PASS) throw new Error('Falta ESTADO_PASS');
  const e = PLAN.lideres.find(x => x.worker === WORKER);
  if (!e) throw new Error('worker ' + WORKER + ' no esta en el plan');
  const n = NUEVOS.lideres.find(x => x.worker === WORKER);
  if (!n || !n.id) throw new Error('falta lider nuevo worker ' + WORKER);
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const tok = (nm) => map.get(String(nm).toLowerCase());
  const newName = e.newName, newClanName = e.clanName, oldId = e.oldClanId, oldLeader = e.oldLeader;
  if (!tok(newName)) throw new Error('sin token nuevo lider ' + newName);
  if (!tok(oldLeader)) throw new Error('sin token viejo lider ' + oldLeader);
  log('MIGRAR ' + e.oldClanName + '#' + oldId + ' + ' + oldLeader + ' -> "' + newClanName + '" con lider ' + newName);

  // 1) lider nuevo crea el clan nuevo (o lo encuentra si es reintento)
  let newId = null;
  let bn = await getBrute(newName, tok(newName));
  if (!bn) throw new Error('no pude leer nuevo lider ' + newName);
  if (bn.clan) {
    if (bn.clan.name === newClanName) { newId = Number(bn.clan.id); log('  nuevo lider ya esta en clan ' + newId); }
    else throw new Error('nuevo lider ya esta en otro clan ' + JSON.stringify(bn.clan));
  }
  if (!newId) {
    const found = await findClanByName(newClanName);
    if (found) { log('  clan nuevo ya existia #' + found.id + ' lider ' + found.leader); newId = Number(found.id); }
  }
  if (!newId) {
    for (let a = 0; a < 6 && !newId; a++) {
      let r;
      try { r = await raw('POST', 'clan/create', { name: newName, clanName: newClanName }, tok(newName)); }
      catch (er) { r = { status: 0, json: { error: er.message } }; }
      log('  clan/create intento ' + (a + 1) + ': HTTP ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 160));
      if (r.status === 200 && r.json.clan && r.json.clan.id) { newId = Number(r.json.clan.id); break; }
      if (r.status === 429 || r.status === 0) { const f = await findClanByName(newClanName); if (f) { newId = Number(f.id); break; } await sleep(65000); continue; }
      if (/ya perteneces|ya tienes clan/i.test(JSON.stringify(r.json))) { bn = await getBrute(newName, tok(newName)); if (bn && bn.clan) { newId = Number(bn.clan.id); break; } }
      break;
    }
  }
  if (!newId) throw new Error('no pude crear/encontrar clan ' + newClanName);
  log('  clan nuevo: ' + newClanName + ' #' + newId + ' | lider ' + (await getClan(newId))?.leader);
  await sleep(500);

  // 2) pasar a los 49 miembros (todos menos el lider viejo)
  let movidos = 0, yaEstaban = 0; let fails = [];
  const pendientes = new Set(e.members.filter(x => x !== oldLeader));
  for (let ronda = 0; ronda < 3 && pendientes.size > 0; ronda++) {
    if (ronda > 0) { log('  ronda reintento ' + (ronda + 1) + ': quedan ' + pendientes.size); await sleep(2500); }
    for (const name of [...pendientes]) {
      const token = tok(name);
      if (!token) { fails.push({ name, why: 'sin token' }); pendientes.delete(name); continue; }
      try {
        let b = await getBrute(name, token);
        if (!b) { fails.push({ name, why: 'brute null' }); continue; }
        if (b.clan && Number(b.clan.id) === newId) { yaEstaban++; pendientes.delete(name); continue; }
        if (b.clan && Number(b.clan.id) !== oldId) { fails.push({ name, why: 'en otro clan ' + JSON.stringify(b.clan) }); pendientes.delete(name); continue; }
        if (b.clan && Number(b.clan.id) === oldId) {
          let ok = false;
          for (let a = 0; a < 4 && !ok; a++) {
            const lv = await req('POST', 'clan/leave', { name }, token);
            if (lv.status === 200) ok = true;
            else { log('  ' + name + ' leave HTTP ' + lv.status + ' ' + JSON.stringify(lv.json).slice(0, 100)); await sleep(1500 + a * 1000); }
          }
          if (!ok) { fails.push({ name, why: 'no pudo salir del clan viejo' }); continue; }
          await sleep(220);
        }
        let joined = false, lastErr = '';
        for (let a = 0; a < 4 && !joined; a++) {
          const j = await req('POST', 'clan/join', { name, clan: newId }, token);
          if (j.status === 200) {
            const an = await req('POST', 'clan/answer', { name: newName, who: name, accept: true }, tok(newName));
            if (an.status === 200) joined = true;
            else { lastErr = 'answer ' + an.status + ' ' + JSON.stringify(an.json).slice(0, 80); await sleep(1000); }
          } else { lastErr = 'join ' + j.status + ' ' + JSON.stringify(j.json).slice(0, 100); if (j.status === 429) await sleep(4000); else await sleep(800); }
        }
        if (joined) { movidos++; pendientes.delete(name); fails = fails.filter(f => f.name !== name); if (movidos % 10 === 0) log('  movidos ' + (movidos + yaEstaban) + '/49'); }
        else if (ronda === 2 && !fails.some(f => f.name === name)) fails.push({ name, why: lastErr || 'no se pudo unir' });
      } catch (er) { if (ronda === 2 && !fails.some(f => f.name === name)) fails.push({ name, why: er.message }); }
      await sleep(200);
    }
  }

  // 3) sacar al viejo lider del clan viejo (ya quedo solo)
  let oldLeft = false;
  let bo = await getBrute(oldLeader, tok(oldLeader));
  if (!bo) throw new Error('no pude leer viejo lider ' + oldLeader);
  if (bo.clan && Number(bo.clan.id) === oldId) {
    for (let a = 0; a < 4; a++) {
      const lv = await req('POST', 'clan/leave', { name: oldLeader }, tok(oldLeader));
      log('  leave viejo lider HTTP ' + lv.status + ' ' + JSON.stringify(lv.json).slice(0, 100));
      if (lv.status === 200) { oldLeft = true; break; }
      await sleep(1500 + a * 1000);
    }
    await sleep(500);
  } else if (!bo.clan) { oldLeft = true; }
  bo = await getBrute(oldLeader, tok(oldLeader));
  const oldLeaderFree = !!(bo && !bo.clan);

  await sleep(800);
  const nuevo = await clanMemberNames(newId);
  const setNew = new Set(nuevo.names.map(x => x.toLowerCase()));
  const esperados = [newName, ...e.members.filter(x => x !== oldLeader)];
  const faltan = esperados.filter(x => !setNew.has(x.toLowerCase()));
  const oldInfo = await req('GET', 'clan/' + oldId, undefined, undefined, 3);
  const oldExists = !!(oldInfo.json && oldInfo.json.clan);
  const ok = movidos + yaEstaban === 49 && nuevo.names.length === 50 && faltan.length === 0 && oldLeaderFree && !oldExists;
  const out = {
    worker: WORKER, oldClanId: oldId, oldClanName: e.oldClanName, oldLeader, oldLeaderFree, oldLeft,
    newClanId: newId, newClanName, newLeader: newName, newLeaderId: n.id,
    movedNow: movidos, alreadyInNew: yaEstaban, newMembersCount: nuevo.names.length, faltanEnNuevo: faltan,
    fails, oldClanStillExists: oldExists, ok, finished: new Date().toISOString(),
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  log('FIN ' + e.oldClanName + ' -> ' + newClanName + '#' + newId + ' | lider ' + newName + ' | miembros ' + nuevo.names.length + '/50 | movidos ' + movidos + ' (+' + yaEstaban + ') | viejo libre=' + oldLeaderFree + ' | viejo existe=' + oldExists + ' | fallos ' + fails.length + ' | OK=' + ok);
  if (fails.length) log(' fallos: ' + fails.slice(0, 10).map(f => f.name + ':' + f.why).join(' | '));
})().catch(e => { log('ERROR FATAL: ' + (e && e.stack || e)); process.exit(1); });
