import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VoiceTurnBuffer,
  evaluateLocalFastPath,
  evaluateTurnGate,
  isFlushCommand,
  isScratchCommand,
} from '../app/lib/voiceTurnGate.ts';

test('evaluateLocalFastPath holds trailing conjunctions and fillers at 0ms', () => {
  const res = evaluateLocalFastPath({ transcript: 'I wanted to update the proposal and' });
  assert.equal(res?.decision, 'hold_thought');
  assert.equal(res?.source, 'fast_path');
});

test('evaluateLocalFastPath triggers backchannel_wait on explicit thinking request', () => {
  const res = evaluateLocalFastPath({ transcript: 'Hold on, give me a second to think' });
  assert.equal(res?.decision, 'backchannel_wait');
});

test('evaluateLocalFastPath ignores low-RMS ambient chatter without wake word', () => {
  const res = evaluateLocalFastPath({
    transcript: 'Next up on the news tonight',
    rmsDb: -46,
    explicitWakeWord: false,
  });
  assert.equal(res?.decision, 'ignore_ambient');
});

test('evaluateLocalFastPath responds immediately on explicit handoff or wake-prefixed command', () => {
  const handoff = evaluateLocalFastPath({ transcript: 'go ahead' });
  assert.equal(handoff?.decision, 'respond_now');

  const wake = evaluateLocalFastPath({ transcript: 'Hey Theia what is on my list?' });
  assert.equal(wake?.decision, 'respond_now');
});

test('evaluateTurnGate fails open cleanly when remote JEV times out', async () => {
  const slowFailFetcher = async () => {
    throw new Error('network timeout');
  };
  const hold = await evaluateTurnGate({ transcript: 'Let us check the numbers because' }, slowFailFetcher);
  assert.equal(hold.decision, 'hold_thought');

  const complete = await evaluateTurnGate({ transcript: 'Summarize the Sozo business case status.' }, slowFailFetcher);
  assert.equal(complete.decision, 'respond_now');
  assert.equal(complete.source, 'fallback');
});

test('VoiceTurnBuffer stitches fragments, honors scratch/flush, and plays backchannel at most once', async () => {
  let cueCount = 0;
  const buf = new VoiceTurnBuffer({
    ttlMs: 180_000,
    backchannelMs: 40,
    backchannelEnabled: true,
    onBackchannel: () => {
      cueCount += 1;
    },
  });

  buf.appendHold('So we need to check', false);
  buf.appendHold('whether the pilot covers Wellington', false);
  assert.equal(buf.isHolding(), true);
  assert.equal(buf.getDraft(), 'So we need to check whether the pilot covers Wellington');

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(cueCount, 1);

  buf.appendHold('and MidCentral', true);
  assert.equal(cueCount, 1);

  const stitched = buf.flushWith('what do you think?');
  assert.equal(
    stitched,
    'So we need to check whether the pilot covers Wellington and MidCentral what do you think?',
  );
  assert.equal(buf.isHolding(), false);
  buf.destroy();

  assert.equal(isScratchCommand('scratch that'), true);
  assert.equal(isFlushCommand('go ahead'), true);
});
