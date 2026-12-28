'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

delete process.env.__NEXT_PRIVATE_STANDALONE_CONFIG;
process.env.NEXT_DIST_DIR = '.next/build-prod';

const result = spawnSync(process.execPath, [require.resolve('next/dist/bin/next'), 'build', '--webpack'], {
  stdio: 'inherit',
  env: process.env,
  windowsHide: true,
});

if ((result.status ?? 1) === 0 && fs.existsSync(path.join('.next', 'build-prod', 'standalone'))) {
  if (fs.existsSync('public')) {
    fs.cpSync('public', path.join('.next', 'build-prod', 'standalone', 'public'), { recursive: true, force: true });
  }
  if (fs.existsSync('scripts')) {
    fs.cpSync('scripts', path.join('.next', 'build-prod', 'standalone', 'scripts'), { recursive: true, force: true });
  }
  const srcStatic = path.join('.next', 'build-prod', 'static');
  const dstStatic = path.join('.next', 'build-prod', 'standalone', '.next', 'build-prod', 'static');
  if (fs.existsSync(srcStatic)) {
    fs.mkdirSync(path.dirname(dstStatic), { recursive: true });
    fs.cpSync(srcStatic, dstStatic, { recursive: true, force: true });
  }
  const gitRev = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf-8', windowsHide: true });
  const gitHead = gitRev.status === 0 && gitRev.stdout ? gitRev.stdout.trim() : 'unknown';
  const buildMeta = {
    gitHead,
    builtAt: new Date().toISOString(),
    nodeVersion: process.version,
  };
  fs.writeFileSync(
    path.join('.next', 'build-prod', 'standalone', '.build-meta.json'),
    `${JSON.stringify(buildMeta, null, 2)}\n`,
    'utf-8',
  );
}

process.exit(result.status ?? 1);
