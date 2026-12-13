#!/usr/bin/env node
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const API = 'https://elbruto.my/api/';
const TOKENS = path.join(__dirname, 'tokens_MOM_actions.json.enc');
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
  for (let a = 0; a < 8; a++) {
    let r;
    try {
      r = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
    } catch (e) { await sleep(2000 + a * 1500); continue; }
    const text = await r.text();
    let j = {};
    try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
    if (r.ok) return { status: r.status, json: j };
    if (r.status === 429 || r.status === 503 || r.status === 502) { await sleep(3000 + a * 2000); continue; }
    return { status: r.status, json: j };
  }
  throw new Error('sin respuesta tras reintentos');
}
(async () => {
  if (!PASS || !NEWPASS || !WORKER) throw new Error('faltan ESTADO_PASS, NEWPASS o WORKER');
  const names = JSON.parse(fs.readFileSync(path.join(__dirname, 'legion_500.json'), 'utf8'));
  if (names.length !== 500) throw new Error('legion_500.json no tiene 500');
  const leaders = names.slice(0, 10);
  const members = names.slice(10);
  const leader = leaders[WORKER - 1];
  const mine = members.slice((WORKER - 1) * 49, WORKER * 49);
  if (!leader || mine.length !== 49) throw new Error('reparto invalido');
  const tokens = decryptTokens();
  const map = new Map(tokens.map(t => [String(t.name).toLowerCase(), t.token]));
  const tokenDe = (n) => map.get(String(n).toLowerCase());
  if (!tokenDe(leader)) throw new Error('sin token del lider ' + leader);
  let clanName = 'LEGION-' + String(WORKER).padStart(2, '0');
  let clan = null;
  if (WORKER <= 5) {
    const id = 857 + WORKER;
    const d = await req('GET', 'clan/' + id);
    if (!d.json.clan) throw new Error('clan existente ' + id + ' no encontrado');
    clan = { id: d.json.clan.id, name: d.json.clan.name, leader: d.json.clan.leader };
    if (clan.leader !== leader) throw new Error('lider distinto en clan ' + id + ': ' + clan.leader);
  } else {
    for (let a = 0; a < 5; a++) {
      try {
        const r = await req('POST', 'clan/create', { name: leader, clanName }, tokenDe(leader));
        if (r.status === 200 && r.json.clan) { clan = r.json.clan; break; }
        log('create intento ' + (a + 1) + ': ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 200));
      } catch (e) { log('create intento ' + (a + 1) + ': ' + e.message); }
      await sleep(5000);
    }
    if (!clan) {
      for (let id = 858; id < 920; id++) {
        try {
          const d = await req('GET', 'clan/' + id);
          if (d.json.clan && d.json.clan.name === clanName && d.json.clan.leader === leader) { clan = d.json.clan; break; }
        } catch (e) {}
      }
    }
    if (!clan) throw new Error('no pude crear/encontrar clan ' + clanName);
  }
  log('clan ' + clan.name + ' id ' + clan.id + ' lider ' + leader + ' | 49 miembros');
  const passSet = [], passFail = [];
  for (const name of [leader, ...mine]) {
    try {
      const r = await req('POST', 'password', { name, password: NEWPASS }, tokenDe(name));
      if (r.status === 200) passSet.push(name); else passFail.push(name + ':' + r.status);
    } catch (e) { passFail.push(name + ':' + e.message); }
    await sleep(500);
  }
  log('pass ' + passSet.length + '/50 | fallos ' + passFail.length);
  const joined = [], joinFail = [];
  for (const name of mine) {
    try {
      const j = await req('POST', 'clan/join', { name, clan: clan.id }, tokenDe(name));
      if (j.status !== 200) { joinFail.push(name + ':join' + j.status); continue; }
      const a = await req('POST', 'clan/answer', { name: leader, who: name, accept: true }, tokenDe(leader));
      if (a.status !== 200) { joinFail.push(name + ':answer' + a.status); continue; }
      joined.push(name);
    } catch (e) { joinFail.push(name + ':' + e.message); }
    await sleep(500);
  }
  const out = { worker: WORKER, clan: { id: clan.id, name: clan.name, leader }, passSet: passSet.length, passFail, joined: joined.length, joinFail, members: mine, generated: new Date().toISOString() };
  fs.writeFileSync(path.join(__dirname, 'legion_worker_' + WORKER + '.json'), JSON.stringify(out, null, 2));
  log('FIN: clan ' + clan.id + ' | pass ' + passSet.length + '/50 | joins ' + joined.length + '/49 | fallos ' + (passFail.length + joinFail.length));
})().catch(e => { log('ERROR FATAL: ' + e.message); process.exit(1); });
