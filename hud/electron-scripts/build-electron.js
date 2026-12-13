'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const config = 'tsconfig.electron.json';
const source = 'electron';
const hasSource = fs.existsSync(source) && fs.readdirSync(source, { recursive: true }).some((entry) => /\.tsx?$/.test(String(entry)));

if (!fs.existsSync(config) || !hasSource) {
  console.warn('[build-electron] Skipped: tsconfig.electron.json and the Electron main-process sources are missing from this checkout.');
  process.exit(0);
}

const tsc = path.join('node_modules', 'typescript', 'bin', 'tsc');
const result = spawnSync(process.execPath, [tsc, '-p', config], { stdio: 'inherit', windowsHide: true });
process.exit(result.status ?? 1);
