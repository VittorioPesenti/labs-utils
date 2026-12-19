#!/usr/bin/env node
'use strict';
// Migra un clan LEGION viejo (LEGION-01..10) a un clan nuevo con nombre random con aura.
// Cada worker corre en su propio runner/IP de GitHub Actions (10 en paralelo).
// 1) el lider viejo abandona el clan viejo (el servidor pasa la jefatura al siguiente)
// 2) el lider viejo funda el clan nuevo con el nombre nuevo
// 3) los otros 49 miembros abandonan el clan viejo, piden entrar al nuevo y el lider acepta
const fs = require('fs');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const TOKENS = 'tokens_MOM_actions.json.enc';
const CONFIG = 'migracion_legion.json';
const WORKER = Number(process.env.WORKER || 0);
const PASS = process.env.ESTADO_PASS || '';
const OUT = 'migracion_worker_' + WORKER + '.json';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' [M' + WORKER + '] ' + s); }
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
    try { last = await raw(method, p, body, token); }
    catch (e) { last = { status: 0, json: { error: e.message } }; }
    if (last.status === 200) return last;
    if (last.status === 429) { log('  429 en ' + p + ': ' + (last.json.error || '') + ' -> espero 5s'); await sleep(5000); continue; }
    if (last.status === 0 || last.status === 502 || last.status === 503) { await sleep(2000 + a * 1500); continue; }
    return last;
  }
  return last;
}
async function getBrute(name, token) {
  const r = await req('GET', 'brute/' + encodeURIComponent(name), undefined, token);
  return r.json.brute || null;
}
async function findClanByName(name) {
  for (let page = 1; page <= 8; page++) {
    const r = await req('GET', 'clans?page=' + page + '&q=' + encodeURIComponent(name), undefined, undefined, 4);
    const rows = r.json.rows || [];
    const hit = rows.find(x => String(x.name || '').toLowerCase() === name.toLowerCase());
    if (hit) return hit;
    if (rows.length === 0 || page >= (r.json.pages || 1)) break;
    await sleep(150);
  }
  return null;
}
async function clanMemberNames(id) {
  const names = []; const seen = new Set();
  const first = await req('GET', 'clan/' + id + '?page=1', undefined, undefined, 4);
  if (!first.json || !first.json.clan) return { names, clan: null };
  const pages = first.json.pages || 1;
  for (let page = 1; page <= pages; page++) {
    const d = page === 1 ? first : await req('GET', 'clan/' + id + '?page=' + page, undefined, undefined, 4);
    for (const row of (d.json.rows || [])) {
      const k = String(row.name || '').toLowerCase();
      if (row.name && !seen.has(k)) { seen.add(k); names.push(row.name); }
    }
    if (page < pages) await sleep(200);
  }
  return { names, clan: first.json.clan };
}
(async () => {
  if (!PASS) throw new Error('Falta ESTADO_PASS');
  const cfgAll = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  const e = cfgAll.migraciones.find(x => x.workerIndex === WORKER) || cfgAll.migraciones[WORKER - 1];
  if (!e) throw new Error('No hay migracion para worker ' + WORKER);
  const leader = e.oldLeader, newName = e.newName, oldId = e.oldClanId;
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const tokDe = (n) => map.get(String(n).toLowerCase());
  if (!tokDe(leader)) throw new Error('sin token del lider ' + leader);
  log('MIGRACION ' + e.oldName + ' #' + oldId + ' -> "' + newName + '" | lider ' + leader + ' | miembros ' + e.members.length);

  // 1) lider viejo sale del clan viejo
  let bl = await getBrute(leader, tokDe(leader));
  if (!bl) throw new Error('no pude leer al lider ' + leader);
  let oldLeft = false;
  if (bl.clan && Number(bl.clan.id) === oldId) {
    for (let a = 0; a < 4; a++) {
      const lv = await req('POST', 'clan/leave', { name: leader }, tokDe(leader));
      log('  lider leave intento ' + (a + 1) + ': HTTP ' + lv.status + ' ' + JSON.stringify(lv.json).slice(0, 120));
      if (lv.status === 200) { oldLeft = true; break; }
      if (lv.status === 429) await sleep(6000);
    }
    await sleep(500);
    bl = await getBrute(leader, tokDe(leader));
    if (bl && bl.clan && Number(bl.clan.id) === oldId) throw new Error('el lider sigue en el clan viejo');
    log('  lider fuera del clan viejo -> clan ' + JSON.stringify(bl && bl.clan));
  } else if (!bl.clan) {
    log('  lider ya estaba sin clan');
  } else if (bl.clan.name === newName) {
    log('  lider ya esta en el clan nuevo ' + bl.clan.id);
  } else {
    log('  ATENCION: lider esta en otro clan ' + JSON.stringify(bl.clan));
  }

  // 2) crear (o encontrar) el clan nuevo
  let newId = (bl && bl.clan && bl.clan.name === newName) ? Number(bl.clan.id) : null;
  if (!newId) {
    const found = await findClanByName(newName);
    if (found) { newId = Number(found.id); log('  clan nuevo ya existia: ' + newId); }
  }
  if (!newId) {
    for (let a = 0; a < 6 && !newId; a++) {
      let r;
      try { r = await raw('POST', 'clan/create', { name: leader, clanName: newName }, tokDe(leader)); }
      catch (er) { r = { status: 0, json: { error: er.message } }; }
      log('  clan/create intento ' + (a + 1) + ': HTTP ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 160));
      if (r.status === 200 && r.json.clan && r.json.clan.id) { newId = Number(r.json.clan.id); break; }
      if (r.status === 429 || r.status === 0) {
        const found = await findClanByName(newName); if (found) { newId = Number(found.id); break; }
        await sleep(65000); continue;
      }
      if (/ya perteneces|ya tienes clan|ya est/i.test(JSON.stringify(r.json))) {
        bl = await getBrute(leader, tokDe(leader));
        if (bl && bl.clan) { newId = Number(bl.clan.id); break; }
      }
      break;
    }
  }
  if (!newId) throw new Error('no pude crear/encontrar el clan nuevo "' + newName + '"');
  log('  clan nuevo: ' + newName + ' #' + newId);
  await sleep(600);

  // 3) mover a los otros 49
  let movidos = 0, yaEstaban = 0; let fails = [];
  const pendientes = new Set(e.members.filter(n => n !== leader));
  for (let ronda = 0; ronda < 3 && pendientes.size > 0; ronda++) {
    if (ronda > 0) { log('  ronda de reintento ' + (ronda + 1) + ': quedan ' + pendientes.size); await sleep(2500); }
    for (const name of [...pendientes]) {
      const token = tokDe(name);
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
          await sleep(250);
        }
        let joined = false; let lastErr = '';
        for (let a = 0; a < 4 && !joined; a++) {
          const j = await req('POST', 'clan/join', { name, clan: newId }, token);
          if (j.status === 200) {
            const an = await req('POST', 'clan/answer', { name: leader, who: name, accept: true }, tokDe(leader));
            if (an.status === 200) joined = true;
            else { lastErr = 'answer HTTP ' + an.status + ' ' + JSON.stringify(an.json).slice(0, 80); await sleep(1200); }
          } else {
            lastErr = 'join HTTP ' + j.status + ' ' + JSON.stringify(j.json).slice(0, 100);
            if (j.status === 429) await sleep(4000); else await sleep(800);
          }
        }
        if (joined) { movidos++; pendientes.delete(name); fails = fails.filter(f => f.name !== name); log('  movido ' + name + ' (' + (movidos + yaEstaban) + '/49)'); }
        else if (ronda === 2) { if (!fails.some(f => f.name === name)) fails.push({ name, why: lastErr || 'no se pudo unir' }); }
      } catch (er) { if (ronda === 2) fails.push({ name, why: er.message }); }
      await sleep(220);
    }
  }
  await sleep(1000);
  const nuevo = await clanMemberNames(newId);
  const setNew = new Set(nuevo.names.map(x => x.toLowerCase()));
  const faltanEnNuevo = e.members.filter(n => !setNew.has(n.toLowerCase()));
  const oldInfo = await req('GET', 'clan/' + oldId, undefined, undefined, 3);
  const oldMembers = oldInfo.json && oldInfo.json.clan ? oldInfo.json.clan.members : 0;
  const ok = movidos + yaEstaban === 49 && nuevo.names.length === 50 && faltanEnNuevo.length === 0;
  const out = {
    worker: WORKER, oldClanId: oldId, oldName: e.oldName, newName, newClanId: newId, oldLeader: leader,
    oldLeaderLeft: oldLeft, movedNow: movidos, alreadyInNew: yaEstaban, newMembersCount: nuevo.names.length,
    faltanEnNuevo, fails, oldClanMembersLeft: oldMembers, ok, finished: new Date().toISOString(),
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  log('FIN ' + e.oldName + ' -> ' + newName + ' #' + newId + ' | en nuevo ' + nuevo.names.length + '/50 | movidos ' + movidos + ' (+' + yaEstaban + ' ya) | fallos ' + fails.length + ' | viejo quedan ' + oldMembers + ' | OK=' + ok);
  if (fails.length) log('  fallos: ' + fails.slice(0, 10).map(f => f.name + ':' + f.why).join(' | '));
})().catch(e => { log('ERROR FATAL: ' + (e && e.stack || e)); process.exit(1); });
