#!/usr/bin/env node
'use strict';
// Crea un clan decoy chiquito (3 miembros) con nombre raro para llenar "Ultimos retos".
const fs = require('fs');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const TOKENS = 'tokens_MOM_actions.json.enc';
const PLAN = JSON.parse(fs.readFileSync('decoy_plan.json', 'utf8'));
const WORKER = Number(process.env.WORKER || 0);
const PASS = process.env.ESTADO_PASS || '';
const OUT = 'decoy_worker_' + WORKER + '.json';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' [D' + WORKER + '] ' + s); }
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
async function req(method, p, body, token, tries = 5) {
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
(async () => {
  if (!PASS) throw new Error('Falta ESTADO_PASS');
  const e = PLAN.clanes.find(x => x.worker === WORKER);
  if (!e) throw new Error('worker no esta en plan');
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const tok = (n) => map.get(String(n).toLowerCase());
  const leader = e.leader;
  if (!tok(leader)) throw new Error('sin token lider ' + leader);
  let bl = await getBrute(leader, tok(leader));
  if (!bl) throw new Error('no existe lider ' + leader);
  if (bl.clan) throw new Error('lider ya esta en clan ' + JSON.stringify(bl.clan));
  let clanId = null;
  const found = await findClanByName(e.clanName);
  if (found) { clanId = Number(found.id); log('clan ya existia #' + clanId); }
  if (!clanId) {
    for (let a = 0; a < 6 && !clanId; a++) {
      let r;
      try { r = await raw('POST', 'clan/create', { name: leader, clanName: e.clanName }, tok(leader)); }
      catch (er) { r = { status: 0, json: { error: er.message } }; }
      log('create intento ' + (a + 1) + ': HTTP ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 120));
      if (r.status === 200 && r.json.clan && r.json.clan.id) { clanId = Number(r.json.clan.id); break; }
      if (r.status === 429 || r.status === 0) { const f = await findClanByName(e.clanName); if (f) { clanId = Number(f.id); break; } await sleep(65000); continue; }
      break;
    }
  }
  if (!clanId) throw new Error('no pude crear clan decoy ' + e.clanName);
  const members = [leader, ...e.members];
  let joined = 0; const fails = [];
  for (const m of e.members) {
    const token = tok(m); if (!token) { fails.push(m + ':sin token'); continue; }
    try {
      let ok = false;
      for (let a = 0; a < 3 && !ok; a++) {
        const j = await req('POST', 'clan/join', { name: m, clan: clanId }, token);
        if (j.status === 200) {
          const an = await req('POST', 'clan/answer', { name: leader, who: m, accept: true }, tok(leader));
          if (an.status === 200) ok = true;
        }
        if (!ok) await sleep(800);
      }
      if (ok) joined++; else fails.push(m + ':no unido');
    } catch (er) { fails.push(m + ':' + er.message); }
    await sleep(300);
  }
  await sleep(600);
  const cl = await req('GET', 'clan/' + clanId, undefined, undefined, 4);
  const c = cl.json.clan || {};
  const ok = joined === 2 && c.members === 3 && c.leader === leader;
  fs.writeFileSync(OUT, JSON.stringify({ worker: WORKER, clanName: e.clanName, clanId, leader, members, joinedNow: joined, clanMembers: c.members, ok, fails }, null, 2));
  log('FIN ' + e.clanName + ' #' + clanId + ' | lider ' + leader + ' | miembros ' + c.members + '/3 | unidos ' + joined + '/2 | fallos ' + fails.length + ' | OK=' + ok);
})().catch(e => { log('ERROR FATAL: ' + (e && e.stack || e)); process.exit(1); });
