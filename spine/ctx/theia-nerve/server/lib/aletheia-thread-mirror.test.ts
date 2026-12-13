import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearOrDeleteSession,
  deleteMirroredExternalThread,
  getOrCreateSession,
  mirrorExternalThread,
} from './aletheia-gateway.js';
import { isTrackableThreadSessionKey, listThreads } from './aletheia-threads.js';

const tmpFiles: string[] = [];

afterEach(() => {
  for (const f of tmpFiles.splice(0)) {
    try {
      fs.unlinkSync(f);
    } catch {
      // ignore
    }
  }
});

describe('mirrorExternalThread', () => {
  it('upserts and updates a trackable Desktop Friday thread without duplicating entries or invoking an LLM', () => {
    const tmpThreads = path.join(os.tmpdir(), `threads-mirror-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    tmpFiles.push(tmpThreads);

    const first = mirrorExternalThread(
      {
        threadId: 'friday-alpha',
        title: 'Desktop Test Chat',
        source: 'friday',
        updatedAt: 1796725000000,
        messages: [
          { id: 'u1', role: 'user', text: 'Explain Palamas essence/energies.', ts: 1796724990000 },
          { id: 'a1', role: 'assistant', text: 'Grounded in Triad III.2.', ts: 1796725000000 },
        ],
      },
      tmpThreads,
    );

    expect(isTrackableThreadSessionKey(first.sessionKey)).toBe(true);
    expect(first.messageCount).toBe(2);
    expect(first.thread.title).toBe('Desktop Test Chat');
    expect(getOrCreateSession(first.sessionKey).messages).toHaveLength(2);

    const second = mirrorExternalThread(
      {
        threadId: 'friday-alpha',
        title: 'Desktop Test Chat Renamed',
        source: 'friday',
        pinned: true,
        updatedAt: 1796725005000,
        messages: [
          { id: 'u1', role: 'user', text: 'Explain Palamas essence/energies.', ts: 1796724990000 },
          { id: 'a1', role: 'assistant', text: 'Grounded in Triad III.2.', ts: 1796725000000 },
          { id: 'u2', role: 'user', text: 'Compare St. Maximus Ambigua 7.', ts: 1796725005000 },
        ],
      },
      tmpThreads,
    );

    expect(second.thread.id).toBe(first.thread.id);
    expect(second.thread.pinned).toBe(true);
    expect(second.messageCount).toBe(3);

    const listed = listThreads(tmpThreads);
    const matching = listed.threads.filter((t) => t.id === first.thread.id);
    expect(matching).toHaveLength(1);
    expect(matching[0].lastPreview).toContain('Compare St. Maximus');

    const del = deleteMirroredExternalThread('friday-alpha', 'friday', tmpThreads);
    expect(del.removed).toBe(true);
    clearOrDeleteSession(first.sessionKey);
  });
});
