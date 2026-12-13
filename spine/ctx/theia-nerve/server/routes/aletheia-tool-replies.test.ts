// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock(import('../lib/vault-memory.js'), async (load) => ({
  ...await load(),
  recallVaultContext: vi.fn(async () => ({ contextBlock: '', citations: [], hits: [] })),
}));

const MODEL = 'deepseek/deepseek-v4.1-flash-1017';
let dir: string;
let sendTalk: (body: object, stream?: boolean) => Promise<Response>;
let store: ReturnType<typeof import('../lib/kanban-store.js').getKanbanStore>;
let releases: Array<() => void> = [];
const replies: Array<{ content?: string; tool?: string; args?: object; reason?: string; status?: number }> = [];
const rounds: Array<{ tools?: unknown; messages: Array<{ role: string; content: string }> }> = [];
let launches = 0;
const incident = 'Do you see how in this screenshot the mobile ui is lifted and has space at the bottom we’re not using and the top is blurred out because it hits the upper border of my iPhone 14 Pro so if we just love everything down a little and occupy that empty space I think it will fit the screen better I’ll let you evaluate too as I’m giving you non technical wording';

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nerve-tool-reply-'));
  for (const [key, value] of Object.entries({
    NERVE_DATA_DIR: dir,
    ALETHEIA_THREADS_PATH: path.join(dir, 'threads.json'),
    THEIA_DEV_LOG_PATH: path.join(dir, 'dev.jsonl'),
    ALETHEIA_PROMPTS_DIR: dir,
    ALETHEIA_TEAMS_DIR: dir,
    ALETHEIA_WORKTREES_DIR: dir,
    ALETHEIA_WRITER_LEASE_DIR: path.join(dir, 'leases'),
    ALETHEIA_SPEND_BUDGET_PATH: path.join(dir, 'budget.json'),
    OPENROUTER_API_KEY: 'test-key',
    OPENROUTER_BASE_URL: 'https://provider.test/api/v1',
    ALETHEIA_JEV_MODEL: MODEL,
    JEV_API_URL: '',
    JEV_API_KEY: '',
    DPI_TOKEN: 'test-dpi-token',
    DPI_BASE_URL: 'https://worker.test',
  })) vi.stubEnv(key, value);

  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === 'https://worker.test/v1/device') return Response.json({ models: [{ id: MODEL, provider: 'openrouter' }] });
    if (url === 'https://worker.test/v1/sessions') {
      launches++;
      return Response.json({ id: `test-worker-${launches}` });
    }
    if (url.startsWith('https://worker.test/v1/sessions/')) {
      if (url.endsWith('/messages')) {
        await new Promise<void>((resolve) => releases.push(resolve));
        return Response.json({ status: 'done', answer: { text: 'Worker report.' } });
      }
      return Response.json({ ok: true });
    }
    if (!init?.body) return Response.json({ data: [] });
    expect(url).toBe('https://provider.test/api/v1/chat/completions');
    const request = JSON.parse(String(init.body));
    if (!request.stream) {
      const question = request.messages[1].content as string;
      const value = question.includes('ALLOWED_CHOICES:') && question.includes('coding_factory') ? 'coding_factory' : 'worker_factory';
      return Response.json({ model: MODEL, choices: [{ message: { content: JSON.stringify({ value, confidence: 0.95, reason: 'Coding request.' }) } }] });
    }
    rounds.push(request);
    const reply = replies.shift();
    if (!reply) return new Response('Unexpected stream', { status: 500 });
    if (reply.status) return new Response('Mock upstream failure.', { status: reply.status });
    const delta = reply.tool
      ? { tool_calls: [{ index: 0, id: `call-${rounds.length}`, function: { name: reply.tool, arguments: JSON.stringify(reply.args ?? {}) } }] }
      : { content: reply.content ?? '' };
    const packet = { model: MODEL, choices: [{ finish_reason: reply.reason ?? (reply.tool ? 'tool_calls' : 'stop'), delta }] };
    return new Response(`data: ${JSON.stringify(packet)}\n\ndata: [DONE]\n\n`);
  }));
  const { default: app } = await import('./aletheia-api.js');
  store = (await import('../lib/kanban-store.js')).getKanbanStore();
  sendTalk = async (body, stream = false) => app.request('/api/aletheia/talk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(stream ? { Accept: 'application/x-ndjson' } : {}) },
    body: JSON.stringify({ mode: 'talk', ...body }),
  });
});

beforeEach(() => {
  replies.length = 0;
  rounds.length = 0;
});

afterAll(async () => {
  for (const release of releases) release();
  releases = [];
  if (launches) {
    await vi.waitFor(async () => {
      const { items } = await store.listTasks({});
      expect(items.some((item) => item.run?.status === 'running')).toBe(false);
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 600));
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await fs.rm(dir, { recursive: true, force: true });
});

describe('tracked Kanban work and tool synthesis', () => {
  it('creates a card for the mobile change and confirms it even if the model emits only markup', async () => {
    replies.push({ content: '<think>Private reasoning only</think>' }, { content: '***' });
    const response = await sendTalk({
      message: incident, userMessageId: 'incident-screenshot', sessionKey: 'agent:main:mobile-first',
      mode: 'auto', attachments: [{ name: 'IMG_7165.png', mimeType: 'image/png', imageDataUrl: 'data:image/png;base64,AAAA' }],
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    const { items } = await store.listTasks({});
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ status: 'todo', description: incident });
    expect(result.reply).toBe(`Kanban card ${items[0].id} is queued; no worker has started.`);
    expect(rounds).toHaveLength(2);
    expect(rounds.every((round) => round.tools === undefined)).toBe(true);
    expect(launches).toBe(0);
    const events = (await fs.readFile(path.join(dir, 'dev.jsonl'), 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
    expect(events.at(-1)).toMatchObject({ jevModel: MODEL, jevChoice: 'worker_factory', toolRoundCapHit: false });
  });

  it('dispatches once for an explicit request and returns a real running card in voice and text', async () => {
    const sessionKey = 'agent:main:mobile-dispatch';
    replies.push({ content: 'Queued.' }, { content: 'Worker status unknown.' }, { content: 'Worker status unknown.' });
    await sendTalk({ message: 'Please fix the mobile UI spacing.', sessionKey, userMessageId: 'dispatch-setup' });
    const body = {
      message: 'Please dispatch a worker to fix it.',
      sessionKey: 'agent:main:mobile-dispatch', userMessageId: 'incident-dispatch', voiceCall: true, mode: 'auto',
    };
    const response = await sendTalk(body, true);
    const final = (await response.text()).trim().split('\n').map((line) => JSON.parse(line)).at(-1)?.data;
    const { items } = await store.listTasks({});
    const item = items.find((task) => task.run?.status === 'running');
    expect(item?.run?.childSessionKey).toBeTruthy();
    expect(final?.reply).toBe(`Kanban card ${item?.id} is running; the worker started.`);
    expect(final?.spokenText).toBe(final?.reply);
    const retry = await (await sendTalk(body)).json();
    expect(retry.reply).toBe(final.reply);
    expect((await store.listTasks({})).items.filter((task) => task.sourceSessionKey === sessionKey)).toHaveLength(1);
    expect(item?.description).toBe('Please fix the mobile UI spacing.');
    expect(launches).toBe(1);
    for (const release of releases) release();
    releases = [];
    await vi.waitFor(async () => expect((await store.getTask(item!.id)).run?.status).toBe('done'));
  });

  it('returns the saved card as blocked when a writer already holds that worktree', async () => {
    const { acquireWriterLease, releaseWriterLease } = await import('../lib/aletheia-writer-lease.js');
    const { buildTaskWorkspaceDirs } = await import('../lib/aletheia-worker-fs.js');
    const worktree = buildTaskWorkspaceDirs('please-dispatch-a-worker-to-ad', undefined, [dir, path.join(dir, 'artifacts')]).worktreeDir;
    const held = acquireWriterLease({ cwd: worktree, ownerId: 'other-worker', taskTitle: 'Existing task' });
    expect(held.acquired).toBe(true);
    try {
      replies.push({ content: 'I launched the worker.' });
      const sessionKey = 'agent:main:mobile-locked';
      const result = await (await sendTalk({ message: 'Please dispatch a worker to adjust mobile UI spacing.', sessionKey })).json();
      const task = (await store.listTasks({})).items.find((item) => item.sourceSessionKey === sessionKey);
      expect(task?.blockedReason).toBe('Another writer holds the workspace lease.');
      expect(task?.run).toBeUndefined();
      expect(result.reply).toBe(`Kanban card ${task?.id} is blocked; no worker is running. Another writer holds the workspace lease.`);
    } finally {
      releaseWriterLease({ cwd: worktree, ownerId: 'other-worker' });
    }
  });

  it('does not turn a question about whether to dispatch into a worker launch', async () => {
    const sessionKey = 'agent:main:mobile-advice';
    const launchesBefore = launches;
    replies.push({ content: 'A layout check is enough.' });
    const result = await (await sendTalk({ message: 'Would you recommend we dispatch a worker to review the screen?', sessionKey })).json();
    expect(result.reply).toBe('A layout check is enough.');
    expect((await store.listTasks({})).items.some((item) => item.sourceSessionKey === sessionKey)).toBe(false);
    expect(launches).toBe(launchesBefore);
  });

  it('retries empty or markup-only after tools using an explicit tools-off synthesis round', async () => {
    replies.push(
      { tool: 'kanban_list' },
      {},
      { content: '```theia-action\n{"type":"close_source"}\n```' },
      { content: 'I checked the board. No new card was created.' },
    );
    const result = await (await sendTalk({ message: 'What is on my board?', sessionKey: 'agent:main:mobile-list' })).json();
    expect(result.reply).toBe('I checked the board. No new card was created.');
    expect(rounds).toHaveLength(4);
    expect(rounds.slice(2).every((round) => !round.tools && round.messages.at(-1)?.content.includes('Tools are closed.'))).toBe(true);
  });

  it('preserves a valid synthesized reply even when the four-round tool cap is hit', async () => {
    replies.push(...Array.from({ length: 4 }, (_, n) => ({ tool: 'kanban_list', args: { query: `query-${n}` } })), { content: 'Plain synthesized reply.' });
    const result = await (await sendTalk({ message: 'What is on my board today?', sessionKey: 'agent:main:mobile-cap' })).json();
    expect(result.reply).toBe('Plain synthesized reply.');
    expect(result.reply).not.toMatch(/tool-round limit/i);
    expect(rounds).toHaveLength(5);
    expect(rounds[4].tools).toBeUndefined();
    const events = (await fs.readFile(path.join(dir, 'dev.jsonl'), 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
    expect(events.findLast((e: Record<string, unknown>) => 'toolRoundCapHit' in e)).toMatchObject({
      toolRoundCapHit: true,
      completionRounds: [
        ...[0, 1, 2, 3].map((round) => ({ round, phase: 'normal', toolCalls: 1, finishReason: 'tool_calls' })),
        { round: 4, phase: 'synthesis', toolCalls: 0, finishReason: 'stop' },
      ],
    });
  });

  it('falls back with Kanban status only when synthesis produces no reply after Kanban tool calls', async () => {
    replies.push(...Array.from({ length: 4 }, (_, n) => ({ tool: 'kanban_list', args: { query: `query-${n}` } })), {}, {}, {});
    const result = await (await sendTalk({ message: 'What is on my board today?', voiceCall: true, sessionKey: 'agent:main:mobile-cap-empty' })).json();
    expect(result.reply).toMatch(/tool-round limit.*Kanban lookup \(4 succeeded, 0 failed\).*No Kanban card or worker launch was confirmed\./);
    expect(result.spokenText).not.toMatch(/\d+ succeeded, \d+ failed/);
    expect(result.spokenText).toMatch(/No Kanban card or worker launch was confirmed\./);
  });

  it('uses conversational voice fallback without Kanban boilerplate when a non-Kanban tool fails', async () => {
    replies.push(
      { tool: 'ask_jev_file', args: { path: '' } },
      {},
      { status: 503 },
      {},
    );
    const result = await (await sendTalk({ message: 'Check the file', voiceCall: true, sessionKey: 'agent:main:mobile-fail' })).json();
    expect(result.reply).toMatch(/Jev file check \(0 succeeded, 1 failed\)/);
    expect(result.reply).not.toMatch(/No Kanban card or worker launch was confirmed/);
    expect(result.spokenText).not.toMatch(/\d+ succeeded, \d+ failed/);
    expect(result.spokenText).not.toMatch(/;/);
    expect(result.spokenText).not.toMatch(/No Kanban card or worker launch was confirmed/);
    expect(result.spokenText).toMatch(/Jev file check/i);
  });

  it('speaks naturally about an opened Reader source when synthesis fails in voice mode', async () => {
    const vaultDir = path.join(dir, 'vault-voice');
    await fs.mkdir(path.join(vaultDir, 'Papers'), { recursive: true });
    await fs.writeFile(path.join(vaultDir, 'Papers', 'paper-1.md'), '# Paper One\n\n## Abstract\n\nCore thesis.');
    vi.stubEnv('ALETHEIA_VAULT_DIR', vaultDir);
    try {
      replies.push(
        { tool: 'open_source', args: { source_type: 'obsidian_note', vault_path: 'Papers/paper-1.md', title: 'Paper One' } },
        {},
        { status: 503 },
        {},
      );
      const result = await (await sendTalk({ message: 'Open Paper One', voiceCall: true, sessionKey: 'agent:main:voice-open-fallback' })).json();
      expect(result.reply).not.toMatch(/No Kanban card or worker launch was confirmed/);
      expect(result.spokenText).toMatch(/opened Paper One/i);
      expect(result.spokenText).not.toMatch(/\d+ succeeded, \d+ failed/);
      expect(result.spokenText).not.toMatch(/No Kanban card or worker launch was confirmed/);
    } finally {
      vi.stubEnv('ALETHEIA_VAULT_DIR', '');
    }
  });
});
