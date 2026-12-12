#!/usr/bin/env node
'use strict';
// Cifra/descifra tokens_MOM_actions.json.enc con el mismo formato que usan
// los scripts locales (PBKDF2-SHA256 200k + AES-256-CBC + sal de 8 bytes).
// Uso: ESTADO_PASS=... node scripts/tokens_crypto.js decrypt in.enc out.json
//      ESTADO_PASS=... node scripts/tokens_crypto.js encrypt in.json out.enc
const fs = require('fs');
const crypto = require('crypto');
const PASS = process.env.ESTADO_PASS || '';
const mode = process.argv[2];
const inp = process.argv[3];
const out = process.argv[4];
if (!mode || !inp || !out || !PASS) {
  console.error('Uso: ESTADO_PASS=... node scripts/tokens_crypto.js decrypt|encrypt <in> <out>');
  process.exit(2);
}
function decrypt(rawB64) {
  const buf = Buffer.from(rawB64.replace(/\s+/g, ''), 'base64');
  if (buf.slice(0, 8).toString('latin1') !== 'Salted__') throw new Error('Formato no esperado');
  const salt = buf.slice(8, 16), ct = buf.slice(16);
  const keyiv = crypto.pbkdf2Sync(PASS, salt, 200000, 48, 'sha256');
  const d = crypto.createDecipheriv('aes-256-cbc', keyiv.slice(0, 32), keyiv.slice(32, 48));
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}
function encrypt(text) {
  const salt = crypto.randomBytes(8);
  const keyiv = crypto.pbkdf2Sync(PASS, salt, 200000, 48, 'sha256');
  const c = crypto.createCipheriv('aes-256-cbc', keyiv.slice(0, 32), keyiv.slice(32, 48));
  const ct = Buffer.concat([c.update(text), c.final()]);
  return Buffer.concat([Buffer.from('Salted__'), salt, ct]).toString('base64');
}
if (mode === 'decrypt') {
  const json = decrypt(fs.readFileSync(inp, 'utf8'));
  const arr = JSON.parse(json);
  fs.writeFileSync(out, JSON.stringify(arr, null, 2));
  console.log('tokens descifrados: ' + arr.length);
} else if (mode === 'encrypt') {
  const text = fs.readFileSync(inp, 'utf8');
  fs.writeFileSync(out, encrypt(text) + '\n');
  console.log('tokens cifrados');
} else {
  console.error('Modo invalido');
  process.exit(2);
}
