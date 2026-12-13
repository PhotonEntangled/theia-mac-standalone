// Smoke test: proves the runner works and can load the app's TypeScript.
// Run everything with `npm test`. Tests are `tests/*.test.mjs`, run by Node's
// own test runner (no dependency); `.ts` files are imported directly, so a
// module under test must not use path aliases (`@/...`), enums or JSX.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, scoreApp, rankApps, CONFIDENT_MATCH } from '../app/lib/appMatch.ts';

const apps = [
  { name: 'BambuStudio', target: '/Applications/BambuStudio.app', kind: 'bundle' },
  { name: 'Visual Studio Code', target: '/Applications/Visual Studio Code.app', kind: 'bundle' },
  { name: 'Safari', target: '/Applications/Safari.app', kind: 'bundle' },
];

test('app names are compared without case, spaces or file endings', () => {
  assert.equal(normalize('BambuStudio.app'), 'bambustudio');
  assert.equal(normalize('Visual Studio Code'), 'visualstudiocode');
});

test('a misheard app name still finds the right app', () => {
  const [best] = rankApps('the bamboo studio app', apps);
  assert.equal(best.name, 'BambuStudio');
  assert.ok(best.score >= CONFIDENT_MATCH, `score ${best.score}`);
  assert.equal(rankApps('VS code', apps)[0].name, 'Visual Studio Code');
});

test('an app that is not installed is not a confident match', () => {
  assert.ok(scoreApp('photoshop', apps[2]) < CONFIDENT_MATCH);
});
