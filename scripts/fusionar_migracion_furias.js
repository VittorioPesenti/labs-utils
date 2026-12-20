#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = path.join(__dirname, '..');
const ART = path.join(ROOT, '.trabajo', 'fur_migracion_artefactos');
const PLAN = JSON.parse(fs.readFileSync(path.join(ROOT, 'furias_lideres_plan.json'), 'utf8'));
const TOKENS = path.join(ROOT, 'tokens_MOM_actions.json.enc');
const OUT_RES = path.join(ROOT, 'migracion_furias_resultado.json');
const OUT_CLANES = path.join(ROOT, 'furias_clanes.json');
const API = 'https://elbruto.my/api/';
const PASS = process.env.ESTADO_PASS || '';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' ' + s); }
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
    if (last.status === 429) { log('429 en ' + p + ': ' + (last.json.error || '') + ' -> espero 5s'); await sleep(5000); continue; }
    if (last.status === 0 || last.status === 502 || last.status === 503) { await sleep(1800 + a * 1000); continue; }
    return last;
  }
  return last;
}
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
(async () => {
  if (!PASS) throw new Error('Falta ESTADO_PASS');
  const files = walk(ART).filter(p => /fur_migracion_worker_\d+\.json$/i.test(p));
  const workers = [];
  for (const f of files) { try { workers.push(JSON.parse(fs.readFileSync(f, 'utf8'))); } catch (e) { workers.push({ worker: '?', error: e.message }); } }
  workers.sort((a, b) => Number(a.worker) - Number(b.worker));
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));

  // 1) mandar a los 6 viejos lideres a La Vieja Guardia (#1161)
  const exId = Number(PLAN.exClanId || 1161);
  const ex = await req('GET', 'clan/' + exId, undefined, undefined, 4);
  const exLeader = ex.json && ex.json.clan ? ex.json.clan.leader : null;
  const exTok = exLeader ? map.get(exLeader.toLowerCase()) : null;
  const exRes = { clanId: exId, name: PLAN.exClanName || 'La Vieja Guardia', leader: exLeader, added: [], already: [], fails: [], members: null };
  if (!exLeader || !exTok) exRes.fails.push({ name: 'ex-clan', why: 'no pude leer lider de La Vieja Guardia' });
  else {
    for (const p of PLAN.lideres) {
      const w = workers.find(x => Number(x.worker) === p.worker);
      if (!w || !w.oldLeader) { exRes.fails.push({ name: p.oldLeader, why: 'sin resultado worker' }); continue; }
      const name = w.oldLeader, token = map.get(name.toLowerCase());
      if (!token) { exRes.fails.push({ name, why: 'sin token' }); continue; }
      try {
        let b = (await req('GET', 'brute/' + encodeURIComponent(name), undefined, token)).json.brute;
        if (b && b.clan && Number(b.clan.id) === exId) { exRes.already.push(name); continue; }
        if (b && b.clan) { exRes.fails.push({ name, why: 'en otro clan ' + JSON.stringify(b.clan) }); continue; }
        const j = await req('POST', 'clan/join', { name, clan: exId }, token);
        let okJoin = false, why = '';
        if (j.status === 200) {
          const an = await req('POST', 'clan/answer', { name: exLeader, who: name, accept: true }, exTok);
          if (an.status === 200) okJoin = true; else why = 'answer ' + an.status + ' ' + JSON.stringify(an.json).slice(0, 80);
        } else why = 'join ' + j.status + ' ' + JSON.stringify(j.json).slice(0, 80);
        if (okJoin) { exRes.added.push(name); log('  ex-jefe FUR ' + name + ' -> ' + exRes.name); }
        else exRes.fails.push({ name, why });
      } catch (er) { exRes.fails.push({ name, why: er.message }); }
      await sleep(350);
    }
    await sleep(700);
    const first = await req('GET', 'clan/' + exId + '?page=1', undefined, undefined, 4);
    let names = [], seen = new Set();
    const pages = first.json.pages || 1;
    for (let pg = 1; pg <= pages; pg++) {
      const d = pg === 1 ? first : await req('GET', 'clan/' + exId + '?page=' + pg, undefined, undefined, 4);
      for (const r of d.json.rows || []) { const k = String(r.name || '').toLowerCase(); if (r.name && !seen.has(k)) { seen.add(k); names.push(r.name); } }
      if (pg < pages) await sleep(180);
    }
    exRes.members = names.length; exRes.memberNames = names;
    log('  La Vieja Guardia: miembros ' + names.length + ' | agregados ' + exRes.added.length + ' | fallos ' + exRes.fails.length);
  }

  // 2) reescribir furias_clanes.json con los 6 clanes nuevos
  const clanes = PLAN.lideres.map((p, idx) => {
    const w = workers.find(x => Number(x.worker) === p.worker) || {};
    const all = [p.newName, ...p.members.filter(x => x !== p.oldLeader)];
    return {
      index: idx + 1, name: p.clanName, tag: 'FUR', leader: p.newName,
      members: all.slice(1), membersAll: all, clanId: w.newClanId || null,
      estado: w.ok ? 'completo' : 'parcial', joined: w.movedNow || 0,
      oldClanId: p.oldClanId, oldClanName: p.oldClanName, oldLeader: p.oldLeader,
      nuevoLiderId: (JSON.parse(fs.readFileSync(path.join(ROOT, 'furias_lideres_nuevos.json'), 'utf8')).lideres.find(x => x.worker === p.worker) || {}).id || null,
    };
  });
  const exOk = exRes.members === 26 && exRes.fails.length === 0;
  const clanesOk = clanes.every(c => c.estado === 'completo' && c.clanId && c.membersAll.length === 50);
  fs.writeFileSync(OUT_CLANES, JSON.stringify({ generado: new Date().toISOString(), tag: 'FUR', total: 300, ok: clanesOk && exOk, clanes, extras: [] }, null, 2));
  const res = { generado: new Date().toISOString(), ok: clanesOk && exOk, clanesOk, exClanOk: exOk, workers, exClan: exRes };
  fs.writeFileSync(OUT_RES, JSON.stringify(res, null, 2));
  log('MIGRACION FURIA: clanesOk=' + clanesOk + ' exClanOk=' + exOk + ' ok=' + res.ok);
  for (const c of clanes) {
    const w = workers.find(x => Number(x.worker) === c.worker) || workers.find(x => x.newClanId === c.clanId) || {};
    log('  ' + c.oldClanName + '#' + c.oldClanId + ' -> ' + c.name + '#' + c.clanId + ' | lider ' + c.leader + ' | miembros ' + c.membersAll.length + ' | estado ' + c.estado);
  }
  log('Ex-jefes FURIA en La Vieja Guardia: ' + exRes.added.concat(exRes.already).join(', ') + ' | fallos ' + JSON.stringify(exRes.fails));
})().catch(e => { log('ERROR FATAL: ' + (e && e.stack || e)); process.exit(1); });
