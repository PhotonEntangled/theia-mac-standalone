// The 3D library stays out of the home page's own script (A76).
//
// Follows every plain `import … from` starting at the home page and the layout,
// the way the bundler does for the first load, and fails if that walk reaches a
// file that imports three.js. `import('…')` (what next/dynamic uses) is a
// separate download and is not followed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const THREE = /^(three|three-stdlib|@react-three\/.+|three\/.+)$/;
const STATIC_IMPORT = /^\s*(?:import|export)\s+(?!type\s)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm;

function resolve(from, spec) {
  let base;
  if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else if (spec.startsWith('@/')) base = path.join(root, spec.slice(2));
  else return null; // a package
  for (const tail of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
    const p = base + tail;
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  return null;
}

/** Every file reached by plain imports, and each three.js import found on the way. */
function walk(entries) {
  const seen = new Set();
  const hits = [];
  const queue = entries.map((e) => path.join(root, e));
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.(ts|tsx)$/.test(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(STATIC_IMPORT)) {
      const spec = m[1];
      if (THREE.test(spec)) hits.push(`${path.relative(root, file)} imports ${spec}`);
      const next = resolve(file, spec);
      if (next) queue.push(next);
    }
  }
  return { seen, hits };
}

const rel = (set) => new Set([...set].map((f) => path.relative(root, f).split(path.sep).join('/')));

test('the walk itself finds three.js where it is imported directly', () => {
  const { hits } = walk(['app/components/HUD/widgets/SuitWidget.tsx']);
  assert.ok(hits.length > 0, 'SuitWidget should be seen importing three.js');
});

test('nothing the home page imports directly reaches three.js', () => {
  const { seen, hits } = walk(['app/page.tsx', 'app/layout.tsx']);
  const files = rel(seen);
  // The walk really did cover the home screen.
  assert.ok(files.has('app/components/JarvisAssistant.tsx'));
  assert.ok(files.has('app/components/HUD/HUDLayer.tsx'));
  assert.deepEqual(hits, []);
});

test('the three 3D widgets are still wired in, loaded on demand', () => {
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
  const hud = read('app/components/HUD/HUDLayer.tsx');
  const home = read('app/components/JarvisAssistant.tsx');
  assert.match(hud, /const SuitWidget = dynamic\(\s*\(\) => import\('\.\/widgets\/SuitWidget'\)/);
  assert.match(hud, /const ModelHudWidget = dynamic\(\s*\(\) => import\('\.\/widgets\/ModelHudWidget'\)/);
  assert.match(home, /const ModelViewerWidget = dynamic\(\s*\(\) => import\('\.\/ModelViewerWidget'\)/);
  assert.match(hud, /module\.type === 'suit' && <SuitWidget \/>/);
  assert.match(hud, /module\.type === 'model-viewer' && <ModelHudWidget /);
  assert.match(home, /<ModelViewerWidget\s/);
});
