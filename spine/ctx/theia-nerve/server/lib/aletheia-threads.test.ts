import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_THREAD_TITLE,
  MAIN_SESSION_KEY,
  MAIN_THREAD_ID,
  THREAD_SESSION_PREFIX,
  createThread,
  deleteThread,
  applyGeneratedThreadTitle,
  getThreadById,
  getThreadBySessionKey,
  listThreads,
  recordThreadActivity,
  resetThreadMetadata,
  updateThread,
} from './aletheia-threads.js';
import {
  clearOrDeleteSession,
  getOrCreateSession,
  handleAletheiaRpc,
} from './aletheia-gateway.js';

describe('Aletheia Multi-Thread Registry & Session Isolation', () => {
  let tmpDir: string;
  let threadsPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-threads-'));
    threadsPath = path.join(tmpDir, 'threads.json');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('always seeds Main (agent:main:main) when store is missing and preserves seed hints', () => {
    const listed = listThreads(threadsPath, {
      messageCount: 12,
      lastPreview: 'Previous main conversation summary',
    });

    expect(listed.total).toBe(1);
    expect(listed.threads[0].id).toBe(MAIN_THREAD_ID);
    expect(listed.threads[0].sessionKey).toBe(MAIN_SESSION_KEY);
    expect(listed.threads[0].title).toBe('Main');
    expect(listed.threads[0].messageCount).toBe(12);
    expect(listed.threads[0].lastPreview).toBe('Previous main conversation summary');
    expect(fs.existsSync(threadsPath)).toBe(true);
  });

  it('supports create, list sorting (pinned desc then updatedAt desc), rename, pin, and delete', () => {
    const first = createThread({}, threadsPath);
    expect(first.title).toBe(DEFAULT_THREAD_TITLE);
    expect(first.sessionKey.startsWith(THREAD_SESSION_PREFIX)).toBe(true);

    const second = createThread({ title: 'Architecture Review' }, threadsPath);
    expect(second.title).toBe('Architecture Review');
    expect(second.sessionKey).not.toBe(first.sessionKey);

    // Pin the first thread so it sorts above everything else
    const pinnedFirst = updateThread(first.id, { pinned: true }, threadsPath);
    expect(pinnedFirst?.pinned).toBe(true);

    // Rename the second thread
    const renamedSecond = updateThread(second.id, { title: 'Phase 3 Architecture' }, threadsPath);
    expect(renamedSecond?.title).toBe('Phase 3 Architecture');

    const listed = listThreads(threadsPath);
    expect(listed.total).toBe(3);
    expect(listed.threads[0].id).toBe(first.id);
    expect(listed.threads[1].id).toBe(second.id);

    // Reject empty rename
    expect(() => updateThread(second.id, { title: '   ' }, threadsPath)).toThrow(/cannot be empty/i);

    // Delete second thread -> falls back cleanly to Main
    const deleted = deleteThread(second.id, threadsPath);
    expect(deleted?.removed.id).toBe(second.id);
    expect(deleted?.fallbackThread.sessionKey).toBe(MAIN_SESSION_KEY);
    expect(getThreadById(second.id, threadsPath)).toBeNull();

    // Delete Main -> re-seeds fresh Main cleanly
    const deletedMain = deleteThread(MAIN_THREAD_ID, threadsPath);
    expect(deletedMain?.removed.sessionKey).toBe(MAIN_SESSION_KEY);
    expect(deletedMain?.fallbackThread.sessionKey).toBe(MAIN_SESSION_KEY);
    expect(getThreadBySessionKey(MAIN_SESSION_KEY, threadsPath)?.messageCount).toBe(0);
  });

  it('keeps the placeholder until a first exchange can receive a generated title', () => {
    const longPrompt =
      'Can you help me design a multi-thread conversation sidebar with strict WebSocket session isolation?';
    const thread = createThread({}, threadsPath);
    const afterUser = recordThreadActivity(
      {
        sessionKey: thread.sessionKey,
        role: 'user',
        text: longPrompt,
        messageCount: 1,
        timestamp: Date.now(),
      },
      threadsPath,
    );
    expect(afterUser?.title).toBe(DEFAULT_THREAD_TITLE);
    expect(applyGeneratedThreadTitle(thread, 'Thread Session Isolation', threadsPath)).toBeNull();
    expect(afterUser?.messageCount).toBe(1);
    expect(afterUser?.lastPreview).toContain('Can you help me design');

    // The title arrives separately from the reply.
    const afterAssistant = recordThreadActivity(
      {
        sessionKey: thread.sessionKey,
        role: 'assistant',
        text: 'Sure, let us wire up threads.json and sessionKey filtering.',
        messageCount: 2,
        timestamp: Date.now() + 1000,
      },
      threadsPath,
    );
    expect(afterAssistant?.title).toBe(DEFAULT_THREAD_TITLE);
    expect(afterAssistant?.messageCount).toBe(2);
    expect(afterAssistant?.lastPreview).toContain('threads.json');
    expect(applyGeneratedThreadTitle(thread, 'Hi', threadsPath)).toBeNull();
    const titled = applyGeneratedThreadTitle(thread, 'Thread Session Isolation', threadsPath);
    expect(titled?.title).toBe('Thread Session Isolation');
    expect(titled?.updatedAt).toBe(afterAssistant?.updatedAt);
    expect(applyGeneratedThreadTitle(thread, 'Another Model Title', threadsPath)).toBeNull();

    // Main thread keeps title "Main" even after user activity
    const mainAfter = recordThreadActivity(
      {
        sessionKey: MAIN_SESSION_KEY,
        role: 'user',
        text: 'Check morning brief status',
        messageCount: 1,
      },
      threadsPath,
    );
    expect(mainAfter?.title).toBe('Main');

    // Resetting thread metadata clears preview and count
    const reset = resetThreadMetadata(thread.sessionKey, threadsPath);
    expect(reset?.messageCount).toBe(0);
    expect(reset?.lastPreview).toBe('');
  });

  it('never overwrites a manual rename, explicit creation title, legacy record, or deleted thread', () => {
    const pending = createThread({}, threadsPath);
    const named = createThread({ title: DEFAULT_THREAD_TITLE }, threadsPath);
    const deleted = createThread({}, threadsPath);
    const legacy = createThread({ title: 'Could you look at this…' }, threadsPath);
    for (const { sessionKey } of [pending, named, deleted, legacy]) {
      recordThreadActivity({ sessionKey, role: 'assistant', text: 'Finished', messageCount: 2 }, threadsPath);
    }
    updateThread(pending.id, { title: DEFAULT_THREAD_TITLE }, threadsPath);
    deleteThread(deleted.id, threadsPath);
    for (const thread of [pending, named, deleted, legacy]) {
      expect(applyGeneratedThreadTitle(thread, 'Paper 1: Unbeginning Energies', threadsPath)).toBeNull();
    }
    expect(getThreadById(pending.id, threadsPath)?.title).toBe(DEFAULT_THREAD_TITLE);
    expect(getThreadById(legacy.id, threadsPath)?.title).toBe(legacy.title);
    expect(getThreadById(deleted.id, threadsPath)).toBeNull();
  });

  it('isolates session history between threads and clears deleted thread history without touching other threads', async () => {
    const threadA = createThread({ title: 'Alpha Thread' }, threadsPath);
    const threadB = createThread({ title: 'Beta Thread' }, threadsPath);

    try {
      const sessA = getOrCreateSession(threadA.sessionKey);
      const sessB = getOrCreateSession(threadB.sessionKey);

      sessA.messages.push({
        id: 'u-a-1',
        role: 'user',
        content: 'Alpha secret context',
        timestamp: Date.now(),
      });
      sessB.messages.push({
        id: 'u-b-1',
        role: 'user',
        content: 'Beta separate context',
        timestamp: Date.now(),
      });

      const histA = (await handleAletheiaRpc('chat.history', { sessionKey: threadA.sessionKey })) as {
        sessionKey: string;
        messages: Array<{ content: Array<{ text: string }> }>;
      };
      const histB = (await handleAletheiaRpc('chat.history', { sessionKey: threadB.sessionKey })) as {
        sessionKey: string;
        messages: Array<{ content: Array<{ text: string }> }>;
      };

      expect(histA.sessionKey).toBe(threadA.sessionKey);
      expect(histA.messages).toHaveLength(1);
      expect(histA.messages[0].content[0].text).toBe('Alpha secret context');

      expect(histB.sessionKey).toBe(threadB.sessionKey);
      expect(histB.messages).toHaveLength(1);
      expect(histB.messages[0].content[0].text).toBe('Beta separate context');

      // Delete Thread A and clear its session -> Thread B remains untouched
      deleteThread(threadA.id, threadsPath);
      clearOrDeleteSession(threadA.sessionKey);

      const histAAfter = (await handleAletheiaRpc('chat.history', { sessionKey: threadA.sessionKey })) as {
        messages: unknown[];
      };
      const histBAfter = (await handleAletheiaRpc('chat.history', { sessionKey: threadB.sessionKey })) as {
        messages: Array<{ content: Array<{ text: string }> }>;
      };

      expect(histAAfter.messages).toHaveLength(0);
      expect(histBAfter.messages).toHaveLength(1);
      expect(histBAfter.messages[0].content[0].text).toBe('Beta separate context');
    } finally {
      clearOrDeleteSession(threadA.sessionKey);
      clearOrDeleteSession(threadB.sessionKey);
    }
  });
});
