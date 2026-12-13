'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

delete process.env.__NEXT_PRIVATE_STANDALONE_CONFIG;
process.env.NEXT_DIST_DIR = '.next/build';

const result = spawnSync(process.execPath, [require.resolve('next/dist/bin/next'), 'build'], {
  stdio: 'inherit',
  env: process.env,
  windowsHide: true,
});

if ((result.status ?? 1) === 0 && fs.existsSync('public') && fs.existsSync(path.join('.next', 'build', 'standalone'))) {
  fs.cpSync('public', path.join('.next', 'build', 'standalone', 'public'), { recursive: true, force: true });
}

process.exit(result.status ?? 1);
