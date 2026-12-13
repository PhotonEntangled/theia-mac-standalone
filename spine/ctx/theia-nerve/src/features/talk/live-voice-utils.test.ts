import { describe, expect, it } from 'vitest';
import { isLikelyHalfUtterance, joinCarriedUtterance, splitSpeechChunks } from './live-voice-utils';

describe('live-voice-utils', () => {
  it('splits TTS text on sentence boundaries without breaking long sentences mid-word', () => {
    const chunks = splitSpeechChunks('First sentence here. Second sentence is also quite concise. Third one ends it.', 45);
    expect(chunks).toEqual([
      'First sentence here.',
      'Second sentence is also quite concise.',
      'Third one ends it.',
    ]);

    const longWord = splitSpeechChunks('Alpha ' + 'word '.repeat(25) + 'omega.', 40);
    expect(longWord.length).toBeGreaterThan(2);
    expect(longWord.every((c) => c.length <= 40)).toBe(true);
  });

  it('detects brief trailing fragments without delaying complete short questions', () => {
    expect(isLikelyHalfUtterance('Wait, about the')).toBe(true);
    expect(isLikelyHalfUtterance('Open Paper 1 and')).toBe(true);
    expect(isLikelyHalfUtterance('Also...')).toBe(true);
    expect(isLikelyHalfUtterance('What about Paper 1?')).toBe(false);
    expect(isLikelyHalfUtterance('Show Paper 1')).toBe(false);
  });

  it('joins carried first half cleanly with the user continuation', () => {
    expect(joinCarriedUtterance('Wait, about the', 'Palamas distinction in Paper 1.')).toBe(
      'Wait, about the Palamas distinction in Paper 1.',
    );
  });
});
