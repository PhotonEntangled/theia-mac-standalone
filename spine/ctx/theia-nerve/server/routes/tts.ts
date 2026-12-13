/**
 * POST /api/tts — Text-to-speech synthesis routed to debby-voice (Kokoro-82M fp16 CUDA on 127.0.0.1:30191).
 */

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import crypto from 'node:crypto';
import { getTTSConfig, updateTTSConfig } from '../lib/tts-config.js';
import { getTtsCache, setTtsCache } from '../services/tts-cache.js';
import { DEBBY_VOICE_URL } from '../lib/aletheia-gateway.js';
import { rateLimitTTS, rateLimitGeneral } from '../middleware/rate-limit.js';

const app = new Hono();
const MAX_TEXT_LENGTH = 5000;
/** Kokoro synthesis time scales with input length. A fixed 30s cap aborted long
 * wavs mid-write (13.1 MB = ~274s of audio at 24 kHz mono), returning 500 while
 * Kokoro was still writing, so nothing played. Scale with text size, capped. */
function ttsTimeoutMs(text: string): number {
  return Math.min(240_000, 30_000 + text.length * 30);
}

const ttsSchema = z.object({
  text: z
    .string()
    .min(1, 'Text is required')
    .max(MAX_TEXT_LENGTH, `Text too long (max ${MAX_TEXT_LENGTH} chars)`)
    .refine((s) => s.trim().length > 0, 'Text cannot be empty or whitespace'),
  voice: z.string().optional(),
  provider: z.enum(['openai', 'replicate', 'qwen', 'edge', 'xiaomi', 'kokoro']).optional(),
  model: z.string().optional(),
});

function audioResponse(buf: Buffer, contentType = 'audio/wav'): Response {
  return new Response(new Uint8Array(buf), {
    status: 200,
    headers: { 'Content-Type': contentType },
  });
}

app.post(
  '/api/tts',
  rateLimitTTS,
  zValidator('json', ttsSchema, (result, c) => {
    if (!result.success) {
      return c.text(result.error.issues[0]?.message || 'Invalid request', 400);
    }
  }),
  async (c) => {
    try {
      const { text, voice: rawVoice } = c.req.valid('json');
      const voice = rawVoice && /^[a-z]{2}_[a-z0-9_]+$/i.test(rawVoice) ? rawVoice : 'af_heart';
      const hash = crypto.createHash('md5').update(`kokoro:${voice}:${text}`).digest('hex');

      const cached = getTtsCache(hash);
      if (cached) {
        return audioResponse(cached, 'audio/wav');
      }

      const resp = await fetch(`${DEBBY_VOICE_URL}/api/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice }),
        signal: AbortSignal.timeout(ttsTimeoutMs(text)),
      });

      if (!resp.ok) {
        const errText = await resp.text();
        return c.text(`Kokoro-82M TTS error: ${errText}`, 502);
      }

      const buf = Buffer.from(await resp.arrayBuffer());
      setTtsCache(hash, buf);
      return audioResponse(buf, 'audio/wav');
    } catch (err) {
      console.error('[tts] error:', (err as Error).message || err);
      return c.text('TTS failed', 500);
    }
  },
);

app.get('/api/tts/config', rateLimitGeneral, (c) => {
  return c.json({
    ...getTTSConfig(),
    activeEngine: 'kokoro-82m-cuda',
    defaultVoice: 'af_heart',
  });
});

app.put('/api/tts/config', rateLimitGeneral, async (c) => {
  try {
    const patch = await c.req.json();
    const updated = updateTTSConfig(patch);
    return c.json(updated);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});

export default app;
