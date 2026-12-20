#!/usr/bin/env node
'use strict';
// LIMPIEZA DE GUERRA (diaria):
// Cada uno de los 20 clanes de limpieza (3 brutos) busca rivales con POST war/targets,
// elige un clan externo de rango Padawan (points === 0) y de nivel bajo, y lo reta con
// POST war/challenge. No reta a ninguno de nuestros clanes (ni de limpieza ni externos).
// Las 20 batallas nuevas llenan "Ultimos retos" y tapan los retos de nuestros clanes externos.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = path.join(__dirname, '..');
const API = 'https://elbruto.my/api/';
const TOKENS = path.join(ROOT, 'tokens_MOM_actions.json.enc');
const CLANES_FILE = path.join(ROOT, 'limpieza_clanes.json');
const OUT = path.join(ROOT, 'limpieza_guerra_resultado.json');
const PASS = process.env.ESTADO_PASS || '';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const enc = encodeURIComponent;
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' ' + s); }
function decryptTokens() {
  const raw = fs.readFileSync(TOKENS, 'utf8').replace(/\s+/g, '');
  const buf = Buffer.from(raw, 'base64');
  if (buf.slice(0, 8).toString('latin1') !== 'Salted__') throw new Error('Formato de tokens no esperado');
  const salt = buf.slice(8, 16), ct = buf.slice(16);
  const keyiv = crypto.pbkdf2Sync(PASS, salt, 200000, 48, 'sha256');
  const d = crypto.createDecipheriv('aes-256-cbc', keyiv.slice(0, 32), keyiv.slice(32, 48));
  return JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString('utf8'));
}
async function raw(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers['X-Token'] = token;
  const r = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(35000) });
  const text = await r.text(); let j = {};
  try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
  return { status: r.status, json: j };
}
async function req(method, p, body, token, tries = 5) {
  let last = { status: 0, json: { error: 'sin respuesta' } };
  for (let a = 0; a < tries; a++) {
    try { last = await raw(method, p, body, token); } catch (e) { last = { status: 0, json: { error: e.message } }; }
    if (last.status === 200) return last;
    if (last.status === 429 || last.status === 0 || last.status === 502 || last.status === 503) { await sleep(2500 + a * 1500); continue; }
    return last;
  }
  return last;
}
async function getClanLevels(id) {
  const first = await req('GET', 'clan/' + id + '?page=1');
  const rows = [...((first.json && first.json.rows) || [])];
  const pages = Number(first.json && first.json.pages) || 1;
  for (let pg = 2; pg <= pages && pg <= 8; pg++) {
    await sleep(90);
    const d = await req('GET', 'clan/' + id + '?page=' + pg);
    rows.push(...((d.json && d.json.rows) || []));
  }
  const levels = rows.map(r => Number(r.level)).filter(n => Number.isFinite(n));
  const sorted = levels.slice().sort((a, b) => b - a);
  const top3 = sorted.slice(0, 3);
  const avgTop3 = top3.length ? top3.reduce((a, b) => a + b, 0) / top3.length : 999;
  const max = sorted.length ? sorted[0] : 999;
  const clan = (first.json && first.json.clan) || {};
  return {
    id: Number(id), name: clan.name || '', leader: clan.leader || '',
    members: clan.members != null ? Number(clan.members) : rows.length,
    levels, count: levels.length, top3, max,
    avgTop3: Number(avgTop3.toFixed(2)),
  };
}
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch (e) { out[k] = { error: e.message }; } }
  }));
  return out;
}
(async () => {
  if (!PASS) throw new Error('Falta ESTADO_PASS');
  const limpieza = JSON.parse(fs.readFileSync(CLANES_FILE, 'utf8'));
  const clanes = (limpieza.clanes || []).filter(c => c.estado === 'completo' && c.clanId);
  if (clanes.length !== 20) throw new Error('limpieza_clanes.json no tiene 20 clanes completos: ' + clanes.length);
  const map = new Map(decryptTokens().map(t => [String(t.name).toLowerCase(), t.token]));
  const ourIds = new Set(clanes.map(c => Number(c.clanId)));
  // Clanes nuestros conocidos (ademas del filtro por token del jefe).
  for (const id of [765, 1151, 1152, 1153, 1154, 1155, 1156, 1157, 1158, 1159, 1160, 1161, 1162, 1163, 1164, 1165, 1166, 1167]) ourIds.add(id);
  const ourClanNames = new Set(clanes.map(c => String(c.name || '').toLowerCase()));
  for (const f of ['furias_clanes.json', 'vieja_guardia.json']) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
      if (j && Array.isArray(j.clanes)) for (const c of j.clanes) { if (c.clanId) ourIds.add(Number(c.clanId)); if (c.name) ourClanNames.add(String(c.name).toLowerCase()); }
    } catch (e) {}
  }
  function esNuestro(c) {
    if (!c) return true;
    if (ourIds.has(Number(c.id))) return true;
    if (ourClanNames.has(String(c.name || '').toLowerCase())) return true;
    if (c.leader && map.has(String(c.leader).toLowerCase())) return true;
    return false;
  }
  const out = {
    generado: new Date().toISOString(), ok: false, total: clanes.length,
    resultados: [], yaUsados: [], errores: [], recientes: null,
  };
  log('LIMPIEZA DE GUERRA: ' + clanes.length + ' clanes (3 brutos cada uno)');
  // 1) Leer estado y pedir candidatos para cada clan
  const planes = [];
  for (const c of clanes) {
    const tok = map.get(String(c.leader).toLowerCase());
    if (!tok) { out.errores.push({ clan: c.name, clanId: c.clanId, error: 'sin token del jefe ' + c.leader }); continue; }
    try {
      const st = await req('POST', 'war/state', { name: c.leader }, tok);
      const s = st.json || {};
      if (st.status !== 200 || !s.clan) throw new Error('war/state HTTP ' + st.status + ' ' + JSON.stringify(s).slice(0, 120));
      if (s.used) { out.yaUsados.push({ clan: c.name, clanId: c.clanId, battleId: s.used }); log(c.name + ': ya uso su reto de hoy (#' + s.used + ')'); await sleep(250); continue; }
      if (!s.leader) throw new Error('el jefe no es ' + c.leader);
      const members = Array.isArray(s.members) ? s.members : [];
      if (members.length < 3) throw new Error('menos de 3 miembros (' + members.length + ')');
      const team = members.map(m => m.name);
      const tr = await req('POST', 'war/targets', { name: c.leader, team }, tok);
      if (tr.status !== 200 || !Array.isArray(tr.json && tr.json.clans)) throw new Error('war/targets HTTP ' + tr.status + ' ' + JSON.stringify(tr.json || {}).slice(0, 140));
      const padawan = tr.json.clans.filter(x => x && Number(x.points) === 0 && !esNuestro(x));
      planes.push({ c, tok, team, levels: members.map(m => ({ name: m.name, level: m.level })), targets: tr.json.clans, padawan });
      log(c.name + ': ' + tr.json.clans.length + ' rivales | Padawan externos ' + padawan.length);
    } catch (e) {
      out.errores.push({ clan: c.name, clanId: c.clanId, error: e.message });
      log(c.name + ': ERROR ' + e.message);
    }
    await sleep(250);
  }
  // 2) Nivel real de todos los candidatos Padawan externos (union, una vez cada uno)
  const candSet = new Map();
  for (const p of planes) for (const x of p.padawan) if (!candSet.has(Number(x.id))) candSet.set(Number(x.id), x);
  const candIds = [...candSet.keys()];
  log('Candidatos Padawan externos unicos: ' + candIds.length + ' -> consultando niveles...');
  const detallesArr = await mapLimit(candIds, 5, async (id) => await getClanLevels(id));
  const detalle = new Map();
  for (const d of detallesArr) if (d && !d.error) detalle.set(Number(d.id), d);
  // Ranking por nivel bajo: promedio de los 3 miembros mas fuertes, luego maximo.
  const ranking = [...detalle.values()].filter(d => d.members >= 3 && d.count >= 3)
    .sort((a, b) => a.avgTop3 - b.avgTop3 || a.max - b.max || a.count - b.count || a.id - b.id);
  log('Ranking nivel bajo (top 15): ' + ranking.slice(0, 15).map(d => d.name + '#' + d.id + ' avg' + d.avgTop3 + '/max' + d.max).join(' | '));
  // 3) Elegir un rival Padawan low-level por clan (unico si se puede) y retar
  const usados = new Set();
  for (const p of planes) {
    const { c, tok, team } = p;
    const idsPermitidos = new Set(p.padawan.map(x => Number(x.id)));
    if (!idsPermitidos.size) { out.errores.push({ clan: c.name, clanId: c.clanId, error: 'sin rivales Padawan externos' }); continue; }
    let pick = ranking.find(d => idsPermitidos.has(d.id) && !usados.has(d.id));
    let repetido = false;
    if (!pick) { pick = ranking.find(d => idsPermitidos.has(d.id)); repetido = true; }
    if (!pick) {
      // fallback: candidato sin niveles leidos (no deberia pasar)
      const x = p.padawan.find(x => !usados.has(Number(x.id))) || p.padawan[0];
      pick = { id: Number(x.id), name: x.name, leader: x.leader, members: x.members || 0, levels: [], avgTop3: null, max: null };
      repetido = usados.has(pick.id);
    }
    usados.add(pick.id);
    const registro = {
      clan: c.name, clanId: c.clanId, leader: c.leader, team: p.levels,
      target: {
        id: pick.id, name: pick.name, leader: pick.leader, points: 0,
        wins: (candSet.get(pick.id) || {}).wins, losses: (candSet.get(pick.id) || {}).losses,
        members: pick.members, avgTop3: pick.avgTop3, maxLevel: pick.max, levels: pick.levels,
      },
      repetido: repetido || undefined,
    };
    try {
      const ch = await raw('POST', 'war/challenge', { name: c.leader, clan: pick.id, team }, tok);
      if (!(ch.status === 200 && ch.json && ch.json.id)) throw new Error('war/challenge HTTP ' + ch.status + ' ' + JSON.stringify(ch.json || {}).slice(0, 160));
      const battleId = Number(ch.json.id);
      await sleep(700);
      const bt = await req('GET', 'war/battle?id=' + enc(battleId));
      const b = (bt.json || {});
      registro.battleId = battleId;
      registro.won = b.won === true; registro.draw = b.draw === true;
      registro.coins = b.coins != null ? b.coins : null; registro.delta = b.delta != null ? b.delta : null;
      out.resultados.push(registro);
      log(c.name + ' -> ' + pick.name + ' #' + pick.id + ' (avg ' + pick.avgTop3 + '/max ' + pick.max + '): ' + (b.draw ? 'EMPATE' : b.won ? 'GANO' : 'PERDIO') + ' | coins ' + registro.coins + ' | delta ' + registro.delta + (repetido ? ' [rival repetido]' : ''));
    } catch (e) {
      out.errores.push({ clan: c.name, clanId: c.clanId, target: pick.name, targetId: pick.id, error: e.message });
      log(c.name + ' -> ' + pick.name + ': ERROR ' + e.message);
    }
    await sleep(1100);
  }
  // 4) Ver como quedo Ultimos retos
  try {
    const w = await req('GET', 'war');
    const recent = Array.isArray(w.json && w.json.recent) ? w.json.recent : [];
    const top = recent.slice(0, 20).map(r => ({ id: r.id, attacker: r.attacker, defender: r.defender, won: r.won, draw: r.draw, coins: r.coins }));
    const nombres = new Set(clanes.map(c => String(c.name).toLowerCase()));
    const limpiezaTop = top.filter(r => nombres.has(String(r.attacker || '').toLowerCase())).length;
    out.recientes = { top, limpiezaEnTop: limpiezaTop };
    log('Ultimos retos: ' + limpiezaTop + '/20 son de limpieza (top actual: ' + top.slice(0, 5).map(r => (r.attacker + '->' + r.defender)).join(' | ') + ')');
  } catch (e) { log('aviso: no pude leer war: ' + e.message); }
  const cubiertos = out.resultados.length + out.yaUsados.length;
  out.ok = out.errores.length === 0 && cubiertos === clanes.length;
  out.resumen = {
    total: clanes.length, retadosHoy: out.resultados.length, yaUsados: out.yaUsados.length,
    ganados: out.resultados.filter(x => x.won).length,
    perdidos: out.resultados.filter(x => !x.won && !x.draw).length,
    empates: out.resultados.filter(x => x.draw).length,
    errores: out.errores.length,
    monedas: out.resultados.filter(x => x.won).reduce((a, x) => a + (Number(x.coins) || 0), 0),
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  log('FIN LImPIEZA: ' + JSON.stringify(out.resumen) + ' | ok=' + out.ok);
  if (!out.ok) process.exitCode = 1;
})().catch(e => { log('ERROR FATAL: ' + (e && e.stack || e)); process.exit(1); });
