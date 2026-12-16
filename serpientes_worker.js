#!/usr/bin/env node
'use strict';
// Worker para GitHub Actions: juega "Isla de las Serpientes" en linea (10 min, llegar a Adulto=60),
// obtiene el codigo SERP y lo canjea en el bruto indicado (+10 combates extra).
// Uso: node serpientes_worker.js <NOMBRE_BRUTO>
const fs = require('fs');
const crypto = require('crypto');
const BRUTE = process.argv[2];
if (!BRUTE) { console.error('falta nombre de bruto'); process.exit(2); }
const URL_WS = 'wss://elbruto.my/serpientes-online/ws';
const OUT = 'serpientes_resultado_' + BRUTE.replace(/[^A-Za-z0-9_]/g, '_') + '.json';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' [' + BRUTE + '] ' + s); }
let result = { brute: BRUTE, ok: false, code: null, canje: null, error: null, secs: 0, best: 0, startedAt: new Date().toISOString() };
function saveResult() { try { fs.writeFileSync(OUT, JSON.stringify(result, null, 2)); } catch (e) {} }
process.on('exit', () => saveResult());
process.on('SIGTERM', () => { result.error = result.error || 'SIGTERM'; saveResult(); process.exit(1); });

const token = crypto.randomBytes(16).toString('hex');
const name = 'Isla' + crypto.randomBytes(2).toString('hex');
const cx = (Math.random() - 0.5) * 120, cz = (Math.random() - 0.5) * 120;
const r = 12 + Math.random() * 15, w = 0.05 + Math.random() * 0.03, phase = Math.random() * Math.PI * 2;
let ws = null, done = false, joinedOnce = false, secs = 0, best = 0, reconnects = 0, limitSeen = 0, lastPromoLog = 0;
const t0 = Date.now();

async function redeem(code) {
  for (let a = 0; a < 6; a++) {
    try {
      const resp = await fetch('https://elbruto.my/serpientes-online/canje', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: BRUTE }), signal: AbortSignal.timeout(25000) });
      const t = await resp.text();
      let j = {}; try { j = JSON.parse(t); } catch (e) { j = { raw: t }; }
      if (resp.status === 200) return { ok: true, status: 200, json: j };
      if (resp.status === 409) return { ok: false, status: 409, error: j.error || t };
      log('canje HTTP ' + resp.status + ' ' + t.slice(0, 120) + ' -> reintento');
    } catch (e) { log('canje error red: ' + e.message + ' -> reintento'); }
    await sleep(3000 + a * 2000);
  }
  return { ok: false, error: 'canje fallo tras reintentos' };
}
function finish(ok, extra) {
  if (done) return; done = true;
  clearInterval(iv); clearTimeout(timeoutT);
  try { if (ws) ws.close(); } catch (e) {}
  result = { ...result, ...extra, ok, secs, best, elapsed: Math.round((Date.now() - t0) / 1000), reconnects, limitSeen, finishedAt: new Date().toISOString() };
  saveResult();
  log('FIN ok=' + ok + ' code=' + (result.code || '') + ' secs=' + secs + ' best=' + best + ' elapsed=' + result.elapsed + 's reconnects=' + reconnects);
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}
function connect() {
  if (done) return;
  ws = new WebSocket(URL_WS);
  ws.onopen = () => { try { ws.send(JSON.stringify({ t: 'join', fresh: !joinedOnce, room: null, name, token, sp: 4 })); joinedOnce = true; } catch (e) {} };
  ws.onmessage = async (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.t === 'welcome') log('welcome room=' + m.room + ' again=' + m.again);
    else if (m.t === 'promo') {
      if (m.limit) { limitSeen++; if (limitSeen === 1) log('promo limit=true (esperando igual)'); }
      if (!m.limit) { secs = m.secs || secs; best = Math.max(best, m.best || 0); }
      else { if (m.secs) secs = Math.max(secs, m.secs); if (m.best) best = Math.max(best, m.best); }
      const c = m.code || (Array.isArray(m.pending) && m.pending[0]) || null;
      if (c && !done) {
        log('CODIGO ' + c + ' (secs ' + secs + ', best ' + best + ') -> canjeando en ' + BRUTE);
        const red = await redeem(c);
        clearInterval(iv);
        finish(red.ok, { code: c, canje: red.json || null, error: red.ok ? null : (red.error || ('HTTP ' + red.status)) });
      }
      const now = Date.now();
      if (now - lastPromoLog > 60000) { lastPromoLog = now; log('promo secs=' + secs + '/600 best=' + best + '/60 limit=' + limitSeen); }
    }
  };
  ws.onclose = () => {
    if (done) return;
    reconnects++;
    if (reconnects > 10) return finish(false, { error: 'demasiadas desconexiones' });
    log('WS cerrado -> reconecto en 3s (' + reconnects + ')');
    setTimeout(connect, 3000);
  };
  ws.onerror = () => {};
}
const iv = setInterval(() => {
  if (!ws || ws.readyState !== 1 || done) return;
  const t = (Date.now() - t0) / 1000;
  const g = Math.min(60, Math.floor(t)); // crecimiento realista: 1 por segundo hasta Adulto (60)
  const hh = phase + t * w;
  const x = cx + Math.cos(hh) * r, z = cz + Math.sin(hh) * r;
  const v = r * w;
  try { ws.send(JSON.stringify({ t: 'u', x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100, h: hh + Math.PI / 2, v: Math.round(v * 100) / 100, g, s: 4, hp: 100, a: 1, b: 0 })); } catch (e) {}
}, 100);
const timeoutT = setTimeout(() => finish(false, { error: 'timeout 16 min sin codigo (secs=' + secs + ' best=' + best + ' limit=' + limitSeen + ')' }), 16 * 60 * 1000);
log('inicio bot ' + name + ' para ' + BRUTE + ' | token ' + token.slice(0, 6) + '...');
connect();
