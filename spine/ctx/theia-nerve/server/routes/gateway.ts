/**
 * Gateway API Routes — Aletheia / durable-pi OpenRouter Adapter.
 * Permanent Grok/xAI ban enforced across models list and session patch.
 */

import { Hono } from 'hono';
import { z } from 'zod';
import {
  ALETHEIA_MODELS,
  assertNoGrok,
  getOrCreateSession,
  handleAletheiaRpc,
  probeDurablePi,
} from '../lib/aletheia-gateway.js';
import { rateLimitGeneral, rateLimitRestart } from '../middleware/rate-limit.js';

const app = new Hono();

export const MODEL_LIST_TIMEOUT_MS = 15_000;

export interface GatewayModelInfo {
  id: string;
  label: string;
  provider: string;
  alias?: string;
  configured: true;
  role: 'primary' | 'fallback' | 'allowed';
}

app.get('/api/gateway/models', rateLimitGeneral, (c) => {
  return c.json({
    models: ALETHEIA_MODELS.map((m) => ({
      id: m.id,
      label: m.label,
      provider: m.provider,
      configured: true,
      role: m.role,
    })),
    error: null,
    source: 'aletheia-durable-pi',
    grokProhibited: true,
  });
});

app.get('/api/gateway/session-info', rateLimitGeneral, (c) => {
  const sessionKey = c.req.query('sessionKey')?.trim() || 'agent:main:main';
  const sess = getOrCreateSession(sessionKey);
  return c.json({
    model: sess.model,
    thinking: sess.thinking,
  });
});

const sessionPatchSchema = z.object({
  sessionKey: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  thinkingLevel: z.string().max(50).nullable().optional(),
});

app.post('/api/gateway/session-patch', rateLimitGeneral, async (c) => {
  let body: z.infer<typeof sessionPatchSchema>;
  try {
    const raw = await c.req.json();
    const parsed = sessionPatchSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues[0]?.message || 'Invalid body' }, 400);
    }
    body = parsed.data;
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  try {
    if (body.model) assertNoGrok(body.model);
    const key = body.sessionKey?.trim() || 'agent:main:main';
    await handleAletheiaRpc('sessions.patch', {
      key,
      ...(body.model ? { model: body.model } : {}),
      ...(body.thinkingLevel !== undefined ? { thinkingLevel: body.thinkingLevel } : {}),
    });
    const sess = getOrCreateSession(key);
    return c.json({ ok: true, model: sess.model, thinking: sess.thinking });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = msg.includes('VETO_GROK_PROVIDER') ? 400 : 502;
    return c.json({ ok: false, error: msg }, status);
  }
});

app.post('/api/gateway/restart', rateLimitRestart, async (c) => {
  const alive = await probeDurablePi();
  return c.json({
    ok: alive,
    output: alive
      ? 'Aletheia durable-pi backend (127.0.0.1:4780) is healthy.'
      : 'durable-pi backend is currently unreachable.',
  }, alive ? 200 : 503);
});

export default app;
