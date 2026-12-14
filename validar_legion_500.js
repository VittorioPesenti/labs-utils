#!/usr/bin/env node
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const TOKENS = 'tokens_MOM_actions.json.enc';
const NAMESFILE = 'legion_500.json';
const OUT = 'validacion_legion_500.json';
const PASS = process.env.ESTADO_PASS || '';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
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
  if (!PASS) throw new Error('falta ESTADO_PASS');
  const names = JSON.parse(fs.readFileSync(NAMESFILE, 'utf8'));
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const out = {
    generado: new Date().toISOString(), total: names.length,
    batallas: { ok: [], cortas: [], error: [] },
    recompensas: { reclamadas: [], listas: [], noDisponibles: [], error: [] },
    nivelMenor10: [],
  };
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const token = map.get(name.toLowerCase());
    if (!token) { out.batallas.error.push({ name, why: 'sin token' }); continue; }
    let b = null, s = null;
    try { b = (await req('GET', 'brute/' + encodeURIComponent(name), null, token)).json.brute; }
    catch (e) { out.batallas.error.push({ name, why: 'brute: ' + e.message }); }
    try { s = (await req('POST', 'rewards/state', { name }, token)).json; }
    catch (e) { out.recompensas.error.push({ name, why: 'rewards: ' + e.message }); }
    const level = b ? b.level : null;
    if (level != null && level < 10) out.nivelMenor10.push({ name, level });
    if (b) {
      const done = b.fightsDone;
      const left = b.fightsLeft;
      const diez = (done != null ? Number(done) === 10 : Number(left) === 0);
      if (diez) out.batallas.ok.push(name);
      else out.batallas.cortas.push({ name, level, fightsDone: done, fightsLeft: left });
    }
    if (s) {
      if (s.claimed) out.recompensas.reclamadas.push(name);
      else if (s.ready) out.recompensas.listas.push({ name, level });
      else out.recompensas.noDisponibles.push({ name, level, why: s.why || '' });
    }
    if ((i + 1) % 50 === 0) console.log('progreso ' + (i + 1) + '/' + names.length + ' | batallas ok ' + out.batallas.ok.length + ' | reclamadas ' + out.recompensas.reclamadas.length);
    await sleep(120);
  }
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log('=== BATALLAS ===');
  console.log('10/10: ' + out.batallas.ok.length + ' | cortas: ' + out.batallas.cortas.length + ' | error: ' + out.batallas.error.length);
  console.log('=== RECOMPENSAS ===');
  console.log('reclamadas: ' + out.recompensas.reclamadas.length + ' | listas: ' + out.recompensas.listas.length + ' | no disponibles: ' + out.recompensas.noDisponibles.length + ' | error: ' + out.recompensas.error.length);
  console.log('nivel < 10: ' + out.nivelMenor10.length);
})().catch(e => { console.error('ERROR FATAL: ' + e.message); process.exit(1); });
