import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createRegistry, DEFAULT_COMPACTION_POLICY, Harness, watchEvents } from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { ApprovalBroker, type ApprovalDecision } from './approvals.js';
import {
  buildSessionModels,
  CURATED_MODEL_IDS,
  isBannedModel,
  mapEffortToThinking,
  resolveModelSpec,
} from './models.js';
import { buildSafeWindowsEnv, createJarvisCodingExtension, renderSessionPlanMarkdown, type CodingPlanStep } from './tools.js';

const PORT = Number(process.env.JARVIS_DPI_PORT || 4781);
const HOST = '127.0.0.1';
const DATA_DIR = resolve(process.env.JARVIS_DPI_DATA_DIR || join(homedir(), '.jarvis-dpi-sidecar'));
const TOKEN = (process.env.JARVIS_DPI_TOKEN || '').trim();
const VERSION = 'durable-pi-1.0.3';

export function resolveWindowsBash(): string | undefined {
  if (process.platform !== 'win32') return undefined;
  const candidates = [
    process.env.JARVIS_DPI_BASH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ].filter((p): p is string => Boolean(p));
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

interface ActiveSession {
  id: string;
  cwd: string;
  modelId: string;
  harness: Harness;
  approvals: ApprovalBroker;
  planFilePath: string;
  planListeners: Set<(frame: unknown) => void>;
}

const activeSessions = new Map<string, ActiveSession>();

function requireBearer(req: Request, res: Response, next: NextFunction): void {
  if (!TOKEN) {
    next();
    return;
  }
  const header = req.headers.authorization || '';
  if (header === `Bearer ${TOKEN}`) {
    next();
    return;
  }
  res.status(401).json({ ok: false, error: 'Unauthorized sidecar request' });
}

function dbPathFor(sessionId: string): string {
  return join(DATA_DIR, 'sessions', sessionId, 'agent.sqlite');
}

function planPathFor(sessionId: string): string {
  return join(DATA_DIR, 'plans', `${sessionId}.plan.md`);
}

function sendSse(res: Response, frame: unknown): void {
  if (res.writableEnded) return;
  res.write(`data: ${JSON.stringify(frame)}\n\n`);
}

export async function createSidecarApp() {
  mkdirSync(join(DATA_DIR, 'sessions'), { recursive: true });
  const bashPath = resolveWindowsBash();
  const safeEnv = buildSafeWindowsEnv(process.env);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  app.get('/healthz', (_req, res) => {
    res.json({
      ok: true,
      engine: 'durable-pi',
      version: VERSION,
      pid: process.pid,
      bash: bashPath || 'system-default',
      models: CURATED_MODEL_IDS,
    });
  });

  app.use('/v1', requireBearer);

  app.post('/v1/sessions', async (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        cwd?: string;
        model?: string;
        effort?: string;
        systemPrompt?: string;
        compactAt?: number | null;
        fullAuto?: boolean;
        resumeSessionId?: string;
        llmBaseUrl?: string;
        llmApiKey?: string;
      };

      if (body.model && isBannedModel(body.model)) {
        res.status(400).json({ ok: false, error: `VETO_BANNED_PROVIDER: "${body.model}" is not allowed.` });
        return;
      }

      const cwd = resolve(String(body.cwd || process.cwd()));
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
        res.status(404).json({ ok: false, error: `Workspace directory does not exist: ${cwd}` });
        return;
      }

      const resumeId = typeof body.resumeSessionId === 'string' && /^[a-z0-9-]+$/i.test(body.resumeSessionId)
        ? body.resumeSessionId
        : undefined;
      if (resumeId && activeSessions.has(resumeId)) {
        const existing = activeSessions.get(resumeId)!;
        await existing.harness.close(ctx).catch(() => {});
        activeSessions.delete(resumeId);
      }

      const sessionId = resumeId || randomUUID();
      const sqliteFile = dbPathFor(sessionId);
      const existed = existsSync(sqliteFile);
      if (resumeId && !existed) {
        res.status(404).json({ ok: false, error: `Cannot resume missing session ${resumeId}` });
        return;
      }
      mkdirSync(join(DATA_DIR, 'sessions', sessionId), { recursive: true });

      const modelSpec = resolveModelSpec(body.model);
      const thinkingLevel = mapEffortToThinking(body.effort);
      const { models } = buildSessionModels({
        baseUrl: body.llmBaseUrl,
        apiKey: body.llmApiKey,
      });

      const approvals = new ApprovalBroker(body.fullAuto === true);
      const planFilePath = planPathFor(sessionId);
      const planListeners = new Set<(frame: unknown) => void>();
      const codingExt = createJarvisCodingExtension({
        cwd,
        systemPrompt: body.systemPrompt,
        approvals,
        safeEnv,
        planFilePath,
        onPlanUpdate: (steps, markdown, planPath) => {
          const frame = { type: 'plan_updated', steps, planPath, markdown };
          for (const listener of planListeners) listener(frame);
        },
      });
      const registry = createRegistry();
      registry.install(codingExt);

      const compactAt = typeof body.compactAt === 'number' && Number.isFinite(body.compactAt) && body.compactAt > 10_000
        ? Math.round(body.compactAt)
        : null;
      const compactionPolicy = compactAt
        ? {
            enabled: true,
            reserveTokens: Math.max(DEFAULT_COMPACTION_POLICY.reserveTokens, modelSpec.contextWindow - compactAt),
            keepRecentTokens: DEFAULT_COMPACTION_POLICY.keepRecentTokens,
            backgroundTokens: 0,
          }
        : undefined;

      const harness = await Harness.open(
        await openNodeSqliteStorage(sqliteFile),
        {
          models,
          registry,
          env: ({ cwd: targetCwd }) =>
            new NodeExecutionEnv({
              cwd: targetCwd ?? cwd,
              ...(bashPath ? { shellPath: bashPath } : {}),
              shellEnv: safeEnv,
            }),
          settings: {
            extensions: [codingExt],
            ...(compactionPolicy ? { compaction: compactionPolicy } : {}),
            progress: { partialIntervalMs: 80, outputIntervalMs: 80 },
          },
          onReport: (err) => console.error('[dpi-sidecar][harness]', err),
        },
        ctx,
      );

      const root = await harness.root(ctx, {
        agent: {
          cwd,
          model: { provider: 'openrouter', modelId: modelSpec.id },
          thinkingLevel,
        },
      });

      if (existed) {
        await root.configure(
          {
            cwd,
            model: { provider: 'openrouter', modelId: modelSpec.id },
            thinkingLevel,
          },
          ctx,
        );
      }

      harness.resume();
      activeSessions.set(sessionId, {
        id: sessionId,
        cwd,
        modelId: modelSpec.id,
        harness,
        approvals,
        planFilePath,
        planListeners,
      });
      res.status(201).json({ ok: true, sessionId, resumed: existed, model: modelSpec.id, planPath: planFilePath });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/v1/sessions/:id/turns', async (req, res) => {
    const sess = activeSessions.get(String(req.params.id));
    if (!sess) {
      res.status(404).json({ ok: false, error: 'Session not found' });
      return;
    }
    const body = (req.body ?? {}) as { input?: string; fullAuto?: boolean };
    const text = String(body.input || '').trim();
    if (!text) {
      res.status(400).json({ ok: false, error: 'input is required' });
      return;
    }
    if (typeof body.fullAuto === 'boolean') {
      sess.approvals.fullAuto = body.fullAuto;
    }
    try {
      if (!existsSync(sess.planFilePath)) {
        mkdirSync(join(DATA_DIR, 'plans'), { recursive: true });
        const initialSteps: CodingPlanStep[] = [
          { step: 'Inspect target files and map root cause or requirements', status: 'inProgress' },
        ];
        writeFileSync(
          sess.planFilePath,
          renderSessionPlanMarkdown({ task: text, steps: initialSteps }),
          'utf8',
        );
      }
      const root = await sess.harness.root(ctx);
      const submission = await root.submit(
        {
          type: 'input',
          content: [{ type: 'text', text }],
          whenBusy: 'followUp',
        },
        ctx,
      );
      res.status(202).json({ ok: true, submissionId: submission.id });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/v1/sessions/:id/events', async (req, res) => {
    const sess = activeSessions.get(String(req.params.id));
    if (!sess) {
      res.status(404).json({ ok: false, error: 'Session not found' });
      return;
    }

    res.status(200).set({
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
    res.flushHeaders();
    res.socket?.setNoDelay(true);

    const root = await sess.harness.root(ctx);
    const stream = await watchEvents(sess.harness, root.id, ctx);

    sendSse(res, {
      type: 'snapshot',
      snapshot: JSON.parse(JSON.stringify(stream.snapshot)),
    });

    const offApprovals = sess.approvals.subscribe((ev) => sendSse(res, ev));
    const onPlanFrame = (frame: unknown) => sendSse(res, frame);
    sess.planListeners.add(onPlanFrame);
    const ping = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 15_000);

    stream.start(async (events) => {
      if (res.writableEnded) return;
      sendSse(res, {
        type: 'batch',
        events: JSON.parse(JSON.stringify(events)),
      });
    });

    req.on('close', () => {
      clearInterval(ping);
      offApprovals();
      sess.planListeners.delete(onPlanFrame);
      void stream.stop();
    });
  });

  app.post('/v1/sessions/:id/approvals/:approvalId', (req, res) => {
    const sess = activeSessions.get(String(req.params.id));
    if (!sess) {
      res.status(404).json({ ok: false, error: 'Session not found' });
      return;
    }
    const rawDecision = (req.body as { decision?: unknown } | undefined)?.decision;
    const decision: ApprovalDecision | null =
      rawDecision === 'approve' || rawDecision === 'always' || rawDecision === 'deny' ? rawDecision : null;
    if (!decision) {
      res.status(400).json({ ok: false, error: 'Invalid decision' });
      return;
    }
    const resolved = sess.approvals.resolve(String(req.params.approvalId), decision);
    res.json({ ok: resolved, resolved });
  });

  app.post('/v1/sessions/:id/abort', async (req, res) => {
    const sess = activeSessions.get(String(req.params.id));
    if (!sess) {
      res.status(404).json({ ok: false, error: 'Session not found' });
      return;
    }
    sess.approvals.denyAll();
    const root = await sess.harness.root(ctx);
    await root.abort(ctx, { background: true });
    res.json({ ok: true });
  });

  app.post('/v1/sessions/:id/compact', async (req, res) => {
    const sess = activeSessions.get(String(req.params.id));
    if (!sess) {
      res.status(404).json({ ok: false, error: 'Session not found' });
      return;
    }
    const instructions = typeof req.body?.instructions === 'string' ? req.body.instructions : undefined;
    const root = await sess.harness.root(ctx);
    const taskId = await root.compact(instructions, ctx);
    res.json({ ok: true, taskId });
  });

  app.delete('/v1/sessions/:id', async (req, res) => {
    const id = String(req.params.id);
    const sess = activeSessions.get(id);
    if (!sess) {
      res.json({ ok: true, closed: false });
      return;
    }
    activeSessions.delete(id);
    sess.approvals.denyAll();
    await sess.harness.close(ctx).catch(() => {});
    res.json({ ok: true, closed: true });
  });

  return { app, bashPath };
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]).toLowerCase().endsWith('main.ts');
if (isEntrypoint) {
  const { app, bashPath } = await createSidecarApp();
  const server = createServer(app);
  server.keepAliveTimeout = 65_000;
  server.listen(PORT, HOST, () => {
    console.log(`[dpi-sidecar] ${VERSION} listening on http://${HOST}:${PORT} (data=${DATA_DIR}, bash=${bashPath || 'auto'})`);
  });

  const shutdown = async () => {
    server.close();
    for (const [id, sess] of activeSessions.entries()) {
      activeSessions.delete(id);
      sess.approvals.denyAll();
      await sess.harness.close(ctx).catch(() => {});
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}
