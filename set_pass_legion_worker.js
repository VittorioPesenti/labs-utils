#!/usr/bin/env node
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const TOKENS = 'tokens_MOM_actions.json.enc';
const NAMESFILE = 'legion_500.json';
const PASS = process.env.ESTADO_PASS || '';
const NEWPASS = process.env.NEWPASS || '';
const WORKER = Number(process.env.WORKER || 0);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' [' + WORKER + '] ' + s); }
function decryptTokens() {
  const raw = fs.readFileSync(TOKENS, 'utf8').replace(/\s+/g, '');
  const buf = Buffer.from(raw, 'base64');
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
    try {
      r = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(25000) });
    } catch (e) { await sleep(1200 + a * 800); continue; }
    const text = await r.text();
    let j = {};
    try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
    if (r.ok) return { status: r.status, json: j };
    if (r.status === 429 || r.status === 503 || r.status === 502) { await sleep(2000 + a * 1200); continue; }
    return { status: r.status, json: j };
  }
  throw new Error('sin respuesta');
}
(async () => {
  if (!PASS || !NEWPASS) throw new Error('faltan ESTADO_PASS o NEWPASS');
  const names = JSON.parse(fs.readFileSync(NAMESFILE, 'utf8'));
  const mine = names.slice(WORKER * 5, WORKER * 5 + 5);
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const out = { worker: WORKER, total: mine.length, ok: [], set: [], needsOld: [], fail: [] };
  for (const name of mine) {
    const token = map.get(name.toLowerCase());
    if (!token) { out.fail.push({ name, why: 'sin token' }); continue; }
    let login = null;
    try { login = await req('POST', 'login', { name, password: NEWPASS }); } catch (e) { login = { status: 0, json: { error: e.message } }; }
    if (login.status === 200 && login.json.token) { out.ok.push(name); log(name + ': OK'); await sleep(500); continue; }
    try {
      const p = await req('POST', 'password', { name, password: NEWPASS }, token);
      if (p.status === 200) {
        let l2 = null;
        try { l2 = await req('POST', 'login', { name, password: NEWPASS }); } catch (e) { l2 = null; }
        if (l2 && l2.status === 200 && l2.json.token) { out.set.push(name); log(name + ': SET OK'); }
        else { out.set.push(name + ' (set sin verificar)'); log(name + ': SET (login no verificado)'); }
      } else if (/contrase|password|actual/i.test(JSON.stringify(p.json))) {
        out.needsOld.push({ name, why: p.json.error || p.status }); log(name + ': NEEDS OLD');
      } else {
        out.fail.push({ name, why: 'HTTP ' + p.status + ' ' + JSON.stringify(p.json).slice(0, 120) }); log(name + ': FAIL ' + p.status + ' ' + JSON.stringify(p.json).slice(0, 120));
      }
    } catch (e) { out.fail.push({ name, why: e.message }); log(name + ': ERROR ' + e.message); }
    await sleep(500);
  }
  fs.writeFileSync('pass_legion_worker_' + WORKER + '.json', JSON.stringify(out, null, 2));
  log('FIN ok ' + out.ok.length + ' set ' + out.set.length + ' old ' + out.needsOld.length + ' fail ' + out.fail.length);
})().catch(e => { log('ERROR FATAL: ' + e.message); process.exit(1); });
