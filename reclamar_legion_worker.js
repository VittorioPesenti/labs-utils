#!/usr/bin/env node
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const TOKENS = 'tokens_MOM_actions.json.enc';
const NAMESFILE = process.env.NAMES_FILE || 'legion_reclamar.json';
const OUT_PREFIX = process.env.OUT_PREFIX || 'reclamar_worker_';
const PASS = process.env.ESTADO_PASS || '';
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
  if (!PASS) throw new Error('falta ESTADO_PASS');
  const names = JSON.parse(fs.readFileSync(NAMESFILE, 'utf8'));
  const mine = names.slice(WORKER * 3, WORKER * 3 + 3);
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const out = { worker: WORKER, total: mine.length, claimed: [], already: [], notReady: [], fail: [] };
  for (const name of mine) {
    const token = map.get(name.toLowerCase());
    if (!token) { out.fail.push({ name, why: 'sin token' }); continue; }
    try {
      const s = await req('POST', 'rewards/state', { name }, token);
      if (s.json.claimed) { out.already.push(name); log(name + ': ya'); await sleep(400); continue; }
      if (!s.json.ready) { out.notReady.push({ name, why: s.json.why || '' }); log(name + ': no lista'); await sleep(400); continue; }
      const c = await req('POST', 'rewards/claim', { name }, token);
      if (c.status === 200) {
        const got = c.json.got || {};
        out.claimed.push({ name, coins: got.coins || 0, fights: got.fights || 0, chest: !!got.chest });
        log(name + ': RECLAMADA +' + (got.coins || 0));
      } else { out.fail.push({ name, why: 'HTTP ' + c.status + ' ' + JSON.stringify(c.json).slice(0, 100) }); log(name + ': FAIL ' + c.status); }
    } catch (e) { out.fail.push({ name, why: e.message }); log(name + ': ERROR ' + e.message); }
    await sleep(400);
  }
  fs.writeFileSync(OUT_PREFIX + WORKER + '.json', JSON.stringify(out, null, 2));
  log('FIN claimed ' + out.claimed.length + ' ya ' + out.already.length + ' noLista ' + out.notReady.length + ' fail ' + out.fail.length);
})().catch(e => { log('ERROR FATAL: ' + e.message); process.exit(1); });
