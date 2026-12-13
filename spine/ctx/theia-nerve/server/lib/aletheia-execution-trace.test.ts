import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  InlineThinkStreamParser,
  callOpenRouterStream,
  extractReasoningDelta,
  formatSanitizedArgsPreview,
  formatSanitizedOutputPreview,
  redactSensitiveText,
  type ToolLifecycleEvent,
} from './aletheia-gateway.js';
import { executeTheiaTool, type ToolExecutionContext } from './aletheia-tools.js';
import { resetSecurityModeCacheForTests } from './aletheia-security.js';

function makeSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(encoder.encode(c));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('extractReasoningDelta', () => {
  it('extracts delta.reasoning string', () => {
    expect(extractReasoningDelta({ reasoning: 'Step 1: analyze input.' })).toBe('Step 1: analyze input.');
  });

  it('extracts delta.reasoning_content string', () => {
    expect(extractReasoningDelta({ reasoning_content: 'Checking constraints...' })).toBe('Checking constraints...');
  });

  it('extracts delta.reasoning_details from string and array objects', () => {
    expect(extractReasoningDelta({ reasoning_details: 'Plain detail string' })).toBe('Plain detail string');
    expect(
      extractReasoningDelta({
        reasoning_details: [
          { type: 'reasoning.text', text: 'First thought. ' },
          { type: 'reasoning.summary', summary: 'Second summary. ' },
          { type: 'reasoning.content', content: 'Third content.' },
          'Fourth raw.',
        ],
      }),
    ).toBe('First thought. Second summary. Third content.Fourth raw.');
  });

  it('avoids duplicating identical reasoning and reasoning_content or reasoning_details', () => {
    expect(
      extractReasoningDelta({
        reasoning: 'Same text',
        reasoning_content: 'Same text',
        reasoning_details: [{ text: 'Same text' }],
      }),
    ).toBe('Same text');
  });

  it('returns empty string for empty or invalid delta', () => {
    expect(extractReasoningDelta(null)).toBe('');
    expect(extractReasoningDelta({})).toBe('');
    expect(extractReasoningDelta({ content: 'hello' })).toBe('');
  });
});

describe('InlineThinkStreamParser', () => {
  it('routes inline <think>...</think> blocks to thinking and keeps visible text separate', () => {
    const parser = new InlineThinkStreamParser();
    const r1 = parser.push('<think>Internal reasoning here</think>Final visible answer.');
    const r2 = parser.flush();
    expect(r1.thinking + r2.thinking).toBe('Internal reasoning here');
    expect(r1.visible + r2.visible).toBe('Final visible answer.');
    expect(r1.thinkClosed).toBe(true);
  });

  it('handles tags split across SSE chunk boundaries', () => {
    const parser = new InlineThinkStreamParser();
    const parts = ['<th', 'ink>Chunked ', 'thought</th', 'ink>Hello ', 'world'];
    let thinking = '';
    let visible = '';
    let closed = false;
    for (const part of parts) {
      const res = parser.push(part);
      thinking += res.thinking;
      visible += res.visible;
      if (res.thinkClosed) closed = true;
    }
    const end = parser.flush();
    thinking += end.thinking;
    visible += end.visible;

    expect(thinking).toBe('Chunked thought');
    expect(visible).toBe('Hello world');
    expect(closed).toBe(true);
  });

  it('supports <reasoning> and <thinking> tags and flushes unclosed think blocks', () => {
    const parser = new InlineThinkStreamParser();
    const r1 = parser.push('<reasoning>Still thinking...');
    const r2 = parser.flush();
    expect(r1.thinking + r2.thinking).toBe('Still thinking...');
    expect(r1.visible + r2.visible).toBe('');
    expect(r2.thinkClosed).toBe(true);
  });
});

describe('secret redaction and preview formatting', () => {
  it('redacts API keys, bearer tokens, and sensitive JSON fields', () => {
    const dirty = 'OPENROUTER_API_KEY=sk-or-v1-abcdef1234567890abcdef Bearer supersecrettoken12345';
    const clean = redactSensitiveText(dirty);
    expect(clean).not.toContain('sk-or-v1-');
    expect(clean).not.toContain('supersecrettoken12345');
    expect(clean).toContain('[REDACTED]');

    const argsPreview = formatSanitizedArgsPreview(
      JSON.stringify({ command: 'pwd', apiKey: 'sk-12345678901234567890', token: 'abc' }),
    );
    expect(argsPreview).toContain('"command":"pwd"');
    expect(argsPreview).toContain('"apiKey":"[REDACTED]"');
    expect(argsPreview).toContain('"token":"[REDACTED]"');
  });

  it('truncates oversized output previews cleanly', () => {
    const longOutput = 'a'.repeat(2000);
    const preview = formatSanitizedOutputPreview(longOutput, 120);
    expect(preview.length).toBe(120);
    expect(preview.endsWith('…')).toBe(true);
  });
});

describe('live tool output streaming and per-tool start/output/end events', () => {
  const originalFetch = globalThis.fetch;
  const originalSecLevel = process.env.ALETHEIA_SECURITY_LEVEL;
  const originalApiKey = process.env.OPENROUTER_API_KEY;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalSecLevel === undefined) delete process.env.ALETHEIA_SECURITY_LEVEL;
    else process.env.ALETHEIA_SECURITY_LEVEL = originalSecLevel;
    if (originalApiKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalApiKey;
    resetSecurityModeCacheForTests();
    vi.restoreAllMocks();
  });

  it('streams live stdout chunks via executeTheiaTool onOutput callback', async () => {
    process.env.ALETHEIA_SECURITY_LEVEL = 'L4_PINNED';
    resetSecurityModeCacheForTests();

    const chunks: string[] = [];
    const ctx: ToolExecutionContext = {
      sessionKey: 'test:stream',
      runId: 'run-stream-1',
      dispatchWorker: async () => ({
        taskId: 't-1',
        childSessionKey: 'child-1',
        runId: 'r-1',
        model: 'deepseek/deepseek-v4.1-flash-1017',
      }),
    };

    const outcome = await executeTheiaTool(
      'run_server_cmd',
      JSON.stringify({ command: 'pwd', cwd: '/srv/aletheia/stack/theia-nerve' }),
      ctx,
      (chunk) => chunks.push(chunk),
    );

    expect(outcome.ok).toBe(true);
    expect(chunks.join('')).toContain('/srv/aletheia/stack/theia-nerve');
  });

  it('emits thinking deltas/done and per-tool start/output/end events during callOpenRouterStream', async () => {
    process.env.ALETHEIA_SECURITY_LEVEL = 'L4_PINNED';
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-key-0000000000000000';
    resetSecurityModeCacheForTests();

    let callCount = 0;
    const streamPayloads: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init?.body) return Response.json({ data: [] });
      const parsedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (!parsedBody.stream) {
        return Response.json({ choices: [{ message: { content: JSON.stringify({ value: 'safe', confidence: 1, reason: 'Read-only fixture.' }) } }] });
      }
      streamPayloads.push(parsedBody);
      callCount += 1;
      if (callCount === 1) {
        return makeSseResponse([
          `data: ${JSON.stringify({
            model: 'xiaomi/mimo-v2.6-pro',
            choices: [{ delta: { reasoning: 'Need to check working dir. ' } }],
          })}\n\n`,
          `data: ${JSON.stringify({
            model: 'xiaomi/mimo-v2.6-pro',
            choices: [{ delta: { reasoning_details: [{ text: 'Calling pwd.' }] } }],
          })}\n\n`,
          `data: ${JSON.stringify({
            model: 'xiaomi/mimo-v2.6-pro',
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_pwd_1',
                      function: {
                        name: 'run_server_cmd',
                        arguments: JSON.stringify({ command: 'pwd', cwd: '/srv/aletheia/stack/theia-nerve' }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      }
      return makeSseResponse([
        `data: ${JSON.stringify({
          model: 'xiaomi/mimo-v2.6-pro',
          choices: [{ delta: { content: `${callCount === 2 ? '<think>Got the path.</think>' : ''}The working directory is /srv/aletheia/stack/theia-nerve.` } }],
        })}\n\n`,
        `data: ${JSON.stringify({
          model: 'xiaomi/mimo-v2.6-pro',
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125 },
        })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    }) as typeof fetch;

    const thinkingChunks: string[] = [];
    let thinkingDoneCount = 0;
    const toolEvents: ToolLifecycleEvent[] = [];
    const textDeltas: string[] = [];

    const ctx: ToolExecutionContext = {
      sessionKey: 'test:trace',
      runId: 'run-trace-1',
      dispatchWorker: async () => ({
        taskId: 't-1',
        childSessionKey: 'child-1',
        runId: 'r-1',
        model: 'deepseek/deepseek-v4.1-flash-1017',
      }),
    };

    const result = await callOpenRouterStream({
      model: 'xiaomi/mimo-v2.6-pro',
      mode: 'deep',
      resolvedTier: 'deep',
      systemPrompt: 'Test system prompt',
      history: [],
      userText: 'Where am I?',
      maxTokens: 1024,
      thinking: 'high',
      enableTools: true,
      toolContext: ctx,
      sessionKey: 'test:trace',
      runId: 'run-trace-1',
      onThinkingDelta: (text) => thinkingChunks.push(text),
      onThinkingDone: () => {
        thinkingDoneCount += 1;
      },
      onToolLifecycle: (ev) => toolEvents.push(ev),
      onDelta: (txt) => textDeltas.push(txt),
    });

    expect(thinkingChunks.join('')).toBe('Need to check working dir. Calling pwd.Got the path.');
    expect(thinkingDoneCount).toBeGreaterThanOrEqual(2);

    const startEv = toolEvents.find((e) => e.phase === 'start');
    const outputEvs = toolEvents.filter((e) => e.phase === 'output');
    const endEv = toolEvents.find((e) => e.phase === 'end');

    expect(startEv).toMatchObject({
      phase: 'start',
      callId: 'call_pwd_1',
      name: 'run_server_cmd',
    });
    expect(outputEvs.length).toBeGreaterThan(0);
    expect(outputEvs.map((e) => (e.phase === 'output' ? e.chunk : '')).join('')).toContain(
      '/srv/aletheia/stack/theia-nerve',
    );
    expect(endEv).toMatchObject({
      phase: 'end',
      callId: 'call_pwd_1',
      name: 'run_server_cmd',
      ok: true,
    });
    if (endEv && endEv.phase === 'end') {
      expect(endEv.outputPreview).toContain('/srv/aletheia/stack/theia-nerve');
      expect(endEv.durationMs).toBeGreaterThanOrEqual(0);
    }
    expect(textDeltas.length).toBeGreaterThan(0);
    expect(result.text).toContain('/srv/aletheia/stack/theia-nerve');
    expect(result.toolsCalled).toContain('run_server_cmd');
    expect(result.completionRounds.map((round) => round.phase)).toEqual(['normal', 'normal', 'synthesis']);
    // MiMo agentic/tool-use turn sets temperature=0.3; synthesis (no tools) leaves default untouched
    expect(streamPayloads[0]?.temperature).toBe(0.3);
    expect(streamPayloads[2]?.temperature).toBeUndefined();
    // Multi-turn tool loop echoes prior assistant reasoning_content & reasoning_details back to upstream
    const secondTurnMessages = (streamPayloads[1]?.messages ?? []) as Array<Record<string, unknown>>;
    const assistantToolTurn = secondTurnMessages.find(
      (m) => m.role === 'assistant' && Array.isArray(m.tool_calls),
    );
    expect(assistantToolTurn).toBeDefined();
    expect(assistantToolTurn?.reasoning_content).toBe('Need to check working dir. Calling pwd.');
    expect(assistantToolTurn?.reasoning_details).toEqual([{ text: 'Calling pwd.' }]);
  });
});
