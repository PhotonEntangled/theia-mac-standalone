import test from 'node:test';
import assert from 'node:assert/strict';
import { addUsage, noUsage, readUsage, settleUsage, toChatUsage } from '../app/lib/voiceUsage.ts';

test('the usage a Responses reply ends with is read', () => {
  assert.deepEqual(
    readUsage({ input_tokens: 5200, output_tokens: 41, total_tokens: 5241, input_tokens_details: { cached_tokens: 4800 }, output_tokens_details: { reasoning_tokens: 0 } }),
    { input_tokens: 5200, output_tokens: 41, cached_tokens: 4800 },
  );
});

test('the usage a chat-completions reply ends with is read', () => {
  assert.deepEqual(
    readUsage({ prompt_tokens: 900, completion_tokens: 30, total_tokens: 930, prompt_tokens_details: { cached_tokens: 512 } }),
    { input_tokens: 900, output_tokens: 30, cached_tokens: 512 },
  );
});

test('cached counts are optional and never more than the input', () => {
  assert.deepEqual(readUsage({ input_tokens: 10, output_tokens: 2 }), { input_tokens: 10, output_tokens: 2, cached_tokens: 0 });
  assert.deepEqual(readUsage({ prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: null }), { input_tokens: 10, output_tokens: 2, cached_tokens: 0 });
  assert.equal(readUsage({ input_tokens: 10, output_tokens: 2, input_tokens_details: { cached_tokens: 99 } }).cached_tokens, 10);
});

test('something that is not a usage gives nothing, not zeros', () => {
  for (const bad of [null, undefined, 'x', 7, [], {}, { input_tokens: 5 }, { prompt_tokens: 5 },
    { input_tokens: '5', output_tokens: 1 }, { input_tokens: -1, output_tokens: 1 }, { input_tokens: NaN, output_tokens: 1 },
    { input_tokens: 1e12, output_tokens: 1 }, { input_tokens: 5, completion_tokens: 1 }]) {
    assert.equal(readUsage(bad), null, JSON.stringify(bad));
  }
});

test('a Responses usage goes down the stream in the chat shape and reads back the same', () => {
  const responses = { input_tokens: 5200, output_tokens: 41, input_tokens_details: { cached_tokens: 4800 } };
  const chat = toChatUsage(responses);
  assert.deepEqual(chat, { prompt_tokens: 5200, completion_tokens: 41, total_tokens: 5241, prompt_tokens_details: { cached_tokens: 4800 } });
  // What the server writes as the last chunk, and what the voice then reads from it.
  const line = JSON.stringify({ object: 'chat.completion.chunk', choices: [], usage: chat });
  assert.deepEqual(readUsage(JSON.parse(line).usage), readUsage(responses));
  assert.equal(toChatUsage(undefined), null);
});

test('a call adds up its replies and a heartbeat takes off only what it sent', () => {
  const total = noUsage();
  addUsage(total, readUsage({ input_tokens: 100, output_tokens: 10, input_tokens_details: { cached_tokens: 60 } }));
  addUsage(total, readUsage({ prompt_tokens: 200, completion_tokens: 20 }));
  addUsage(total, readUsage({})); // a reply with no usage adds nothing
  assert.deepEqual(total, { input_tokens: 300, output_tokens: 30, cached_tokens: 60 });

  const sent = { ...total };
  // A reply finishes while the heartbeat is in flight.
  addUsage(total, readUsage({ input_tokens: 50, output_tokens: 5 }));
  settleUsage(total, sent);
  assert.deepEqual(total, { input_tokens: 50, output_tokens: 5, cached_tokens: 0 });
});
