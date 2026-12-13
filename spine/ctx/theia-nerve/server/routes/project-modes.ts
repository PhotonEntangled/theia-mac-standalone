import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { config, SESSION_COOKIE_NAME } from '../lib/config.js';
import { createSession, verifySession } from '../lib/session.js';
import { LEGACY_PROJECT_MODE, QUOTE_MODE } from '../lib/aletheia-project-modes.js';
import { quoteInput, TradiesQuotes } from '../lib/tradies-quotes.js';
import { rateLimitAuth, rateLimitGeneral } from '../middleware/rate-limit.js';
import { verifyOperatorPassword } from './auth.js';

const scopeCookie = `nerve_project_operator_${config.port}`;
const scopeKey = randomBytes(32).toString('hex');
const scopedPath = `/api/project-modes/${QUOTE_MODE.id}`;

export function createProjectModeRoutes(quotes: TradiesQuotes, authorize: (c: Context) => boolean) {
  const app = new Hono();
  app.get('/api/project-modes', c => c.json({ modes: [{ id: LEGACY_PROJECT_MODE, revision: 1, title: 'Operator workspace' }, QUOTE_MODE] }));
  app.use('/api/project-modes/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const mode = c.req.param('mode') ?? c.req.path.split('/')[3];
    if (mode !== QUOTE_MODE.id || (c.req.header('x-aletheia-mode') ?? mode) !== mode) return c.notFound();
    if (!authorize(c)) return c.json({ error: 'Project operator sign-in required' }, 401);
    if (c.req.method === 'POST' && (c.req.header('x-aletheia-mode') !== QUOTE_MODE.id || !c.req.header('content-type')?.startsWith('application/json'))) return c.json({ error: 'Scoped JSON request required' }, 415);
    await next();
  });
  app.get(`${scopedPath}/board`, rateLimitGeneral, c => c.json(quotes.list()));
  app.post(`${scopedPath}/intake`, rateLimitGeneral, async c => {
    const parsed = quoteInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Use a valid intake ID and a bounded redacted transcript without contact information.' }, 400);
    const { id, duplicate, conflict } = quotes.submit(parsed.data);
    if (conflict) return c.json({ error: 'Intake ID already belongs to different evidence' }, 409);
    return c.json({ id, duplicate }, duplicate ? 200 : 202);
  });
  const id = (c: Context) => z.uuid().safeParse(c.req.param('id'));
  app.get(`${scopedPath}/evidence/:id`, rateLimitGeneral, c => {
    const key = id(c);
    const evidence = key.success && quotes.evidence(key.data);
    return evidence ? c.json(evidence) : c.notFound();
  });
  app.get(`${scopedPath}/artifacts/:id`, rateLimitGeneral, c => {
    const key = id(c);
    const artifact = key.success && quotes.artifact(key.data);
    if (!artifact) return c.notFound();
    c.header('Content-Type', 'application/pdf');
    c.header('Content-Disposition', `attachment; filename="quote-draft-${key.data}.pdf"`);
    return c.body(new Uint8Array(artifact));
  });
  app.post(`${scopedPath}/accept/:id`, rateLimitGeneral, async c => {
    const key = id(c);
    if (!key.success) return c.notFound();
    const body = z.strictObject({ digest: z.string().regex(/^[a-f0-9]{64}$/) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Exact draft digest required' }, 400);
    const result = quotes.accept(key.data, body.data.digest);
    if (result === 'missing') return c.notFound();
    if (result !== 'accepted') return c.json({ error: 'Draft not verified or digest changed' }, 409);
    return c.json({ status: 'Verified', sent: false });
  });
  return app;
}

const app = new Hono();
app.post('/api/project-mode-login', rateLimitAuth, async c => {
  c.header('Cache-Control', 'no-store');
  const body = z.strictObject({ password: z.string().min(1).max(2048) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success || !(await verifyOperatorPassword(body.data.password))) return c.json({ error: 'Invalid operator credentials' }, 401);
  setCookie(c, scopeCookie, createSession(scopeKey, config.sessionTtlMs), {
    httpOnly: true, sameSite: 'Strict', secure: c.req.url.startsWith('https') || c.req.header('x-forwarded-proto') === 'https',
    path: '/api/project-modes', maxAge: Math.floor(config.sessionTtlMs / 1000),
  });
  return c.json({ ok: true });
});
const storeDir = path.join(process.env.NERVE_DATA_DIR || path.join(os.homedir(), '.nerve'), 'project-modes-private', QUOTE_MODE.id);
app.route('/', createProjectModeRoutes(new TradiesQuotes(storeDir), c => {
  const cookie = getCookie(c, config.auth ? SESSION_COOKIE_NAME : scopeCookie);
  return Boolean(cookie && verifySession(cookie, config.auth ? config.sessionSecret : scopeKey));
}));
export default app;
