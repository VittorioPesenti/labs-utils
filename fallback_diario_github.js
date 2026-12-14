'use strict';
const TOKEN = process.env.GITHUB_TOKEN || '';
const REPO = process.env.REPO || 'VittorioPesenti/labs-utils';
const DRY = process.env.DRY_RUN === '1';
const SINCE = Date.now() - 40 * 60 * 1000;
const WF = ['diario-mom.yml', 'diario-legion.yml'];
async function api(path, method = 'GET', body = null) {
  const headers = { Authorization: 'Bearer ' + TOKEN, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch('https://api.github.com/repos/' + REPO + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: r.status === 204 ? {} : await r.json() };
}
(async () => {
  if (!TOKEN) throw new Error('Falta GITHUB_TOKEN');
  for (const wf of WF) {
    const r = await api('/actions/workflows/' + wf + '/runs?per_page=10');
    if (r.status !== 200) { console.log(wf + ': ERROR ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 200)); continue; }
    const recent = (r.json.workflow_runs || []).some(x => new Date(x.created_at).getTime() >= SINCE);
    if (recent) { console.log(wf + ': ya corrió en los últimos 40 min.'); continue; }
    if (DRY) { console.log(wf + ': faltaría lanzarlo (dry run, no se lanza).'); continue; }
    const d = await api('/actions/workflows/' + wf + '/dispatches', 'POST', { ref: 'main' });
    console.log(wf + ': dispatch ' + d.status);
  }
})().catch(e => { console.error('ERROR: ' + e.message); process.exit(1); });
