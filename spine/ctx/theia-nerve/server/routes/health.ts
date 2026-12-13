import { Hono } from 'hono';
import {
  DEBBY_VOICE_URL,
  getTalkModel,
  getDeepModel,
  getWorkerModel,
  probeDurablePi,
} from '../lib/aletheia-gateway.js';
import { getMaskedOpenRouterKey } from '../lib/openrouter-pricing.js';

const app = new Hono();

app.get('/health', async (c) => {
  const dpiOk = await probeDurablePi();
  let voiceOk = false;
  try {
    const r = await fetch(`${DEBBY_VOICE_URL}/api/health`, { signal: AbortSignal.timeout(2000) });
    voiceOk = r.ok;
  } catch {
    voiceOk = false;
  }
  return c.json({
    status: 'ok',
    uptime: process.uptime(),
    gateway: dpiOk ? 'ok' : 'unreachable',
    durablePi: dpiOk ? 'ok' : 'unreachable',
    voiceGpu: voiceOk ? 'ok' : 'unreachable',
    talkModel: getTalkModel(),
    deepModel: getDeepModel(),
    coordinatorModel: getDeepModel(),
    workerModel: getWorkerModel(),
    openRouterKeyMasked: getMaskedOpenRouterKey(),
    grokProhibited: true,
    claudeProhibited: true,
  });
});

export default app;
