import { Hono } from 'hono';
import { rateLimitGeneral } from '../middleware/rate-limit.js';

const app = new Hono();
app.get('/api/codex-limits', rateLimitGeneral, (c) => c.json({ available: false }));
export default app;
