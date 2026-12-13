// A69: a voice turn that cannot be answered gets one short spoken line, chosen
// from the failure's status and reason. Run with `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VoiceReplyError,
  isVoiceLimitEvent,
  toVoiceFailure,
  voiceFailureKind,
  voiceFailureLine,
} from '../app/lib/voiceFailure.ts';

const kindOf = (status, data = null) => voiceFailureKind({ status, data });

test('a plan limit, a daily limit and a busy service are told apart', () => {
  assert.equal(kindOf(402, { reason: 'trial_exhausted' }), 'limit');
  assert.equal(kindOf(402), 'limit');
  assert.equal(kindOf(429, { reason: 'daily_limit' }), 'limit');
  assert.equal(kindOf(503, { reason: 'service_busy' }), 'busy');
  assert.equal(kindOf(503), 'busy');
  assert.equal(kindOf(429, { reason: 'service_busy' }), 'busy');
});

test('a request that got no answer, or the app could not pass on, is "offline"', () => {
  assert.equal(kindOf(0), 'offline');
  assert.equal(kindOf(502), 'offline');
  assert.equal(kindOf(504), 'offline');
});

test('sign-in and account refusals are named; anything else is "other"', () => {
  assert.equal(kindOf(401), 'sign_in');
  assert.equal(kindOf(403, { reason: 'account_suspended' }), 'account');
  assert.equal(kindOf(403), 'other');
  assert.equal(kindOf(500), 'other');
  assert.equal(kindOf(413), 'other');
  assert.equal(kindOf(-1), 'other');
  assert.equal(kindOf(200), 'other');
});

test('a reason that is not text is ignored', () => {
  assert.equal(kindOf(403, { reason: 42 }), 'other');
  assert.equal(kindOf(429, { reason: null }), 'limit');
});

test('every kind has a short line to say, and no two kinds share one', () => {
  const kinds = ['limit', 'busy', 'sign_in', 'account', 'offline', 'other'];
  const lines = kinds.map((kind) => voiceFailureLine(kind));
  for (const line of lines) {
    assert.ok(line.trim().length > 0);
    assert.ok(line.length <= 90, `too long to be one short line: ${line}`);
  }
  assert.equal(new Set(lines).size, kinds.length);
});

test('a reply error keeps its status and body; any other error has no known cause', () => {
  const body = { error: 'Out of minutes.', reason: 'insufficient_credits', upgrade_url: '/account?from=limit' };
  const refused = toVoiceFailure(new VoiceReplyError('Out of minutes.', 402, body));
  assert.deepEqual(refused, { status: 402, data: body, message: 'Out of minutes.' });
  assert.equal(voiceFailureKind(refused), 'limit');

  const unknown = toVoiceFailure(new TypeError('boom'));
  assert.deepEqual(unknown, { status: -1, data: null, message: 'boom' });
  assert.equal(voiceFailureKind(unknown), 'other');
  assert.equal(toVoiceFailure('plain text').message, 'plain text');
});

test('a backup-voice error event counts as a limit only by its code or type', () => {
  assert.equal(isVoiceLimitEvent({ code: 'rate_limit_exceeded' }), true);
  assert.equal(isVoiceLimitEvent({ type: 'insufficient_quota' }), true);
  assert.equal(isVoiceLimitEvent({ code: 'billing_hard_limit_reached' }), true);
  assert.equal(isVoiceLimitEvent({ code: 'conversation_already_has_active_response' }), false);
  assert.equal(isVoiceLimitEvent({ code: 'invalid_value', message: 'rate_limit mentioned in text only' }), false);
  assert.equal(isVoiceLimitEvent({}), false);
  assert.equal(isVoiceLimitEvent(undefined), false);
});
