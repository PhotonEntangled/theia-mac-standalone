import test from 'node:test';
import assert from 'node:assert/strict';
import { callMedians, median, turnFirstAudio, turnFirstText, turnHeard, TIMING_FIELDS } from '../app/lib/voiceLatency.ts';
import { voiceTurnLine, VOICE_TIMING_FIELDS } from '../electron/voice-timing.ts';
import { redactSecrets } from '../electron/log-file.ts';

test('a turn is timed from "heard" to the first audio starting to play', () => {
  const turn = turnHeard({ stt_ms: 210, waited_ms: 608, text: 'not kept' }, 1000);
  turnFirstText(turn, 1900);
  turnFirstText(turn, 2500); // later text changes nothing
  const timing = turnFirstAudio(turn, { gen_ms: 180, audio_ms: 420, pcm: 'not kept' }, 2370, 30);
  assert.deepEqual(timing, {
    waited_ms: 608, stt_ms: 210, first_text_ms: 900, first_audio_ms: 1400, gen_ms: 180, audio_ms: 420,
  });
});

test('a turn is recorded once: later pieces of audio give nothing', () => {
  const turn = turnHeard({ stt_ms: 1, waited_ms: 2 }, 0);
  turnFirstText(turn, 10);
  assert.ok(turnFirstAudio(turn, { gen_ms: 5, audio_ms: 6 }, 20));
  assert.equal(turnFirstAudio(turn, { gen_ms: 5, audio_ms: 6 }, 30), null);
});

test('a turn with a missing or senseless stage is not recorded', () => {
  const noHelperTimes = turnHeard({}, 0);
  turnFirstText(noHelperTimes, 10);
  assert.equal(turnFirstAudio(noHelperTimes, { gen_ms: 5, audio_ms: 6 }, 20), null);

  const noText = turnHeard({ stt_ms: 1, waited_ms: 2 }, 0);
  assert.equal(turnFirstAudio(noText, { gen_ms: 5, audio_ms: 6 }, 20), null);

  const badAudio = turnHeard({ stt_ms: 1, waited_ms: 2 }, 0);
  turnFirstText(badAudio, 10);
  assert.equal(turnFirstAudio(badAudio, { gen_ms: -5, audio_ms: 'soon' }, 20), null);
});

test('median: odd, even, empty', () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 3); // 2.5 rounds to 3
  assert.equal(median([]), null);
});

test('per-call medians are numbers only, one per stage, with the count of turns', () => {
  assert.equal(callMedians([]), null);
  const turn = (n) => ({ waited_ms: 600 + n, stt_ms: 200 + n, first_text_ms: 900 + n, first_audio_ms: 1400 + n, gen_ms: 100 + n, audio_ms: 400 + n });
  const medians = callMedians([turn(0), turn(10), turn(50)]);
  assert.deepEqual(medians, {
    turns_timed: 3, waited_ms: 610, stt_ms: 210, first_text_ms: 910, first_audio_ms: 1410, gen_ms: 110, audio_ms: 410,
  });
  for (const value of Object.values(medians)) assert.equal(typeof value, 'number');
});

test('the window and the main process agree on the stage names', () => {
  assert.deepEqual([...TIMING_FIELDS], [...VOICE_TIMING_FIELDS]);
});

test('the log line holds the six numbers and the gap from end of speech to his voice', () => {
  const line = voiceTurnLine({ waited_ms: 608, stt_ms: 210.4, first_text_ms: 900, first_audio_ms: 1400, gen_ms: 180, audio_ms: 420 });
  assert.equal(line, '[voice-turn] waited=608 stt=210 first_text=900 first_audio=1400 gen=180 audio=420 total=2218 ms');
});

test('the log line carries no text from the window, and nothing is written for a bad message', () => {
  const good = { waited_ms: 1, stt_ms: 2, first_text_ms: 3, first_audio_ms: 4, gen_ms: 5, audio_ms: 6 };
  assert.ok(!voiceTurnLine({ ...good, text: 'what was said' }).includes('said'));
  assert.equal(voiceTurnLine({ ...good, stt_ms: 'what was said' }), null);
  assert.equal(voiceTurnLine({ ...good, gen_ms: undefined }), null);
  assert.equal(voiceTurnLine({ ...good, audio_ms: -1 }), null);
  assert.equal(voiceTurnLine({ ...good, audio_ms: Infinity }), null);
  assert.equal(voiceTurnLine(null), null);
  assert.equal(voiceTurnLine('waited=1'), null);
  assert.equal(voiceTurnLine([1, 2, 3]), null);
});

test("the log's redaction leaves a turn line as written", () => {
  const line = voiceTurnLine({ waited_ms: 608, stt_ms: 210, first_text_ms: 900, first_audio_ms: 1400, gen_ms: 180, audio_ms: 420 });
  assert.equal(redactSecrets(line), line);
});
