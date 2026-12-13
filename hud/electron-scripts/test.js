'use strict';

const { spawnSync } = require('node:child_process');

delete process.env.JARVIS_LOCAL_OWNER_MODE;
delete process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE;

const result = spawnSync(process.execPath, [
  '--experimental-strip-types',
  '--disable-warning=ExperimentalWarning',
  '--test',
  'tests/*.test.mjs',
], {
  stdio: 'inherit',
  env: process.env,
  windowsHide: true,
});

process.exit(result.status ?? 1);
