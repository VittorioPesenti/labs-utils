#!/usr/bin/env node
'use strict';
// Crea UN bruto con nombre normal para ser lider de un clan LEGION.
// Cada worker corre en un runner/IP distinto de GitHub Actions.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const WORKER = Number(process.env.WORKER || 0);
const NEWPASS = process.env.BRUTE_PASS || '';
const DIR = path.join(__dirname, '.trabajo');
const PLAIN_PREFIX = process.env.OUT_PREFIX || 'lider_normal_worker_';
const OUT_PLAIN = path.join(DIR, PLAIN_PREFIX + WORKER + '.json');
const OUT_TOKENS = path.join(DIR, PLAIN_PREFIX + WORKER + '_tokens.json');
const PLAN = JSON.parse(fs.readFileSync(process.env.PLAN_FILE || 'lideres_normales_plan.json', 'utf8'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' [L' + WORKER + '] ' + s); }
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
(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  const e = PLAN.lideres.find(x => x.worker === WORKER);
  if (!e) throw new Error('worker ' + WORKER + ' no esta en el plan');
  const name = e.newName;
  log('Creando lider normal ' + name + ' para ' + e.clanName + '#' + e.clanId);
  const chk = await raw('GET', 'name/' + encodeURIComponent(name));
  if (!(chk.json && chk.json.valid && chk.json.free)) throw new Error('nombre no disponible: ' + name + ' ' + JSON.stringify(chk.json));
  const look = nameLook(name);
  let created = null;
  for (let a = 0; a < 6 && !created; a++) {
    let r;
    try { r = await raw('POST', 'create', { name, look, master: null, clone: null }); }
    catch (er) { r = { status: 0, json: { error: er.message } }; }
    log('create intento ' + (a + 1) + ': HTTP ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 160));
    if (r.status === 200 && r.json.brute && r.json.token) { created = r.json; break; }
    if (r.status === 429) {
      const msg = r.json.error || '';
      if (/Hoy ya se crearon muchos|Demasiados Brutos/i.test(msg)) break;
      const m = /Espera\s+(\d+)\s*s/i.exec(msg);
      await sleep((m ? Number(m[1]) : 15) * 1000 + 1000);
      continue;
    }
    if (r.status === 409) break;
    await sleep(4000);
  }
  if (!created) throw new Error('no se pudo crear ' + name);
  const b = created.brute, token = created.token;
  let protectedOk = null, passResp = null;
  if (NEWPASS) {
    passResp = await raw('POST', 'password', { name, password: NEWPASS }, token);
    log('password HTTP ' + passResp.status + ' ' + JSON.stringify(passResp.json).slice(0, 100));
    const chk2 = await raw('GET', 'brute/' + encodeURIComponent(name), undefined, token);
    protectedOk = !!(chk2.json && chk2.json.brute && chk2.json.brute.protected);
  }
  const plain = {
    worker: WORKER, name, id: b.id, level: b.level || 1, created: new Date().toISOString(),
    clanId: e.clanId, clanName: e.clanName, oldLeader: e.oldLeader,
    protected: protectedOk, passwordStatus: passResp ? passResp.status : null,
  };
  fs.writeFileSync(OUT_PLAIN, JSON.stringify(plain, null, 2));
  fs.writeFileSync(OUT_TOKENS, JSON.stringify([{ name, token }], null, 2));
  log('OK ' + name + ' id=' + b.id + ' | protected=' + protectedOk);
})().catch(e => { log('ERROR FATAL: ' + (e && e.message || e)); process.exit(1); });
