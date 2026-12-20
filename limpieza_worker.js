#!/usr/bin/env node
'use strict';
// Limpieza de guerra: un worker (IP de runner distinto) por cada clan.
// Crea 3 brutos con nombres de jugador real, les pone BRUTE_PASS, funda el clan
// con el primero como jefe, une a los otros 2 y guarda tokens para fusionarlos.
// No imprime tokens.
const fs = require('fs');
const path = require('path');
const API = 'https://elbruto.my/api/';
const WORKER = Number(process.env.WORKER || 0);
const NEWPASS = process.env.BRUTE_PASS || '';
const COOLDOWN_MS = Number(process.env.COOLDOWN_MS || 5400);
const PLAN = JSON.parse(fs.readFileSync(process.env.PLAN_FILE || 'limpieza_plan.json', 'utf8'));
const DIR = path.join(__dirname, '.trabajo');
const OUT = path.join(DIR, 'limpieza_worker_' + WORKER + '.json');
const OUT_TOKENS = path.join(DIR, 'limpieza_worker_' + WORKER + '_tokens.json');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' [LIM' + WORKER + '] ' + s); }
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
    if (last.status === 429 && /Espera\s+\d+\s*s/i.test(String(last.json && last.json.error || ''))) {
      const m = /Espera\s+(\d+)\s*s/i.exec(String(last.json.error));
      log('  429 en ' + p + ', espero ' + (Number(m[1]) + 2) + 's');
      await sleep((Number(m[1]) + 2) * 1000);
      continue;
    }
    if (last.status === 429 || last.status === 0 || last.status === 502 || last.status === 503) { await sleep(1800 + a * 1200); continue; }
    return last;
  }
  return last;
}
async function createBrute(name) {
  const chk = await raw('GET', 'name/' + encodeURIComponent(name));
  if (!(chk.json && chk.json.valid && chk.json.free)) throw new Error('nombre no disponible: ' + name + ' ' + JSON.stringify(chk.json).slice(0, 120));
  const look = nameLook(name);
  for (let a = 0; a < 8; a++) {
    let r;
    try { r = await raw('POST', 'create', { name, look, master: null, clone: null }); }
    catch (er) { r = { status: 0, json: { error: er.message } }; }
    if (r.status === 200 && r.json.brute && r.json.token) {
      const b = r.json.brute;
      log('creado ' + name + ' id=' + b.id + ' L' + (b.level || 1));
      return { name, id: b.id, level: b.level || 1, token: r.json.token };
    }
    const msg = JSON.stringify(r.json || {});
    log('create ' + name + ' intento ' + (a + 1) + ': HTTP ' + r.status + ' ' + msg.slice(0, 140));
    if (r.status === 429 && /Espera\s+(\d+)\s*s/i.test(msg)) {
      const m = /Espera\s+(\d+)\s*s/i.exec(msg); await sleep((Number(m[1]) + 1) * 1000); continue;
    }
    if (r.status === 429 || r.status === 0) { await sleep(8000 + a * 3000); continue; }
    break;
  }
  throw new Error('no pude crear ' + name);
}
async function setPassword(name, token) {
  for (let a = 0; a < 4; a++) {
    const r = await raw('POST', 'password', { name, password: NEWPASS }, token);
    if (r.status === 200) {
      const chk = await req('GET', 'brute/' + encodeURIComponent(name), undefined, token);
      if (chk.json && chk.json.brute && chk.json.brute.protected) { log('pass OK ' + name + ' protected=true'); return true; }
      log('pass ' + name + ': 200 pero protected=false, reintento');
      await sleep(1500);
      continue;
    }
    log('pass ' + name + ' intento ' + (a + 1) + ': HTTP ' + r.status + ' ' + JSON.stringify(r.json || {}).slice(0, 120));
    if (r.status === 429) {
      const msg = String(r.json && r.json.error || '');
      const m = /Espera\s+(\d+)\s*s/i.exec(msg);
      await sleep(((m ? Number(m[1]) : 60) + 2) * 1000);
      continue;
    }
    await sleep(1500 + a * 1200);
  }
  return false;
}
async function findClanByName(name) {
  for (let page = 1; page <= 6; page++) {
    const r = await req('GET', 'clans?page=' + page + '&q=' + encodeURIComponent(name), undefined, undefined, 4);
    const rows = (r.json && r.json.rows) || [];
    const hit = rows.find(x => String(x.name || '').trim().toLowerCase() === name.trim().toLowerCase());
    if (hit) return { id: hit.id, name: hit.name, leader: hit.leader };
    if (!rows.length || page >= (r.json && r.json.pages || 1)) break;
    await sleep(150);
  }
  return null;
}
async function crearClan(leader, token, clanName) {
  for (let a = 0; a < 5; a++) {
    let r;
    try { r = await raw('POST', 'clan/create', { name: leader, clanName }, token); }
    catch (er) { r = { status: 0, json: { error: er.message } }; }
    if (r.status === 200 && r.json.clan && r.json.clan.id) { log('clan creado ' + r.json.clan.name + ' #' + r.json.clan.id); return r.json.clan; }
    log('clan/create ' + clanName + ' intento ' + (a + 1) + ': HTTP ' + r.status + ' ' + JSON.stringify(r.json || {}).slice(0, 140));
    if (r.status === 429) {
      const hit = await findClanByName(clanName).catch(() => null);
      if (hit) { log('clan ya existia ' + hit.name + ' #' + hit.id); return hit; }
      await sleep(65000); continue;
    }
    if (r.status === 0 || r.status === 502 || r.status === 503) { await sleep(4000 + a * 2000); continue; }
    break;
  }
  const hit = await findClanByName(clanName).catch(() => null);
  if (hit) return hit;
  throw new Error('no pude crear clan ' + clanName);
}
(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  if (!WORKER) throw new Error('falta WORKER');
  if (!NEWPASS) throw new Error('falta BRUTE_PASS');
  const e = PLAN.clanes.find(x => x.worker === WORKER);
  if (!e) throw new Error('worker ' + WORKER + ' no esta en limpieza_plan.json');
  const leader = e.leader;
  if (e.members[0] !== leader || e.members.length !== 3) throw new Error('plan invalido para worker ' + WORKER);
  const state = {
    worker: WORKER, clanName: e.clanName, leader, clanId: null, members: [],
    tokensGuardados: 0, ok: false, fails: [], verificado: null,
    inicio: new Date().toISOString(), fin: null,
  };
  const tokens = [];
  function saveTokens() { fs.writeFileSync(OUT_TOKENS, JSON.stringify(tokens, null, 2)); state.tokensGuardados = tokens.length; }
  function saveState() { fs.writeFileSync(OUT, JSON.stringify(state, null, 2)); }
  try {
    log('Clan ' + e.clanName + ' | jefe ' + leader + ' | brutos ' + e.members.join(', '));
    // 1) Crear los 3 brutos (con cooldown) y ponerles pass
    for (let i = 0; i < e.members.length; i++) {
      const name = e.members[i];
      const b = await createBrute(name);
      tokens.push({ name: b.name, token: b.token });
      saveTokens();
      const protectedOk = await setPassword(name, b.token);
      state.members.push({ name, id: b.id, level: b.level, protected: protectedOk, clanId: null });
      saveState();
      if (!protectedOk) state.fails.push(name + ': pass no confirmada');
      if (i < e.members.length - 1) await sleep(COOLDOWN_MS + Math.floor(Math.random() * 700));
    }
    // 2) Fundar clan con el jefe
    const leaderTok = tokens[0].token;
    const clan = await crearClan(leader, leaderTok, e.clanName);
    state.clanId = Number(clan.id);
    saveState();
    await sleep(500);
    // 3) Unir a los otros 2 (join + answer)
    for (let i = 1; i < tokens.length; i++) {
      const m = tokens[i];
      let joined = false; let lastErr = '';
      for (let a = 0; a < 4 && !joined; a++) {
        const cur = await req('GET', 'brute/' + encodeURIComponent(m.name), undefined, m.token, 3);
        const cb = cur.json && cur.json.brute;
        if (cb && cb.clan && Number(cb.clan.id) === state.clanId) { joined = true; break; }
        const j = await req('POST', 'clan/join', { name: m.name, clan: state.clanId }, m.token, 3);
        if (j.status === 200) {
          const an = await req('POST', 'clan/answer', { name: leader, who: m.name, accept: true }, leaderTok, 3);
          if (an.status === 200) { joined = true; break; }
          lastErr = 'answer HTTP ' + an.status + ' ' + JSON.stringify(an.json || {}).slice(0, 80);
        } else {
          lastErr = 'join HTTP ' + j.status + ' ' + JSON.stringify(j.json || {}).slice(0, 80);
        }
        await sleep(1200 + a * 900);
      }
      if (!joined) state.fails.push(m.name + ': no se unio al clan (' + lastErr + ')');
      else log('unido ' + m.name);
      await sleep(300);
    }
    // 4) Verificar en vivo
    await sleep(700);
    const det = await req('GET', 'clan/' + state.clanId, undefined, undefined, 4);
    const dc = (det.json && det.json.clan) || {};
    let allIn = true, allProtected = true;
    for (const m of state.members) {
      const tok = (tokens.find(t => t.name === m.name) || {}).token;
      const b = await req('GET', 'brute/' + encodeURIComponent(m.name), undefined, tok, 4);
      const bb = (b.json && b.json.brute) || {};
      m.protected = bb.protected === true;
      m.clanId = bb.clan && bb.clan.id ? Number(bb.clan.id) : null;
      m.level = bb.level != null ? bb.level : m.level;
      if (m.clanId !== state.clanId) allIn = false;
      if (!m.protected) allProtected = false;
    }
    state.verificado = {
      clanExiste: !!dc.id, clanId: dc.id || null, clanName: dc.name || null,
      clanNameOk: String(dc.name || '') === e.clanName, leaderOk: String(dc.leader || '').toLowerCase() === leader.toLowerCase(),
      membersCount: dc.members != null ? Number(dc.members) : null, allIn, allProtected,
    };
    state.ok = !!dc.id && state.verificado.clanNameOk && state.verificado.leaderOk && Number(dc.members) === 3 && allIn && allProtected && state.fails.length === 0;
    log('FIN ' + e.clanName + ' #' + state.clanId + ' | miembros ' + (dc.members != null ? dc.members : '?') + '/3 | protegidos=' + allProtected + ' | enClan=' + allIn + ' | fallos=' + state.fails.length + ' | OK=' + state.ok);
  } catch (err) {
    state.fails.push(String(err && err.message || err));
    log('ERROR: ' + (err && err.message || err));
    process.exitCode = 1;
  } finally {
    state.fin = new Date().toISOString();
    saveState();
  }
})().catch(e => { log('ERROR FATAL: ' + (e && e.stack || e)); process.exit(1); });
