#!/usr/bin/env node
'use strict';
// Junta los tokens descifrados de cada worker en tokens_MOM_actions.json (sin cifrar).
// El workflow lo cifra después con ESTADO_PASS y borra el plano.
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', '.trabajo', 'tokens_plano');
const out = path.join(__dirname, '..', 'tokens_MOM_actions.json');
const map = new Map();
if (fs.existsSync(dir)) {
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const arr = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      for (const x of arr) {
        if (x && x.name && x.token) map.set(String(x.name).toLowerCase(), { name: x.name, token: x.token });
      }
    } catch (e) { console.log('aviso: no pude leer ' + f + ': ' + e.message); }
  }
}
const tokens = [...map.values()];
fs.writeFileSync(out, JSON.stringify(tokens, null, 2));
console.log('tokens fusionados: ' + tokens.length);
