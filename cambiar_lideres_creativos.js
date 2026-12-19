#!/usr/bin/env node
'use strict';
// Pone los 10 brutos creativos como lideres de los 10 clanes LEGION y manda a los
// 10 ex-lideres de nombres de persona al clan existente La Vieja Guardia (#1161),
// junto a los 10 ex-jefes bots originales.
const fs = require('fs');
const crypto = require('crypto');
const API = 'https://elbruto.my/api/';
const TOKENS = 'tokens_MOM_actions.json.enc';
const PLAN = JSON.parse(fs.readFileSync('lideres_creativos_plan.json', 'utf8'));
const NUEVOS = JSON.parse(fs.readFileSync('lideres_creativos.json', 'utf8'));
const OUT = 'cambiar_lideres_creativos_resultado.json';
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
  if (!NUEVOS.ok) throw new Error('lideres_creativos.json no esta ok');
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const tok = (n) => map.get(String(n).toLowerCase());
  const res = { generado: new Date().toISOString(), clanes: [], exClan: null, ok: false };
  for (const p of PLAN.lideres) {
    const n = NUEVOS.lideres.find(x => x.worker === p.worker);
    if (!n || !n.id) throw new Error('Falta lider creativo worker ' + p.worker);
    const newName = p.newName, oldLeader = p.oldLeader, clanId = p.clanId;
    log('=== ' + p.clanName + '#' + clanId + ': ' + oldLeader + ' -> ' + newName + ' ===');
    const item = { worker: p.worker, clanId, clanName: p.clanName, oldLeader, newName, newId: n.id, ok: false, pasos: [] };
    try {
      let c = await getClan(clanId);
      if (!c) throw new Error('no existe clan ' + clanId);
      if (c.leader === newName) { log('  ya tiene lider ' + newName); item.ok = true; item.yaHecho = true; res.clanes.push(item); continue; }
      if (c.leader !== oldLeader) log('  AVISO: lider actual ' + c.leader + ' (no ' + oldLeader + ')');
      const actualOld = c.leader;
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
      } else throw new Error(newName + ' ya esta en otro clan ' + JSON.stringify(bNew.clan));
      bNew = await getBrute(newName, tok(newName));
      if (!bNew || !bNew.clan || Number(bNew.clan.id) !== clanId) throw new Error('el nuevo lider no quedo en el clan');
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
      item.ok = true; item.liderFinal = c.leader; item.miembros = c.members;
      log('  OK: ' + p.clanName + ' ahora lider ' + c.leader + ' | miembros ' + c.members);
    } catch (er) { item.error = er.message; log('  ERROR: ' + er.message); }
    await sleep(350);
    res.clanes.push(item);
  }

  // Mover a los 10 ex-lideres de nombres de persona al clan La Vieja Guardia (#1161)
  const exId = Number(PLAN.exClanId || 1161);
  const oldLeaders = PLAN.lideres.map(x => x.oldLeader);
  log('=== Mover ex-lideres (nombres de persona) a ' + PLAN.exClanName + ' #' + exId + ' ===');
  let exClan = await getClan(exId);
  if (!exClan) { res.exClan = { error: 'no existe clan ex-jefes ' + exId }; log('  ERROR: no existe ' + exId); }
  else {
    const exLeader = exClan.leader;
    if (!tok(exLeader)) throw new Error('sin token del lider de ' + PLAN.exClanName + ': ' + exLeader);
    const added = [], already = [], fails = [];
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
          const an = await req('POST', 'clan/answer', { name: exLeader, who: name, accept: true }, tok(exLeader));
          if (an.status === 200) okJoin = true; else why = 'answer ' + an.status + ' ' + JSON.stringify(an.json).slice(0, 80);
        } else why = 'join ' + j.status + ' ' + JSON.stringify(j.json).slice(0, 80);
        if (okJoin) { added.push(name); log('  ' + name + ' -> ' + PLAN.exClanName); }
        else fails.push({ name, why });
      } catch (er) { fails.push({ name, why: er.message }); }
      await sleep(350);
    }
    await sleep(700);
    const cm = await clanMembers(exId);
    const exNames = cm.names.map(x => x.toLowerCase());
    const missing = oldLeaders.filter(n => !exNames.includes(n.toLowerCase()));
    res.exClan = { id: exId, name: PLAN.exClanName, leader: exLeader, addedNow: added.length, already: already.length, fails, members: cm.names.length, memberNames: cm.names, missing, nuevosDentro: added };
    log('  FIN ex-clan: miembros ' + cm.names.length + ' | agregados ahora ' + added.length + ' | ya ' + already.length + ' | fallos ' + fails.length + ' | faltan ' + missing.length);
  }
  const mainOk = res.clanes.filter(x => x.ok).length;
  const exOk = res.exClan && res.exClan.id && res.exClan.members === 20 && (!res.exClan.fails || res.exClan.fails.length === 0) && (!res.exClan.missing || res.exClan.missing.length === 0);
  res.ok = mainOk === 10 && !!exOk;
  res.resumen = { clanesOk: mainOk + '/10', exClanMiembros: res.exClan && res.exClan.members, exClanOk: !!exOk };
  fs.writeFileSync(OUT, JSON.stringify(res, null, 2));
  log('RESULTADO: ' + JSON.stringify(res.resumen) + ' | ok=' + res.ok);
})().catch(e => { log('ERROR FATAL: ' + (e && e.stack || e)); process.exit(1); });
