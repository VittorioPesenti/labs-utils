'use strict';
// Asegura el flujo diario de la noche en Chile (horario de verano UTC-3 / invierno UTC-4):
//   22:10  diario-mom.yml      (55 MOM/GODS: 10 combates + torneo + reclamo)
//   22:30  diario-legion.yml   (500 LEGION: 10 combates + torneo + reclamo)
//   23:00  reclamar-todos.yml  (recompensas pendientes de los 555; 2a pasada a las 23:10)
//   23:20  validar-legion.yml  (validacion 555: batallas 10/10 y recompensas)
//   23:35  traspaso-monedas.yml (duelos con apuesta LEGION -> MOM/GODS)
// Pensado para correr cada 2 min entre 22:10 y 23:58 Chile (fallback-diario.yml y watchdog local).
const TOKEN = process.env.GITHUB_TOKEN || '';
const REPO = process.env.REPO || 'VittorioPesenti/labs-utils';
const SIM = process.env.SIM_CHILE || ''; // "HH:MM" solo para prueba local (fuerza DRY_RUN)
const DRY = process.env.DRY_RUN === '1' || !!SIM;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' ' + s); }
function fmt(seg) { const m = Math.floor(seg / 60); return String(22 + Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
function chileNow() {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const p = {}; for (const x of f.formatToParts(new Date())) p[x.type] = x.value;
  let hour = Number(p.hour), minute = Number(p.minute), second = Number(p.second);
  if (SIM) { const [h, m] = SIM.split(':').map(Number); hour = h; minute = m; second = 0; }
  return { hour, minute, second };
}
async function api(path, method = 'GET', body = null) {
  const headers = { Authorization: 'Bearer ' + TOKEN, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch('https://api.github.com/repos/' + REPO + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch (e) { json = { raw: text }; }
  return { status: r.status, json };
}
// Un run cuenta como real si sigue activo o si duro >= 45 s (los runs de schedule que
// caen fuera de hora en Chile se saltan los pasos y duran ~15 s; se ignoran).
async function estadoWf(wf, windowStartMs) {
  const r = await api('/actions/workflows/' + wf + '/runs?per_page=20');
  if (r.status !== 200) { log(wf + ': ERROR API ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 150)); return { error: true, activo: false, ok: 0, fail: 0 }; }
  const runs = (r.json.workflow_runs || []).filter(x => new Date(x.created_at).getTime() >= windowStartMs);
  const info = runs.map(x => {
    const inicio = new Date(x.run_started_at || x.created_at).getTime();
    const fin = new Date(x.updated_at || x.created_at).getTime();
    const activo = ['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(x.status);
    const dur = Math.round((fin - inicio) / 1000);
    return { id: x.id, event: x.event, status: x.status, conclusion: x.conclusion, activo, dur, real: activo || dur >= 45 };
  });
  const reales = info.filter(x => x.real);
  return {
    error: false,
    activo: reales.some(x => x.activo),
    ok: reales.filter(x => !x.activo && x.conclusion === 'success').length,
    fail: reales.filter(x => !x.activo && x.conclusion !== 'success').length,
    detalle: reales.map(x => x.id + ' ' + x.event + ' ' + (x.activo ? 'activo' : x.conclusion + ' ' + x.dur + 's')).join(', '),
  };
}
async function lanzar(wf) {
  if (DRY) { log('DRY: lanzaria ' + wf); return true; }
  const d = await api('/actions/workflows/' + wf + '/dispatches', 'POST', { ref: 'main' });
  log('dispatch ' + wf + ' -> HTTP ' + d.status + (d.status !== 204 ? ' ' + JSON.stringify(d.json).slice(0, 150) : ''));
  return d.status === 204;
}
async function asegurar(wf, nombre, offsetSeg, est) {
  if (est.error) return false;
  if (est.activo) { log(wf + ' (' + nombre + '): en curso / en cola.'); return false; }
  if (est.ok > 0) { log(wf + ' (' + nombre + '): ya corrio OK hoy.'); return false; }
  if (elapsed < offsetSeg) { log(wf + ' (' + nombre + '): espero hasta ' + fmt(offsetSeg) + ' Chile.'); return false; }
  log(wf + ' (' + nombre + '): ' + (est.fail > 0 ? 'el intento anterior fallo (' + est.fail + ') -> reintento.' : 'FALTA -> lanzo ahora.'));
  return await lanzar(wf);
}
let elapsed = 0;
(async () => {
  if (!TOKEN) throw new Error('Falta GITHUB_TOKEN');
  const { hour, minute, second } = chileNow();
  elapsed = (hour - 22) * 3600 + minute * 60 + second; // segundos desde las 22:00 Chile
  if (elapsed < 8 * 60 || elapsed >= 117 * 60) {
    log('Fuera de ventana (Chile ' + String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0') + '). Nada que hacer.');
    return;
  }
  const windowStartMs = Date.now() - elapsed * 1000 - 30000;
  log('Ventana desde 22:00 Chile | ahora ' + String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0') + ':' + String(second).padStart(2, '0') + ' (' + Math.floor(elapsed / 60) + ' min)');

  // 1) Batallas: MOM 22:10 y LEGION 22:30
  const est = {};
  est['diario-mom.yml'] = await estadoWf('diario-mom.yml', windowStartMs);
  await asegurar('diario-mom.yml', 'MOM 22:10', 10 * 60, est['diario-mom.yml']);
  await sleep(250);
  est['diario-legion.yml'] = await estadoWf('diario-legion.yml', windowStartMs);
  await asegurar('diario-legion.yml', 'LEGION 22:30', 30 * 60, est['diario-legion.yml']);
  await sleep(250);

  // 2) Recompensas 555: 23:00 (pasada 1) y 23:10 (pasada 2)
  const rec = await estadoWf('reclamar-todos.yml', windowStartMs);
  let recActivo = false;
  if (!rec.error) {
    if (rec.activo) { recActivo = true; log('reclamar-todos.yml (23:00): en curso / en cola (pasadas OK ' + rec.ok + ').'); }
    else if (elapsed < 60 * 60) log('reclamar-todos.yml (23:00): espero hasta 23:00 Chile.');
    else if (rec.ok === 0) { log('reclamar-todos.yml (23:00): ' + (rec.fail > 0 ? 'la pasada 1 fallo -> reintento.' : 'FALTA pasada 1 -> lanzo ahora.')); recActivo = await lanzar('reclamar-todos.yml'); }
    else if (rec.ok === 1 && elapsed < 70 * 60) log('reclamar-todos.yml: pasada 1 OK; pasada 2 a las 23:10 Chile.');
    else if (rec.ok === 1) { log('reclamar-todos.yml (23:10): FALTA pasada 2 -> lanzo ahora.'); recActivo = await lanzar('reclamar-todos.yml'); }
    else log('reclamar-todos.yml: ya corrio OK hoy (' + rec.ok + ' pasadas).');
  }
  await sleep(250);

  // 3) Validacion 555: 23:20
  const val = await estadoWf('validar-legion.yml', windowStartMs);
  if (!val.error) {
    if (val.activo) log('validar-legion.yml (23:20): en curso / en cola.');
    else if (val.ok > 0) log('validar-legion.yml (23:20): ya corrio OK hoy.');
    else if (elapsed < 80 * 60) log('validar-legion.yml (23:20): espero hasta 23:20 Chile.');
    else if (recActivo && elapsed < 85 * 60) log('validar-legion.yml (23:20): espero a que termine la pasada de reclamos.');
    else { log('validar-legion.yml (23:20): ' + (val.fail > 0 ? 'fallo -> reintento.' : 'FALTA -> lanzo ahora.')); await lanzar('validar-legion.yml'); }
  }
  await sleep(250);

  // 4) Traspaso de monedas LEGION -> MOM/GODS: 23:35
  const tra = await estadoWf('traspaso-monedas.yml', windowStartMs);
  if (!tra.error) {
    if (tra.activo) log('traspaso-monedas.yml (23:35): en curso / en cola.');
    else if (tra.ok > 0) log('traspaso-monedas.yml (23:35): ya corrio OK hoy.');
    else if (elapsed < 95 * 60) log('traspaso-monedas.yml (23:35): espero hasta 23:35 Chile.');
    else { log('traspaso-monedas.yml (23:35): ' + (tra.fail > 0 ? 'fallo -> reintento.' : 'FALTA -> lanzo ahora.')); await lanzar('traspaso-monedas.yml'); }
  }
})().catch(e => { console.error('ERROR: ' + e.message); process.exit(1); });
