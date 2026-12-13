#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const ROOT = __dirname;
const ART = path.join(ROOT, 'legion_workers');
const files = fs.existsSync(ART) ? fs.readdirSync(ART).filter(f => /^legion_worker_\d+\.json$/.test(f)) : [];
const workers = files.map(f => JSON.parse(fs.readFileSync(path.join(ART, f), 'utf8'))).sort((a, b) => a.worker - b.worker);
if (workers.length !== 10) { console.error('Faltan workers: ' + workers.length + '/10'); process.exit(1); }
const clanes = workers.map(w => ({ worker: w.worker, id: w.clan.id, name: w.clan.name, leader: w.clan.leader, passSet: w.passSet, joined: w.joined, passFail: w.passFail, joinFail: w.joinFail, members: w.members }));
const ids = clanes.map(c => c.id).join(',');
const matrix = Array.from({ length: 167 }, (_, i) => i + 1).join(', ');
const yml = `name: Diario LEGION - 500

on:
  push:
    paths:
      - '.github/workflows/diario-legion.yml'
  schedule:
    - cron: '20 1 * * *'
    - cron: '20 2 * * *'
  workflow_dispatch:

permissions:
  contents: read

jobs:
  diario:
    name: "grupo \${{ matrix.group }}/167"
    runs-on: ubuntu-latest
    timeout-minutes: 45
    strategy:
      fail-fast: false
      max-parallel: 20
      matrix:
        group: [${matrix}]
    concurrency:
      group: diario-legion-\${{ matrix.group }}
      cancel-in-progress: false
    steps:
      - name: Hora de Chile
        id: hora
        run: |
          H=\$(TZ=America/Santiago date +%H)
          echo "hora=\$H" >> "\$GITHUB_OUTPUT"
          echo "Hora en Chile: \$H"
      - name: Descargar repo
        if: \${{ github.event_name == 'push' || github.event_name == 'workflow_dispatch' || (github.event_name == 'schedule' && steps.hora.outputs.hora == '22') }}
        uses: actions/checkout@v4
        with:
          ref: main
      - name: Node
        if: \${{ github.event_name == 'push' || github.event_name == 'workflow_dispatch' || (github.event_name == 'schedule' && steps.hora.outputs.hora == '22') }}
        uses: actions/setup-node@v4
        with:
          node-version: "20"
      - name: Comprobar secreto
        if: \${{ github.event_name == 'push' || github.event_name == 'workflow_dispatch' || (github.event_name == 'schedule' && steps.hora.outputs.hora == '22') }}
        env:
          ESTADO_PASS: \${{ secrets.ESTADO_PASS }}
        run: |
          if [ -z "\$ESTADO_PASS" ]; then
            echo "::error::Falta el secreto ESTADO_PASS."
            exit 1
          fi
      - name: Entrenar, torneo y recompensa
        if: \${{ github.event_name == 'push' || github.event_name == 'workflow_dispatch' || (github.event_name == 'schedule' && steps.hora.outputs.hora == '22') }}
        env:
          ESTADO_PASS: \${{ secrets.ESTADO_PASS }}
          GROUP: \${{ matrix.group }}
          GROUPS: "167"
          CLAN_IDS: "${ids}"
        run: node entrenar_todos.js --group "\$GROUP" --groups "\$GROUPS"
`;
fs.writeFileSync(path.join(ROOT, '.github', 'workflows', 'diario-legion.yml'), yml);
fs.writeFileSync(path.join(ROOT, 'legiones_final.json'), JSON.stringify({ generado: new Date().toISOString(), total: 500, clanes, clan_ids: ids }, null, 2));
console.log('clanes:', clanes.map(c => c.name + '#' + c.id + ' ' + c.leader + ' pass=' + c.passSet + ' joins=' + c.joined).join(' | '));
execSync('git config user.name "github-actions[bot]"', { cwd: ROOT });
execSync('git config user.email "41898282+github-actions[bot]@users.noreply.github.com"', { cwd: ROOT });
execSync('git add .github/workflows/diario-legion.yml legiones_final.json', { cwd: ROOT });
execSync('git commit -m "Diario LEGION 500 [skip ci]"', { cwd: ROOT });
execSync('git push origin HEAD:main', { cwd: ROOT });
console.log('pusheado; el push dispara Diario LEGION');
