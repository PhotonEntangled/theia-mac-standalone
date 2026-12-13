'use strict';

const fs = require('node:fs');
const path = require('node:path');

const distRoot = path.join('.next', 'build');
const standalone = path.join(distRoot, 'standalone');
if (!fs.existsSync(standalone)) {
  console.log('[postbuild] No standalone output to prepare.');
  process.exit(0);
}

// build-next.js sets NEXT_DIST_DIR=.next/build, and the standalone server
// serves chunks from <standalone>/<distDir>/static. Copying to
// standalone/.next/static leaves every /_next/static request as a 404.
for (const [source, target] of [
  [path.join(distRoot, 'static'), path.join(standalone, '.next', 'build', 'static')],
  ['public', path.join(standalone, 'public')],
]) {
  if (!fs.existsSync(source)) continue;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(source, target, { recursive: true, force: true });
}

console.log('[postbuild] Standalone static and public assets are ready.');
