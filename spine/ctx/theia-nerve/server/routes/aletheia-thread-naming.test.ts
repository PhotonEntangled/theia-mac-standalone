// @vitest-environment node
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';

vi.mock(import('../lib/vault-memory.js'), async (load) => ({
  ...await load(),
  recallVaultContext: vi.fn(async () => ({ contextBlock: '', citations: [], hits: [] })),
}));

it('finishes chat while naming is pending, then publishes the saved title on the thread event stream', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nerve-thread-naming-'));
  for (const [key, value] of Object.entries({
    NERVE_DATA_DIR: dir,
    ALETHEIA_THREADS_PATH: path.join(dir, 'threads.json'),
    THEIA_DEV_LOG_PATH: path.join(dir, 'dev.jsonl'),
    ALETHEIA_SPEND_BUDGET_PATH: path.join(dir, 'budget.json'),
    ALETHEIA_PROMPTS_DIR: dir,
    OPENROUTER_API_KEY: 'test-key',
    OPENROUTER_BASE_URL: 'https://provider.test/api/v1',
  })) vi.stubEnv(key, value);

  let release!: () => void;
  const holdTitle = new Promise<void>((resolve) => { release = resolve; });
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.body) return Response.json({ data: [] });
    const request = JSON.parse(String(init.body));
    if (request.stream !== true) {
      await holdTitle;
      return Response.json({ choices: [{ message: { content: 'Paper 1: Unbeginning Energies' } }] });
    }
    const packet = { model: request.model, choices: [{ finish_reason: 'stop', delta: { content: 'The paper contrasts essence and energies.' } }] };
    return new Response(`data: ${JSON.stringify(packet)}\n\ndata: [DONE]\n\n`);
  });
  vi.stubGlobal('fetch', fetchMock);
  const socket = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn(), ping: vi.fn() });

  try {
    const { default: app } = await import('./aletheia-api.js');
    const { handleAletheiaWsConnection } = await import('../lib/aletheia-gateway.js');
    const { createThread, getThreadById, updateThread } = await import('../lib/aletheia-threads.js');
    handleAletheiaWsConnection(socket as unknown as WebSocket);
    const auto = createThread();
    const manual = createThread();
    const send = async (sessionKey: string) => {
      const response = await app.request('/api/aletheia/talk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionKey, mode: 'talk', message: 'Summarize Paper 1' }),
      });
      expect(await response.json()).toMatchObject({ ok: true });
    };
    await send(auto.sessionKey);
    await send(manual.sessionKey);
    expect(getThreadById(auto.id)?.title).toBe('New Thread');
    expect(fetchMock.mock.calls.filter(([, init]) => init?.body && JSON.parse(String(init.body)).model === 'z-ai/glm-5.3-flash')).toHaveLength(2);
    updateThread(manual.id, { title: 'My Reading Notes' });
    release();

    await vi.waitFor(() => {
      expect(getThreadById(auto.id)?.title).toBe('Paper 1: Unbeginning Energies');
      expect(getThreadById(manual.id)?.title).toBe('My Reading Notes');
      expect(socket.send.mock.calls.map(([frame]) => JSON.parse(frame))).toContainEqual(
        expect.objectContaining({ event: 'threads', payload: expect.objectContaining({
          action: 'updated', sessionKey: auto.sessionKey,
          thread: expect.objectContaining({ title: 'Paper 1: Unbeginning Energies' }),
        }) }),
      );
    });
  } finally {
    release();
    socket.emit('close');
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
