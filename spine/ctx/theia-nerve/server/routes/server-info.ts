import { Hono } from 'hono';
import { config } from '../lib/config.js';
import { getAletheiaStartedAt, ALETHEIA_PROMPTS_DIR } from '../lib/aletheia-gateway.js';
import { rateLimitGeneral } from '../middleware/rate-limit.js';

const app = new Hono();

app.get('/api/server-info', rateLimitGeneral, (c) => {
  return c.json({
    serverTime: Date.now(),
    gatewayStartedAt: getAletheiaStartedAt(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Pacific/Auckland',
    agentName: config.agentName || 'THEIA',
    workspaceRoot: ALETHEIA_PROMPTS_DIR,
  });
});

export default app;
