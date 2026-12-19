#!/usr/bin/env node
'use strict';
// Pone la contrasena BRUTE_PASS a una porcion (3) de los brutos FUR nuevos.
// Pensado para GitHub Actions: cada worker sale con una IP distinta para evitar
// el limite "Demasiados cambios de contrasena; espera un minuto."
const fs = require('fs');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const TOKENS = 'tokens_MOM_actions.json.enc';
const PASS = process.env.ESTADO_PASS || '';
const NEWPASS = process.env.BRUTE_PASS || '';
const WORKER = Number(process.env.WORKER || 0);
const SLICE = Number(process.env.SLICE || 3);
const OUT = 'pass_furias_worker_' + WORKER + '.json';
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
    try { r = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(25000) }); }
    catch (e) { await sleep(1200 + a * 800); continue; }
    const text = await r.text(); let j = {};
    try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
    if (r.ok) return { status: r.status, json: j };
    if (r.status === 502 || r.status === 503) { await sleep(2000 + a * 1200); continue; }
    return { status: r.status, json: j };
  }
  return { status: 0, json: { error: 'sin respuesta' } };
}
(async () => {
  if (!PASS || !NEWPASS) throw new Error('faltan ESTADO_PASS o BRUTE_PASS');
  const tokens = decryptTokens();
  const map = new Map(tokens.map(t => [String(t.name).toLowerCase(), t.token]));
  const furNames = tokens.filter(t => /^FUR_w\d+_/i.test(t.name)).map(t => t.name).sort((a, b) => a.localeCompare(b));
  const mine = furNames.slice(WORKER * SLICE, WORKER * SLICE + SLICE);
  const out = { worker: WORKER, total: mine.length, ok: [], set: [], fail: [] };
  log('FUR total ' + furNames.length + ' | mi slice ' + mine.length + ': ' + mine.join(', '));
  for (const name of mine) {
    const token = map.get(name.toLowerCase());
    if (!token) { out.fail.push({ name, why: 'sin token' }); continue; }
    let login = await req('POST', 'login', { name, password: NEWPASS });
    if (login.status === 200 && login.json.token) { out.ok.push(name); log(name + ': OK'); continue; }
    let done = false;
    for (let a = 0; a < 3 && !done; a++) {
      const pr = await req('POST', 'password', { name, password: NEWPASS }, token);
      if (pr.status === 200) {
        const l2 = await req('POST', 'login', { name, password: NEWPASS });
        if (l2.status === 200 && l2.json.token) { out.set.push(name); log(name + ': SET OK'); }
        else { out.set.push(name + ' (set sin verificar)'); log(name + ': SET (login no verificado)'); }
        done = true;
      } else if (pr.status === 429) {
        log(name + ': 429 (' + (pr.json.error || '') + '); espero 65s');
        await sleep(65000);
      } else {
        out.fail.push({ name, why: 'HTTP ' + pr.status + ' ' + JSON.stringify(pr.json).slice(0, 100) });
        log(name + ': FALLA ' + pr.status + ' ' + JSON.stringify(pr.json).slice(0, 100));
        done = true;
      }
    }
    if (!done) { out.fail.push({ name, why: '429 persistente' }); log(name + ': FALLA 429 persistente'); }
    await sleep(400);
  }
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  log('FIN ok ' + out.ok.length + ' set ' + out.set.length + ' fail ' + out.fail.length);
})().catch(e => { log('ERROR FATAL: ' + e.message); process.exit(1); });
