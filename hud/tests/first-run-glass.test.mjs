// Sign-in and first run follow the theme (A126). These read the source: the screens
// need a browser, so what is checked is that the old fixed colours are gone and that
// nothing builds a broken colour out of the theme accent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const FILES = [
  'app/components/SignInGate.tsx',
  'app/components/firstrun/TourScenes.tsx',
  'app/components/firstrun/SetupScenes.tsx',
  'app/components/firstrun/visuals.tsx',
  'app/components/firstrun/FirstRunExperience.tsx',
  'app/components/firstrun/ModuleInstall.tsx',
];
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const css = read('app/globals.css');

/** Line numbers (1-based) of the lines that match. */
const hits = (src, re) => src.split('\n').flatMap((line, i) => (re.test(line) ? [`${i + 1}: ${line.trim().slice(0, 90)}`] : []));

test('no first-run screen names the old cyan, by class or by value', () => {
  const old = /\b(?:text|bg|border|ring|from|to|via|shadow)-cyan-|#22d3ee|#06b6d4|#67e8f9|rgba?\(\s*34,\s*211,\s*238/i;
  for (const f of FILES) assert.deepEqual(hits(read(f), old), [], f);
});

test('no first-run screen keeps the old opaque navy panels or the fixed status greens', () => {
  const old = /bg-\[#0[0-9a-f]{5}\]|#34d399|\b(?:text|bg|border)-(?:emerald|amber|red)-\d/i;
  for (const f of FILES) assert.deepEqual(hits(read(f), old), [], f);
});

test('hex alpha is never appended to a colour variable (the accent is not a hex)', () => {
  // `${CYAN}55` gives "rgb(var(--accent-rgb))55", which the browser drops.
  const appended = /\$\{[A-Za-z_.]+\}[0-9a-fA-F]{2}(?![0-9a-zA-Z%])/;
  for (const f of FILES) assert.deepEqual(hits(read(f), appended), [], f);
});

test('the accent is the theme accent and tint() makes a valid part-strength colour of it', () => {
  const src = read('app/components/firstrun/visuals.tsx');
  const cyan = src.match(/export const CYAN = '([^']+)'/)?.[1];
  assert.equal(cyan, 'rgb(var(--accent-rgb))');
  const body = src.match(/export function tint\(color: string, alpha: number\): string \{\s*return `([^`]+)`;/)?.[1];
  assert.ok(body, 'tint() not found in the shape this test reads');
  const tint = (color, alpha) => body.replace('${color}', color).replace('${Math.round(alpha * 100)}', String(Math.round(alpha * 100)));
  assert.equal(tint(cyan, 0.4), 'color-mix(in srgb, rgb(var(--accent-rgb)) 40%, transparent)');
  assert.equal(tint('#ea4335', 0.53), 'color-mix(in srgb, #ea4335 53%, transparent)');
});

test('every file uses the glass classes or the theme variables', () => {
  for (const f of FILES) {
    const n = hits(read(f), /\bjv-[a-z]|--accent-rgb|var\(--jv-/).length;
    assert.ok(n > 0, `${f} has no glass or theme line`);
  }
});

test('every jv- class and --jv- variable these files use exists in globals.css', () => {
  for (const f of FILES) {
    const src = read(f);
    for (const [, v] of src.matchAll(/var\((--jv-[a-z-]+)\)/g)) assert.ok(css.includes(`${v}:`), `${f}: ${v} is not defined`);
    for (const [, c] of src.matchAll(/(?<![\w-])(jv-[a-z][a-z-]*)(?![\w-]*:)/g)) {
      if (src.includes(`@keyframes ${c}`) || src.includes(`'${c}:`)) continue;
      assert.ok(css.includes(`.${c}`), `${f}: .${c} is not defined`);
    }
  }
});
