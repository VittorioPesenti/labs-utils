'use strict';
// Fusiona los resultados de los workers de serpientes (serpientes_resultados/*.json) en serpientes_resumen.json
const fs = require('fs');
const path = require('path');
const DIR = 'serpientes_resultados';
const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter(f => /^serpientes_resultado_.*\.json$/.test(f)) : [];
const res = files.map(f => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch (e) { return { brute: f, ok: false, error: 'json invalido' }; } });
const ok = res.filter(x => x.ok === true);
const fail = res.filter(x => x.ok !== true);
const out = { generado: new Date().toISOString(), total: res.length, ok: ok.length, fail: fail.length, resultados: res };
fs.writeFileSync('serpientes_resumen.json', JSON.stringify(out, null, 2));
console.log('=== SERPIENTES WORKERS: total ' + res.length + ' | OK ' + ok.length + ' | fallos ' + fail.length + ' ===');
for (const x of ok) console.log('OK   ' + x.brute + ' -> ' + x.code + ' -> ' + JSON.stringify(x.canje));
for (const x of fail) console.log('FAIL ' + x.brute + ' -> ' + (x.error || '?'));
