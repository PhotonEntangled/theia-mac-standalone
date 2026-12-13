import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MAX_ROUNDS, outOfRounds, outOfRoundsLine } from '../app/lib/roundBudget.ts';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('typed chat and voice share a 40-round ceiling and use the shared guard', () => {
  assert.equal(MAX_ROUNDS, 40);
  assert.equal(outOfRounds(0), false);
  assert.equal(outOfRounds(8), false);
  assert.equal(outOfRounds(12), false);
  assert.equal(outOfRounds(39), false);
  assert.equal(outOfRounds(40), true);
  assert.match(outOfRoundsLine(), /40/);
  assert.match(outOfRoundsLine(), /keep going/);

  for (const file of ['app/lib/message/store.ts', 'app/lib/localVoice.ts']) {
    const source = read(file);
    assert.doesNotMatch(source, /\bconst\s+MAX_ROUNDS\s*=/, `${file} keeps no private round cap`);
    assert.match(source, /if \(outOfRounds\(round\)\)/, `${file} honours the shared round guard`);
  }
});
