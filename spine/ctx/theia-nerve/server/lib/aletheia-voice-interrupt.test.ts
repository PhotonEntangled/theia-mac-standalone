import { describe, expect, it } from 'vitest';
import {
  clearOrDeleteSession,
  getOrCreateSession,
  truncateLastAssistantSpoken,
} from './aletheia-gateway.js';

describe('truncateLastAssistantSpoken', () => {
  it('truncates the latest assistant reply to only what was spoken aloud', () => {
    const key = `agent:main:thread:voice-trunc-${Date.now()}`;
    const sess = getOrCreateSession(key);
    sess.messages.push(
      { id: 'u1', role: 'user', content: 'Summarize Paper 1.', timestamp: 1000 },
      {
        id: 'a1',
        role: 'assistant',
        runId: 'run-voice-1',
        content: 'First sentence spoken aloud. Second sentence never spoken. Third sentence never spoken.',
        timestamp: 2000,
      },
    );

    const res = truncateLastAssistantSpoken({
      sessionKey: key,
      runId: 'run-voice-1',
      spokenText: 'First sentence spoken aloud.',
    });
    expect(res.ok).toBe(true);
    expect(res.updated).toBe(true);
    expect(res.content).toBe('First sentence spoken aloud. …');
    expect(sess.messages[1].content).toBe('First sentence spoken aloud. …');

    // No-op when spoken matches or exceeds stored content
    const noop = truncateLastAssistantSpoken({
      sessionKey: key,
      runId: 'run-voice-1',
      spokenText: 'First sentence spoken aloud. …',
    });
    expect(noop.updated).toBe(false);

    clearOrDeleteSession(key);
  });
});
