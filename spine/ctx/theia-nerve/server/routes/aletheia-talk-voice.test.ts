// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

vi.mock(import('../lib/vault-memory.js'), async (load) => ({
  ...await load(),
  recallVaultContext: vi.fn(async () => ({ contextBlock: '', citations: [], hits: [] })),
}));

it('streams the bridge before a 90-second MiMo reply, and reruns the original fast turn', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nerve-voice-test-'));
  for (const [key, value] of Object.entries({
    NERVE_DATA_DIR: dir,
    ALETHEIA_THREADS_PATH: path.join(dir, 'threads.json'),
    THEIA_DEV_LOG_PATH: path.join(dir, 'dev.jsonl'),
    ALETHEIA_SPEND_BUDGET_PATH: path.join(dir, 'budget.json'),
    ALETHEIA_PROMPTS_DIR: dir,
    OPENROUTER_API_KEY: 'test-key',
    OPENROUTER_BASE_URL: 'https://provider.test/api/v1',
    ALETHEIA_TALK_MODEL: 'deepseek/deepseek-v4.1-flash-1017',
    ALETHEIA_DEEP_MODEL: 'xiaomi/mimo-v2.6-pro',
  })) vi.stubEnv(key, value);

  const requests: Array<{ model: string; messages: Array<{ role: string; content: string }> }> = [];
  const providerSignals: AbortSignal[] = [];
  const fullAnswer = 'A complete answer. '.repeat(280).trim();
  let release!: () => void;
  let requested!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const providerStarted = new Promise<void>((resolve) => { requested = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.body) return Response.json({ data: [] });
    const request = JSON.parse(String(init.body));
    requests.push(request);
    if (request.model.includes('mimo') && requests.length === 2) {
      providerSignals.push(init.signal!);
      requested();
      await held;
      init.signal!.throwIfAborted();
    }
    const content = requests.length === 2 ? fullAnswer : 'A complete answer.';
    const packet = { model: request.model, choices: [{ finish_reason: 'stop', delta: { content } }] };
    return new Response(`data: ${JSON.stringify(packet)}\n\ndata: [DONE]\n\n`);
  }));

  try {
    const { default: app } = await import('./aletheia-api.js');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const send = (body: object, stream = false) => app.request('/api/aletheia/talk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(stream ? { Accept: 'application/x-ndjson' } : {}) },
      body: JSON.stringify({ sessionKey: 'agent:main:voice-regression', ...body }),
    });
    const fast = await send({ message: 'Define phanerosis', userMessageId: 'original-fast' });
    expect(await fast.json()).toMatchObject({ ok: true, mode: 'auto', model: 'deepseek/deepseek-v4.1-flash-1017' });
    const deep = await send({ message: 'Compare Palamas and Aquinas on essence and energies', voiceCall: true }, true);
    expect(deep.headers.get('content-type')).toBe('application/x-ndjson');
    const reader = deep.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toContain('heartbeat');
    expect((await reader.read()).value).toContain('Pulling MiMo V2.6 Pro');
    await providerStarted;
    await vi.advanceTimersByTimeAsync(90_000);
    expect(providerSignals[0].aborted).toBe(false);
    release();
    const records = [];
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      records.push(JSON.parse(next.value));
    }
    expect(records).toEqual(expect.arrayContaining([
      { type: 'delta', text: fullAnswer },
      expect.objectContaining({ type: 'final', data: expect.objectContaining({
        ok: true, model: 'xiaomi/mimo-v2.6-pro', spokenText: fullAnswer,
      }) }),
    ]));
    const retry = await send({ retryRunId: 'original-fast' });
    expect(await retry.json()).toMatchObject({ ok: true, model: 'xiaomi/mimo-v2.6-pro' });
    expect(requests.at(-1)?.messages.at(-1)?.content).toBe('Define phanerosis');
    const next = await send({ message: 'Define essence' });
    expect(await next.json()).toMatchObject({ ok: true, mode: 'auto', model: 'deepseek/deepseek-v4.1-flash-1017' });
  } finally {
    release();
    if (vi.isFakeTimers()) {
      await vi.advanceTimersByTimeAsync(1_000);
      vi.useRealTimers();
    }
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function makeAbortableSseStream(signal: AbortSignal | undefined, onOpen: (ctrl: ReadableStreamDefaultController<Uint8Array>) => void) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      const onAbort = () => {
        try {
          controller.error(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        } catch {
          // stream already closed
        }
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      onOpen({
        enqueue: (chunk: Uint8Array) => controller.enqueue(chunk),
        close: () => {
          signal?.removeEventListener('abort', onAbort);
          controller.close();
        },
        error: (e?: unknown) => {
          signal?.removeEventListener('abort', onAbort);
          controller.error(e);
        },
        desiredSize: controller.desiredSize,
      } as ReadableStreamDefaultController<Uint8Array>);
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
}

function encodeSsePacket(packet: unknown): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(packet)}\n\n`);
}

function encodeSseDone(): Uint8Array {
  return new TextEncoder().encode('data: [DONE]\n\n');
}

async function setupVoiceEnv() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nerve-voice-watchdog-'));
  for (const [key, value] of Object.entries({
    NERVE_DATA_DIR: dir,
    ALETHEIA_THREADS_PATH: path.join(dir, 'threads.json'),
    THEIA_DEV_LOG_PATH: path.join(dir, 'dev.jsonl'),
    ALETHEIA_SPEND_BUDGET_PATH: path.join(dir, 'budget.json'),
    ALETHEIA_PROMPTS_DIR: dir,
    OPENROUTER_API_KEY: 'test-key',
    OPENROUTER_BASE_URL: 'https://provider.test/api/v1',
    ALETHEIA_TALK_MODEL: 'deepseek/deepseek-v4.1-flash-1017',
    ALETHEIA_DEEP_MODEL: 'xiaomi/mimo-v2.6-pro',
  })) vi.stubEnv(key, value);
  return dir;
}

async function readNdjsonRecords(res: Response): Promise<Array<Record<string, unknown>>> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const records: Array<Record<string, unknown>> = [];
  let buf = '';
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    buf += next.value;
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) records.push(JSON.parse(trimmed));
    }
  }
  if (buf.trim()) records.push(JSON.parse(buf.trim()));
  return records;
}

it('resets the voice stall watchdog on thinking and delta activity past 120s up to the deep ceiling', async () => {
  const dir = await setupVoiceEnv();
  let streamCtrl!: ReadableStreamDefaultController<Uint8Array>;
  let providerSignal!: AbortSignal;
  let opened!: () => void;
  const streamReady = new Promise<void>((resolve) => { opened = resolve; });
  const deepReply = 'Palamas distinguishes the unknowable divine essence from the uncreated energies through which God is genuinely participated.';

  let callCount = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.body) return Response.json({ data: [] });
    callCount += 1;
    if (callCount > 1) {
      return new Response(`data: ${JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash-1017', choices: [{ finish_reason: 'stop', delta: { content: 'Thread Title' } }] })}\n\ndata: [DONE]\n\n`);
    }
    providerSignal = init.signal!;
    return makeAbortableSseStream(init.signal ?? undefined, (ctrl) => {
      streamCtrl = ctrl;
      opened();
    });
  }));

  try {
    const { default: app } = await import('./aletheia-api.js');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    const resPromise = app.request('/api/aletheia/talk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({
        sessionKey: 'agent:main:voice-watchdog-reset',
        message: 'Compare Palamas and Aquinas on essence and energies',
        mode: 'deep',
        voiceCall: true,
      }),
    });
    const res = await resPromise;
    expect(res.headers.get('content-type')).toBe('application/x-ndjson');
    const recordsPromise = readNdjsonRecords(res);

    await streamReady;

    // 70s elapsed: reasoning chunk resets the 120s stall watchdog
    await vi.advanceTimersByTimeAsync(70_000);
    expect(providerSignal.aborted).toBe(false);
    streamCtrl.enqueue(encodeSsePacket({
      model: 'xiaomi/mimo-v2.6-pro',
      choices: [{ delta: { reasoning: 'Weighing Palamite essence-energies distinction...' } }],
    }));

    // 140s total (70s since last chunk): still alive past old 120s fixed deadline
    await vi.advanceTimersByTimeAsync(70_000);
    expect(providerSignal.aborted).toBe(false);
    streamCtrl.enqueue(encodeSsePacket({
      model: 'xiaomi/mimo-v2.6-pro',
      choices: [{ delta: { content: deepReply.slice(0, 60) } }],
    }));

    // 200s total (60s since last chunk): still alive, finish streaming
    await vi.advanceTimersByTimeAsync(60_000);
    expect(providerSignal.aborted).toBe(false);
    streamCtrl.enqueue(encodeSsePacket({
      model: 'xiaomi/mimo-v2.6-pro',
      choices: [{ finish_reason: 'stop', delta: { content: deepReply.slice(60) } }],
    }));
    streamCtrl.enqueue(encodeSseDone());
    streamCtrl.close();

    const records = await recordsPromise;
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'final',
        data: expect.objectContaining({
          ok: true,
          model: 'xiaomi/mimo-v2.6-pro',
          spokenText: deepReply,
        }),
      }),
    ]));
  } finally {
    if (vi.isFakeTimers()) {
      await vi.advanceTimersByTimeAsync(1_000);
      vi.useRealTimers();
    }
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it('aborts a silent voice stall cleanly at 120s', async () => {
  const dir = await setupVoiceEnv();
  let providerSignal!: AbortSignal;
  let opened!: () => void;
  const streamReady = new Promise<void>((resolve) => { opened = resolve; });

  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.body) return Response.json({ data: [] });
    providerSignal = init.signal!;
    return makeAbortableSseStream(init.signal ?? undefined, () => {
      opened();
    });
  }));

  try {
    const { default: app } = await import('./aletheia-api.js');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    const res = await app.request('/api/aletheia/talk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({
        sessionKey: 'agent:main:voice-silent-stall',
        message: 'Compare Palamas and Aquinas on essence and energies',
        mode: 'deep',
        voiceCall: true,
      }),
    });
    const recordsPromise = readNdjsonRecords(res);
    await streamReady;

    await vi.advanceTimersByTimeAsync(119_000);
    expect(providerSignal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(providerSignal.aborted).toBe(true);

    const records = await recordsPromise;
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'final',
        data: expect.objectContaining({
          ok: false,
          error: expect.stringContaining('timed out'),
        }),
      }),
    ]));
  } finally {
    if (vi.isFakeTimers()) {
      await vi.advanceTimersByTimeAsync(1_000);
      vi.useRealTimers();
    }
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it('isolates Pass-2 timeout on voice calls and falls back cleanly to Pass-1 finalText', async () => {
  const dir = await setupVoiceEnv();
  const pass1Text = 'In this debate, some claim there are no wrong answers, yet Palamas insists on the real distinction between essence and energies.';
  let callCount = 0;
  let pass2Signal!: AbortSignal;
  let pass2Opened!: () => void;
  const pass2Started = new Promise<void>((resolve) => { pass2Opened = resolve; });

  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.body) return Response.json({ data: [] });
    callCount += 1;
    if (callCount === 1) {
      const packet = { model: 'xiaomi/mimo-v2.6-pro', choices: [{ finish_reason: 'stop', delta: { content: pass1Text } }] };
      return new Response(`data: ${JSON.stringify(packet)}\n\ndata: [DONE]\n\n`);
    }
    if (callCount === 2) {
      pass2Signal = init.signal!;
      return makeAbortableSseStream(init.signal ?? undefined, () => {
        pass2Opened();
      });
    }
    return new Response(`data: ${JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash-1017', choices: [{ finish_reason: 'stop', delta: { content: 'Thread Title' } }] })}\n\ndata: [DONE]\n\n`);
  }));

  try {
    const { default: app } = await import('./aletheia-api.js');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    const res = await app.request('/api/aletheia/talk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({
        sessionKey: 'agent:main:voice-pass2-fallback',
        message: 'Compare Palamas and Aquinas on essence and energies',
        mode: 'deep',
        voiceCall: true,
      }),
    });
    const recordsPromise = readNdjsonRecords(res);
    await pass2Started;

    // Pass-2 hangs past its isolated 45s timeout -> should abort Pass-2 only and return Pass-1
    await vi.advanceTimersByTimeAsync(46_000);
    expect(pass2Signal.aborted).toBe(true);

    const records = await recordsPromise;
    expect(callCount).toBeGreaterThanOrEqual(2);
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'final',
        data: expect.objectContaining({
          ok: true,
          pass2Triggered: false,
          reply: pass1Text,
          spokenText: pass1Text,
        }),
      }),
    ]));
  } finally {
    if (vi.isFakeTimers()) {
      await vi.advanceTimersByTimeAsync(1_000);
      vi.useRealTimers();
    }
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it('preserves substantial streamed onDelta text into final and spokenText when the deep hard ceiling fires', async () => {
  const dir = await setupVoiceEnv();
  let streamCtrl!: ReadableStreamDefaultController<Uint8Array>;
  let providerSignal!: AbortSignal;
  let opened!: () => void;
  const streamReady = new Promise<void>((resolve) => { opened = resolve; });
  const partialStreamed = 'Palamas argues that participation in God is real without collapsing the creature into the divine essence, because the uncreated energies are genuinely God ad extra';

  let callCount = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.body) return Response.json({ data: [] });
    callCount += 1;
    if (callCount > 1) {
      return new Response(`data: ${JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash-1017', choices: [{ finish_reason: 'stop', delta: { content: 'Thread Title' } }] })}\n\ndata: [DONE]\n\n`);
    }
    providerSignal = init.signal!;
    return makeAbortableSseStream(init.signal ?? undefined, (ctrl) => {
      streamCtrl = ctrl;
      opened();
    });
  }));

  try {
    const { default: app } = await import('./aletheia-api.js');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    const res = await app.request('/api/aletheia/talk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({
        sessionKey: 'agent:main:voice-late-ceiling',
        message: 'Compare Palamas and Aquinas on essence and energies',
        mode: 'deep',
        voiceCall: true,
      }),
    });
    const recordsPromise = readNdjsonRecords(res);
    await streamReady;

    // Keep stall watchdog reset across 300s deep ceiling while streaming >= 80 chars of visible text
    await vi.advanceTimersByTimeAsync(80_000);
    streamCtrl.enqueue(encodeSsePacket({
      model: 'xiaomi/mimo-v2.6-pro',
      choices: [{ delta: { reasoning: 'Structuring argument...' } }],
    }));
    await vi.advanceTimersByTimeAsync(80_000);
    streamCtrl.enqueue(encodeSsePacket({
      model: 'xiaomi/mimo-v2.6-pro',
      choices: [{ delta: { content: partialStreamed.slice(0, 90) } }],
    }));
    await vi.advanceTimersByTimeAsync(80_000);
    streamCtrl.enqueue(encodeSsePacket({
      model: 'xiaomi/mimo-v2.6-pro',
      choices: [{ delta: { content: partialStreamed.slice(90) } }],
    }));

    // Advance past 300s hard ceiling (240s + 65s = 305s)
    await vi.advanceTimersByTimeAsync(65_000);
    expect(providerSignal.aborted).toBe(true);

    const records = await recordsPromise;
    expect(records.find((r) => r.type === 'error')).toBeUndefined();
    const finalRec = records.find((r) => r.type === 'final') as { type: 'final'; data: { ok: boolean; reply: string; spokenText: string } } | undefined;
    expect(finalRec).toBeDefined();
    expect(finalRec!.data.ok).toBe(true);
    expect(finalRec!.data.reply).toContain(partialStreamed);
    expect(finalRec!.data.reply).toContain('time limit');
    expect(finalRec!.data.spokenText).toContain(partialStreamed);
    expect(finalRec!.data.spokenText).toContain('time limit');
  } finally {
    if (vi.isFakeTimers()) {
      await vi.advanceTimersByTimeAsync(1_000);
      vi.useRealTimers();
    }
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
