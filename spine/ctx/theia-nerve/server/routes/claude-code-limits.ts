import { Hono } from 'hono';
import { rateLimitGeneral } from '../middleware/rate-limit.js';

const app = new Hono();
app.get('/api/claude-code-limits', rateLimitGeneral, (c) => c.json({ available: false }));
export default app;
