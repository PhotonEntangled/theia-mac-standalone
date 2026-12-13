/**
 * POST /api/transcribe — Audio transcription routed to debby-voice (Parakeet-TDT int8 CUDA on 127.0.0.1:30191).
 */

import { Hono } from 'hono';
import { config, updateConfig } from '../lib/config.js';
import { SUPPORTED_LANGUAGES } from '../lib/constants.js';
import { writeEnvKey } from '../lib/env-file.js';
import { DEBBY_VOICE_URL } from '../lib/aletheia-gateway.js';
import { rateLimitTranscribe, rateLimitGeneral } from '../middleware/rate-limit.js';

const MAX_FILE_SIZE = config.limits.transcribe;

const ALLOWED_AUDIO_TYPES = new Set([
  'audio/webm',
  'audio/mp3',
  'audio/mpeg',
  'audio/mp4',
  'audio/m4a',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
  'audio/flac',
  'audio/x-flac',
  'application/octet-stream',
]);

const app = new Hono();

app.post('/api/transcribe', rateLimitTranscribe, async (c) => {
  try {
    const body = await c.req.parseBody();
    const file = body['file'];

    if (!file || !(file instanceof File)) {
      return c.text('No file found in request', 400);
    }

    if (file.size > MAX_FILE_SIZE) {
      return c.text(`File too large (max ${MAX_FILE_SIZE / 1024 / 1024}MB)`, 413);
    }

    const baseType = (file.type || '').split(';')[0].trim().toLowerCase();
    if (baseType && !ALLOWED_AUDIO_TYPES.has(baseType)) {
      return c.text(`Unsupported audio format: ${file.type}`, 415);
    }

    const arrayBuf = await file.arrayBuffer();
    const filename = file.name || 'audio.webm';
    const form = new FormData();
    form.append('file', new Blob([arrayBuf], { type: baseType || 'audio/webm' }), filename);

    const resp = await fetch(`${DEBBY_VOICE_URL}/api/stt`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(30_000),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      return c.text(`Parakeet-TDT STT error: ${errText}`, 502);
    }

    const data = (await resp.json()) as { text?: string; stt_ms?: number; audio_duration_s?: number };
    return c.json({
      text: data.text ?? '',
      sttMs: data.stt_ms ?? 0,
      audioDurationS: data.audio_duration_s ?? 0,
      provider: 'parakeet-tdt-cuda',
    });
  } catch (err) {
    console.error('[transcribe] error:', (err as Error).message || err);
    return c.text('Transcription failed', 500);
  }
});

app.get('/api/transcribe/config', (c) => {
  return c.json({
    provider: 'local',
    model: 'parakeet-tdt-0.6b-v2',
    language: config.language,
    modelReady: true,
    openaiKeySet: false,
    replicateKeySet: false,
    hasGpu: true,
    availableModels: {
      'parakeet-tdt-0.6b-v2': { size: 'GTX 1050 CUDA int8', ready: true, multilingual: false },
    },
    download: null,
  });
});

app.put('/api/transcribe/config', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json()) as { language?: string };
    const messages: string[] = [];
    if (body.language !== undefined) {
      if (!SUPPORTED_LANGUAGES.find((l) => l.code === body.language)) {
        return c.text(`Unsupported language: ${body.language}`, 400);
      }
      updateConfig('language', body.language);
      await writeEnvKey('NERVE_LANGUAGE', body.language).catch(() => {});
      messages.push(`Language set to ${body.language}`);
    }
    return c.json({
      ok: true,
      provider: 'local',
      model: 'parakeet-tdt-0.6b-v2',
      language: config.language,
      modelReady: true,
      message: messages.join('; ') || 'Parakeet-TDT CUDA active',
    });
  } catch {
    return c.text('Invalid config update', 400);
  }
});


app.get('/api/language', (c) => {
  return c.json({
    language: config.language,
    supported: SUPPORTED_LANGUAGES,
  });
});

app.put('/api/language', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json()) as { language?: string };
    const lang = body.language || 'en';
    if (!SUPPORTED_LANGUAGES.find((l) => l.code === lang)) {
      return c.json({ ok: false, error: `Unsupported language: ${lang}` }, 400);
    }
    updateConfig('language', lang);
    await writeEnvKey('NERVE_LANGUAGE', lang).catch(() => {});
    return c.json({ ok: true, language: config.language });
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
  }
});

app.get('/api/language/support', (c) => {
  return c.json({
    language: config.language,
    stt: { supported: true, provider: 'parakeet-tdt-0.6b-v2' },
    tts: { supported: true, provider: 'kokoro-82m-cuda' },
  });
});

export default app;
