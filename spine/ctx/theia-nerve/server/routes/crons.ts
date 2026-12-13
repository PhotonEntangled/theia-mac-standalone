import { Hono } from 'hono';
import { rateLimitGeneral } from '../middleware/rate-limit.js';

const app = new Hono();

app.get('/api/crons', rateLimitGeneral, (c) => c.json({ ok: true, jobs: [] }));
app.post('/api/crons', rateLimitGeneral, (c) => c.json({ ok: false, error: 'Crons managed via systemd timers on aletheia-server' }, 501));
app.get('/api/crons/:id/runs', rateLimitGeneral, (c) => c.json({ ok: true, runs: [] }));

export default app;
