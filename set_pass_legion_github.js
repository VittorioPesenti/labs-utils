#!/usr/bin/env node
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const TOKENS = 'tokens_MOM_actions.json.enc';
const NAMESFILE = 'legion_500.json';
const OUT = 'pass_legion_status.json';
const PASS = process.env.ESTADO_PASS || '';
const NEWPASS = process.env.NEWPASS || '';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function log(s) { const l = new Date().toISOString().slice(11, 19) + ' ' + s; console.log(l); }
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
  for (let a = 0; a < 6; a++) {
    let r;
    try {
      r = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
    } catch (e) { await sleep(1500 + a * 1000); continue; }
    const text = await r.text();
    let j = {};
    try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
    if (r.ok) return { status: r.status, json: j };
    if (r.status === 429 || r.status === 503 || r.status === 502) { await sleep(2500 + a * 1500); continue; }
    return { status: r.status, json: j };
  }
  throw new Error('sin respuesta');
}
(async () => {
  if (!PASS || !NEWPASS) throw new Error('faltan ESTADO_PASS o NEWPASS');
  const names = JSON.parse(fs.readFileSync(NAMESFILE, 'utf8'));
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const out = { generado: new Date().toISOString(), total: names.length, ok: [], set: [], setUnverified: [], needsOld: [], fail: [] };
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const token = map.get(name.toLowerCase());
    if (!token) { out.fail.push({ name, why: 'sin token' }); continue; }
    let login = null;
    try { login = await req('POST', 'login', { name, password: NEWPASS }); } catch (e) { login = { status: 0, json: { error: e.message } }; }
    if (login.status === 200 && login.json.token) { out.ok.push(name); }
    else {
      try {
        const p = await req('POST', 'password', { name, password: NEWPASS }, token);
        if (p.status === 200) {
          let l2 = null;
          try { l2 = await req('POST', 'login', { name, password: NEWPASS }); } catch (e) { l2 = null; }
          if (l2 && l2.status === 200 && l2.json.token) out.set.push(name);
          else out.setUnverified.push(name);
        } else if (/contrase|password|actual/i.test(JSON.stringify(p.json))) {
          out.needsOld.push({ name, why: p.json.error || p.status });
        } else {
          out.fail.push({ name, why: 'HTTP ' + p.status + ' ' + JSON.stringify(p.json).slice(0, 100) });
        }
      } catch (e) { out.fail.push({ name, why: e.message }); }
    }
    const done = out.ok.length + out.set.length + out.setUnverified.length + out.needsOld.length + out.fail.length;
    if (done % 25 === 0) log('progreso ' + done + '/' + names.length + ' | ok ' + out.ok.length + ' set ' + out.set.length + ' sinVerif ' + out.setUnverified.length + ' old ' + out.needsOld.length + ' fail ' + out.fail.length);
    await sleep(800);
  }
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  log('FIN: ok ' + out.ok.length + ' | set ' + out.set.length + ' | setSinVerificar ' + out.setUnverified.length + ' | needsOld ' + out.needsOld.length + ' | fail ' + out.fail.length);
  if (out.needsOld.length) log('needsOld: ' + out.needsOld.map(x => x.name).join(', '));
  if (out.fail.length) log('fail: ' + out.fail.map(x => x.name + ' (' + x.why + ')').join(' | '));
})().catch(e => { log('ERROR FATAL: ' + e.message); process.exit(1); });
