#!/usr/bin/env node
'use strict';
// Con los 20 clanes decoy creados: cada uno reta una vez a su pareja (20 batallas),
// llena "Ultimos retos" para tapar las batallas viejas, y luego disuelve los 20 clanes.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = path.join(__dirname, '..');
const ART = path.join(ROOT, '.trabajo', 'decoy_artefactos');
const TOKENS = path.join(ROOT, 'tokens_MOM_actions.json.enc');
const OUT = path.join(ROOT, 'decoy_resultado.json');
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
    if (last.status === 429) { log('  429 en ' + p + ': ' + (last.json.error || '') + ' -> espero 5s'); await sleep(5000); continue; }
    if (last.status === 0 || last.status === 502 || last.status === 503) { await sleep(1500 + a * 1000); continue; }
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
  const files = walk(ART).filter(p => /decoy_worker_\d+\.json$/i.test(p));
  const clans = [];
  for (const f of files) { try { clans.push(JSON.parse(fs.readFileSync(f, 'utf8'))); } catch (e) {} }
  clans.sort((a, b) => Number(a.worker) - Number(b.worker));
  const okClans = clans.filter(c => c.ok);
  log('Clanes decoy listos: ' + okClans.length + '/' + clans.length);
  if (okClans.length < 20) throw new Error('Faltan clanes decoy: ' + okClans.length + '/20');
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const tok = (n) => map.get(String(n).toLowerCase());

  // 20 batallas: cada clan reta a su pareja (1 vez cada uno)
  const out = { generado: new Date().toISOString(), batallas: [], errores: [], borrado: [], warRecents: {} };
  const decoySet = new Set(okClans.flatMap(c => [c.clanName.toLowerCase()]));
  for (let i = 0; i < okClans.length; i++) {
    const A = okClans[i], B = okClans[i % 2 === 0 ? i + 1 : i - 1];
    if (!B) { out.errores.push({ att: A.clanName, why: 'sin pareja' }); continue; }
    const token = tok(A.leader);
    let chal = null;
    for (let a = 0; a < 5 && !chal; a++) {
      const r = await req('POST', 'war/challenge', { name: A.leader, clan: B.clanId, team: A.members }, token, 3);
      if (r.status === 200 && r.json.id) chal = r.json.id;
      else { log('  reto ' + A.clanName + '->' + B.clanName + ' HTTP ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 120)); await sleep(1500 + a * 1000); }
    }
    if (!chal) { out.errores.push({ att: A.clanName, def: B.clanName, why: 'challenge fallo' }); continue; }
    await sleep(650);
    const b = await (await fetch(API + 'war/battle?id=' + chal)).json();
    out.batallas.push({ id: chal, att: A.clanName, def: B.clanName, won: b.won, draw: b.draw, coins: b.coins, delta: b.delta });
    log('  ' + A.clanName + ' -> ' + B.clanName + ': ' + (b.draw ? 'EMPATE' : b.won ? 'GANO' : 'PERDIO') + ' (#' + chal + ')');
    await sleep(900);
  }
  // Ver recent antes de borrar
  const w1 = await (await fetch(API + 'war')).json();
  out.warRecents.antesBorrar = (w1.recent || []).map(r => ({ attacker: r.attacker, defender: r.defender, won: r.won, draw: r.draw }));
  const topNames = out.warRecents.antesBorrar.map(r => r.attacker.toLowerCase());
  out.recentTodoDecoy = topNames.length === 20 && out.warRecents.antesBorrar.every(r => decoySet.has(r.attacker.toLowerCase()) && decoySet.has(r.defender.toLowerCase()));
  log('Recent top' + out.warRecents.antesBorrar.length + ' todo decoy=' + out.recentTodoDecoy);

  // Botalos: disolver los 20 clanes (todos los miembros salen)
  for (const c of okClans) {
    const leaves = [];
    for (const m of c.members) {
      const token = tok(m); if (!token) { leaves.push({ name: m, ok: false, why: 'sin token' }); continue; }
      let ok = false, lastStatus = 0, lastErr = '';
      for (let a = 0; a < 3 && !ok; a++) {
        const b = await req('GET', 'brute/' + encodeURIComponent(m), undefined, token, 3);
        if (b.json && b.json.brute && !b.json.brute.clan) { ok = true; break; }
        if (b.json && b.json.brute && b.json.brute.clan && Number(b.json.brute.clan.id) !== Number(c.clanId)) { ok = true; break; }
        const lv = await req('POST', 'clan/leave', { name: m }, token, 3);
        lastStatus = lv.status; lastErr = JSON.stringify(lv.json).slice(0, 100);
        if (lv.status === 200) ok = true; else await sleep(1200 + a * 800);
      }
      leaves.push({ name: m, ok, status: lastStatus, err: ok ? '' : lastErr });
      await sleep(160);
    }
    await sleep(300);
    const cl = await req('GET', 'clan/' + c.clanId, undefined, undefined, 3);
    const existe = !!(cl.json && cl.json.clan);
    out.borrado.push({ clanName: c.clanName, clanId: c.clanId, leavesOk: leaves.filter(x => x.ok).length + '/' + leaves.length, existe, leaves });
    log('  disuelto ' + c.clanName + '#' + c.clanId + ' | salieron ' + leaves.filter(x => x.ok).length + '/3 | clan existe=' + existe);
  }
  // Recent despues de borrar (debe seguir igual)
  const w2 = await (await fetch(API + 'war')).json();
  out.warRecents.despuesBorrar = (w2.recent || []).map(r => ({ attacker: r.attacker, defender: r.defender, won: r.won, draw: r.draw }));
  out.recentDespuesTodoDecoy = out.warRecents.despuesBorrar.length === 20 && out.warRecents.despuesBorrar.every(r => decoySet.has(r.attacker.toLowerCase()) && decoySet.has(r.defender.toLowerCase()));
  out.ok = out.batallas.length === 20 && out.errores.length === 0 && out.recentTodoDecoy && out.recentDespuesTodoDecoy && out.borrado.every(x => x.leavesOk === '3/3' && !x.existe);
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  log('FIN DECOY: batallas ' + out.batallas.length + '/20 | errores ' + out.errores.length + ' | recent todo decoy antes=' + out.recentTodoDecoy + ' despues=' + out.recentDespuesTodoDecoy + ' | clanes disueltos ' + out.borrado.filter(x => !x.existe && x.leavesOk === '3/3').length + '/20 | ok=' + out.ok);
})().catch(e => { log('ERROR FATAL: ' + (e && e.stack || e)); process.exit(1); });
