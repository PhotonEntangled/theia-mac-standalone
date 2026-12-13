/**
 * Phase 2 Jarvis V5 <-> Aletheia Server Routes:
 *   - GET  /api/aletheia/v1/models
 *   - POST /api/aletheia/v1/chat/completions  (OpenAI-compatible BYOK OpenRouter proxy)
 *   - POST /api/aletheia/v1/responses         (Codex Responses API forward to OpenRouter)
 *   - GET  /api/aletheia/video/status         (Read-only Kurzgesagt Video Studio telemetry)
 * @module
 */

import crypto from 'node:crypto';
import { Hono } from 'hono';
import {
  BudgetCapExceededError,
  checkSpendBudget,
  recordSpendUsd,
} from '../lib/aletheia-fault-tolerance.js';
import { appendTheiaDevLog, type ResolvedTier } from '../lib/aletheia-harness.js';
import {
  VetoBannedProviderError,
  buildUpstreamChatPayload,
  extractToolCallNamesFromResponse,
  getPromotedProxyModels,
  resolveProxyModel,
} from '../lib/aletheia-openai-proxy.js';
import { getAletheiaVideoStatus } from '../lib/aletheia-video-status.js';
import {
  computeRealUsageCost,
  getOpenRouterApiKey,
  getOpenRouterBaseUrl,
} from '../lib/openrouter-pricing.js';
import { rateLimitGeneral } from '../middleware/rate-limit.js';
import {
  absorbResponseStreamEvent,
  createResponseStreamCapture,
  ensureResponseId,
  mergeChainedInput,
  previousResponseIdOf,
  recallResponseChain,
  rememberResponseChain,
  responseOutputOf,
} from '../lib/aletheia-response-chain.js';

const app = new Hono();

interface OpenRouterUsageShape {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  reasoning_tokens?: number;
  completion_tokens_details?: { reasoning_tokens?: number };
  cost?: number;
}

function toHarnessTier(tier: 'talk' | 'value' | 'deep' | 'vision'): ResolvedTier {
  if (tier === 'value') return 'value';
  if (tier === 'deep') return 'deep';
  return 'talk';
}

function recordProxyTelemetryAndSpend(params: {
  runId: string;
  sessionKey: string;
  resolvedModel: string;
  tier: 'talk' | 'value' | 'deep' | 'vision';
  latencyMs: number;
  usage?: OpenRouterUsageShape;
  toolsCalled: string[];
  error: string | null;
}): void {
  const real = params.usage
    ? computeRealUsageCost(params.resolvedModel, params.usage)
    : {
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        cost: 0,
      };

  if (real.cost > 0 || real.totalTokens > 0) {
    try {
      recordSpendUsd({
        amountUsd: real.cost,
        model: params.resolvedModel,
        runId: params.runId,
        sessionKey: params.sessionKey,
      });
    } catch {
      // non-fatal ledger write failure
    }
  }

  appendTheiaDevLog({
    timestamp: new Date().toISOString(),
    sessionKey: params.sessionKey,
    runId: params.runId,
    mode: params.tier === 'deep' ? 'deep' : 'talk',
    escalatedTier: toHarnessTier(params.tier),
    escalated: params.tier === 'deep',
    model: params.resolvedModel,
    toolsCalled: params.toolsCalled,
    latencyMs: params.latencyMs,
    costUsd: real.cost,
    promptTokens: real.promptTokens,
    completionTokens: real.completionTokens,
    reasoningTokens: real.reasoningTokens,
    strippedActionCount: 0,
    error: params.error,
  });
}

// ── GET /api/aletheia/v1/models ──────────────────────────────────────

app.get('/api/aletheia/v1/models', rateLimitGeneral, (c) => {
  return c.json({
    object: 'list',
    data: getPromotedProxyModels(),
  });
});

// ── POST /api/aletheia/v1/chat/completions ───────────────────────────

app.post('/api/aletheia/v1/chat/completions', rateLimitGeneral, async (c) => {
  const startedAt = Date.now();
  const runId =
    c.req.header('x-aletheia-run-id')?.trim() || `proxy-${crypto.randomUUID().slice(0, 12)}`;
  const sessionKey = c.req.header('x-aletheia-session-key')?.trim() || 'jarvis-proxy';

  let rawBody: Record<string, unknown>;
  try {
    const parsed = (await c.req.json()) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return c.json(
        {
          error: {
            message: 'Request body must be a JSON object.',
            type: 'invalid_request_error',
            code: 'INVALID_REQUEST',
          },
        },
        400,
      );
    }
    rawBody = parsed as Record<string, unknown>;
  } catch {
    return c.json(
      {
        error: {
          message: 'Invalid JSON request body.',
          type: 'invalid_request_error',
          code: 'INVALID_JSON',
        },
      },
      400,
    );
  }

  if (!Array.isArray(rawBody.messages) || rawBody.messages.length === 0) {
    return c.json(
      {
        error: {
          message: 'Field "messages" must be a non-empty array.',
          type: 'invalid_request_error',
          code: 'MISSING_MESSAGES',
        },
      },
      400,
    );
  }

  // 1. Model resolution + permanent Grok/xAI & Claude/Anthropic veto
  let resolved;
  try {
    const requestedModel = typeof rawBody.model === 'string' ? rawBody.model : undefined;
    resolved = resolveProxyModel(requestedModel, rawBody.messages);
  } catch (err) {
    if (err instanceof VetoBannedProviderError) {
      appendTheiaDevLog({
        timestamp: new Date().toISOString(),
        sessionKey,
        runId,
        mode: 'talk',
        escalatedTier: 'talk',
        escalated: false,
        model: err.requestedModel,
        toolsCalled: [],
        latencyMs: Date.now() - startedAt,
        costUsd: 0,
        strippedActionCount: 0,
        error: err.message,
      });
      return c.json(
        {
          error: {
            message: err.message,
            type: 'veto_banned_provider',
            code: err.code,
          },
          code: err.code,
        },
        403,
      );
    }
    return c.json(
      {
        error: {
          message: (err as Error).message || 'Model rejected.',
          type: 'invalid_request_error',
          code: 'MODEL_REJECTED',
        },
      },
      400,
    );
  }

  // 2. Daily & per-run USD spend circuit breaker
  const runSpendHeader = Number(c.req.header('x-aletheia-run-spend-usd') ?? '');
  const runSpendUsd =
    Number.isFinite(runSpendHeader) && runSpendHeader >= 0 ? runSpendHeader : 0;

  try {
    checkSpendBudget({
      runSpendUsd,
      runId,
      sessionKey,
      model: resolved.resolvedModel,
    });
  } catch (err) {
    if (err instanceof BudgetCapExceededError) {
      return c.json(
        {
          error: {
            message: err.message,
            type: 'budget_cap_exceeded',
            code: err.code,
          },
          code: err.code,
          scope: err.scope,
          spentUsd: err.spentUsd,
          capUsd: err.capUsd,
        },
        429,
      );
    }
    throw err;
  }

  // 3. OpenRouter API key check (never log or expose key)
  const apiKey = getOpenRouterApiKey();
  if (!apiKey) {
    return c.json(
      {
        error: {
          message: 'OPENROUTER_API_KEY is not configured on aletheia-server.',
          type: 'service_unavailable',
          code: 'OPENROUTER_KEY_MISSING',
        },
      },
      503,
    );
  }

  // 4. Build sanitized OpenRouter request payload
  const upstreamPayload = buildUpstreamChatPayload(rawBody, resolved.resolvedModel, resolved.tier);
  const isStream = upstreamPayload.stream === true;
  const upstreamUrl = `${getOpenRouterBaseUrl()}/chat/completions`;
  const upstreamTimeoutMs = resolved.tier === 'deep' ? 240_000 : 120_000;
  const timeoutSignal = AbortSignal.timeout(upstreamTimeoutMs);
  const clientSignal = c.req.raw?.signal;
  const combinedSignal = clientSignal ? AbortSignal.any([clientSignal, timeoutSignal]) : timeoutSignal;
  const upstreamRequestInit: RequestInit = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'HTTP-Referer': 'https://theia.aletheia.local',
      'X-Title': 'Aletheia Jarvis BYOK Proxy',
    },
    body: JSON.stringify(upstreamPayload),
    signal: combinedSignal,
  };

  let upstreamRes: Response;
  try {
    try {
      upstreamRes = await fetch(upstreamUrl, upstreamRequestInit);
    } catch (firstErr) {
      if (clientSignal?.aborted || timeoutSignal.aborted) {
        throw firstErr;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (clientSignal?.aborted || timeoutSignal.aborted) {
        throw firstErr;
      }
      upstreamRes = await fetch(upstreamUrl, upstreamRequestInit);
    }
  } catch (err) {
    if (clientSignal?.aborted) {
      const abortMessage = 'Client closed connection before OpenRouter responded.';
      recordProxyTelemetryAndSpend({
        runId,
        sessionKey,
        resolvedModel: resolved.resolvedModel,
        tier: resolved.tier,
        latencyMs: Date.now() - startedAt,
        toolsCalled: [],
        error: abortMessage,
      });
      return c.json(
        {
          error: {
            message: abortMessage,
            type: 'client_aborted',
            code: 'CLIENT_ABORTED',
          },
        },
        408,
      );
    }
    const cause = (err as { cause?: { code?: string; message?: string } } | null)?.cause;
    const causeDetail = cause?.code ? ` [${cause.code}${cause.message ? `: ${cause.message}` : ''}]` : '';
    const message = `${(err as Error).message || 'Upstream OpenRouter request failed.'}${causeDetail}`;
    recordProxyTelemetryAndSpend({
      runId,
      sessionKey,
      resolvedModel: resolved.resolvedModel,
      tier: resolved.tier,
      latencyMs: Date.now() - startedAt,
      toolsCalled: [],
      error: message,
    });
    return c.json(
      {
        error: {
          message: `OpenRouter upstream error: ${message}`,
          type: 'upstream_error',
          code: 'OPENROUTER_FETCH_FAILED',
        },
      },
      502,
    );
  }

  if (!upstreamRes.ok) {
    const errText = await upstreamRes.text().catch(() => '');
    const status = upstreamRes.status >= 400 && upstreamRes.status <= 599 ? upstreamRes.status : 502;
    recordProxyTelemetryAndSpend({
      runId,
      sessionKey,
      resolvedModel: resolved.resolvedModel,
      tier: resolved.tier,
      latencyMs: Date.now() - startedAt,
      toolsCalled: [],
      error: `HTTP ${status}: ${errText.slice(0, 300)}`,
    });
    try {
      const parsedErr = JSON.parse(errText) as Record<string, unknown>;
      return c.json(parsedErr, status as 400 | 401 | 402 | 403 | 404 | 429 | 500 | 502 | 503);
    } catch {
      return c.json(
        {
          error: {
            message: errText.slice(0, 500) || `OpenRouter returned HTTP ${status}`,
            type: 'upstream_error',
            code: 'OPENROUTER_UPSTREAM_ERROR',
          },
        },
        status as 400 | 401 | 402 | 403 | 404 | 429 | 500 | 502 | 503,
      );
    }
  }

  // 5a. SSE Streaming path
  if (isStream && upstreamRes.body) {
    const decoder = new TextDecoder();
    let sseBuffer = '';
    let capturedUsage: OpenRouterUsageShape | undefined;
    const toolNames = new Set<string>();
    let finalized = false;

    const finalize = (error: string | null) => {
      if (finalized) return;
      finalized = true;
      recordProxyTelemetryAndSpend({
        runId,
        sessionKey,
        resolvedModel: resolved.resolvedModel,
        tier: resolved.tier,
        latencyMs: Date.now() - startedAt,
        usage: capturedUsage,
        toolsCalled: Array.from(toolNames),
        error,
      });
    };

    const parseSseLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') return;
      try {
        const chunk = JSON.parse(dataStr) as {
          usage?: OpenRouterUsageShape;
          choices?: Array<{
            delta?: {
              tool_calls?: Array<{ function?: { name?: string } }>;
            };
          }>;
        };
        if (chunk.usage && typeof chunk.usage === 'object') {
          capturedUsage = chunk.usage;
        }
        if (Array.isArray(chunk.choices)) {
          for (const choice of chunk.choices) {
            const tcs = choice?.delta?.tool_calls;
            if (!Array.isArray(tcs)) continue;
            for (const tc of tcs) {
              if (typeof tc?.function?.name === 'string' && tc.function.name.trim()) {
                toolNames.add(tc.function.name.trim());
              }
            }
          }
        }
      } catch {
        // ignore partial/non-JSON SSE comments
      }
    };

    const tapStream = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        sseBuffer += decoder.decode(chunk, { stream: true });
        let newlineIdx = sseBuffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = sseBuffer.slice(0, newlineIdx);
          sseBuffer = sseBuffer.slice(newlineIdx + 1);
          parseSseLine(line);
          newlineIdx = sseBuffer.indexOf('\n');
        }
      },
      flush() {
        if (sseBuffer.trim()) {
          parseSseLine(sseBuffer);
        }
        finalize(null);
      },
    });

    const outStream = upstreamRes.body.pipeThrough(tapStream);
    return new Response(outStream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'X-Aletheia-Model': resolved.resolvedModel,
        'X-Aletheia-Tier': resolved.tier,
      },
    });
  }

  // 5b. Non-streaming JSON path
  let jsonPayload: Record<string, unknown>;
  try {
    jsonPayload = (await upstreamRes.json()) as Record<string, unknown>;
  } catch (err) {
    const message = `Invalid JSON from OpenRouter: ${(err as Error).message}`;
    recordProxyTelemetryAndSpend({
      runId,
      sessionKey,
      resolvedModel: resolved.resolvedModel,
      tier: resolved.tier,
      latencyMs: Date.now() - startedAt,
      toolsCalled: [],
      error: message,
    });
    return c.json(
      {
        error: {
          message,
          type: 'upstream_error',
          code: 'OPENROUTER_INVALID_JSON',
        },
      },
      502,
    );
  }

  const usage =
    jsonPayload.usage && typeof jsonPayload.usage === 'object'
      ? (jsonPayload.usage as OpenRouterUsageShape)
      : undefined;
  const toolsCalled = extractToolCallNamesFromResponse(jsonPayload);

  recordProxyTelemetryAndSpend({
    runId,
    sessionKey,
    resolvedModel: resolved.resolvedModel,
    tier: resolved.tier,
    latencyMs: Date.now() - startedAt,
    usage,
    toolsCalled,
    error: null,
  });

  c.header('X-Aletheia-Model', resolved.resolvedModel);
  c.header('X-Aletheia-Tier', resolved.tier);
  return c.json(jsonPayload, 200);
});


function responsesUsage(usage: unknown): OpenRouterUsageShape | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const row = usage as Record<string, unknown>;
  const num = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  const prompt = num(row.input_tokens) ?? num(row.prompt_tokens);
  const completion = num(row.output_tokens) ?? num(row.completion_tokens);
  const total = num(row.total_tokens) ?? ((prompt ?? 0) + (completion ?? 0));
  const cost = num(row.cost);
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: total,
    ...(cost === undefined ? {} : { cost }),
  };
}

function hasResponsesInput(body: Record<string, unknown>): boolean {
  const input = body.input;
  if (typeof input === 'string') return input.trim().length > 0;
  if (Array.isArray(input)) return input.length > 0;
  return false;
}

// ── POST /api/aletheia/v1/responses ──────────────────────────────────
// Codex 0.174 speaks only this path. OpenRouter already serves it; this
// route forwards the body after the same model veto and spend check as
// /chat/completions. The client bearer is not a credential here.

app.post('/api/aletheia/v1/responses', rateLimitGeneral, async (c) => {
  const startedAt = Date.now();
  const runId =
    c.req.header('x-aletheia-run-id')?.trim() || `proxy-${crypto.randomUUID().slice(0, 12)}`;
  const sessionKey = c.req.header('x-aletheia-session-key')?.trim() || 'jarvis-proxy';

  let rawBody: Record<string, unknown>;
  try {
    const parsed = (await c.req.json()) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return c.json(
        {
          error: {
            message: 'Request body must be a JSON object.',
            type: 'invalid_request_error',
            code: 'INVALID_REQUEST',
          },
        },
        400,
      );
    }
    rawBody = parsed as Record<string, unknown>;
  } catch {
    return c.json(
      {
        error: {
          message: 'Invalid JSON request body.',
          type: 'invalid_request_error',
          code: 'INVALID_JSON',
        },
      },
      400,
    );
  }

  if (!hasResponsesInput(rawBody)) {
    return c.json(
      {
        error: {
          message: 'Field "input" must be a non-empty string or array.',
          type: 'invalid_request_error',
          code: 'MISSING_INPUT',
        },
      },
      400,
    );
  }

  let resolved;
  try {
    const requestedModel = typeof rawBody.model === 'string' ? rawBody.model : undefined;
    resolved = resolveProxyModel(requestedModel, rawBody.input);
  } catch (err) {
    if (err instanceof VetoBannedProviderError) {
      appendTheiaDevLog({
        timestamp: new Date().toISOString(),
        sessionKey,
        runId,
        mode: 'talk',
        escalatedTier: 'talk',
        escalated: false,
        model: err.requestedModel,
        toolsCalled: [],
        latencyMs: Date.now() - startedAt,
        costUsd: 0,
        strippedActionCount: 0,
        error: err.message,
      });
      return c.json(
        {
          error: {
            message: err.message,
            type: 'veto_banned_provider',
            code: err.code,
          },
          code: err.code,
        },
        403,
      );
    }
    return c.json(
      {
        error: {
          message: (err as Error).message || 'Model rejected.',
          type: 'invalid_request_error',
          code: 'MODEL_REJECTED',
        },
      },
      400,
    );
  }

  const runSpendHeader = Number(c.req.header('x-aletheia-run-spend-usd') ?? '');
  const runSpendUsd =
    Number.isFinite(runSpendHeader) && runSpendHeader >= 0 ? runSpendHeader : 0;

  try {
    checkSpendBudget({
      runSpendUsd,
      runId,
      sessionKey,
      model: resolved.resolvedModel,
    });
  } catch (err) {
    if (err instanceof BudgetCapExceededError) {
      return c.json(
        {
          error: {
            message: err.message,
            type: 'budget_cap_exceeded',
            code: err.code,
          },
          code: err.code,
          scope: err.scope,
          spentUsd: err.spentUsd,
          capUsd: err.capUsd,
        },
        429,
      );
    }
    throw err;
  }

  const apiKey = getOpenRouterApiKey();
  if (!apiKey) {
    return c.json(
      {
        error: {
          message: 'OPENROUTER_API_KEY is not configured on aletheia-server.',
          type: 'service_unavailable',
          code: 'OPENROUTER_KEY_MISSING',
        },
      },
      503,
    );
  }

  const previousId = previousResponseIdOf(rawBody);
  let chainedInput: unknown = rawBody.input;
  if (previousId) {
    const recalled = recallResponseChain(previousId);
    if (!recalled.ok) {
      return c.json(
        {
          error: {
            message: `Unknown or expired previous_response_id: ${previousId}`,
            type: 'invalid_request_error',
            code: 'UNKNOWN_PREVIOUS_RESPONSE_ID',
            param: 'previous_response_id',
          },
        },
        400,
      );
    }
    chainedInput = mergeChainedInput(recalled.record.input, recalled.record.output, rawBody.input);
  }

  const upstreamPayload: Record<string, unknown> = {
    ...rawBody,
    model: resolved.resolvedModel,
    input: chainedInput,
  };
  delete upstreamPayload.previous_response_id;
  const isStream = upstreamPayload.stream === true;
  const upstreamUrl = `${getOpenRouterBaseUrl()}/responses`;

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(upstreamUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://theia.aletheia.local',
        'X-Title': 'Aletheia Jarvis BYOK Proxy',
      },
      body: JSON.stringify(upstreamPayload),
      signal: c.req.raw.signal,
    });
  } catch (err) {
    const message = (err as Error).message || 'Upstream OpenRouter request failed.';
    recordProxyTelemetryAndSpend({
      runId,
      sessionKey,
      resolvedModel: resolved.resolvedModel,
      tier: resolved.tier,
      latencyMs: Date.now() - startedAt,
      toolsCalled: [],
      error: message,
    });
    return c.json(
      {
        error: {
          message: `OpenRouter upstream error: ${message}`,
          type: 'upstream_error',
          code: 'OPENROUTER_FETCH_FAILED',
        },
      },
      502,
    );
  }

  if (!upstreamRes.ok) {
    const errText = await upstreamRes.text().catch(() => '');
    const status = upstreamRes.status >= 400 && upstreamRes.status <= 599 ? upstreamRes.status : 502;
    recordProxyTelemetryAndSpend({
      runId,
      sessionKey,
      resolvedModel: resolved.resolvedModel,
      tier: resolved.tier,
      latencyMs: Date.now() - startedAt,
      toolsCalled: [],
      error: `HTTP ${status}: ${errText.slice(0, 300)}`,
    });
    try {
      const parsedErr = JSON.parse(errText) as Record<string, unknown>;
      return c.json(parsedErr, status as 400 | 401 | 402 | 403 | 404 | 429 | 500 | 502 | 503);
    } catch {
      return c.json(
        {
          error: {
            message: errText.slice(0, 500) || `OpenRouter returned HTTP ${status}`,
            type: 'upstream_error',
            code: 'OPENROUTER_UPSTREAM_ERROR',
          },
        },
        status as 400 | 401 | 402 | 403 | 404 | 429 | 500 | 502 | 503,
      );
    }
  }

  if (isStream && upstreamRes.body) {
    const decoder = new TextDecoder();
    let sseBuffer = '';
    let capturedUsage: OpenRouterUsageShape | undefined;
    const streamCapture = createResponseStreamCapture();
    let finalized = false;
    const finalize = (error: string | null) => {
      if (finalized) return;
      finalized = true;
      if (!error && streamCapture.id) {
        rememberResponseChain({
          id: streamCapture.id,
          input: upstreamPayload.input,
          output: streamCapture.output ?? streamCapture.text,
        });
      }
      recordProxyTelemetryAndSpend({
        runId,
        sessionKey,
        resolvedModel: resolved.resolvedModel,
        tier: resolved.tier,
        latencyMs: Date.now() - startedAt,
        usage: capturedUsage,
        toolsCalled: [],
        error,
      });
    };
    const parseSseLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') return;
      try {
        const chunk = JSON.parse(dataStr) as {
          type?: string;
          response?: { usage?: unknown };
          usage?: unknown;
        };
        absorbResponseStreamEvent(streamCapture, chunk);
        const usage = chunk.response?.usage ?? chunk.usage;
        const mapped = responsesUsage(usage);
        if (mapped) capturedUsage = mapped;
      } catch {
        // ignore partial SSE
      }
    };
    const tapStream = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        sseBuffer += decoder.decode(chunk, { stream: true });
        let newlineIdx = sseBuffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = sseBuffer.slice(0, newlineIdx);
          sseBuffer = sseBuffer.slice(newlineIdx + 1);
          parseSseLine(line);
          newlineIdx = sseBuffer.indexOf('\n');
        }
      },
      flush() {
        if (sseBuffer.trim()) parseSseLine(sseBuffer);
        finalize(null);
      },
    });
    return new Response(upstreamRes.body.pipeThrough(tapStream), {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'X-Aletheia-Model': resolved.resolvedModel,
        'X-Aletheia-Tier': resolved.tier,
      },
    });
  }

  let jsonPayload: Record<string, unknown>;
  try {
    jsonPayload = (await upstreamRes.json()) as Record<string, unknown>;
  } catch (err) {
    const message = `Invalid JSON from OpenRouter: ${(err as Error).message}`;
    recordProxyTelemetryAndSpend({
      runId,
      sessionKey,
      resolvedModel: resolved.resolvedModel,
      tier: resolved.tier,
      latencyMs: Date.now() - startedAt,
      toolsCalled: [],
      error: message,
    });
    return c.json(
      {
        error: {
          message,
          type: 'upstream_error',
          code: 'OPENROUTER_INVALID_JSON',
        },
      },
      502,
    );
  }

  const responseId = ensureResponseId(jsonPayload);
  rememberResponseChain({
    id: responseId,
    input: upstreamPayload.input,
    output: responseOutputOf(jsonPayload),
  });

  recordProxyTelemetryAndSpend({
    runId,
    sessionKey,
    resolvedModel: resolved.resolvedModel,
    tier: resolved.tier,
    latencyMs: Date.now() - startedAt,
    usage: responsesUsage(jsonPayload.usage),
    toolsCalled: [],
    error: null,
  });

  c.header('X-Aletheia-Model', resolved.resolvedModel);
  c.header('X-Aletheia-Tier', resolved.tier);
  return c.json(jsonPayload, 200);
});

// ── GET /api/aletheia/video/status ───────────────────────────────────

app.get('/api/aletheia/video/status', rateLimitGeneral, (c) => {
  return c.json(getAletheiaVideoStatus(), 200);
});

export default app;
