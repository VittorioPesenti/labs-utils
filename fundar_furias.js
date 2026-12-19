#!/usr/bin/env node
'use strict';
// Funda los 5 clanes FURIA-01..05 cuando su lider alcanza nivel 10 y une a sus 49 miembros.
// Los miembros pueden unirse desde nivel 1; el lider necesita nivel 10 para fundar.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const DIR = __dirname;
const TOKENS = path.join(DIR, 'tokens_MOM_actions.json.enc');
const CLANES_FILE = path.join(DIR, 'furias_clanes.json');
const ESTADO_FILE = path.join(DIR, 'furias_clan_estado.json');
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
async function req(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers['X-Token'] = token;
  for (let a = 0; a < 6; a++) {
    let r;
    try { r = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(25000) }); }
    catch (e) { await sleep(1500 + a * 1000); continue; }
    const text = await r.text(); let j = {};
    try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
    if (r.ok) return { status: r.status, json: j };
    if (r.status === 429 || r.status === 502 || r.status === 503) { await sleep(2500 + a * 1500); continue; }
    return { status: r.status, json: j };
  }
  return { status: 0, json: { error: 'sin respuesta' } };
}
(async () => {
  if (!PASS) throw new Error('Falta ESTADO_PASS');
  if (!fs.existsSync(CLANES_FILE)) throw new Error('Falta furias_clanes.json');
  const data = JSON.parse(fs.readFileSync(CLANES_FILE, 'utf8'));
  if (!data.ok) log('ATENCION: furias_clanes.json no esta completo (ok=false)');
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const estado = { generado: new Date().toISOString(), clanes: [] };
  for (const c of data.clanes) {
    const lt = map.get(String(c.leader).toLowerCase());
    if (!lt) { log(c.name + ': sin token del lider ' + c.leader); estado.clanes.push({ name: c.name, estado: 'sin_token_lider' }); continue; }
    if (c.membersAll.length !== 50) { log(c.name + ': incompleto ' + c.membersAll.length + '/50'); estado.clanes.push({ name: c.name, estado: 'incompleto', size: c.membersAll.length }); continue; }
    if (c.estado === 'completo' && c.clanId) { log(c.name + ': ya completo (clan ' + c.clanId + ')'); estado.clanes.push({ name: c.name, clanId: c.clanId, estado: 'completo', joined: 49 }); continue; }
    const lb = await req('GET', 'brute/' + encodeURIComponent(c.leader), null, lt);
    const lv = lb.json.brute && lb.json.brute.level;
    if (!lv) { log(c.name + ': no pude leer nivel del lider ' + c.leader + ' HTTP ' + lb.status); estado.clanes.push({ name: c.name, estado: 'error_lider' }); continue; }
    log(c.name + ': lider ' + c.leader + ' nivel ' + lv);
    // El servidor permite fundar el clan antes del nivel 10 (probado con lider nivel 5);
    // el nivel 10 solo hace falta para reclamar recompensas. Igual reintentamos si falla.
    if (!c.clanId) {
      log(c.name + ': fundando clan con ' + c.leader + '...');
      let r = null;
      for (let a = 0; a < 5; a++) {
        try {
          const res = await fetch(API + 'clan/create', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Token': lt }, body: JSON.stringify({ name: c.leader, clanName: c.name }), signal: AbortSignal.timeout(30000) });
          const txt = await res.text(); let j = {}; try { j = txt ? JSON.parse(txt) : {}; } catch (e) { j = { error: txt }; }
          r = { status: res.status, json: j };
        } catch (e) { r = { status: 0, json: { error: e.message } }; }
        if (r.status === 200 && r.json.clan && r.json.clan.id) break;
        log(c.name + ': create intento ' + (a + 1) + ' HTTP ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 120));
        if (r.status === 429 || r.status === 0) { await sleep(65000); continue; }
        break;
      }
      if (r && r.status === 200 && r.json.clan && r.json.clan.id) {
        c.clanId = r.json.clan.id;
        c.estado = 'creado';
        c.creadoEn = new Date().toISOString();
        log(c.name + ': creado clan id ' + c.clanId);
      } else {
        log(c.name + ': create fallo final HTTP ' + (r ? r.status : '?') + ' -> busco clan existente');
        for (let id = 858; id < 1600 && !c.clanId; id++) {
          try {
            const d = await req('GET', 'clan/' + id);
            if (d.json && d.json.clan && d.json.clan.name === c.name && d.json.clan.leader === c.leader) { c.clanId = d.json.clan.id; break; }
          } catch (e) {}
          if (id % 40 === 0) await sleep(80);
        }
      }
      if (!c.clanId) { c.estado = 'error_crear'; log(c.name + ': no pude crear/encontrar el clan'); estado.clanes.push({ name: c.name, estado: c.estado }); fs.writeFileSync(CLANES_FILE, JSON.stringify(data, null, 2)); continue; }
      fs.writeFileSync(CLANES_FILE, JSON.stringify(data, null, 2));
      await sleep(800);
    }
    let joinedNow = 0, already = 0; const fails = [];
    for (const m of c.members) {
      const mt = map.get(String(m).toLowerCase());
      if (!mt) { fails.push(m + ':sin_token'); continue; }
      try {
        const j = await req('POST', 'clan/join', { name: m, clan: c.clanId }, mt);
        if (j.status === 200) {
          const a = await req('POST', 'clan/answer', { name: c.leader, who: m, accept: true }, lt);
          if (a.status === 200) joinedNow++;
          else fails.push(m + ':answer' + a.status + ' ' + JSON.stringify(a.json).slice(0, 60));
        } else {
          const bb = await req('GET', 'brute/' + encodeURIComponent(m), null, mt);
          if (bb.json && bb.json.brute && bb.json.brute.clan && Number(bb.json.brute.clan.id) === Number(c.clanId)) already++;
          else fails.push(m + ':join' + j.status + ' ' + JSON.stringify(j.json).slice(0, 80));
        }
      } catch (e) { fails.push(m + ':' + e.message); }
      await sleep(250);
    }
    c.joined = already + joinedNow;
    c.estado = fails.length === 0 ? 'completo' : 'parcial';
    c.ultimoIntento = new Date().toISOString();
    log(c.name + ': unidos ahora ' + joinedNow + ' | ya estaban ' + already + ' | fallos ' + fails.length + (fails.length ? ' -> ' + fails.slice(0, 5).join(', ') : ''));
    fs.writeFileSync(CLANES_FILE, JSON.stringify(data, null, 2));
    estado.clanes.push({ name: c.name, clanId: c.clanId, leader: c.leader, level: lv, unidosAhora: joinedNow, yaEstaban: already, fallos: fails.length, estado: c.estado });
  }
  fs.writeFileSync(ESTADO_FILE, JSON.stringify(estado, null, 2));
  log('FIN: ' + estado.clanes.map(x => x.name + ':' + x.estado + (x.clanId ? '#' + x.clanId : '')).join(' | '));
})().catch(e => { log('ERROR FATAL: ' + (e && e.message || e)); process.exit(1); });
