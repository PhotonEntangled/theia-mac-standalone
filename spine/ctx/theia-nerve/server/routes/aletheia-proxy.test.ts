// @vitest-environment node
/**
 * Unit tests for Phase 2 OpenAI-compatible BYOK proxy & Kurzgesagt Video Studio status routes:
 *   - GET  /api/aletheia/v1/models
 *   - POST /api/aletheia/v1/responses (forwarded to OpenRouter, banned-model veto)
 *   - POST /api/aletheia/v1/chat/completions (non-streaming, SSE streaming, alias routing,
 *     Grok/Claude 403 veto, USD budget 429 cap, max_tokens >= 16384, GLM reasoning safety)
 *   - GET  /api/aletheia/video/status
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearResponseChain,
  mergeChainedInput,
  recallResponseChain,
  rememberResponseChain,
  RESPONSE_CHAIN_TTL_MS,
} from '../lib/aletheia-response-chain.js';

describe('Aletheia Phase 2 Proxy & Video Status Routes', () => {
  let tmpDir: string;
  let budgetPath: string;
  let devLogPath: string;
  let videoDir: string;
  let originalFetch: typeof globalThis.fetch;
  let savedEnv: Record<string, string | undefined>;

  const ENV_KEYS = [
    'ALETHEIA_SPEND_BUDGET_PATH',
    'THEIA_DEV_LOG_PATH',
    'ALETHEIA_VIDEO_DIR',
    'OPENROUTER_API_KEY',
    'OPENROUTER_BASE_URL',
    'ALETHEIA_DAILY_CAP_USD',
    'ALETHEIA_PER_RUN_CAP_USD',
  ] as const;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    savedEnv = {};
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
    }

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-proxy-test-'));
    budgetPath = path.join(tmpDir, 'spend-budget.json');
    devLogPath = path.join(tmpDir, 'theia-dev.jsonl');
    videoDir = path.join(tmpDir, 'video');

    process.env.ALETHEIA_SPEND_BUDGET_PATH = budgetPath;
    process.env.THEIA_DEV_LOG_PATH = devLogPath;
    process.env.ALETHEIA_VIDEO_DIR = videoDir;
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-dummy-key-0000';
    process.env.OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
    process.env.ALETHEIA_DAILY_CAP_USD = '5.0';
    process.env.ALETHEIA_PER_RUN_CAP_USD = '0.75';

    vi.resetModules();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = savedEnv[k];
      }
    }
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function createApp() {
    const mod = await import('./aletheia-proxy.js');
    const app = new Hono();
    app.route('/', mod.default);
    return app;
  }

  it('GET /api/aletheia/v1/models returns promoted stack with zero banned models', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false });
    const app = await createApp();
    const res = await app.request('/api/aletheia/v1/models');
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      object: string;
      data: Array<{ id: string; aletheia_tier: string }>;
    };
    expect(body.object).toBe('list');
    const ids = body.data.map((m) => m.id);
    expect(ids).toContain('qwen/qwen4-35b-a3b');
    expect(ids).toContain('z-ai/glm-5.3-flash');
    expect(ids).toContain('z-ai/glm-5.3-prime');
    expect(ids).toContain('qwen/qwen4-max');
    expect(ids).toContain('xiaomi/mimo-v2.6-pro');
    expect(ids).toContain('google/gemini-3.8-flash');
    for (const id of ids) {
      expect(id.toLowerCase()).not.toContain('grok');
      expect(id.toLowerCase()).not.toContain('x-ai');
      expect(id.toLowerCase()).not.toContain('claude');
      expect(id.toLowerCase()).not.toContain('anthropic');
    }
  });

  it('POST /api/aletheia/v1/chat/completions enforces 403 VETO_BANNED_PROVIDER for Grok and Claude', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    const app = await createApp();

    for (const banned of ['x-ai/grok-4', 'anthropic/claude-sonnet-4', 'grok-3', 'claude-3.5-sonnet']) {
      const res = await app.request('/api/aletheia/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: banned,
          messages: [{ role: 'user', content: 'hello' }],
        }),
      });
      expect(res.status).toBe(403);
      const json = (await res.json()) as { code: string; error: { code: string } };
      expect(json.code).toBe('VETO_BANNED_PROVIDER');
      expect(json.error.code).toBe('VETO_BANNED_PROVIDER');
    }

    // Must never call upstream OpenRouter chat/completions for banned models
    const chatCalls = fetchSpy.mock.calls.filter((call) =>
      String(call[0]).includes('/chat/completions'),
    );
    expect(chatCalls).toHaveLength(0);
  });

  it('maps Jarvis aliases, enforces max_tokens >= 16384, and strips reasoning.enabled=false for GLM', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/models')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-glm-1',
          object: 'chat.completion',
          model: 'z-ai/glm-5.3-flash',
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0.0004 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const app = await createApp();
    const res = await app.request('/api/aletheia/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'value',
        max_tokens: 2048,
        reasoning: { enabled: false, effort: 'none' },
        messages: [{ role: 'user', content: 'test glm safety' }],
        tools: [{ type: 'function', function: { name: 'ping', parameters: {} } }],
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Aletheia-Model')).toBe('z-ai/glm-5.3-flash');
    expect(capturedBody).not.toBeNull();
    expect(capturedBody!.model).toBe('z-ai/glm-5.3-flash');
    expect(capturedBody!.max_tokens).toBe(16384);
    expect(capturedBody!.tools).toHaveLength(1);
    const reasoning = capturedBody!.reasoning as Record<string, unknown>;
    expect(reasoning.enabled).toBeUndefined();
    expect(reasoning.effort).toBe('medium');

    // Verify spend ledger & telemetry log updated
    expect(fs.existsSync(budgetPath)).toBe(true);
    const budget = JSON.parse(fs.readFileSync(budgetPath, 'utf-8')) as {
      dailySpentUsd: number;
      callCount: number;
    };
    expect(budget.dailySpentUsd).toBeCloseTo(0.0004, 6);
    expect(budget.callCount).toBe(1);

    await new Promise((r) => setTimeout(r, 40));
    expect(fs.existsSync(devLogPath)).toBe(true);
    const logLine = fs.readFileSync(devLogPath, 'utf-8').trim().split('\n').pop()!;
    const logRecord = JSON.parse(logLine) as { model: string; costUsd: number };
    expect(logRecord.model).toBe('z-ai/glm-5.3-flash');
    expect(logRecord.costUsd).toBeCloseTo(0.0004, 6);
  });

  it('routes multimodal messages to google/gemini-3.8-flash and deep/cad aliases to z-ai/glm-5.3-prime', async () => {
    const seenModels: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/models')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { model: string };
      seenModels.push(parsed.model);
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-alias',
          object: 'chat.completion',
          model: parsed.model,
          choices: [{ index: 0, message: { role: 'assistant', content: 'routed' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30, cost: 0.0001 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const app = await createApp();

    const cadRes = await app.request('/api/aletheia/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'cad',
        messages: [{ role: 'user', content: 'design bracket' }],
      }),
    });
    expect(cadRes.status).toBe(200);

    const visionRes = await app.request('/api/aletheia/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'inspect render' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
            ],
          },
        ],
      }),
    });
    expect(visionRes.status).toBe(200);

    expect(seenModels).toEqual(['z-ai/glm-5.3-prime', 'google/gemini-3.8-flash']);
  });

  it('supports SSE streaming (stream: true) and records spend from streamed usage chunk', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/models')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const encoder = new TextEncoder();
      const chunks = [
        'data: {"id":"chatcmpl-s1","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello "}}]}\n\n',
        'data: {"id":"chatcmpl-s1","choices":[{"index":0,"delta":{"content":"Jarvis"}}]}\n\n',
        'data: {"id":"chatcmpl-s1","choices":[],"usage":{"prompt_tokens":50,"completion_tokens":20,"total_tokens":70,"cost":0.00025}}\n\n',
        'data: [DONE]\n\n',
      ];
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(encoder.encode(chunk));
          }
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    });

    const app = await createApp();
    const res = await app.request('/api/aletheia/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'voice',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/event-stream');
    const sseText = await res.text();
    expect(sseText).toContain('Hello ');
    expect(sseText).toContain('Jarvis');
    expect(sseText).toContain('[DONE]');

    expect(capturedBody).not.toBeNull();
    expect(capturedBody!.stream).toBe(true);
    expect((capturedBody!.stream_options as Record<string, unknown>).include_usage).toBe(true);

    const budget = JSON.parse(fs.readFileSync(budgetPath, 'utf-8')) as {
      dailySpentUsd: number;
      callCount: number;
    };
    expect(budget.dailySpentUsd).toBeCloseTo(0.00025, 6);
    expect(budget.callCount).toBe(1);
  });

  it('enforces HTTP 429 BUDGET_CAP_EXCEEDED when daily or per-run cap is reached', async () => {
    const today = new Date().toISOString().slice(0, 10);
    fs.writeFileSync(
      budgetPath,
      JSON.stringify({
        version: 1,
        date: today,
        dailyCapUsd: 5.0,
        perRunCapUsd: 0.75,
        dailySpentUsd: 5.0,
        callCount: 10,
        updatedAt: new Date().toISOString(),
        recentCalls: [],
      }),
    );

    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    const app = await createApp();

    const res = await app.request('/api/aletheia/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'deepseek/deepseek-v4.1-flash-1017',
        messages: [{ role: 'user', content: 'blocked' }],
      }),
    });

    expect(res.status).toBe(429);
    const json = (await res.json()) as { code: string; scope: string };
    expect(json.code).toBe('BUDGET_CAP_EXCEEDED');
    expect(json.scope).toBe('daily');

    const chatCalls = fetchSpy.mock.calls.filter((call) =>
      String(call[0]).includes('/chat/completions'),
    );
    expect(chatCalls).toHaveLength(0);
  });

  it('GET /api/aletheia/video/status returns pipeline readiness and latest render/critic reports', async () => {
    fs.mkdirSync(path.join(videoDir, 'pipeline'), { recursive: true });
    fs.mkdirSync(path.join(videoDir, 'out'), { recursive: true });
    fs.writeFileSync(
      path.join(videoDir, 'package.json'),
      JSON.stringify({
        name: 'kurzgesagt-studio',
        version: '0.1.0',
        description: 'Remotion Studio',
        scripts: { render: 'node pipeline/render.mjs' },
      }),
    );
    fs.writeFileSync(path.join(videoDir, 'remotion.config.ts'), 'export default {};');
    fs.writeFileSync(path.join(videoDir, 'pipeline', 'generate-script.mjs'), '// ok');
    fs.writeFileSync(path.join(videoDir, 'pipeline', 'build-audio.mjs'), '// ok');
    fs.writeFileSync(path.join(videoDir, 'pipeline', 'render.mjs'), '// ok');
    fs.writeFileSync(path.join(videoDir, 'pipeline', 'critic-loop.mjs'), '// ok');
    fs.writeFileSync(
      path.join(videoDir, 'out', 'render-report-v2.json'),
      JSON.stringify({ durationSec: 60.2, renderTimeSec: 18.4, passed: true }),
    );
    fs.writeFileSync(
      path.join(videoDir, 'out', 'kurzgesagt-v2-critic-report.json'),
      JSON.stringify({ overall_score: 9.1 }),
    );
    fs.writeFileSync(path.join(videoDir, 'out', 'kurzgesagt-short-v2.mp4'), 'fake-mp4');

    const app = await createApp();
    const res = await app.request('/api/aletheia/video/status');
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      ok: boolean;
      available: boolean;
      studio: { name: string };
      pipeline: { ready: boolean; render: boolean; criticLoop: boolean };
      outDirExists: boolean;
      artifacts: Array<{ name: string }>;
      latestRenderReport: { file: string; data: { durationSec: number } } | null;
      latestCriticReport: { file: string; data: { overall_score: number } } | null;
    };

    expect(body.ok).toBe(true);
    expect(body.available).toBe(true);
    expect(body.studio.name).toBe('kurzgesagt-studio');
    expect(body.pipeline.ready).toBe(true);
    expect(body.pipeline.render).toBe(true);
    expect(body.pipeline.criticLoop).toBe(true);
    expect(body.outDirExists).toBe(true);
    expect(body.artifacts.some((a) => a.name === 'kurzgesagt-short-v2.mp4')).toBe(true);
    expect(body.latestRenderReport?.file).toBe('render-report-v2.json');
    expect(body.latestRenderReport?.data.durationSec).toBe(60.2);
    expect(body.latestCriticReport?.file).toBe('kurzgesagt-v2-critic-report.json');
    expect(body.latestCriticReport?.data.overall_score).toBe(9.1);
  });

  it('GET /api/aletheia/video/status handles missing out/ directory gracefully', async () => {
    fs.mkdirSync(path.join(videoDir, 'pipeline'), { recursive: true });
    fs.writeFileSync(path.join(videoDir, 'package.json'), JSON.stringify({ name: 'kurzgesagt-studio' }));

    const app = await createApp();
    const res = await app.request('/api/aletheia/video/status');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      available: boolean;
      outDirExists: boolean;
      latestRenderReport: unknown;
      artifacts: unknown[];
    };
    expect(body.available).toBe(true);
    expect(body.outDirExists).toBe(false);
    expect(body.latestRenderReport).toBeNull();
    expect(body.artifacts).toEqual([]);
  });

  it('POST /api/aletheia/v1/responses rejects an empty input before calling upstream', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    const app = await createApp();
    const res = await app.request('/api/aletheia/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer aletheia-local-owner' },
      body: JSON.stringify({ model: 'xiaomi/mimo-v2.6-pro', messages: [] }),
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe('MISSING_INPUT');
    const forwarded = fetchSpy.mock.calls.filter((call) => String(call[0]).includes('/responses'));
    expect(forwarded).toHaveLength(0);
  });

  it('POST /api/aletheia/v1/responses vetoes a banned model and does not call upstream', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    const app = await createApp();
    const res = await app.request('/api/aletheia/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'x-ai/grok-4', input: 'hello' }),
    });
    expect(res.status).toBe(403);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe('VETO_BANNED_PROVIDER');
    const forwarded = fetchSpy.mock.calls.filter((call) => String(call[0]).includes('/responses'));
    expect(forwarded).toHaveLength(0);
  });

  it('POST /api/aletheia/v1/responses forwards the Responses body to OpenRouter /responses', async () => {
    let capturedUrl = '';
    let capturedBody: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: 'resp_test',
          object: 'response',
          model: 'xiaomi/mimo-v2.6-pro',
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'pong' }] }],
          usage: { input_tokens: 4, output_tokens: 1, total_tokens: 5 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const app = await createApp();
    const res = await app.request('/api/aletheia/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer aletheia-local-owner' },
      body: JSON.stringify({
        model: 'xiaomi/mimo-v2.6-pro',
        input: 'Reply with the single word pong.',
        stream: false,
      }),
    });
    expect(res.status).toBe(200);
    expect(capturedUrl).toBe('https://openrouter.ai/api/v1/responses');
    expect(capturedBody?.model).toBe('xiaomi/mimo-v2.6-pro');
    expect(capturedBody?.input).toBe('Reply with the single word pong.');
    expect(res.headers.get('X-Aletheia-Model')).toBe('xiaomi/mimo-v2.6-pro');
    const json = (await res.json()) as { object: string };
    expect(json.object).toBe('response');
  });

  it('POST /api/aletheia/v1/responses names an unknown previous_response_id and does not call upstream', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    const app = await createApp();
    const res = await app.request('/api/aletheia/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer aletheia-local-owner' },
      body: JSON.stringify({
        model: 'xiaomi/mimo-v2.6-pro',
        input: 'hello',
        previous_response_id: 'resp_missing_example',
      }),
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: { message: string; code: string } };
    expect(json.error.code).toBe('UNKNOWN_PREVIOUS_RESPONSE_ID');
    expect(json.error.message).toContain('resp_missing_example');
    const forwarded = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter((call) => String(call[0]).includes('/responses'));
    expect(forwarded).toHaveLength(0);
  });

  it('POST /api/aletheia/v1/responses merges a stored turn and drops previous_response_id', async () => {
    const calls: Array<Record<string, unknown>> = [];
    let n = 0;
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/responses')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      calls.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      n += 1;
      const text = n === 1 ? 'stored NEXUS-KELP-441' : 'NEXUS-KELP-441';
      return new Response(
        JSON.stringify({
          id: n === 1 ? 'resp_turn_one' : 'resp_turn_two',
          object: 'response',
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
          usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const app = await createApp();
    const first = await app.request('/api/aletheia/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer aletheia-local-owner' },
      body: JSON.stringify({
        model: 'xiaomi/mimo-v2.6-pro',
        input: 'Remember NEXUS-KELP-441',
        stream: false,
      }),
    });
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { id: string };
    expect(firstJson.id).toBe('resp_turn_one');

    const second = await app.request('/api/aletheia/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer aletheia-local-owner' },
      body: JSON.stringify({
        model: 'xiaomi/mimo-v2.6-pro',
        previous_response_id: 'resp_turn_one',
        input: 'What token?',
        stream: false,
      }),
    });
    expect(second.status).toBe(200);
    expect(calls[0]?.input).toBe('Remember NEXUS-KELP-441');
    expect(calls[0]?.previous_response_id).toBeUndefined();
    expect(calls[1]?.previous_response_id).toBeUndefined();
    const merged = JSON.stringify(calls[1]?.input);
    expect(merged).toContain('Remember NEXUS-KELP-441');
    expect(merged).toContain('stored NEXUS-KELP-441');
    expect(merged).toContain('What token?');
  });

  it('expires a stored previous_response_id', () => {
    clearResponseChain();
    rememberResponseChain({ id: 'resp_old', input: 'alpha', output: 'beta', now: 0, ttlMs: 1_000 });
    const miss = recallResponseChain('resp_old', 1_000);
    expect(miss.ok).toBe(false);
    if (!miss.ok) {
      expect(miss.id).toBe('resp_old');
      expect(miss.reason).toBe('expired');
    }
    expect(RESPONSE_CHAIN_TTL_MS).toBe(30 * 60 * 1000);
    const merged = mergeChainedInput('Remember NEXUS-KELP-441', 'stored NEXUS-KELP-441', 'What token?');
    expect(JSON.stringify(merged)).toContain('NEXUS-KELP-441');
  });

  it('defaults talk-tier qwen4 requests to reasoning effort none unless explicitly set, leaving deep tier intact', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/models')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      capturedBodies.push(parsed);
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-talk',
          object: 'chat.completion',
          model: String(parsed.model),
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.0001 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const app = await createApp();
    const talkDefaultRes = await app.request('/api/aletheia/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'qwen/qwen4-35b-a3b',
        messages: [{ role: 'user', content: 'Quick check' }],
      }),
    });
    expect(talkDefaultRes.status).toBe(200);

    const talkExplicitRes = await app.request('/api/aletheia/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'qwen/qwen4-35b-a3b',
        reasoning: { effort: 'low' },
        messages: [{ role: 'user', content: 'Explicit reasoning' }],
      }),
    });
    expect(talkExplicitRes.status).toBe(200);

    const deepRes = await app.request('/api/aletheia/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'z-ai/glm-5.3-prime',
        messages: [{ role: 'user', content: 'Deep check' }],
      }),
    });
    expect(deepRes.status).toBe(200);

    expect(capturedBodies).toHaveLength(3);
    expect(capturedBodies[0]?.reasoning).toEqual({ effort: 'none', exclude: true });
    expect(capturedBodies[1]?.reasoning).toEqual({ effort: 'low' });
    expect(capturedBodies[2]?.reasoning).toBeUndefined();
  });

});
