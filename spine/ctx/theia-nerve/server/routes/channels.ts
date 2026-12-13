import { Hono } from 'hono';
import { rateLimitGeneral } from '../middleware/rate-limit.js';

const app = new Hono();
app.get('/api/channels', rateLimitGeneral, (c) => c.json({ channels: [] }));

export default app;
