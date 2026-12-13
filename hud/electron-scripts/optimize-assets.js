'use strict';

const fs = require('node:fs');
const path = require('node:path');

const roots = ['public', 'assets'];

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const files = roots.flatMap(walk);
const bytes = files.reduce((total, file) => total + fs.statSync(file).size, 0);
console.log(`[optimize-assets] Checked ${files.length} files (${bytes} bytes); no source assets were changed.`);
