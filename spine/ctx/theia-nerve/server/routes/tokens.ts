import { Hono } from 'hono';
import { getAletheiaUsage } from '../lib/aletheia-gateway.js';
import { rateLimitGeneral } from '../middleware/rate-limit.js';

const app = new Hono();

app.get('/api/tokens', rateLimitGeneral, (c) => {
  const u = getAletheiaUsage();
  return c.json({
    ...u,
    persistent: {
      totalInput: u.totalInput,
      totalOutput: u.totalOutput,
      totalCost: u.totalCost,
      lastUpdated: new Date(u.updatedAt).toISOString(),
    },
  });
});

export default app;
