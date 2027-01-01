#!/usr/bin/env node
'use strict';
// Entrena (10 combates), inscribe en el torneo y reclama la recompensa diaria
// (desde nivel 10) a todos los miembros del clan MOM.
// Uso local:  ESTADO_PASS=ESTADO_PASS node entrenar_todos.js [--check|--rewards-only]
// En GitHub Actions usa el secreto ESTADO_PASS y el tokens_MOM_actions.json.enc del repo.
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const API = 'https://elbruto.my/api/';
const FILE = process.env.TOKENS_FILE || path.join(__dirname, 'tokens_MOM_actions.json.enc');
const PASS = process.env.ESTADO_PASS || '';
const CLAN_IDS = String(process.env.CLAN_IDS || process.env.CLAN_ID || '765,817')
  .split(',').map(x => Number(x.trim())).filter(Boolean);
const MAX_FIGHTS = Number(process.env.MAX_FIGHTS || 1000);
// Lista fija de miembros (JSON) para repartir los grupos siempre igual entre runners.
// Si no se define, se leen los clanes desde la API.
const NAMES_FILE = process.env.NAMES_FILE || '';
const CHECK_ONLY = process.argv.includes('--check');
const REWARDS_ONLY = process.argv.includes('--rewards-only');
// Limpieza de guerra: solo entrenar (sin torneo ni reclamo). El resto de flujos no los usa.
const SKIP_TOURNAMENT = process.env.SKIP_TOURNAMENT === '1' || process.argv.includes('--skip-tournament');
const SKIP_REWARDS = process.env.SKIP_REWARDS === '1' || process.argv.includes('--skip-rewards');
// SOLO los miembros de estos clanes entran al torneo (MOM = 765).
// Regla: solo el equipo de MOM entra al torneo; GODS (817), GODS2 (1561) y el
// resto de clanes de soporte NUNCA. Si la lista no se puede leer, no se inscribe nadie.
const TOURNAMENT_ONLY_CLAN_IDS = String(process.env.TOURNAMENT_ONLY_CLAN_IDS || '')
  .split(',').map(x => Number(x.trim())).filter(Boolean);
function argValue(flag) { const i = process.argv.indexOf(flag); return i >= 0 ? process.argv[i + 1] : null; }
const GROUP = Number(argValue('--group') || 0);
const GROUPS = Number(argValue('--groups') || 0);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// Lista negra de rivales que ya nos ganaron: no volver a retarlos en arena.
function cargarListaNegra() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'evitar_batallas.json'), 'utf8'));
    return new Set((j.nombres || []).map(x => String(x).toLowerCase()));
  } catch (e) { return new Set(); }
}
const LISTA_NEGRA = cargarListaNegra();
function cargarPropios() {
  const set = new Set();
  try {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'nuestros_brutos.json'), 'utf8'));
    for (const x of (j.nombres || [])) set.add(String(x).toLowerCase());
  } catch (e) {}
  try {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'evitar_batallas.json'), 'utf8'));
    for (const x of (j.propios || [])) set.add(String(x).toLowerCase());
  } catch (e) {}
  return set;
}
const MAX_REROLLS = Number(process.env.MAX_ARENA_REROLLS || 8);
const FIGHT_MIN_MS = Number(process.env.FIGHT_MIN_MS || 2400);
const FIGHT_MAX_MS = Number(process.env.FIGHT_MAX_MS || 4000);
const ACCOUNT_MIN_MS = Number(process.env.ACCOUNT_MIN_MS || 900);
const ACCOUNT_MAX_MS = Number(process.env.ACCOUNT_MAX_MS || 1800);
const PROPIOS = cargarPropios();
function esRivalValido(r) {
  const n = String(r && r.name || '').toLowerCase();
  return !!n && !LISTA_NEGRA.has(n) && !PROPIOS.has(n);
}
let Kit = null;
try { Kit = require(path.join(__dirname, 'kit.js')); } catch (e) { Kit = null; }
const POWER_CACHE = new Map();
// Puntaje heurístico de poder del rival (el kit es determinista por id+nivel).
// Se usa solo como desempate entre rivales del mismo nivel para elegir al más débil.
function poderRival(r) {
  try {
    if (!Kit || r.id == null) return 0;
    const key = r.id + '@' + r.level;
    if (POWER_CACHE.has(key)) return POWER_CACHE.get(key);
    const s = Kit.stats(r.id, r.level);
    const score = s.agi * 3 + s.str * 2 + s.spd + s.hp * 0.1 + s.end * 0.1 +
      s.skillIds.length * 8 + s.pets.length * 6 + s.perks.length * 2 + s.weaponIds.length * 1.5;
    POWER_CACHE.set(key, score);
    return score;
  } catch (e) { return 0; }
}
function pickArenaRow(rows) {
  return (rows || []).find(esRivalValido) || null;
}
// La arena ofrece 6 rivales reales; "Buscar" permite volver a sortearlos con ?n=N.
// Recorremos todos los sorteos y elegimos al rival externo MÁS DÉBIL: primero el de
// menor nivel y, entre los del mismo nivel, el de menor poder estimado.
async function buscarRival(name, token) {
  let best = null, bestPower = Infinity;
  for (let n = 0; n <= MAX_REROLLS; n++) {
    let arena;
    try {
      arena = await req('GET', 'arena/' + encodeURIComponent(name) + (n ? '?n=' + n : ''), null, token);
    } catch (e) {
      if (n === 0) console.log('  ' + name + ': arena error: ' + e.message);
      continue;
    }
    for (const row of (arena.rows || [])) {
      if (!esRivalValido(row)) continue;
      const lv = Number(row.level) || 0;
      const bestLv = best ? (Number(best.level) || 0) : Infinity;
      if (lv < bestLv) {
        best = row; bestPower = poderRival(row);
      } else if (lv === bestLv) {
        const pw = poderRival(row);
        if (pw < bestPower) { best = row; bestPower = pw; }
      }
    }
    if (n < MAX_REROLLS) await sleep(80 + n * 25);
  }
  return best;
}

function decryptTokens() {
  const raw = fs.readFileSync(FILE, 'utf8').replace(/\s+/g, '');
  const buf = Buffer.from(raw, 'base64');
  if (buf.slice(0, 8).toString('latin1') !== 'Salted__') throw new Error('Formato de tokens no esperado');
  const salt = buf.slice(8, 16), ct = buf.slice(16);
  const keyiv = crypto.pbkdf2Sync(PASS, salt, 200000, 48, 'sha256');
  const d = crypto.createDecipheriv('aes-256-cbc', keyiv.slice(0, 32), keyiv.slice(32, 48));
  return JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString('utf8'));
}

async function req(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers['X-Token'] = token;
  for (let intento = 0; intento < 6; intento++) {
    let r;
    try {
      r = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(45000) });
    } catch (e) {
      if (intento < 5) { await sleep(4000 + intento * 2000); continue; }
      throw e;
    }
    const text = await r.text();
    let j = {};
    try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { error: text }; }
    if (r.ok) return j;
    if (r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504) {
      await sleep(7000 + intento * 3000);
      continue;
    }
    const e = new Error(j.error || ('HTTP ' + r.status));
    e.status = r.status;
    throw e;
  }
  throw new Error('sin respuesta tras reintentos');
}

const brute = async (name, token) => (await req('GET', 'brute/' + encodeURIComponent(name), null, token)).brute;
async function clanMembers() {
  const names = [];
  const vistos = new Set();
  for (const clanId of CLAN_IDS) {
    const first = await req('GET', 'clan/' + clanId + '?page=1');
    const pages = first.pages || 1;
    for (let page = 1; page <= pages; page++) {
      const data = page === 1 ? first : await req('GET', 'clan/' + clanId + '?page=' + page);
      for (const row of data.rows || []) {
        if (!row || !row.name) continue;
        const k = String(row.name).toLowerCase();
        if (vistos.has(k)) continue;
        vistos.add(k);
        names.push(row.name);
      }
      if (page < pages) await sleep(600);
    }
  }
  return names;
}

async function fightAll(name, token) {
  let b = await brute(name, token);
  if (!b) return 0;
  const startFights = Math.min(Number(b.fightsLeft) || 0, MAX_FIGHTS);
  if (startFights <= 0) return 0;
  let done = 0;
  while (done < startFights) {
    const row = await buscarRival(name, token);
    if (!row) { console.log('  ' + name + ': sin rival externo en arena; salto combate.'); break; }
    let start;
    try {
      start = await req('POST', 'fight/start', { name, opp: { name: row.name, level: row.level, look: row.look, real: true } }, token);
    } catch (e) { console.log('  ' + name + ': fight/start error: ' + e.message); break; }
    if (!start.fightId) { console.log('  ' + name + ': sin fightId.'); break; }
    try { await req('POST', 'fight/abandon', { fightId: start.fightId }, token); } catch (e) {}
    for (let i = 0; i < 6; i++) {
      try { const f = await req('GET', 'fight/' + encodeURIComponent(start.fightId), null, token); if (f.ended) break; } catch (e) {}
      await sleep(300);
    }
    done++;
    try { b = await brute(name, token); } catch (e) {}
    console.log('  ' + name + ': combate ' + done + '/' + startFights + (b ? ' | nivel ' + b.level + ', quedan ' + b.fightsLeft : ''));
    await sleep(FIGHT_MIN_MS + Math.random() * Math.max(0, FIGHT_MAX_MS - FIGHT_MIN_MS));
  }
  return done;
}

async function joinTournament(name, token) {
  const t = await req('GET', 'tournament/' + encodeURIComponent(name), null, token);
  if (t.registered) return 'ya';
  if (t.paused) return 'pausa';
  const r = await req('POST', 'tournament/join', { name }, token);
  if (r.ok) return 'inscrito';
  throw new Error(r.error || 'respuesta inesperada');
}

async function claimReward(name, token) {
  const s = await req('POST', 'rewards/state', { name }, token);
  if (s.ready) {
    const r = await req('POST', 'rewards/claim', { name }, token);
    const got = r.got || {};
    return { estado: 'reclamada', coins: got.coins || 0, fights: got.fights || 0, chest: !!got.chest };
  }
  if (s.claimed) return { estado: 'ya' };
  if (s.needsPassword) return { estado: 'sin-pass' };
  return { estado: 'no-lista', why: s.why || '' };
}

(async () => {
  if (!PASS) throw new Error('Falta ESTADO_PASS');
  const tokens = decryptTokens();
  for (const t of tokens) PROPIOS.add(String(t.name).toLowerCase());
  const map = new Map(tokens.map(t => [String(t.name).toLowerCase(), t.token]));
  const SOLO_TORNEO = new Set();
  let torneoBloqueado = false;
  if (TOURNAMENT_ONLY_CLAN_IDS.length && !SKIP_TOURNAMENT && !REWARDS_ONLY) {
    for (const clanId of TOURNAMENT_ONLY_CLAN_IDS) {
      try {
        const first = await req('GET', 'clan/' + clanId + '?page=1');
        const pages = first.pages || 1;
        for (let page = 1; page <= pages; page++) {
          const data = page === 1 ? first : await req('GET', 'clan/' + clanId + '?page=' + page);
          for (const row of data.rows || []) if (row && row.name) SOLO_TORNEO.add(String(row.name).toLowerCase());
        }
      } catch (e) {
        torneoBloqueado = true;
        console.log('No se pudo leer el clan ' + clanId + ' (solo torneo): hoy no se inscribe nadie: ' + e.message);
      }
    }
    console.log('Torneo: solo miembros de clanes ' + TOURNAMENT_ONLY_CLAN_IDS.join(', ') + ' (' + SOLO_TORNEO.size + ' nombres).');
  }
  let members = NAMES_FILE ? JSON.parse(fs.readFileSync(NAMES_FILE, 'utf8')) : await clanMembers();
  members.sort((a, b) => a.localeCompare(b)); // orden estable para repartir igual entre runners
  if (NAMES_FILE) console.log('Lista fija ' + NAMES_FILE + ': ' + members.length + ' miembros.');
  const totalMiembros = members.length;
  if (GROUPS > 0 && GROUP > 0) {
    members = members.filter((_, i) => i % GROUPS === GROUP - 1);
    console.log('Clanes ' + CLAN_IDS.join(', ') + ': ' + totalMiembros + ' miembros | grupo ' + GROUP + '/' + GROUPS + ': ' + members.length + ' miembros.');
  } else {
    console.log('Clanes ' + CLAN_IDS.join(', ') + ': ' + totalMiembros + ' miembros.');
  }
  const sinToken = members.filter(n => !map.has(n.toLowerCase()));
  console.log('Sin token (' + sinToken.length + '): ' + (sinToken.join(', ') || 'ninguno'));
  if (CHECK_ONLY) {
    for (const n of members) console.log((map.has(n.toLowerCase()) ? 'OK  ' : 'FALTA ') + n);
    return;
  }
  const res = { combates: 0, inscritos: 0, ya: 0, pausa: 0, sinTorneo: 0, reclamadas: 0, monedas: 0, yaReclamadas: 0, noListas: 0, errores: 0 };
  const detalleErrores = [];
  for (const name of members) {
    const token = map.get(name.toLowerCase());
    if (!token) { console.log('SIN TOKEN ' + name + ' -> salto.'); continue; }
    console.log('== ' + name + ' ==');
    if (!REWARDS_ONLY) {
      try {
        res.combates += await fightAll(name, token);
      } catch (e) {
        res.errores++;
        detalleErrores.push(name + ' combates: ' + e.message);
        console.log('  ' + name + ': error en combates: ' + e.message);
      }
      if (!SKIP_TOURNAMENT) {
        const puedeTorneo = !TOURNAMENT_ONLY_CLAN_IDS.length || (!torneoBloqueado && SOLO_TORNEO.has(name.toLowerCase()));
        if (!puedeTorneo) {
          res.sinTorneo++;
          console.log('  ' + name + ': torneo saltado (solo entra MOM / clanes ' + TOURNAMENT_ONLY_CLAN_IDS.join(', ') + ')');
        } else {
          try {
            const r = await joinTournament(name, token);
            if (r === 'inscrito') res.inscritos++;
            else if (r === 'ya') res.ya++;
            else if (r === 'pausa') res.pausa++;
            console.log('  ' + name + ': torneo ' + r);
          } catch (e) {
            res.errores++;
            detalleErrores.push(name + ' torneo: ' + e.message);
            console.log('  ' + name + ': error en torneo: ' + e.message);
          }
        }
      }
    }
    if (SKIP_REWARDS) {
      // solo entrenamiento: no reclama recompensas
    } else if (res.reclamadas >= 3) {
      console.log('  ' + name + ': límite de 3 recompensas por IP alcanzado; salto el reclamo.');
    } else {
      try {
        const r = await claimReward(name, token);
        if (r.estado === 'reclamada') {
          res.reclamadas++;
          res.monedas += r.coins;
          console.log('  ' + name + ': recompensa reclamada (+' + r.coins + ' monedas' + (r.fights ? ', +' + r.fights + ' combates' : '') + (r.chest ? ', cofre' : '') + ')');
        } else if (r.estado === 'ya') {
          res.yaReclamadas++;
          console.log('  ' + name + ': recompensa ya reclamada hoy');
        } else {
          res.noListas++;
          console.log('  ' + name + ': recompensa no disponible (' + (r.why || r.estado) + ')');
        }
      } catch (e) {
        res.errores++;
        detalleErrores.push(name + ' recompensa: ' + e.message);
        console.log('  ' + name + ': error en recompensa: ' + e.message);
      }
    }
    // Si la recompensa diaria otorgo combates extra (o quedo alguno pendiente), jugarlos tambien.
    if (!REWARDS_ONLY && !SKIP_REWARDS) {
      try {
        const extra = await fightAll(name, token);
        if (extra > 0) {
          res.combates += extra;
          console.log('  ' + name + ': combates extra de recompensa jugados: ' + extra);
        }
      } catch (e) {
        res.errores++;
        detalleErrores.push(name + ' combates extra: ' + e.message);
        console.log('  ' + name + ': error en combates extra: ' + e.message);
      }
    }
    await sleep(ACCOUNT_MIN_MS + Math.random() * Math.max(0, ACCOUNT_MAX_MS - ACCOUNT_MIN_MS));
  }
  console.log('=== RESUMEN ===');
  console.log('Miembros: ' + members.length + ' | combates jugados: ' + res.combates + ' | torneo nuevos: ' + res.inscritos + ' | ya inscritos: ' + res.ya + ' | en pausa: ' + res.pausa + ' | sin torneo: ' + res.sinTorneo + ' | recompensas: ' + res.reclamadas + ' nuevas (+' + res.monedas + ' monedas), ' + res.yaReclamadas + ' ya, ' + res.noListas + ' no disponibles | errores: ' + res.errores);
  for (const e of detalleErrores) console.log('ERROR ' + e);
})().catch(e => { console.error('ERROR FATAL:', e.message); process.exit(1); });
