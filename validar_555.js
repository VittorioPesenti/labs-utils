#!/usr/bin/env node
'use strict';
// Validacion diaria de los 555 brutos (55 MOM/GODS + 500 LEGION):
//   - batallas: fightsLeft 0 (o fightsDone 10) = 10/10 jugadas
//   - recompensas: reclamadas / listas (si estan listas intenta reclamar hasta 3 por IP) / no disponibles
//   - nivel < 10 (no pueden reclamar)
const fs = require('fs');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const TOKENS = 'tokens_MOM_actions.json.enc';
const NAMESFILE = 'reclamar_todos.json';
const LEGIONFILE = 'legion_500.json';
const OUT = 'validacion_555.json';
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
  const legSet = new Set(JSON.parse(fs.readFileSync(LEGIONFILE, 'utf8')).map(x => String(x).toLowerCase()));
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const vacio = () => ({
    total: 0,
    batallas: { ok: [], cortas: [], error: [] },
    recompensas: { reclamadas: [], reclamadasEnValidacion: [], listas: [], noDisponibles: [], error: [] },
    nivelMenor10: [],
  });
  const out = { generado: new Date().toISOString(), total: names.length, momgods: vacio(), legion: vacio(), resumen: {} };
  let claimsVal = 0;
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const grupo = legSet.has(name.toLowerCase()) ? out.legion : out.momgods;
    grupo.total++;
    const token = map.get(name.toLowerCase());
    if (!token) { grupo.batallas.error.push({ name, why: 'sin token' }); continue; }
    let b = null, s = null;
    try { b = (await req('GET', 'brute/' + encodeURIComponent(name), null, token)).json.brute; }
    catch (e) { grupo.batallas.error.push({ name, why: 'brute: ' + e.message }); }
    try { s = (await req('POST', 'rewards/state', { name }, token)).json; }
    catch (e) { grupo.recompensas.error.push({ name, why: 'rewards: ' + e.message }); }
    const level = b ? b.level : null;
    if (level != null && level < 10) grupo.nivelMenor10.push({ name, level });
    if (b) {
      const done = b.fightsDone;
      const left = b.fightsLeft;
      const diez = (done != null ? Number(done) === 10 : Number(left) === 0);
      if (diez) grupo.batallas.ok.push(name);
      else grupo.batallas.cortas.push({ name, level, fightsDone: done != null ? done : null, fightsLeft: left });
    }
    if (s) {
      if (s.claimed) grupo.recompensas.reclamadas.push(name);
      else if (s.ready) {
        if (claimsVal < 3) {
          try {
            const c = await req('POST', 'rewards/claim', { name }, token);
            if (c.status === 200 && !c.json.error) {
              claimsVal++;
              grupo.recompensas.reclamadas.push(name);
              grupo.recompensas.reclamadasEnValidacion.push(name);
              await sleep(150);
            } else {
              grupo.recompensas.listas.push({ name, level, why: c.json.error || ('HTTP ' + c.status) });
            }
          } catch (e) { grupo.recompensas.listas.push({ name, level, why: e.message }); }
        } else {
          grupo.recompensas.listas.push({ name, level, why: 'listas (limite 3 por IP en validacion)' });
        }
      } else {
        grupo.recompensas.noDisponibles.push({ name, level, why: s.why || '' });
      }
    }
    if ((i + 1) % 100 === 0) console.log('progreso ' + (i + 1) + '/' + names.length + ' | reclamos en validacion ' + claimsVal);
    await sleep(80);
  }
  const r = out.resumen;
  r.batallasOk = out.momgods.batallas.ok.length + out.legion.batallas.ok.length;
  r.batallasCortas = out.momgods.batallas.cortas.length + out.legion.batallas.cortas.length;
  r.reclamadas = out.momgods.recompensas.reclamadas.length + out.legion.recompensas.reclamadas.length;
  r.reclamadasEnValidacion = claimsVal;
  r.listas = out.momgods.recompensas.listas.length + out.legion.recompensas.listas.length;
  r.noDisponibles = out.momgods.recompensas.noDisponibles.length + out.legion.recompensas.noDisponibles.length;
  r.nivelMenor10 = out.momgods.nivelMenor10.length + out.legion.nivelMenor10.length;
  r.errores = out.momgods.batallas.error.length + out.legion.batallas.error.length + out.momgods.recompensas.error.length + out.legion.recompensas.error.length;
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  for (const [nom, g] of [['MOM/GODS', out.momgods], ['LEGION', out.legion]]) {
    console.log('=== ' + nom + ' (' + g.total + ') ===');
    console.log('  batallas 10/10: ' + g.batallas.ok.length + ' | cortas: ' + g.batallas.cortas.length + ' | error: ' + g.batallas.error.length);
    console.log('  recompensas: reclamadas ' + g.recompensas.reclamadas.length + ' (en validacion ' + g.recompensas.reclamadasEnValidacion.length + ') | listas ' + g.recompensas.listas.length + ' | no disponibles ' + g.recompensas.noDisponibles.length + ' | error ' + g.recompensas.error.length + ' | nivel<10 ' + g.nivelMenor10.length);
    if (g.batallas.cortas.length) console.log('  CORTAS: ' + g.batallas.cortas.slice(0, 20).map(x => x.name + ' L' + x.level + ' left' + x.fightsLeft).join(' | '));
    if (g.recompensas.listas.length) console.log('  LISTAS: ' + g.recompensas.listas.slice(0, 20).map(x => x.name + ' L' + x.level).join(' | '));
    const noDisp = g.recompensas.noDisponibles.filter(x => (x.level || 0) >= 10);
    if (noDisp.length) console.log('  NO DISP (L>=10): ' + noDisp.slice(0, 20).map(x => x.name + ' L' + x.level + ' (' + x.why + ')').join(' | '));
  }
  console.log('=== RESUMEN 555 === batallas ok ' + r.batallasOk + ' | cortas ' + r.batallasCortas + ' | reclamadas ' + r.reclamadas + ' (+' + r.reclamadasEnValidacion + ' en validacion) | listas ' + r.listas + ' | no disponibles ' + r.noDisponibles + ' | nivel<10 ' + r.nivelMenor10 + ' | errores ' + r.errores);
})().catch(e => { console.error('ERROR FATAL: ' + e.message); process.exit(1); });
