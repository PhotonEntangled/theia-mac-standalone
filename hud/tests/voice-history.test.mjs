// A72: long tool results are shortened in the voice history once the reply that
// used them is answered, and the Trace says when replies leave the lean form.
// The decisions, and where the session uses them. Run with `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SHRINK_KEEP_CHARS,
  SHRINK_OVER_CHARS,
  replyFormNotice,
  shrinkFinishedResults,
  shrinkToolResult,
} from '../app/lib/voiceHistory.ts';

const chars = (messages) => messages.reduce((sum, m) => sum + (typeof m.content === 'string' ? m.content.length : 0), 0);

test('a result at or under the limit is left alone', () => {
  assert.equal(shrinkToolResult('x'.repeat(SHRINK_OVER_CHARS)), null);
  assert.equal(shrinkToolResult('{"ok":true}'), null);
});

test('a long result keeps its start, says how long it was, and is always shorter', () => {
  for (const length of [SHRINK_OVER_CHARS + 1, 24_000, 24_060]) {
    const long = 'a'.repeat(length);
    const shorter = shrinkToolResult(long);
    assert.ok(shorter.startsWith('a'.repeat(SHRINK_KEEP_CHARS)));
    assert.match(shorter, new RegExp(`${length} characters in all`));
    assert.match(shorter, /run the tool again/);
    assert.ok(shorter.length < long.length, `${length} got longer`);
    assert.ok(shorter.length <= SHRINK_OVER_CHARS, 'the short form must not be shortened again');
    assert.equal(shrinkToolResult(shorter), null);
  }
});

test('only tool results change; order, count and every other message stay as they were', () => {
  const big = 'r'.repeat(24_000);
  const messages = [
    { role: 'system', content: 's'.repeat(9_000) },
    { role: 'user', content: 'u'.repeat(5_000) },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1' }] },
    { role: 'tool', tool_call_id: 'c1', content: big },
    { role: 'tool', tool_call_id: 'c2', content: '{"ok":true}' },
    { role: 'user', content: [{ type: 'text', text: 'Image returned by the tool above.' }] },
    { role: 'assistant', content: 'a'.repeat(5_000) },
  ];
  const before = structuredClone(messages);
  const done = shrinkFinishedResults(messages);
  assert.equal(done.results, 1);
  assert.equal(messages.length, before.length);
  messages.forEach((m, i) => {
    if (i === 3) return;
    assert.deepEqual(m, before[i]);
  });
  assert.equal(messages[3].tool_call_id, 'c1');
  assert.equal(done.savedChars, big.length - messages[3].content.length);
  assert.deepEqual(shrinkFinishedResults(messages), { results: 0, savedChars: 0 }, 'a second pass changes nothing');
});

test('a made-up call: fewer characters are sent on every later request', () => {
  // Not a measurement of real use: three replies that each read one 24,000-character
  // result, counted as the characters of history sent with the request after each.
  const run = (shrink) => {
    const messages = [{ role: 'system', content: 's'.repeat(8_000) }];
    let sent = 0;
    for (let i = 0; i < 3; i++) {
      messages.push({ role: 'user', content: 'Read it to me.' });
      messages.push({ role: 'assistant', content: null });
      messages.push({ role: 'tool', content: 'r'.repeat(24_000) });
      sent += chars(messages); // the round that reads the result always gets it whole
      messages.push({ role: 'assistant', content: 'Here is what it says.' });
      if (shrink) shrinkFinishedResults(messages);
    }
    return sent;
  };
  const whole = run(false);
  const shortened = run(true);
  assert.equal(whole, 168_147);
  assert.equal(shortened, 105_474);
});

test('lean to plain is reported once, with the reason when the answer gives one', () => {
  assert.equal(replyFormNotice(null, 'lean'), null);
  assert.equal(replyFormNotice('lean', 'lean'), null);
  const refused = 'plain (lean refused: Unknown parameter: tools[0].defer_loading)';
  assert.match(replyFormNotice('lean', refused), /switched off .*Unknown parameter: tools\[0\]\.defer_loading\); .*more tokens/);
  assert.equal(replyFormNotice(refused, 'plain'), null, 'the replies that follow are not reported again');
  assert.match(replyFormNotice(null, 'plain'), /Lean replies are off/);
  assert.equal(replyFormNotice('plain', 'lean'), 'Lean replies are back on');
});

test('an answer that does not name its form says nothing and changes nothing', () => {
  assert.equal(replyFormNotice('lean', null), null);
  assert.equal(replyFormNotice('plain', null), null);
  assert.equal(replyFormNotice(null, ''), null);
});

test('wiring: the session shortens only after a full answer, and reads the form header', () => {
  const source = readFileSync(new URL('../app/lib/localVoice.ts', import.meta.url), 'utf8');
  assert.match(source, /if \(toolCalls\.length === 0\) \{[\s\S]*?answered = !shouldPreserveToolResults\(lastFinishReason\);\s*break;/);
  assert.match(source, /if \(answered && !reply\.cancelled\) shrinkFinishedResults\(this\.messages\);/);
  assert.equal(source.match(/shrinkFinishedResults\(/g).length, 1, 'never in the middle of a reply');
  assert.match(source, /res\.headers\.get\('X-Jarvis-Reply-Form'\)/);
  assert.match(source, /if \(formNotice\) this\.options\.onNotice\?\.\(formNotice\);/);
  const route = readFileSync(new URL('../app/api/voice/chat/route.ts', import.meta.url), 'utf8');
  assert.match(route, /'X-Jarvis-Reply-Form': form/);
  assert.match(route, /form = `plain \(lean refused: \$\{message\}\)`/);
});
