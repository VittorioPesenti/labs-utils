#!/usr/bin/env node
'use strict';
// Reemplaza los 10 lideres bots de los clanes LEGION por los 10 brutos de nombres normales
// y junta a los 10 ex-jefes en un clan nuevo "La Vieja Guardia".
const fs = require('fs');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const TOKENS = 'tokens_MOM_actions.json.enc';
const PLAN = JSON.parse(fs.readFileSync('lideres_normales_plan.json', 'utf8'));
const NUEVOS = JSON.parse(fs.readFileSync('lideres_normales.json', 'utf8'));
const OUT = 'cambiar_lideres_resultado.json';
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
    try { last = await raw(method, p, body, token); }
    catch (e) { last = { status: 0, json: { error: e.message } }; }
    if (last.status === 200) return last;
    if (last.status === 429) { log('  429 en ' + p + ': ' + (last.json.error || '') + ' -> espero 6s'); await sleep(6000); continue; }
    if (last.status === 0 || last.status === 502 || last.status === 503) { await sleep(2000 + a * 1200); continue; }
    return last;
  }
  return last;
}
async function getBrute(name, token) { const r = await req('GET', 'brute/' + encodeURIComponent(name), undefined, token); return r.json.brute || null; }
async function getClan(id) { const r = await req('GET', 'clan/' + id, undefined, undefined, 4); return r.json.clan || null; }
async function findClanByName(name) {
  for (let page = 1; page <= 8; page++) {
    const r = await req('GET', 'clans?page=' + page + '&q=' + encodeURIComponent(name), undefined, undefined, 4);
    const rows = r.json.rows || [];
    const hit = rows.find(x => String(x.name || '').toLowerCase() === name.toLowerCase());
    if (hit) return hit;
    if (!rows.length || page >= (r.json.pages || 1)) break;
    await sleep(150);
  }
  return null;
}
async function clanMembers(id) {
  const names = [], seen = new Set();
  const first = await req('GET', 'clan/' + id + '?page=1', undefined, undefined, 4);
  if (!first.json.clan) return { names, clan: null };
  const pages = first.json.pages || 1;
  for (let page = 1; page <= pages; page++) {
    const d = page === 1 ? first : await req('GET', 'clan/' + id + '?page=' + page, undefined, undefined, 4);
    for (const row of (d.json.rows || [])) { const k = String(row.name || '').toLowerCase(); if (row.name && !seen.has(k)) { seen.add(k); names.push(row.name); } }
    if (page < pages) await sleep(180);
  }
  return { names, clan: first.json.clan };
}
(async () => {
  if (!PASS) throw new Error('Falta ESTADO_PASS');
  if (!NUEVOS.ok) throw new Error('lideres_normales.json no esta ok');
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const tok = (n) => map.get(String(n).toLowerCase());
  const res = { generado: new Date().toISOString(), clanes: [], exClan: null, ok: false };
  for (const p of PLAN.lideres) {
    const n = NUEVOS.lideres.find(x => x.worker === p.worker);
    if (!n || !n.id) throw new Error('Falta lider normal worker ' + p.worker);
    const newName = p.newName, oldLeader = p.oldLeader, clanId = p.clanId;
    log('=== ' + p.clanName + '#' + clanId + ': ' + oldLeader + ' -> ' + newName + ' ===');
    const item = { worker: p.worker, clanId, clanName: p.clanName, oldLeader, newName, newId: n.id, ok: false, pasos: [] };
    try {
      let c = await getClan(clanId);
      if (!c) throw new Error('no existe clan ' + clanId);
      if (c.leader === newName) { log('  ya tiene lider ' + newName); item.ok = true; item.yaHecho = true; res.clanes.push(item); continue; }
      if (c.leader !== oldLeader) { log('  AVISO: lider actual ' + c.leader + ' (no ' + oldLeader + '), uso al actual para transferir'); }
      const actualOld = c.leader;
      // 1) sale el lider viejo
      let bOld = await getBrute(actualOld, tok(actualOld));
      if (bOld && bOld.clan && Number(bOld.clan.id) === clanId) {
        const lv = await req('POST', 'clan/leave', { name: actualOld }, tok(actualOld));
        log('  leave ' + actualOld + ' HTTP ' + lv.status + ' ' + JSON.stringify(lv.json).slice(0, 100));
        item.pasos.push('leave:' + lv.status);
        await sleep(500);
      }
      bOld = await getBrute(actualOld, tok(actualOld));
      if (bOld && bOld.clan) throw new Error('el lider viejo sigue en clan ' + JSON.stringify(bOld.clan));
      c = await getClan(clanId);
      if (!c) throw new Error('clan desaparecio tras salir el lider');
      let currentLeader = c.leader;
      log('  lider actual del clan: ' + currentLeader + ' | miembros ' + c.members);
      // 2) se une el bruto normal
      let bNew = await getBrute(newName, tok(newName));
      if (!bNew) throw new Error('no pude leer nuevo lider ' + newName);
      if (bNew.clan && Number(bNew.clan.id) === clanId) { log('  ' + newName + ' ya esta en el clan'); }
      else if (!bNew.clan) {
        const j = await req('POST', 'clan/join', { name: newName, clan: clanId }, tok(newName));
        log('  join ' + newName + ' HTTP ' + j.status + ' ' + JSON.stringify(j.json).slice(0, 100));
        item.pasos.push('join:' + j.status);
        const an = await req('POST', 'clan/answer', { name: currentLeader, who: newName, accept: true }, tok(currentLeader));
        log('  answer ' + currentLeader + ' HTTP ' + an.status + ' ' + JSON.stringify(an.json).slice(0, 100));
        item.pasos.push('answer:' + an.status);
        await sleep(500);
      } else { throw new Error(newName + ' ya esta en otro clan ' + JSON.stringify(bNew.clan)); }
      bNew = await getBrute(newName, tok(newName));
      if (!bNew || !bNew.clan || Number(bNew.clan.id) !== clanId) throw new Error('el nuevo lider no quedo en el clan');
      // 3) pasar jefatura al nuevo lider
      c = await getClan(clanId);
      currentLeader = c.leader;
      if (currentLeader !== newName) {
        const ld = await req('POST', 'clan/lead', { name: currentLeader, who: newName }, tok(currentLeader));
        log('  clan/lead ' + currentLeader + ' -> ' + newName + ' HTTP ' + ld.status + ' ' + JSON.stringify(ld.json).slice(0, 120));
        item.pasos.push('lead:' + ld.status);
        await sleep(500);
      }
      c = await getClan(clanId);
      if (!c || c.leader !== newName) throw new Error('la jefatura no quedo en ' + newName + ' (actual ' + (c && c.leader) + ')');
      item.ok = true;
      item.liderFinal = c.leader; item.miembros = c.members;
      log('  OK: ' + p.clanName + ' ahora lider ' + c.leader + ' | miembros ' + c.members);
    } catch (er) {
      item.error = er.message; log('  ERROR: ' + er.message);
    }
    await sleep(400);
    res.clanes.push(item);
  }

  // 4) crear clan de ex-jefes y meter a los 10
  const exName = PLAN.exClanName;
  const oldLeaders = PLAN.lideres.map(x => x.oldLeader);
  log('=== Clan de ex-jefes: "' + exName + '" ===');
  let exId = null;
  let ex = await findClanByName(exName);
  if (ex) { exId = Number(ex.id); log('  ya existia #' + exId); }
  if (!exId) {
    for (let a = 0; a < 6 && !exId; a++) {
      let r;
      try { r = await raw('POST', 'clan/create', { name: oldLeaders[0], clanName: exName }, tok(oldLeaders[0])); }
      catch (er) { r = { status: 0, json: { error: er.message } }; }
      log('  create ex-clan intento ' + (a + 1) + ': HTTP ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 160));
      if (r.status === 200 && r.json.clan && r.json.clan.id) { exId = Number(r.json.clan.id); break; }
      if (r.status === 429 || r.status === 0) { ex = await findClanByName(exName); if (ex) { exId = Number(ex.id); break; } await sleep(65000); continue; }
      if (/ya perteneces|ya tienes clan/i.test(JSON.stringify(r.json))) { const b = await getBrute(oldLeaders[0], tok(oldLeaders[0])); if (b && b.clan) { exId = Number(b.clan.id); break; } }
      break;
    }
  }
  if (!exId) { res.exClan = { error: 'no se pudo crear/encontrar ' + exName }; log('  ERROR: no pude crear ' + exName); }
  else {
    log('  clan ex-jefes #' + exId);
    const joined = [], already = [], fails = [];
    for (const name of oldLeaders) {
      const token = tok(name);
      if (!token) { fails.push({ name, why: 'sin token' }); continue; }
      try {
        let b = await getBrute(name, token);
        if (b && b.clan && Number(b.clan.id) === exId) { already.push(name); continue; }
        if (b && b.clan) { fails.push({ name, why: 'en otro clan ' + JSON.stringify(b.clan) }); continue; }
        const j = await req('POST', 'clan/join', { name, clan: exId }, token);
        let okJoin = false, why = '';
        if (j.status === 200) {
          const an = await req('POST', 'clan/answer', { name: oldLeaders[0], who: name, accept: true }, tok(oldLeaders[0]));
          if (an.status === 200) okJoin = true; else why = 'answer ' + an.status + ' ' + JSON.stringify(an.json).slice(0, 80);
        } else why = 'join ' + j.status + ' ' + JSON.stringify(j.json).slice(0, 80);
        if (okJoin) { joined.push(name); log('  ex-jefe ' + name + ' -> ' + exName); }
        else fails.push({ name, why });
      } catch (er) { fails.push({ name, why: er.message }); }
      await sleep(350);
    }
    await sleep(700);
    const cm = await clanMembers(exId);
    res.exClan = { id: exId, name: exName, leader: oldLeaders[0], joinedNow: joined.length, already: already.length, fails, members: cm.names.length, memberNames: cm.names, missing: oldLeaders.filter(n => !cm.names.map(x => x.toLowerCase()).includes(n.toLowerCase())) };
    log('  FIN ex-clan: miembros ' + cm.names.length + '/10 | unidos ahora ' + joined.length + ' | ya ' + already.length + ' | fallos ' + fails.length + ' ' + fails.map(f => f.name + ':' + f.why).join(' | '));
  }
  // verificar global
  const mainOk = res.clanes.filter(x => x.ok).length;
  const exOk = res.exClan && res.exClan.id && res.exClan.members === 10 && (!res.exClan.fails || res.exClan.fails.length === 0);
  res.ok = mainOk === 10 && !!exOk;
  res.resumen = { clanesOk: mainOk + '/10', exClanOk: !!exOk };
  fs.writeFileSync(OUT, JSON.stringify(res, null, 2));
  log('RESULTADO: ' + JSON.stringify(res.resumen) + ' | ok=' + res.ok);
})().catch(e => { log('ERROR FATAL: ' + (e && e.stack || e)); process.exit(1); });
