'use strict';
// Asegura el flujo diario de las 22:10 Chile:
//   - Si a partir de las 22:10 no arrancaron diario-mom.yml o diario-legion.yml, los lanza.
//   - Cuando terminan las batallas, lanza reclamar-todos.yml (recompensas de los 555).
//   - A partir de las 23:02 lanza validar-legion.yml si falta.
// Pensado para correr cada 5 min entre 22:12 y 23:20 Chile (fallback-diario.yml y watchdog local).
const TOKEN = process.env.GITHUB_TOKEN || '';
const REPO = process.env.REPO || 'VittorioPesenti/labs-utils';
const SIM = process.env.SIM_CHILE || ''; // "HH:MM" solo para prueba local (fuerza DRY_RUN)
const DRY = process.env.DRY_RUN === '1' || !!SIM;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function log(s) { console.log(new Date().toISOString().slice(11, 19) + ' ' + s); }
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
// Un run cuenta como "corrio de verdad" si sigue activo o si duro >= 45 s
// (los runs de schedule que caen fuera de las 22h de Chile se saltan los pasos y duran ~15 s).
async function estadoWf(wf, windowStartMs) {
  const r = await api('/actions/workflows/' + wf + '/runs?per_page=15');
  if (r.status !== 200) { log(wf + ': ERROR ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 150)); return { error: true, activo: false, real: false }; }
  const runs = (r.json.workflow_runs || []).filter(x => new Date(x.created_at).getTime() >= windowStartMs);
  const info = runs.map(x => {
    const inicio = new Date(x.run_started_at || x.created_at).getTime();
    const fin = new Date(x.updated_at || x.created_at).getTime();
    const activo = ['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(x.status);
    const dur = Math.round((fin - inicio) / 1000);
    return { id: x.id, event: x.event, status: x.status, conclusion: x.conclusion, activo, dur, real: activo || dur >= 45 };
  });
  return { activo: info.some(x => x.activo), real: info.some(x => x.real), runs: info };
}
async function lanzar(wf) {
  if (DRY) { log('DRY: lanzaria ' + wf); return true; }
  const d = await api('/actions/workflows/' + wf + '/dispatches', 'POST', { ref: 'main' });
  log('dispatch ' + wf + ' -> HTTP ' + d.status + (d.status !== 204 ? ' ' + JSON.stringify(d.json).slice(0, 150) : ''));
  return d.status === 204;
}
(async () => {
  if (!TOKEN) throw new Error('Falta GITHUB_TOKEN');
  const { hour, minute, second } = chileNow();
  const elapsed = (hour - 22) * 3600 + minute * 60 + second; // segundos desde las 22:00 Chile
  if (elapsed < 8 * 60 || elapsed >= 100 * 60) {
    log('Fuera de ventana (Chile ' + hour + ':' + String(minute).padStart(2, '0') + '). Nada que hacer.');
    return;
  }
  const windowStartMs = Date.now() - elapsed * 1000;
  log('Ventana desde 22:00 Chile | ahora ' + hour + ':' + String(minute).padStart(2, '0') + ':' + String(second).padStart(2, '0') + ' (' + Math.floor(elapsed / 60) + ' min)');
  const recien = { 'diario-mom.yml': false, 'diario-legion.yml': false };
  const est = {};
  for (const wf of ['diario-mom.yml', 'diario-legion.yml']) {
    est[wf] = await estadoWf(wf, windowStartMs);
    if (est[wf].error) continue;
    if (elapsed <= 55 * 60) {
      if (est[wf].activo) log(wf + ': en curso / en cola.');
      else if (est[wf].real) log(wf + ': ya corrio hoy (' + est[wf].runs.filter(x => x.real).map(x => x.id + ' ' + x.status + '/' + x.conclusion + ' ' + x.dur + 's').join(', ') + ').');
      else if (elapsed < 10 * 60) log(wf + ': falta, pero espero a las 22:10.');
      else { log(wf + ': FALTA -> lanzo ahora.'); recien[wf] = await lanzar(wf); }
    } else {
      log(wf + ': ' + (est[wf].activo ? 'sigue en curso' : est[wf].real ? 'termino' : 'NO corrio') + ' (pasada la ventana de lanzamiento).');
    }
    await sleep(400);
  }
  if (elapsed >= 30 * 60) {
    const rec = await estadoWf('reclamar-todos.yml', windowStartMs);
    const algunDiarioActivo = est['diario-mom.yml'].activo || est['diario-legion.yml'].activo || recien['diario-mom.yml'] || recien['diario-legion.yml'];
    if (!rec.error) {
      if (rec.activo) log('reclamar-todos.yml: en curso / en cola.');
      else if (rec.real) log('reclamar-todos.yml: ya corrio hoy.');
      else if (!algunDiarioActivo || elapsed >= 80 * 60) { log('reclamar-todos.yml: FALTA -> lanzo ahora.'); await lanzar('reclamar-todos.yml'); }
      else log('reclamar-todos.yml: falta, pero espero a que terminen los diarios.');
    }
  }
  if (elapsed >= 62 * 60) {
    const val = await estadoWf('validar-legion.yml', windowStartMs);
    if (!val.error && !val.activo && !val.real) { log('validar-legion.yml: FALTA -> lanzo ahora.'); await lanzar('validar-legion.yml'); }
  }
})().catch(e => { console.error('ERROR: ' + e.message); process.exit(1); });
