import { Hono } from 'hono';
import { rateLimitGeneral } from '../middleware/rate-limit.js';

const app = new Hono();
app.get('/api/version/check', rateLimitGeneral, (c) => {
  return c.json({
    current: '2.0.0-theia',
    latest: '2.0.0-theia',
    source: 'local',
    updateAvailable: false,
  });
});

export default app;
