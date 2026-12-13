import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Hono, type Context } from 'hono';
import { stream } from 'hono/streaming';
import {
  BudgetCapExceededError,
  DEBBY_VOICE_URL,
  clearOrDeleteSession,
  compactAletheiaSession,
  deleteMirroredExternalThread,
  dispatchSpecialistPod,
  getAletheiaRouterStatus,
  mirrorExternalThread,
  getAletheiaUsage,
  getMainSessionSeedHint,
  getOrCreateSession,
  getSessionContextGauge,
  listSubagentSessions,
  probeDurablePi,
  resumeDurablePiSession,
  runDirectTalkTurn,
  truncateLastAssistantSpoken,
  type TalkAttachment,
  type ChatMode,
} from '../lib/aletheia-gateway.js';
import {
  clearNotifications,
  listNotifications,
  recordNotification,
} from '../lib/aletheia-notifications.js';
import { listTeamComms, clearTeamComms } from '../lib/aletheia-team-comms.js';
import { jevGlobFanOut } from '../lib/aletheia-jev.js';
import {
  cloneExternalRepo,
  graphifyIndexRepo,
  graphifyPathRepo,
  graphifyQueryRepo,
  graphifyReportRepo,
  listExternalRepos,
} from '../lib/aletheia-graphify.js';
import { getKanbanStore } from '../lib/kanban-store.js';
import { clearPlanSteps, getPlanSteps, setPlanSteps } from '../lib/aletheia-plan-steps.js';
import { readPodContextChannel } from '../lib/pod-context-channel.js';
import { listPodPlans, readPodPlan } from '../lib/pod-plan.js';
import { promotePodWorktree } from '../lib/pod-promote.js';
import {
  createSelfEditRun,
  listSelfEditRuns,
  promoteSelfEditRun,
  rejectSelfEditRun,
  verifySelfEditRun,
} from '../lib/aletheia-self-edit.js';
import {
  createThread,
  deleteThread,
  listThreads,
  updateThread,
} from '../lib/aletheia-threads.js';
import {
  generateBootSnapshotReceipt,
  getCachedBootSnapshotReceipt,
  validateNoteToSelf,
} from '../lib/aletheia-compaction.js';
import {
  DEFAULT_DREAM_USAGE_LOG_PATH,
  computeConsolidationCounts,
  computeDreamOverviewSummary,
  readDreamConsolidationsFile,
  readDreamRunReceipts,
  writeDreamConsolidationsFileAtomic,
} from '../lib/dream-consolidations.js';
import {
  getDreamFactoryOverview,
  runDreamFactoryDryRun,
} from '../lib/dream-factory-orchestrator.js';
import { getSpecialistRegistryOverview } from '../lib/aletheia-specialists.js';
import { runDreamSpecialistHygiene } from '../lib/dream-specialist-hygiene.js';
import {
  dismissDeadLetter,
  getDeadLetterCount,
  getSpendBudgetStatus,
  listDeadLetters,
  markDeadLetterRetrying,
  updateSpendBudgetCaps,
} from '../lib/aletheia-fault-tolerance.js';
import {
  isPhoneNotifyConfigured,
  sendPhoneNotification,
} from '../lib/aletheia-notify.js';
import {
  getVapidPublicKey,
  listPushSubscriptions,
  removePushSubscription,
  upsertPushSubscription,
} from '../lib/aletheia-webpush.js';
import {
  deleteSceneRecording,
  deleteVoiceover,
  enqueueVoiceover,
  getSceneRecording,
  getVoiceover,
  listVoiceovers,
  saveSceneRecording,
  saveVoiceoverRecording,
  stitchSceneRecordings,
  type VoiceoverScene,
} from '../lib/aletheia-voiceovers.js';
import {
  createStopBriefing,
  decideStopBriefing,
  getPendingBriefingsCount,
  getStopBriefing,
  listStopBriefings,
  type BriefingDecisionAction,
} from '../lib/aletheia-envelopes.js';
import {
  getSecurityStatus,
  isValidSecurityLevel,
  setSecurityLevel,
} from '../lib/aletheia-security.js';
import { getAdvertisedTheiaTools } from '../lib/aletheia-tools.js';
import { listWriterLeases } from '../lib/aletheia-writer-lease.js';
import { assertModelAllowed } from '../lib/openrouter-pricing.js';
import { ALETHEIA_VAULT_DIR, distillSessionToVault, searchVaultWithQmd } from '../lib/vault-memory.js';
import {
  fetchReadableArticle,
  getReaderDocument,
  listReaderDocuments,
  readReaderVaultNote,
  saveReaderDocument,
} from '../lib/aletheia-reader.js';
import {
  addTodo,
  deleteTodo,
  listTodos,
  updateTodo,
  type TodoPriority,
} from '../lib/aletheia-todos.js';
import {
  createJournalEntry,
  listJournalEntries,
} from '../lib/aletheia-journal.js';
import {
  readMorningBrief,
  refreshMorningBrief,
} from '../lib/aletheia-morning-brief.js';
import { rateLimitGeneral } from '../middleware/rate-limit.js';

const app = new Hono();

// ── Strictly Read-Only Vault Helpers (Path-Traversal & Symlink Protected) ────

export interface VaultNoteSummary {
  title: string;
  path: string;
  folder: string;
  size: number;
  updatedAt: number;
}

class VaultPathForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultPathForbiddenError';
  }
}

function getCanonicalVaultRoot(): string {
  const resolved = path.resolve(ALETHEIA_VAULT_DIR);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function hasUnsafePathTokens(raw: string): boolean {
  if (!raw || raw.includes('\0')) return true;
  if (raw.startsWith('/') || raw.startsWith('\\') || /^[a-zA-Z]:/.test(raw)) return true;
  const segments = raw.replace(/\\/g, '/').split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.') return true;
    if (seg.startsWith('.')) return true;
  }
  return false;
}

async function resolveSafeVaultFile(relPath: string): Promise<{ absPath: string; relPosix: string }> {
  const trimmed = relPath.trim().replace(/^\/+/, '');
  if (!trimmed || relPath.includes('\0') || relPath.startsWith('/') || relPath.startsWith('\\') || /^[a-zA-Z]:/.test(relPath)) {
    throw new VaultPathForbiddenError('Path traversal forbidden');
  }
  if (hasUnsafePathTokens(trimmed)) {
    throw new VaultPathForbiddenError('Path traversal forbidden');
  }
  if (!trimmed.toLowerCase().endsWith('.md')) {
    throw new VaultPathForbiddenError('Only Markdown (.md) vault notes can be read');
  }

  const vaultRoot = getCanonicalVaultRoot();
  const normalizedRel = trimmed.replace(/\\/g, '/');
  const candidate = path.resolve(vaultRoot, normalizedRel);
  const rootPrefix = vaultRoot.endsWith(path.sep) ? vaultRoot : `${vaultRoot}${path.sep}`;
  if (candidate !== vaultRoot && !candidate.startsWith(rootPrefix)) {
    throw new VaultPathForbiddenError('Path escapes vault root');
  }

  // Verify realpath after symlink resolution as well
  let realCandidate: string;
  try {
    realCandidate = await fsp.realpath(candidate);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw err;
    }
    throw new VaultPathForbiddenError('Unable to resolve vault note path');
  }

  if (!realCandidate.startsWith(rootPrefix)) {
    throw new VaultPathForbiddenError('Symlink escapes vault root');
  }

  const relPosix = path.relative(vaultRoot, realCandidate).split(path.sep).join('/');
  return { absPath: realCandidate, relPosix };
}

async function collectVaultMarkdownNotes(): Promise<VaultNoteSummary[]> {
  const vaultRoot = getCanonicalVaultRoot();
  const rootPrefix = vaultRoot.endsWith(path.sep) ? vaultRoot : `${vaultRoot}${path.sep}`;
  const notes: VaultNoteSummary[] = [];

  async function walk(dir: string, relPrefix: string): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(fullPath, relPosix);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        try {
          const real = await fsp.realpath(fullPath);
          if (!real.startsWith(rootPrefix)) continue;
          const st = await fsp.stat(real);
          const folder = relPrefix;
          const title = entry.name.slice(0, -3);
          notes.push({
            title,
            path: relPosix,
            folder,
            size: st.size,
            updatedAt: Math.round(st.mtimeMs),
          });
        } catch {
          // skip unreadable files
        }
      }
    }
  }

  await walk(vaultRoot, '');
  notes.sort((a, b) => {
    // Prioritize non-empty notes slightly when browsing, then alphabetical by path
    const aEmpty = a.size === 0 ? 1 : 0;
    const bEmpty = b.size === 0 ? 1 : 0;
    if (aEmpty !== bEmpty) return aEmpty - bEmpty;
    return a.path.localeCompare(b.path, undefined, { sensitivity: 'base' });
  });
  return notes;
}

function extractHeadings(markdown: string): Array<{ level: number; text: string }> {
  const headings: Array<{ level: number; text: string }> = [];
  for (const line of markdown.split(/\r?\n/)) {
    const m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line.trim());
    if (m) {
      headings.push({ level: m[1].length, text: m[2].trim() });
    }
  }
  return headings;
}

// ── Routes ───────────────────────────────────────────────────────────

app.get('/api/aletheia/status', rateLimitGeneral, async (c) => {
  const [dpiOk, voiceOk] = await Promise.all([
    probeDurablePi(),
    fetch(`${DEBBY_VOICE_URL}/api/health`, { signal: AbortSignal.timeout(2000) })
      .then((r) => r.ok)
      .catch(() => false),
  ]);
  return c.json({
    ok: true,
    ...getAletheiaRouterStatus(),
    services: {
      durablePi: dpiOk ? 'ok' : 'unreachable',
      voiceGpu: voiceOk ? 'ok' : 'unreachable',
    },
    pendingBriefingsCount: getPendingBriefingsCount(),
    usage: getAletheiaUsage(),
  });
});

app.post('/api/aletheia/talk', rateLimitGeneral, async (c) => {
  let body: {
    message?: string;
    voiceCall?: boolean;
    retryRunId?: string;
    mode?: ChatMode;
    model?: string;
    sessionKey?: string;
    userMessageId?: string;
    replaceFromMessageId?: string;
    replaceFromUserIndex?: number;
    attachments?: TalkAttachment[];
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
  }
  const message = String(body.message || '').trim();
  const retryRunId = typeof body.retryRunId === 'string' ? body.retryRunId.trim() : undefined;
  if (!message && !retryRunId) {
    return c.json({ ok: false, error: 'message is required' }, 400);
  }
  if (body.model) {
    try {
      assertModelAllowed(body.model);
    } catch (err) {
      return c.json({ ok: false, error: (err as Error).message }, 403);
    }
  }
  const turn = {
    message,
    retryRunId,
    voiceCall: body.voiceCall === true,
    mode: body.mode === 'deep' || body.mode === 'talk' ? body.mode : 'auto' as const,
    model: body.model,
    sessionKey: body.sessionKey,
    userMessageId: typeof body.userMessageId === 'string' ? body.userMessageId : undefined,
    replaceFromMessageId: typeof body.replaceFromMessageId === 'string' ? body.replaceFromMessageId : undefined,
    replaceFromUserIndex: typeof body.replaceFromUserIndex === 'number' ? body.replaceFromUserIndex : undefined,
    attachments: Array.isArray(body.attachments) ? body.attachments : undefined,
  };
  const finalReply = (result: Awaited<ReturnType<typeof runDirectTalkTurn>>) => {
    const reply = result.reply.trim() || 'I couldn’t generate a reply. Please try again.';
    return { ok: true, ...result, reply, ...(turn.voiceCall ? { spokenText: result.spokenText?.trim() || reply } : {}) };
  };
  if (turn.voiceCall && c.req.header('Accept') === 'application/x-ndjson') {
    c.header('Content-Type', 'application/x-ndjson');
    c.header('Cache-Control', 'no-store');
    c.header('X-Accel-Buffering', 'no');
    return stream(c, async (out) => {
      const client = new AbortController();
      out.onAbort(() => client.abort());
      const write = (value: object) => out.writeln(JSON.stringify(value));
      const heartbeat = setInterval(() => { void write({ type: 'heartbeat' }); }, 10_000);
      try {
        await write({ type: 'heartbeat' });
        const result = await runDirectTalkTurn({
          ...turn,
          signal: AbortSignal.any([client.signal, c.req.raw.signal]),
          onProgress: (progress) => { void write(progress); },
        });
        recordNotification({ kind: 'thread_updated', severity: 'info', title: `Talk reply (${String((turn as any).sessionKey || 'main')})`, body: String(result.reply || '').slice(0, 140), agent: 'Theia Talk' });
        await write({ type: 'final', data: finalReply(result) });
      } catch (err) {
        await write({ type: 'final', data: { ok: false, error: (err as Error).message } });
      } finally {
        clearInterval(heartbeat);
      }
    });
  }
  try {
    const result = await runDirectTalkTurn({ ...turn, signal: c.req.raw.signal });
    recordNotification({ kind: 'thread_updated', severity: 'info', title: `Talk reply (${String((turn as any).sessionKey || 'main')})`, body: String(result.reply || '').slice(0, 140), agent: 'Theia Talk' });
    return c.json(finalReply(result));
  } catch (err) {
    if (err instanceof BudgetCapExceededError) {
      return c.json(
        {
          ok: false,
          code: err.code,
          scope: err.scope,
          spentUsd: err.spentUsd,
          capUsd: err.capUsd,
          error: err.message,
        },
        429,
      );
    }
    return c.json({ ok: false, error: (err as Error).message }, 500);
  }
});

app.get('/api/aletheia/talk/history', rateLimitGeneral, (c) => {
  const sessionKey = String(c.req.query('sessionKey') || 'agent:main:main').trim() || 'agent:main:main';
  const sess = getOrCreateSession(sessionKey);
  const messages = (sess.messages ?? []).slice(-100).map((m, idx) => ({
    id: `${sessionKey}-${idx}-${m.timestamp ?? 0}`,
    role: m.role,
    text: typeof m.content === 'string'
      ? m.content
      : Array.isArray(m.content as unknown)
        ? ((m.content as unknown) as Array<{ text?: string }>).map((p) => p?.text ?? '').join('\n').trim()
        : '',
    timestamp: m.timestamp ?? 0,
    model: m.model,
    tierBadge: m.tierBadge,
    cost: m.cost,
    latencyMs: m.latencyMs,
    toolsCalled: m.toolsCalled,
  }));
  return c.json({
    ok: true,
    sessionKey,
    messages,
    contextGauge: getSessionContextGauge(sessionKey),
    planSteps: getPlanSteps(sessionKey),
  });
});

app.get('/api/aletheia/talk/steps', rateLimitGeneral, (c) => {
  const sessionKey = String(c.req.query('sessionKey') || 'agent:main:main').trim() || 'agent:main:main';
  return c.json({ ok: true, sessionKey, checklist: getPlanSteps(sessionKey) });
});

app.put('/api/aletheia/talk/steps', rateLimitGeneral, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    sessionKey?: string;
    steps?: Array<{ title?: unknown; status?: unknown }>;
  };
  const sessionKey = String(body.sessionKey || 'agent:main:main').trim() || 'agent:main:main';
  const steps = Array.isArray(body.steps) ? body.steps : [];
  if (steps.length === 0) {
    clearPlanSteps(sessionKey);
    return c.json({ ok: true, sessionKey, checklist: null });
  }
  const checklist = setPlanSteps(sessionKey, steps);
  return c.json({ ok: true, sessionKey, checklist });
});

app.get('/api/aletheia/subagents', rateLimitGeneral, (c) => {
  const parentSessionKey = c.req.query('parentSessionKey')?.trim() || undefined;
  return c.json({ ok: true, subagents: listSubagentSessions(parentSessionKey) });
});

app.get('/api/aletheia/talk/gauge', rateLimitGeneral, (c) => {
  const sessionKey = String(c.req.query('sessionKey') || 'agent:main:main').trim() || 'agent:main:main';
  return c.json({
    ok: true,
    sessionKey,
    gauge: getSessionContextGauge(sessionKey),
  });
});

app.post('/api/aletheia/talk/compact', rateLimitGeneral, async (c) => {
  let body: {
    sessionKey?: string;
    note_to_self?: string;
    noteToSelf?: string;
  } = {};
  try {
    body = await c.req.json();
  } catch {
    body = {};
  }
  const sessionKey = String(body.sessionKey || 'agent:main:main').trim() || 'agent:main:main';
  const suppliedNote =
    body.note_to_self !== undefined
      ? body.note_to_self
      : body.noteToSelf !== undefined
        ? body.noteToSelf
        : 'Manual compaction triggered by operator via TalkView.';

  const validated = validateNoteToSelf(suppliedNote);
  if (!validated.ok) {
    return c.json({ ok: false, error: validated.error }, 400);
  }

  try {
    const compacted = await compactAletheiaSession({
      sessionKey,
      noteToSelf: validated.value,
      trigger: 'manual',
    });
    return c.json({
      ok: true,
      sessionKey: compacted.sessionKey,
      cycle: compacted.cycle,
      lastCompactedAt: compacted.lastCompactedAt,
      trimmedMessages: compacted.trimmedMessages,
      beforeTokens: compacted.beforeTokens,
      afterTokens: compacted.afterTokens,
      note_to_self: compacted.noteToSelf,
      summary: compacted.summary,
      handoffContent: compacted.handoffContent,
      harnessEvents: [{ kind: 'compacted', label: `Compacted · cycle ${compacted.cycle}` }],
      gauge: compacted.gauge,
    });
  } catch (err) {
    return c.json({ ok: false, error: (err as Error).message }, 500);
  }
});

app.post('/api/aletheia/talk/truncate-spoken', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      sessionKey?: unknown;
      spokenText?: unknown;
      runId?: unknown;
    };
    const sessionKey =
      typeof body.sessionKey === 'string' && body.sessionKey.trim()
        ? body.sessionKey.trim()
        : 'agent:main:main';
    const spokenText = typeof body.spokenText === 'string' ? body.spokenText : '';
    const runId = typeof body.runId === 'string' && body.runId.trim() ? body.runId.trim() : undefined;
    const result = truncateLastAssistantSpoken({ sessionKey, spokenText, runId });
    return c.json(result);
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Truncate failed' }, 400);
  }
});

app.get('/api/aletheia/vault/list', rateLimitGeneral, async (c) => {
  const q = String(c.req.query('q') || '').trim().toLowerCase();
  const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') || 250) || 250));
  const allNotes = await collectVaultMarkdownNotes();

  let filtered = allNotes;
  if (q) {
    const terms = q.split(/\s+/).filter(Boolean);
    filtered = allNotes
      .filter((n) => {
        const hay = `${n.title} ${n.path} ${n.folder}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .sort((a, b) => {
        const aTitle = a.title.toLowerCase();
        const bTitle = b.title.toLowerCase();
        const aExact = aTitle === q ? 0 : aTitle.startsWith(q) ? 1 : aTitle.includes(q) ? 2 : 3;
        const bExact = bTitle === q ? 0 : bTitle.startsWith(q) ? 1 : bTitle.includes(q) ? 2 : 3;
        if (aExact !== bExact) return aExact - bExact;
        return b.size - a.size;
      });
  }

  return c.json({
    ok: true,
    vault: 'ALETHEIORAMA',
    readOnly: true,
    total: filtered.length,
    notes: filtered.slice(0, limit),
  });
});

app.get('/api/aletheia/vault/note', rateLimitGeneral, async (c) => {
  const rawPath = c.req.query('path');
  const rawTitle = c.req.query('title');

  if (!rawPath && !rawTitle) {
    return c.json({ ok: false, error: 'Either path or title query parameter is required' }, 400);
  }

  try {
    let targetRelPath = '';

    if (rawPath !== undefined && rawPath.trim() !== '') {
      targetRelPath = rawPath.trim();
      const { absPath, relPosix } = await resolveSafeVaultFile(targetRelPath);
      const [content, st] = await Promise.all([
        fsp.readFile(absPath, 'utf-8'),
        fsp.stat(absPath),
      ]);
      const folder = relPosix.includes('/') ? relPosix.slice(0, relPosix.lastIndexOf('/')) : '';
      const title = path.basename(relPosix, '.md');
      return c.json({
        ok: true,
        readOnly: true,
        note: {
          title,
          path: relPosix,
          folder,
          content,
          size: st.size,
          updatedAt: Math.round(st.mtimeMs),
          headings: extractHeadings(content),
        },
      });
    }

    const titleQuery = String(rawTitle || '').trim();
    if (!titleQuery) {
      return c.json({ ok: false, error: 'title query parameter is empty' }, 400);
    }
    // Block path traversal attempts even via ?title=
    if (titleQuery.includes('..') || titleQuery.includes('\0') || titleQuery.startsWith('/') || titleQuery.startsWith('\\') || /^[a-zA-Z]:/.test(titleQuery)) {
      return c.json({ ok: false, error: 'Path traversal forbidden' }, 403);
    }

    const normalizedQuery = titleQuery.replace(/\.md$/i, '').toLowerCase();
    const allNotes = await collectVaultMarkdownNotes();
    const match =
      allNotes.find((n) => n.title.toLowerCase() === normalizedQuery) ||
      allNotes.find((n) => n.path.toLowerCase() === `${normalizedQuery}.md`) ||
      allNotes.find((n) => n.title.toLowerCase().startsWith(normalizedQuery)) ||
      allNotes.find((n) => n.title.toLowerCase().includes(normalizedQuery)) ||
      allNotes.find((n) => n.path.toLowerCase().includes(normalizedQuery));

    if (!match) {
      return c.json({ ok: false, error: `Vault note not found: ${titleQuery}` }, 404);
    }

    const { absPath, relPosix } = await resolveSafeVaultFile(match.path);
    const [content, st] = await Promise.all([
      fsp.readFile(absPath, 'utf-8'),
      fsp.stat(absPath),
    ]);
    const folder = relPosix.includes('/') ? relPosix.slice(0, relPosix.lastIndexOf('/')) : '';
    return c.json({
      ok: true,
      readOnly: true,
      note: {
        title: path.basename(relPosix, '.md'),
        path: relPosix,
        folder,
        content,
        size: st.size,
        updatedAt: Math.round(st.mtimeMs),
        headings: extractHeadings(content),
      },
    });
  } catch (err) {
    if (err instanceof VaultPathForbiddenError) {
      return c.json({ ok: false, error: err.message }, 403);
    }
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return c.json({ ok: false, error: 'Vault note not found' }, 404);
    }
    return c.json({ ok: false, error: (err as Error).message }, 500);
  }
});

app.get('/api/aletheia/memory/search', rateLimitGeneral, async (c) => {
  const q = String(c.req.query('q') || '').trim();
  if (!q) return c.json({ ok: false, error: 'q query parameter is required' }, 400);
  const limit = Math.min(10, Math.max(1, Number(c.req.query('limit') || 5) || 5));
  const hits = await searchVaultWithQmd(q, limit);
  return c.json({ ok: true, query: q, hits });
});

app.post('/api/aletheia/memory/distill', rateLimitGeneral, async (c) => {
  let body: {
    sessionKey?: string;
    messages?: Array<{ role: string; content: string }>;
    titleHint?: string;
  } = {};
  try {
    body = await c.req.json();
  } catch {
    body = {};
  }

  const sessionKey = String(body.sessionKey || 'agent:main:main').trim() || 'agent:main:main';
  const providedMessages = Array.isArray(body.messages) ? body.messages : null;
  const messages =
    providedMessages && providedMessages.length > 0
      ? providedMessages
      : getOrCreateSession(sessionKey).messages.map((m) => ({ role: m.role, content: m.content }));

  if (messages.length === 0) {
    return c.json({ ok: false, error: 'No conversation messages to distill' }, 400);
  }

  try {
    const distilled = await distillSessionToVault({
      messages,
      titleHint: typeof body.titleHint === 'string' ? body.titleHint : undefined,
    });
    recordNotification({ kind: 'memory_distilled', severity: 'info', title: 'Memory distilled to vault', body: String(body.titleHint || sessionKey), agent: 'Theia Memory' });
    return c.json({
      ok: true,
      ...distilled,
    });
  } catch (err) {
    return c.json({ ok: false, error: (err as Error).message }, 500);
  }
});

// ── Consolidated Stop-Briefings (Section 6 / O-02 / O-03) ────────────

app.get('/api/aletheia/briefings', rateLimitGeneral, (c) => {
  const { briefings, pendingCount } = listStopBriefings();
  return c.json({
    ok: true,
    pendingCount,
    briefings,
  });
});

// ── Automated 07:30 AM NZDT Morning Wake-Up Brief ────────────────────

app.get('/api/aletheia/briefings/morning', rateLimitGeneral, (c) => {
  try {
    const date = c.req.query('date') || undefined;
    const result = readMorningBrief({ date });
    return c.json({
      ok: true,
      available: result.available,
      brief: result.brief,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Invalid morning brief request' },
      400,
    );
  }
});

app.post('/api/aletheia/briefings/morning/refresh', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const notify = body.notify === true;
    const date = typeof body.date === 'string' && body.date.trim() ? body.date.trim() : undefined;
    const result = await refreshMorningBrief({ notify, date });
    return c.json({
      ok: true,
      available: result.available,
      brief: result.brief,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to refresh morning brief' },
      500,
    );
  }
});

app.post('/api/aletheia/briefings', rateLimitGeneral, async (c) => {
  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const envelopePayload =
    body && typeof body === 'object' && 'envelope' in body && body.envelope !== undefined
      ? body.envelope
      : body;
  const checkDisk = body?.checkDisk === true;
  const sessionId = typeof body?.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : undefined;
  const sessionKey = typeof body?.sessionKey === 'string' && body.sessionKey.trim() ? body.sessionKey.trim() : undefined;
  const sourceRaw = typeof body?.source === 'string' ? body.source : 'api';
  const source: 'worker' | 'talk' | 'api' =
    sourceRaw === 'worker' || sourceRaw === 'talk' ? sourceRaw : 'api';

  const result = createStopBriefing(
    envelopePayload,
    { sessionId, sessionKey, source },
    { checkDisk },
  );

  if (!result.ok) {
    return c.json(
      {
        ok: false,
        error: 'WorkerEnvelope failed L0 deterministic validation',
        violations: result.violations,
      },
      422,
    );
  }

  recordNotification({ kind: 'briefing', severity: 'warn', title: String((result.briefing as any)?.envelope?.taskTitle || 'Stop-Briefing raised'), taskId: result.briefing.id, agent: 'Theia Lead' });
  return c.json(
    {
      ok: true,
      briefing: result.briefing,
      pendingCount: result.pendingCount,
    },
    201,
  );
});

app.post('/api/aletheia/briefings/:id/decide', rateLimitGeneral, async (c) => {
  const id = String(c.req.param('id') || '').trim();
  if (!id) {
    return c.json({ ok: false, error: 'Briefing id is required' }, 400);
  }

  let body: {
    action?: BriefingDecisionAction;
    decisionCode?: string;
    optionCode?: string;
    note?: string;
    resumeSession?: boolean;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const existing = getStopBriefing(id);
  if (!existing) {
    return c.json({ ok: false, error: `Stop-Briefing not found: ${id}` }, 404);
  }

  const action = body.action;
  if (action !== 'approve' && action !== 'reject' && action !== 'defer' && action !== 'option') {
    return c.json(
      { ok: false, error: 'action must be "approve", "reject", "defer", or "option"' },
      400,
    );
  }

  let resumedSession: boolean | undefined;
  let resumeError: string | undefined;

  const targetSession = existing.sessionId || existing.sessionKey;
  if (action !== 'defer' && body.resumeSession !== false && targetSession) {
    const decisionSummary =
      action === 'option'
        ? `Decision ${body.decisionCode || 'D1'} -> ${body.optionCode}`
        : action === 'approve'
          ? 'APPROVED (Gate A)'
          : 'REJECTED (Gate A)';
    const resumeMsg = [
      `[STOP-BRIEFING DECISION: ${existing.envelope.runId}]`,
      decisionSummary,
      body.note ? `Founder note: ${body.note}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const resumeOutcome = await resumeDurablePiSession(targetSession, resumeMsg);
    resumedSession = resumeOutcome.ok;
    if (!resumeOutcome.ok && resumeOutcome.error) {
      resumeError = resumeOutcome.error;
    }
  }

  const decided = decideStopBriefing(id, {
    action,
    decisionCode: typeof body.decisionCode === 'string' ? body.decisionCode : undefined,
    optionCode: typeof body.optionCode === 'string' ? body.optionCode : undefined,
    note: typeof body.note === 'string' ? body.note : undefined,
    resumedSession,
    resumeError,
  });

  if (!decided.ok) {
    return c.json({ ok: false, error: decided.error }, decided.statusCode as 400 | 404);
  }

  return c.json({
    ok: true,
    briefing: decided.briefing,
    pendingCount: decided.pendingCount,
    resumedSession: resumedSession ?? false,
    ...(resumeError ? { resumeError } : {}),
  });
});

// ── Live Security Level Toggle (SEC-01: L3_DEV / L4_PINNED / L5_NO_BASH) ─

app.post('/api/aletheia/security/mode', rateLimitGeneral, async (c) => {
  let body: { level?: string; mode?: string; reason?: string; actor?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
  }
  const rawLevel = typeof body.level === 'string' ? body.level : body.mode;
  const normalized = typeof rawLevel === 'string' ? rawLevel.trim().toUpperCase() : '';
  const mapped =
    normalized === 'L3' ? 'L3_DEV'
      : normalized === 'L4' ? 'L4_PINNED'
        : normalized === 'L5' ? 'L5_NO_BASH'
          : normalized;
  if (!isValidSecurityLevel(mapped)) {
    return c.json(
      { ok: false, error: 'level must be "L3_DEV", "L4_PINNED", or "L5_NO_BASH"' },
      400,
    );
  }

  const updated = setSecurityLevel(mapped, {
    actor: typeof body.actor === 'string' && body.actor.trim() ? body.actor.trim().slice(0, 64) : 'api',
    reason: typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : undefined,
  });

  return c.json({
    ok: true,
    ...updated,
    toolsEnabled: getAdvertisedTheiaTools({ securityLevel: updated.securityLevel }).map((t) => t.function.name),
  });
});

// ── Atomic Single-Writer CWD Leases (O-06) ───────────────────────────

app.get('/api/aletheia/leases', rateLimitGeneral, (c) => {
  return c.json({
    ok: true,
    ...listWriterLeases(),
  });
});

// ── 24/7 Fault Tolerance: Budget Caps, DLQ, ntfy Push (Slice 2) ──────

app.post('/api/aletheia/budget', rateLimitGeneral, async (c) => {
  let body: { dailyCapUsd?: number; perRunCapUsd?: number };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
  }
  const hasDaily = body.dailyCapUsd !== undefined;
  const hasPerRun = body.perRunCapUsd !== undefined;
  if (!hasDaily && !hasPerRun) {
    return c.json({ ok: false, error: 'dailyCapUsd or perRunCapUsd is required' }, 400);
  }
  if (hasDaily && (typeof body.dailyCapUsd !== 'number' || !Number.isFinite(body.dailyCapUsd) || body.dailyCapUsd <= 0)) {
    return c.json({ ok: false, error: 'dailyCapUsd must be a positive number' }, 400);
  }
  if (hasPerRun && (typeof body.perRunCapUsd !== 'number' || !Number.isFinite(body.perRunCapUsd) || body.perRunCapUsd <= 0)) {
    return c.json({ ok: false, error: 'perRunCapUsd must be a positive number' }, 400);
  }
  const updated = updateSpendBudgetCaps({
    dailyCapUsd: body.dailyCapUsd,
    perRunCapUsd: body.perRunCapUsd,
  });
  return c.json({ ok: true, budget: updated });
});

app.get('/api/aletheia/dlq', rateLimitGeneral, (c) => {
  return c.json({
    ok: true,
    ...listDeadLetters(),
  });
});

app.post('/api/aletheia/dlq/:id/dismiss', rateLimitGeneral, async (c) => {
  const id = String(c.req.param('id') || '').trim();
  if (!id) return c.json({ ok: false, error: 'DLQ id is required' }, 400);
  let note: string | undefined;
  try {
    const body = (await c.req.json()) as { note?: string };
    if (typeof body?.note === 'string') note = body.note;
  } catch {
    // optional body
  }
  const res = dismissDeadLetter(id, note);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error }, 404);
  }
  return c.json({ ok: true, item: res.item, activeCount: res.activeCount });
});

app.post('/api/aletheia/dlq/:id/retry', rateLimitGeneral, (c) => {
  const id = String(c.req.param('id') || '').trim();
  if (!id) return c.json({ ok: false, error: 'DLQ id is required' }, 400);
  const res = markDeadLetterRetrying(id);
  if (!res.ok) {
    return c.json({ ok: false, error: res.error }, 404);
  }
  return c.json({ ok: true, item: res.item, activeCount: res.activeCount });
});

app.post('/api/aletheia/notify', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      return c.json({ ok: false, sent: false, error: 'message is required' }, 400);
    }
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'THEIA Alert';
    const priority = typeof body.priority === 'string' ? body.priority : undefined;
    const tags = Array.isArray(body.tags)
      ? body.tags.map(String)
      : typeof body.tags === 'string'
        ? body.tags
        : undefined;
    const clickUrl = typeof body.clickUrl === 'string' ? body.clickUrl.trim() : undefined;

    const result = await sendPhoneNotification({
      title,
      message,
      priority,
      tags,
      clickUrl,
    });
    return c.json(
      {
        ...result,
        ntfyConfigured: isPhoneNotifyConfigured(),
      },
      result.ok ? 200 : 502,
    );
  } catch (err) {
    return c.json(
      {
        ok: false,
        sent: false,
        error: err instanceof Error ? err.message : 'Failed to send notification',
      },
      500,
    );
  }
});

app.post('/api/aletheia/notify/test', rateLimitGeneral, async (c) => {
  let title = 'Aletheia Test Push';
  let message = 'Non-blocking ntfy push verification from THEIA Nerve.';
  try {
    const body = (await c.req.json()) as { title?: string; message?: string };
    if (typeof body?.title === 'string' && body.title.trim()) title = body.title.trim();
    if (typeof body?.message === 'string' && body.message.trim()) message = body.message.trim();
  } catch {
    // optional body
  }
  const result = await sendPhoneNotification({
    title,
    message,
    priority: 'default',
    tags: ['white_check_mark', 'aletheia'],
  });
  return c.json({
    ...result,
    ntfyConfigured: isPhoneNotifyConfigured(),
  });
});

// ── Unified Harness Inspector Overview & Consolidation Actions ───────

const HARNESS_PROMPTS_DIR = process.env.ALETHEIA_PROMPTS_DIR || '/srv/aletheia/prompts';
const HARNESS_SKILLS_REGISTRY_PATH =
  process.env.ALETHEIA_SKILLS_REGISTRY_PATH || '/srv/aletheia/prompts/skills/registry.json';
const HARNESS_CONSOLIDATIONS_PATH =
  process.env.ALETHEIA_CONSOLIDATIONS_PATH || '/srv/aletheia/data/dream-consolidations.json';
const HARNESS_MEMORY_RULES_DIR = path.join(ALETHEIA_VAULT_DIR, '_theia-memory', 'rules');

async function summarizeMarkdownDir(dir: string, group: 'prompts' | 'memory_rules'): Promise<
  Array<{
    name: string;
    path: string;
    group: 'prompts' | 'memory_rules';
    size: number;
    updatedAt: number;
    preview: string;
    lineCount: number;
  }>
> {
  const out: Array<{
    name: string;
    path: string;
    group: 'prompts' | 'memory_rules';
    size: number;
    updatedAt: number;
    preview: string;
    lineCount: number;
  }> = [];
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
      const fullPath = path.join(dir, entry.name);
      try {
        const [st, raw] = await Promise.all([
          fsp.stat(fullPath),
          fsp.readFile(fullPath, 'utf8'),
        ]);
        const lines = raw.split(/\r?\n/);
        const firstMeaningful =
          lines.find((l) => l.trim().length > 0 && !l.trim().startsWith('---')) || '';
        out.push({
          name: entry.name,
          path: fullPath,
          group,
          size: st.size,
          updatedAt: Math.round(st.mtimeMs),
          preview: firstMeaningful.replace(/^#+\s*/, '').slice(0, 160),
          lineCount: lines.length,
        });
      } catch {
        // skip unreadable
      }
    }
  } catch {
    // missing directory
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

interface RawSkillEntry {
  id: string;
  name: string;
  description: string;
  triggers?: string[];
  category?: string;
  path?: string;
  version?: string;
  createdAt?: string;
  updatedAt?: string;
  status?: string;
}

async function loadSkillsRegistryWithContent(): Promise<{
  version: number;
  updatedAt: string | null;
  skills: Array<RawSkillEntry & { skillMd: string | null; skillMdBytes: number }>;
}> {
  try {
    const raw = JSON.parse(await fsp.readFile(HARNESS_SKILLS_REGISTRY_PATH, 'utf8')) as {
      version?: number;
      updatedAt?: string;
      skills?: RawSkillEntry[];
    };
    const skillsList = Array.isArray(raw.skills) ? raw.skills : [];
    const skillsRoot = path.resolve(path.dirname(HARNESS_SKILLS_REGISTRY_PATH));
    const enriched = await Promise.all(
      skillsList.map(async (skill) => {
        let skillMd: string | null = null;
        let skillMdBytes = 0;
        if (typeof skill.path === 'string' && skill.path.trim()) {
          const resolved = path.resolve(skill.path.trim());
          if (resolved.startsWith(skillsRoot) && resolved.endsWith('.md')) {
            try {
              const md = await fsp.readFile(resolved, 'utf8');
              skillMdBytes = Buffer.byteLength(md, 'utf8');
              skillMd = md.slice(0, 24_000);
            } catch {
              skillMd = null;
            }
          }
        }
        return {
          ...skill,
          skillMd,
          skillMdBytes,
        };
      }),
    );
    return {
      version: typeof raw.version === 'number' ? raw.version : 1,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
      skills: enriched,
    };
  } catch {
    return {
      version: 1,
      updatedAt: null,
      skills: [],
    };
  }
}

function resolveConsolidationsPath(): string {
  return process.env.ALETHEIA_CONSOLIDATIONS_PATH || HARNESS_CONSOLIDATIONS_PATH;
}

function resolveDreamUsageLogPath(): string {
  return process.env.ALETHEIA_DREAM_USAGE_LOG_PATH || DEFAULT_DREAM_USAGE_LOG_PATH;
}

function readDreamConsolidations() {
  return readDreamConsolidationsFile(resolveConsolidationsPath());
}

function writeDreamConsolidationsAtomic(doc: ReturnType<typeof readDreamConsolidations>): void {
  writeDreamConsolidationsFileAtomic(resolveConsolidationsPath(), doc);
}

app.get('/api/aletheia/harness/overview', rateLimitGeneral, async (c) => {
  const [promptRules, memoryRules, skillsRegistry] = await Promise.all([
    summarizeMarkdownDir(HARNESS_PROMPTS_DIR, 'prompts'),
    summarizeMarkdownDir(HARNESS_MEMORY_RULES_DIR, 'memory_rules'),
    loadSkillsRegistryWithContent(),
  ]);
  const bootReceipt = getCachedBootSnapshotReceipt() || generateBootSnapshotReceipt();
  const consolidations = readDreamConsolidations();
  const dreamReceipts = readDreamRunReceipts(resolveDreamUsageLogPath());
  const dream = computeDreamOverviewSummary(consolidations, dreamReceipts);
  const leases = listWriterLeases();
  const spendBudget = getSpendBudgetStatus();
  const dlq = listDeadLetters();
  const secStatus = getSecurityStatus();
  const dreamFactory = getDreamFactoryOverview();
  const specialists = getSpecialistRegistryOverview();
  const usage = getAletheiaUsage();
  let completedRunsCount = 0;
  let failedRunsCount = 0;
  let totalRunDurationMs = 0;
  try {
    const listed = await getKanbanStore().listTasks({ limit: 200 });
    for (const t of listed.items ?? []) {
      const r = t.run;
      if (!r) continue;
      if (r.status === 'error' || r.status === 'aborted') {
        failedRunsCount += 1;
      }
      if (typeof r.startedAt === 'number' && typeof r.endedAt === 'number' && r.endedAt >= r.startedAt) {
        completedRunsCount += 1;
        totalRunDurationMs += (r.endedAt - r.startedAt);
      }
    }
  } catch {
    // Non-fatal: overview still serves usage + DLQ telemetry if kanban store is unavailable.
  }
  const avgRunMs = completedRunsCount > 0
    ? Math.round(totalRunDurationMs / completedRunsCount)
    : (dreamFactory.last_run?.duration_ms ?? 0);

  return c.json({
    ok: true,
    rules: {
      promptFiles: promptRules,
      memoryRuleFiles: memoryRules,
      bootReceipt,
    },
    skills: skillsRegistry,
    specialists,
    dream,
    dreamFactory,
    consolidations: {
      ...consolidations,
      last_successful_run_at: dream.last_successful_run_at,
      runs_24h: dream.runs_24h,
      additions_24h: dream.additions_24h,
      retained_runs_count: dream.retained_runs_count,
      pending_count: dream.pending_count,
      approved_count: dream.approved_count,
      dismissed_count: dream.dismissed_count,
      staged_count: dream.staged_count,
    },
    telemetry: {
      spendUsd: Number((usage.totalCost ?? spendBudget.dailySpentUsd ?? 0).toFixed(4)),
      dailySpendUsd: Number((spendBudget.dailySpentUsd ?? 0).toFixed(4)),
      tokensIn: usage.totalInput ?? 0,
      tokensReasoning: usage.totalReasoning ?? 0,
      tokensOut: usage.totalOutput ?? 0,
      turns: usage.totalMessages ?? 0,
      errors: dlq.activeCount + failedRunsCount,
      avgRunMs,
      completedRunsCount,
      updatedAt: usage.updatedAt ?? Date.now(),
    },
    leases,
    budget: {
      ...spendBudget,
      dlqCount: dlq.activeCount,
      dlqItems: dlq.items,
      ntfyConfigured: isPhoneNotifyConfigured(),
      securityLevel: secStatus.securityLevel,
      shellEnabled: secStatus.shellEnabled,
    },
  });
});

app.get('/api/aletheia/self-edit/runs', rateLimitGeneral, (c) => {
  return c.json({ ok: true, runs: listSelfEditRuns() });
});

app.post('/api/aletheia/self-edit/runs', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      goal?: string;
      targetFiles?: string[];
      specialistId?: string;
    };
    const run = await createSelfEditRun({
      goal: String(body.goal || ''),
      targetFiles: Array.isArray(body.targetFiles) ? body.targetFiles : undefined,
      specialistId: typeof body.specialistId === 'string' ? body.specialistId : undefined,
    });
    return c.json({ ok: true, run }, 201);
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Failed to start self-edit run' }, 400);
  }
});

app.post('/api/aletheia/self-edit/runs/:id/verify', rateLimitGeneral, async (c) => {
  const id = String(c.req.param('id') || '').trim();
  try {
    const body = (await c.req.json().catch(() => ({}))) as { testPattern?: string; fullBuild?: boolean };
    const run = await verifySelfEditRun(id, {
      testPattern: typeof body.testPattern === 'string' ? body.testPattern : undefined,
      fullBuild: Boolean(body.fullBuild),
    });
    return c.json({ ok: true, run });
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Verification failed' }, 400);
  }
});

app.post('/api/aletheia/self-edit/runs/:id/promote', rateLimitGeneral, async (c) => {
  const id = String(c.req.param('id') || '').trim();
  try {
    const run = await promoteSelfEditRun(id);
    return c.json({ ok: true, run });
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Promote failed' }, 400);
  }
});

app.post('/api/aletheia/self-edit/runs/:id/reject', rateLimitGeneral, async (c) => {
  const id = String(c.req.param('id') || '').trim();
  try {
    const run = await rejectSelfEditRun(id);
    return c.json({ ok: true, run });
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Reject failed' }, 400);
  }
});

app.get('/api/aletheia/harness/prompt-blocks', rateLimitGeneral, async (c) => {
  const specs: Array<{ file: string; label: string; category: 'core' | 'extension' | 'memory' }> = [
    { file: 'SOUL.md', label: 'Soul & Worldview', category: 'core' },
    { file: 'POLICY.md', label: 'Model & Safety Policy', category: 'core' },
    { file: 'talk-persona.md', label: 'Talk Persona', category: 'extension' },
    { file: 'coordinator-persona.md', label: 'Coordinator Persona', category: 'extension' },
    { file: 'meta-prompt-compiler.md', label: 'Meta-Prompt Compiler', category: 'extension' },
    { file: 'compaction-prompt.md', label: 'Compaction Protocol', category: 'extension' },
    { file: 'inbox-synthesizer.md', label: 'Inbox Synthesizer', category: 'extension' },
    { file: 'MEMORY.md', label: 'Working Memory', category: 'memory' },
  ];
  const blocks = await Promise.all(
    specs.map(async (s) => {
      const fullPath = path.join(HARNESS_PROMPTS_DIR, s.file);
      try {
        const content = await fsp.readFile(fullPath, 'utf-8');
        const bytes = Buffer.byteLength(content, 'utf-8');
        const estimatedTokens = Math.max(1, Math.ceil(content.length / 4));
        return {
          id: s.file,
          label: s.label,
          category: s.category,
          path: fullPath,
          bytes,
          estimatedTokens,
          content,
        };
      } catch {
        return null;
      }
    }),
  );
  const valid = blocks.filter((b): b is NonNullable<typeof b> => b !== null);
  const totalTokens = valid.reduce((sum, b) => sum + b.estimatedTokens, 0);
  return c.json({ ok: true, totalTokens, blocks: valid });
});

app.get('/api/aletheia/pods/plans', rateLimitGeneral, (c) => {
  const limitRaw = Number(c.req.query('limit') || 20);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(50, Math.round(limitRaw))) : 20;
  return c.json({ ok: true, plans: listPodPlans(limit) });
});

app.get('/api/aletheia/pods/:podId/plan', rateLimitGeneral, (c) => {
  const podId = String(c.req.param('podId') || '').trim();
  if (!/^[a-zA-Z0-9_-]{3,80}$/.test(podId)) {
    return c.json({ ok: false, error: 'Invalid podId format' }, 400);
  }
  const plan = readPodPlan(podId);
  if (!plan) {
    return c.json({ ok: false, error: `No plan.md found for pod ${podId}` }, 404);
  }
  return c.json({ ok: true, ...plan });
});

app.get('/api/aletheia/cron/status', rateLimitGeneral, (_c) => {
  const consolidations = readDreamConsolidations();
  const dreamReceipts = readDreamRunReceipts(resolveDreamUsageLogPath());
  const dream = computeDreamOverviewSummary(consolidations, dreamReceipts);
  const timers: Array<{
    unit: string;
    activates: string;
    nextAt: number | null;
    leftSec: number | null;
    lastAt: number | null;
    passedSec: number | null;
    active: boolean;
  }> = [];

  try {
    const raw = execFileSync(
      'systemctl',
      ['list-timers', '--all', '--no-pager', '--output=json', 'aletheia*'],
      { encoding: 'utf8', timeout: 4000 },
    );
    const parsed = JSON.parse(raw) as Array<{
      unit?: string;
      activates?: string;
      next?: number;
      left?: number;
      last?: number;
      passed?: number;
    }>;
    const nowMs = Date.now();
    for (const row of Array.isArray(parsed) ? parsed : []) {
      const nextMs = typeof row.next === 'number' && row.next > 0 ? Math.round(row.next / 1000) : null;
      const lastMs = typeof row.last === 'number' && row.last > 0 ? Math.round(row.last / 1000) : null;
      const leftSec = nextMs ? Math.max(0, Math.round((nextMs - nowMs) / 1000)) : null;
      const passedSec = lastMs ? Math.max(0, Math.round((nowMs - lastMs) / 1000)) : null;
      if (!row.unit) continue;
      timers.push({
        unit: String(row.unit),
        activates: String(row.activates || ''),
        nextAt: nextMs,
        leftSec,
        lastAt: lastMs,
        passedSec,
        active: Boolean(nextMs),
      });
    }
  } catch {
    // Graceful fallback if systemctl is restricted in test/dev environments.
  }

  return _c.json({ ok: true, timers, dream });
});

app.get('/api/aletheia/harness/meta-template', rateLimitGeneral, (_c) => {
  const templatePath = '/srv/aletheia/prompts/specialist-meta-template.yaml';
  try {
    const content = fs.readFileSync(templatePath, 'utf8');
    return _c.json({ ok: true, path: templatePath, content });
  } catch {
    return _c.json({ ok: false, path: templatePath, error: 'Meta-template YAML not found' }, 404);
  }
});

app.post('/api/aletheia/pods/dispatch', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const missionTitle = typeof body.missionTitle === 'string' ? body.missionTitle.trim() : '';
    const goal = typeof body.goal === 'string' ? body.goal.trim() : '';
    if (!missionTitle || !goal) {
      return c.json({ ok: false, error: 'missionTitle and goal are required' }, 400);
    }
    const mode =
      body.mode === 'debby' ||
      body.mode === 'kurzgesagt' ||
      body.mode === 'nz-tradies' ||
      body.mode === 'dark-factory'
        ? body.mode
        : undefined;
    const stages = body.stages === '2-stage' ? '2-stage' : '3-stage';
    const prio =
      body.priority === 'low' || body.priority === 'normal' || body.priority === 'high' || body.priority === 'critical'
        ? body.priority
        : 'high';
    const res = await dispatchSpecialistPod({
      missionTitle,
      goal,
      mode,
      stages,
      cwd: typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : undefined,
      repo: typeof body.repo === 'string' && body.repo.trim() ? body.repo.trim() : undefined,
      specialist:
        typeof body.specialist === 'string' && body.specialist.trim()
          ? body.specialist.trim()
          : typeof body.specialistRole === 'string' && body.specialistRole.trim()
            ? body.specialistRole.trim()
            : undefined,
      stagesPlan: Array.isArray(body.stagesPlan)
        ? (body.stagesPlan as Array<string | { specialist: string; stageGoal?: string; ownedPaths?: string[]; handoffContract?: string }>)
        : undefined,
      allowWorktreeReference: body.allowWorktreeReference === true,
      priority: prio,
      startImmediately: body.startImmediately !== false,
    });
    return c.json({ ok: true, ...res }, 201);
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Pod dispatch failed' }, 400);
  }
});

app.get('/api/aletheia/pods/:podId/channel', rateLimitGeneral, (c) => {
  const podId = String(c.req.param('podId') || '').trim();
  if (!podId) return c.json({ ok: false, error: 'podId required' }, 400);
  const packets = readPodContextChannel(podId);
  return c.json({ ok: true, podId, packets });
});

app.post('/api/aletheia/harness/specialist-hygiene', rateLimitGeneral, async (c) => {
  try {
    const report = await runDreamSpecialistHygiene({
      onNotify: ({ title, body }) => {
        recordNotification({ kind: 'supervisor_action', severity: 'info', title, body, agent: 'Dreaming Hygiene' });
      },
    });
    return c.json(report);
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Specialist hygiene failed' }, 500);
  }
});

app.post('/api/aletheia/pods/:podId/promote', rateLimitGeneral, async (c) => {
  const podId = String(c.req.param('podId') || '').trim();
  const body = (await c.req.json().catch(() => ({}))) as {
    force?: boolean;
    skipBuild?: boolean;
    pushToMain?: boolean;
    autoFixOnFail?: boolean;
    maxAutoFixRounds?: number;
  };
  const result = await promotePodWorktree({
    podId,
    force: body?.force === true,
    skipBuild: body?.skipBuild === true,
    pushToMain: body?.pushToMain === true,
    autoFixOnFail: body?.autoFixOnFail,
    maxAutoFixRounds: typeof body?.maxAutoFixRounds === 'number' ? body.maxAutoFixRounds : undefined,
  });
  return c.json(result, result.ok ? 200 : (result.blockedByGateA || result.blockedByReadiness) ? 409 : 400);
});

app.post('/api/aletheia/harness/dream-factory/dry-run', rateLimitGeneral, async (c) => {
  const receipt = runDreamFactoryDryRun();
  const dreamFactory = getDreamFactoryOverview();
  return c.json({ ok: true, receipt, dreamFactory });
});

app.post('/api/aletheia/harness/consolidations/:id/action', rateLimitGeneral, async (c) => {
  const id = String(c.req.param('id') || '').trim();
  if (!id) {
    return c.json({ ok: false, error: 'Consolidation proposal id is required' }, 400);
  }
  let body: { action?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
  }
  const action = String(body.action || '').trim();
  if (action !== 'stage_briefing' && action !== 'dismiss') {
    return c.json(
      { ok: false, error: 'action must be "stage_briefing" or "dismiss"' },
      400,
    );
  }

  const doc = readDreamConsolidations();
  const proposal = doc.proposals.find((p) => p.id === id);
  if (!proposal) {
    return c.json({ ok: false, error: `Consolidation proposal not found: ${id}` }, 404);
  }

  if (action === 'dismiss') {
    proposal.status = 'DISMISSED';
    doc.updated_at = new Date().toISOString();
    doc.counts = computeConsolidationCounts(doc.proposals);
    writeDreamConsolidationsAtomic(doc);
    return c.json({ ok: true, action, proposal, counts: doc.counts });
  }

  // action === 'stage_briefing': push proposal into Stop-Briefings
  const targetArtifacts =
    Array.isArray(proposal.targets) && proposal.targets.length > 0
      ? proposal.targets.slice(0, 6).map((t) => ({
          path: t,
          kind: 'file',
        }))
      : [{ path: HARNESS_CONSOLIDATIONS_PATH, kind: 'json' }];

  const envelope = {
    runId: `dream-${proposal.id}`,
    taskTitle: `Dream Consolidation: ${proposal.title}`,
    status: 'NEEDS_DECISION',
    summary: proposal.summary,
    artifacts: targetArtifacts,
    receipts: {
      phases: ['dream_scan', 'conflict_detection', 'gate_a_stage'],
      testsPassed: 0,
      testsTotal: 0,
      spendUsd: 0,
      durationSec: 1,
    },
    findings: (Array.isArray(proposal.evidence) ? proposal.evidence : [])
      .slice(0, 5)
      .map((ev, idx) => ({
        title: `Evidence ${idx + 1}`,
        detail: ev,
      })),
    risks: [
      {
        severity: proposal.severity === 'high' ? 'high' : proposal.severity === 'low' ? 'low' : 'medium',
        detail: proposal.recommended_action || 'Review proposed rule/skill update before applying.',
      },
    ],
    decisions: [
      {
        code: 'D1',
        prompt: proposal.recommended_action || `Approve applying consolidation proposal "${proposal.title}"?`,
        options: [
          { code: 'A', label: 'Approve & apply recommended change' },
          { code: 'B', label: 'Defer / keep current files unchanged' },
        ],
      },
    ],
  };

  const staged = createStopBriefing(envelope, { source: 'api' }, { checkDisk: false });
  if (!staged.ok) {
    return c.json(
      { ok: false, error: 'Failed to stage Stop-Briefing', violations: staged.violations },
      422,
    );
  }

  proposal.status = 'STAGED_BRIEFING';
  proposal.staged_briefing_id = staged.briefing.id;
  doc.updated_at = new Date().toISOString();
  doc.counts = computeConsolidationCounts(doc.proposals);
  writeDreamConsolidationsAtomic(doc);

  return c.json(
    {
      ok: true,
      action,
      proposal,
      briefing: staged.briefing,
      pendingCount: staged.pendingCount,
      counts: doc.counts,
    },
    201,
  );
});


// ── Universal Media / File Upload for Mobile Talk ────────────────────

const ALETHEIA_UPLOADS_DIR = process.env.ALETHEIA_UPLOADS_DIR || '/srv/aletheia/data/uploads';
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_IMAGE_DATA_URL_BYTES = 8 * 1024 * 1024; // 8 MB inline vision cap
const MAX_TEXT_PREVIEW_CHARS = 12_000;

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonl', '.yaml', '.yml',
  '.xml', '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.py', '.sh', '.bash', '.sql', '.log', '.ini', '.toml', '.env', '.cfg', '.conf',
]);

function sanitizeUploadFilename(rawName: string): string {
  const base = path.basename(rawName || 'upload.bin');
  const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || 'upload.bin').slice(0, 120);
}

function extractPdfTextPreview(filePath: string): string | undefined {
  try {
    const out = execFileSync('pdftotext', ['-layout', '-nopgbrk', filePath, '-'], {
      timeout: 8000,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
    });
    const trimmed = (out || '').trim();
    if (trimmed) return trimmed.slice(0, MAX_TEXT_PREVIEW_CHARS);
  } catch {
    // fallback to python3 pypdf/fitz
  }
  try {
    const pyScript = `
import sys
p = sys.argv[1]
text = ""
try:
    import fitz
    doc = fitz.open(p)
    text = "\n".join(page.get_text() for page in doc[:20])
except Exception:
    try:
        from pypdf import PdfReader
        r = PdfReader(p)
        text = "\n".join((page.extract_text() or "") for page in r.pages[:20])
    except Exception:
        text = ""
print(text[:12000])
`;
    const out = execFileSync('python3', ['-c', pyScript, filePath], {
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
    });
    const trimmed = (out || '').trim();
    if (trimmed) return trimmed.slice(0, MAX_TEXT_PREVIEW_CHARS);
  } catch {
    // ignore
  }
  return undefined;
}

function extractDocxTextPreview(filePath: string): string | undefined {
  try {
    const pyScript = `
import sys, zipfile, xml.etree.ElementTree as ET
with zipfile.ZipFile(sys.argv[1]) as z:
    xml_bytes = z.read("word/document.xml")
root = ET.fromstring(xml_bytes)
parts = [el.text for el in root.iter() if el.tag.endswith("}t") and el.text]
print(" ".join(parts)[:12000])
`;
    const out = execFileSync('python3', ['-c', pyScript, filePath], {
      timeout: 8000,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
    });
    const trimmed = (out || '').trim();
    if (trimmed) return trimmed.slice(0, MAX_TEXT_PREVIEW_CHARS);
  } catch {
    // ignore
  }
  return undefined;
}

app.post('/api/aletheia/upload', rateLimitGeneral, async (c) => {
  try {
    const formData = await c.req.formData();
    const file = formData.get('file');
    if (!file || typeof file === 'string') {
      return c.json({ ok: false, error: 'Multipart field "file" is required' }, 400);
    }

    const sizeBytes = file.size;
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
      return c.json({ ok: false, error: 'Uploaded file is empty' }, 400);
    }
    if (sizeBytes > MAX_UPLOAD_BYTES) {
      return c.json(
        { ok: false, error: `File exceeds 25 MB upload cap (${(sizeBytes / (1024 * 1024)).toFixed(1)} MB)` },
        413,
      );
    }

    const originalName = file.name || 'upload.bin';
    const safeName = sanitizeUploadFilename(originalName);
    const mimeType = (file.type || 'application/octet-stream').trim().toLowerCase();
    const ext = path.extname(safeName).toLowerCase();

    if (!fs.existsSync(ALETHEIA_UPLOADS_DIR)) {
      fs.mkdirSync(ALETHEIA_UPLOADS_DIR, { recursive: true });
    }

    const uniqueName = `${Date.now()}-${safeName}`;
    const savedPath = path.join(ALETHEIA_UPLOADS_DIR, uniqueName);
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    fs.writeFileSync(savedPath, buffer);

    let textPreview: string | undefined;
    let imageDataUrl: string | undefined;

    if (mimeType.startsWith('image/')) {
      if (sizeBytes <= MAX_IMAGE_DATA_URL_BYTES) {
        imageDataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
      }
    } else if (mimeType === 'application/pdf' || ext === '.pdf') {
      textPreview = extractPdfTextPreview(savedPath);
    } else if (
      ext === '.docx' ||
      mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      textPreview = extractDocxTextPreview(savedPath);
    } else if (
      mimeType.startsWith('text/') ||
      mimeType === 'application/json' ||
      mimeType === 'application/xml' ||
      TEXT_EXTENSIONS.has(ext)
    ) {
      textPreview = buffer.toString('utf8').slice(0, MAX_TEXT_PREVIEW_CHARS);
    }

    return c.json({
      ok: true,
      attachment: {
        name: safeName,
        mimeType,
        sizeBytes,
        savedPath,
        ...(textPreview ? { textPreview } : {}),
        ...(imageDataUrl ? { imageDataUrl } : {}),
      } satisfies TalkAttachment,
    });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Upload failed' },
      500,
    );
  }
});

// ── Shared To-Do List API (/srv/aletheia/data/todos.json) ──────────────────

app.get('/api/aletheia/todos', rateLimitGeneral, (c) => {
  const includeCompleted = c.req.query('includeCompleted') !== 'false';
  const rawPriority = c.req.query('priority');
  const priority =
    rawPriority === 'low' || rawPriority === 'medium' || rawPriority === 'high'
      ? (rawPriority as TodoPriority)
      : undefined;
  const result = listTodos({ includeCompleted, priority });
  return c.json({ ok: true, ...result });
});

app.post('/api/aletheia/todos', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) {
      return c.json({ ok: false, error: 'title is required' }, 400);
    }
    const item = addTodo({
      title,
      priority: typeof body.priority === 'string' ? body.priority : undefined,
      dueDate: typeof body.dueDate === 'string' ? body.dueDate : undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
    });
    recordNotification({ kind: 'todo_changed', severity: 'info', title: `To-do added: ${item.title}`, agent: 'To-Do Sync' });
    return c.json({ ok: true, item }, 201);
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Failed to create todo' }, 400);
  }
});

app.patch('/api/aletheia/todos/:id', rateLimitGeneral, async (c) => {
  try {
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const updated = updateTodo(id, {
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.completed === 'boolean' ? { completed: body.completed } : {}),
      ...(typeof body.priority === 'string' ? { priority: body.priority } : {}),
      ...(body.dueDate === null || typeof body.dueDate === 'string'
        ? { dueDate: body.dueDate as string | null }
        : {}),
      ...(body.notes === null || typeof body.notes === 'string'
        ? { notes: body.notes as string | null }
        : {}),
    });
    if (!updated) {
      return c.json({ ok: false, error: 'Todo item not found' }, 404);
    }
    recordNotification({ kind: 'todo_changed', severity: 'info', title: `To-do updated: ${updated.title}`, agent: 'To-Do Sync' });
    return c.json({ ok: true, item: updated });
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Failed to update todo' }, 400);
  }
});

app.delete('/api/aletheia/todos/:id', rateLimitGeneral, (c) => {
  const id = c.req.param('id');
  const removed = deleteTodo(id);
  if (!removed) {
    return c.json({ ok: false, error: 'Todo item not found' }, 404);
  }
  recordNotification({ kind: 'todo_changed', severity: 'info', title: 'To-do removed', body: id, agent: 'To-Do Sync' });
  return c.json({ ok: true, removed });
});

// ── Shared Voice Journal / Diary API (Strictly Additive Obsidian Writer) ───

app.get('/api/aletheia/journal', rateLimitGeneral, (c) => {
  const rawLimit = Number(c.req.query('limit') || 20);
  const dateKey = c.req.query('date') || undefined;
  const result = listJournalEntries({
    limit: Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 20,
    dateKey,
  });
  return c.json({ ok: true, ...result });
});

app.post('/api/aletheia/journal', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const rawText = typeof body.rawText === 'string' ? body.rawText.trim() : '';
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    if (!rawText && !content) {
      return c.json({ ok: false, error: 'Either rawText or content is required' }, 400);
    }
    const entry = await createJournalEntry({
      ...(rawText ? { rawText } : {}),
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(content ? { content } : {}),
      ...(Array.isArray(body.tags) ? { tags: body.tags.map(String) } : {}),
      ...(typeof body.mood === 'string' ? { mood: body.mood } : {}),
      ...(Array.isArray(body.actionItems) ? { actionItems: body.actionItems.map(String) } : {}),
    });
    return c.json({ ok: true, entry }, 201);
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to log journal entry' },
      400,
    );
  }
});


// ── Native Web Push (VAPID) API ────────────────────────────────────────────

app.get('/api/aletheia/push/vapid-key', rateLimitGeneral, (c) => {
  try {
    const publicKey = getVapidPublicKey();
    const subscriptionCount = listPushSubscriptions().length;
    return c.json({ ok: true, publicKey, subscriptionCount });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to load VAPID key' },
      500,
    );
  }
});

app.post('/api/aletheia/push/subscribe', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const subObj =
      body.subscription && typeof body.subscription === 'object'
        ? (body.subscription as Record<string, unknown>)
        : body;
    const endpoint = typeof subObj.endpoint === 'string' ? subObj.endpoint.trim() : '';
    const keys =
      subObj.keys && typeof subObj.keys === 'object'
        ? (subObj.keys as Record<string, unknown>)
        : {};
    const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
    const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';

    if (!endpoint || !p256dh || !auth) {
      return c.json(
        { ok: false, error: 'endpoint, keys.p256dh, and keys.auth are required' },
        400,
      );
    }

    const result = upsertPushSubscription({
      endpoint,
      expirationTime:
        typeof subObj.expirationTime === 'number' || subObj.expirationTime === null
          ? (subObj.expirationTime as number | null)
          : null,
      keys: { p256dh, auth },
      userAgent: c.req.header('user-agent') || undefined,
      label: typeof body.label === 'string' ? body.label : undefined,
    });
    return c.json({ ok: true, ...result }, 201);
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to save push subscription' },
      400,
    );
  }
});

app.delete('/api/aletheia/push/subscribe', rateLimitGeneral, async (c) => {
  try {
    const queryEndpoint = c.req.query('endpoint') || '';
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const endpoint =
      (typeof body.endpoint === 'string' ? body.endpoint.trim() : '') || queryEndpoint.trim();
    if (!endpoint) {
      return c.json({ ok: false, error: 'endpoint is required' }, 400);
    }
    const result = removePushSubscription(endpoint);
    return c.json({ ok: true, ...result });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to remove push subscription' },
      400,
    );
  }
});

// ── Batch Voiceover Queue & Teleprompter Recording API ─────────────────────

app.get('/api/aletheia/voiceovers', rateLimitGeneral, (c) => {
  const result = listVoiceovers();
  return c.json({ ok: true, ...result });
});

app.post('/api/aletheia/voiceovers', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const script = typeof body.script === 'string' ? body.script.trim() : '';
    if (!title || !script) {
      return c.json({ ok: false, error: 'title and script are required' }, 400);
    }
    const item = enqueueVoiceover({
      title,
      script,
      estimatedSeconds:
        typeof body.estimatedSeconds === 'number' ? body.estimatedSeconds : undefined,
      scenes: Array.isArray(body.scenes) ? (body.scenes as VoiceoverScene[]) : undefined,
      sourcePath: typeof body.sourcePath === 'string' ? body.sourcePath : undefined,
      pronunciationNote:
        typeof body.pronunciationNote === 'string' ? body.pronunciationNote : undefined,
    });
    return c.json({ ok: true, item }, 201);
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to enqueue voiceover' },
      400,
    );
  }
});

async function parseVoiceoverAudioUpload(
  c: Context,
): Promise<{ buffer: Buffer; mimeType: string; durationSeconds?: number }> {
  const contentType = (c.req.header('content-type') || '').toLowerCase();

  let buffer: Buffer;
  let mimeType = 'audio/webm';
  let durationSeconds: number | undefined;

  if (contentType.includes('multipart/form-data')) {
    const formData = await c.req.formData();
    const file = formData.get('audio') ?? formData.get('file');
    if (!file || typeof file === 'string') {
      throw new Error('Multipart field "audio" or "file" is required');
    }
    buffer = Buffer.from(await file.arrayBuffer());
    const formMime = formData.get('mimeType');
    mimeType =
      (typeof formMime === 'string' && formMime.trim()) ||
      file.type ||
      'audio/webm';
    const rawDuration = formData.get('durationSeconds');
    if (typeof rawDuration === 'string' && rawDuration.trim()) {
      const parsed = Number(rawDuration);
      if (Number.isFinite(parsed) && parsed > 0) durationSeconds = parsed;
    }
  } else {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const rawBase64 =
      typeof body.audioBase64 === 'string'
        ? body.audioBase64.trim()
        : typeof body.audio === 'string'
          ? body.audio.trim()
          : '';
    if (!rawBase64) {
      throw new Error('audioBase64 (or multipart audio file) is required');
    }
    const dataUrlMatch = /^data:([^;]+);base64,(.+)$/s.exec(rawBase64);
    const b64Payload = dataUrlMatch ? dataUrlMatch[2] : rawBase64;
    mimeType =
      (typeof body.mimeType === 'string' && body.mimeType.trim()) ||
      (dataUrlMatch ? dataUrlMatch[1] : 'audio/webm');
    buffer = Buffer.from(b64Payload, 'base64');
    if (typeof body.durationSeconds === 'number' && Number.isFinite(body.durationSeconds)) {
      durationSeconds = body.durationSeconds;
    }
  }

  return { buffer, mimeType, durationSeconds };
}

app.post('/api/aletheia/voiceovers/:id/recording', rateLimitGeneral, async (c) => {
  try {
    const id = c.req.param('id');
    const { buffer, mimeType, durationSeconds } = await parseVoiceoverAudioUpload(c);

    const updated = saveVoiceoverRecording(id, { buffer, mimeType, durationSeconds });
    if (!updated) {
      return c.json({ ok: false, error: 'Voiceover item not found' }, 404);
    }
    return c.json({ ok: true, item: updated });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to save voiceover recording' },
      400,
    );
  }
});

app.post('/api/aletheia/voiceovers/:id/scenes/:sceneIndex/recording', rateLimitGeneral, async (c) => {
  try {
    const id = c.req.param('id');
    const sceneIndex = Number.parseInt(c.req.param('sceneIndex'), 10);
    if (!Number.isInteger(sceneIndex) || sceneIndex < 0) {
      return c.json({ ok: false, error: 'Invalid sceneIndex' }, 400);
    }
    const { buffer, mimeType, durationSeconds } = await parseVoiceoverAudioUpload(c);
    const updated = saveSceneRecording(id, sceneIndex, { buffer, mimeType, durationSeconds });
    if (!updated) {
      return c.json({ ok: false, error: 'Voiceover item not found' }, 404);
    }
    return c.json({ ok: true, item: updated });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to save scene recording' },
      400,
    );
  }
});

app.delete('/api/aletheia/voiceovers/:id/scenes/:sceneIndex/recording', rateLimitGeneral, (c) => {
  try {
    const id = c.req.param('id');
    const sceneIndex = Number.parseInt(c.req.param('sceneIndex'), 10);
    if (!Number.isInteger(sceneIndex) || sceneIndex < 0) {
      return c.json({ ok: false, error: 'Invalid sceneIndex' }, 400);
    }
    const updated = deleteSceneRecording(id, sceneIndex);
    if (!updated) {
      return c.json({ ok: false, error: 'Voiceover item not found' }, 404);
    }
    return c.json({ ok: true, item: updated });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to delete scene recording' },
      400,
    );
  }
});

app.get('/api/aletheia/voiceovers/:id/scenes/:sceneIndex/audio', rateLimitGeneral, (c) => {
  const id = c.req.param('id');
  const sceneIndex = Number.parseInt(c.req.param('sceneIndex'), 10);
  const found = getSceneRecording(id, sceneIndex);
  if (!found || !found.recording.audioPath || !fs.existsSync(found.recording.audioPath)) {
    return c.json({ ok: false, error: 'Recorded scene audio not found' }, 404);
  }
  const data = fs.readFileSync(found.recording.audioPath);
  return new Response(data, {
    status: 200,
    headers: {
      'Content-Type': found.recording.mimeType || 'audio/webm',
      'Content-Length': String(data.length),
      'Cache-Control': 'no-store',
    },
  });
});

app.post('/api/aletheia/voiceovers/:id/stitch', rateLimitGeneral, async (c) => {
  try {
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const gapSeconds =
      typeof body.gapSeconds === 'number' && Number.isFinite(body.gapSeconds) && body.gapSeconds >= 0
        ? body.gapSeconds
        : undefined;
    const updated = stitchSceneRecordings(id, { gapSeconds });
    if (!updated) {
      return c.json({ ok: false, error: 'Voiceover item not found' }, 404);
    }
    return c.json({ ok: true, item: updated });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to stitch scene recordings' },
      400,
    );
  }
});

app.get('/api/aletheia/voiceovers/:id/audio', rateLimitGeneral, (c) => {
  const id = c.req.param('id');
  const item = getVoiceover(id);
  if (!item || !item.audioPath || !fs.existsSync(item.audioPath)) {
    return c.json({ ok: false, error: 'Recorded audio not found' }, 404);
  }
  const data = fs.readFileSync(item.audioPath);
  return new Response(data, {
    status: 200,
    headers: {
      'Content-Type': item.mimeType || 'audio/webm',
      'Content-Length': String(data.length),
      'Cache-Control': 'no-store',
    },
  });
});

app.delete('/api/aletheia/voiceovers/:id', rateLimitGeneral, (c) => {
  const id = c.req.param('id');
  const result = deleteVoiceover(id);
  if (!result.removed) {
    return c.json({ ok: false, error: 'Voiceover item not found' }, 404);
  }
  return c.json({ ok: true, ...result });
});

// ── Multi-Thread Conversations API (/srv/aletheia/data/threads.json) ───────

app.get('/api/aletheia/threads', rateLimitGeneral, (c) => {
  const result = listThreads(undefined, getMainSessionSeedHint());
  return c.json({ ok: true, ...result });
});

app.post('/api/aletheia/threads', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const thread = createThread({
      title: typeof body.title === 'string' ? body.title : undefined,
      pinned: typeof body.pinned === 'boolean' ? body.pinned : undefined,
    });
    getOrCreateSession(thread.sessionKey);
    recordNotification({ kind: 'thread_updated', severity: 'info', title: `New thread: ${thread.title}`, agent: 'Threads Sync' });
    return c.json({ ok: true, thread }, 201);
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Failed to create thread' }, 400);
  }
});

app.patch('/api/aletheia/threads/:id', rateLimitGeneral, async (c) => {
  try {
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const updated = updateThread(id, {
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.pinned === 'boolean' ? { pinned: body.pinned } : {}),
    });
    if (!updated) {
      return c.json({ ok: false, error: 'Thread not found' }, 404);
    }
    recordNotification({ kind: 'thread_updated', severity: 'info', title: `Thread updated: ${updated.title}`, agent: 'Threads Sync' });
    return c.json({ ok: true, thread: updated });
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Failed to update thread' }, 400);
  }
});

app.post('/api/aletheia/threads/mirror', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const threadId = typeof body.threadId === 'string' ? body.threadId.trim() : '';
    if (!threadId) {
      return c.json({ ok: false, error: 'threadId is required' }, 400);
    }
    const rawMsgs = Array.isArray(body.messages) ? body.messages : [];
    const messages = rawMsgs
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      .map((m) => ({
        id: typeof m.id === 'string' ? m.id : undefined,
        role: (m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user') as 'user' | 'assistant' | 'system',
        text: typeof m.text === 'string' ? m.text : typeof m.content === 'string' ? m.content : '',
        ts: typeof m.ts === 'number' ? m.ts : undefined,
      }));
    const result = mirrorExternalThread({
      threadId,
      title: typeof body.title === 'string' ? body.title : undefined,
      source: typeof body.source === 'string' ? body.source : 'friday',
      pinned: typeof body.pinned === 'boolean' ? body.pinned : undefined,
      updatedAt: typeof body.updatedAt === 'number' ? body.updatedAt : undefined,
      messages,
    });
    return c.json({ ok: true, ...result });
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : 'Failed to mirror thread' }, 400);
  }
});

app.delete('/api/aletheia/threads/mirror/:id', rateLimitGeneral, (c) => {
  const id = c.req.param('id');
  const source = c.req.query('source') || 'friday';
  const res = deleteMirroredExternalThread(id, source);
  return c.json({ ok: true, ...res });
});

app.delete('/api/aletheia/threads/:id', rateLimitGeneral, (c) => {
  const id = c.req.param('id');
  const result = deleteThread(id);
  if (!result) {
    return c.json({ ok: false, error: 'Thread not found' }, 404);
  }
  clearOrDeleteSession(result.removed.sessionKey);
  return c.json({ ok: true, ...result });
});

// ── Interactive Paper & Voice Reader API ─────────────────────────────

app.post('/api/aletheia/reader/upload', rateLimitGeneral, async (c) => {
  try {
    const formData = await c.req.formData();
    const file = formData.get('file');
    if (!file || typeof file === 'string') {
      return c.json({ ok: false, error: 'Multipart field "file" is required' }, 400);
    }
    const rawTitle = formData.get('title');
    const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : undefined;
    const buffer = Buffer.from(await file.arrayBuffer());
    const stored = await saveReaderDocument({
      originalName: file.name || 'paper.pdf',
      mimeType: file.type || undefined,
      buffer,
      title,
    });
    return c.json({ ok: true, file: stored }, 201);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to upload reader document';
    const status = /exceeds/i.test(msg) ? 413 : 400;
    return c.json({ ok: false, error: msg }, status);
  }
});

app.get('/api/aletheia/reader/files', rateLimitGeneral, async (c) => {
  try {
    const files = await listReaderDocuments();
    return c.json({ ok: true, count: files.length, files });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to list reader files' },
      500,
    );
  }
});

app.get('/api/aletheia/reader/files/:id', rateLimitGeneral, async (c) => {
  const id = c.req.param('id');
  const doc = await getReaderDocument(id);
  if (!doc) {
    return c.json({ ok: false, error: 'Reader document not found' }, 404);
  }

  try {
    const stat = await fsp.stat(doc.filePath);
    const total = stat.size;
    const rangeHeader = c.req.header('range');

    if (rangeHeader) {
      const m = /^bytes=(d*)-(d*)$/.exec(rangeHeader.trim());
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${total}` },
          });
        }
        const chunkLen = end - start + 1;
        const fh = await fsp.open(doc.filePath, 'r');
        try {
          const buf = Buffer.alloc(chunkLen);
          await fh.read(buf, 0, chunkLen, start);
          return new Response(buf, {
            status: 206,
            headers: {
              'Content-Type': doc.mimeType,
              'Content-Length': String(chunkLen),
              'Content-Range': `bytes ${start}-${end}/${total}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'private, max-age=300',
            },
          });
        } finally {
          await fh.close();
        }
      }
    }

    const buf = await fsp.readFile(doc.filePath);
    return new Response(buf, {
      status: 200,
      headers: {
        'Content-Type': doc.mimeType,
        'Content-Length': String(buf.length),
        'Accept-Ranges': 'bytes',
        'Content-Disposition': `inline; filename="${doc.originalName}"`,
        'Cache-Control': 'private, max-age=300',
      },
    });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to serve reader file' },
      500,
    );
  }
});

app.get('/api/aletheia/reader/article', rateLimitGeneral, async (c) => {
  const url = String(c.req.query('url') || '').trim();
  if (!url) {
    return c.json({ ok: false, error: 'Query parameter "url" is required' }, 400);
  }
  try {
    const article = await fetchReadableArticle(url);
    return c.json({ ok: true, article });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to extract article';
    const status = /blocked|invalid|required|protocol|credentials/i.test(msg) ? 400 : 502;
    return c.json({ ok: false, error: msg }, status);
  }
});

app.get('/api/aletheia/reader/vault', rateLimitGeneral, async (c) => {
  const relPath = String(c.req.query('path') || '').trim();
  if (!relPath) {
    return c.json({ ok: false, error: 'Query parameter "path" is required' }, 400);
  }
  try {
    const note = await readReaderVaultNote(relPath);
    return c.json({ ok: true, readOnly: true, note });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to read vault note';
    const status = /not found/i.test(msg) ? 404 : 400;
    return c.json({ ok: false, error: msg }, status);
  }
});

app.get('/api/aletheia/notifications', rateLimitGeneral, (c) => {
  const since = c.req.query('since') || undefined;
  const limitRaw = c.req.query('limit');
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
  const payload = listNotifications({ since, limit });
  return c.json({ ok: true, ...payload });
});

app.post('/api/aletheia/notifications/clear', rateLimitGeneral, (c) => {
  const payload = clearNotifications();
  return c.json({ ok: true, ...payload });
});

app.get('/api/aletheia/team/comms', rateLimitGeneral, (c) => {
  const limitRaw = c.req.query('limit');
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
  const podId = c.req.query('podId') || undefined;
  return c.json({ ok: true, items: listTeamComms({ limit, podId }) });
});

app.post('/api/aletheia/team/comms/clear', rateLimitGeneral, (c) => {
  return c.json({ ok: true, ...clearTeamComms() });
});

app.post('/api/aletheia/repo-intel', rateLimitGeneral, async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || 'list_repos').trim().toLowerCase();
    if (action === 'jev_glob') {
      const root = String(body.root || body.repo || '').trim();
      const question = String(body.question || '').trim();
      const res = await jevGlobFanOut({
        root,
        glob: typeof body.glob === 'string' ? body.glob : undefined,
        question,
        maxFiles: typeof body.maxFiles === 'number' ? body.maxFiles : (typeof body.max_files === 'number' ? body.max_files : undefined),
        topK: typeof body.topK === 'number' ? body.topK : (typeof body.top_k === 'number' ? body.top_k : undefined),
        minProb: typeof body.minProb === 'number' ? body.minProb : (typeof body.min_prob === 'number' ? body.min_prob : undefined),
      });
      return c.json(res);
    }
    if (action === 'list_repos') return c.json(listExternalRepos());
    if (action === 'clone') return c.json(await cloneExternalRepo(String(body.slug || '')));
    if (action === 'index') return c.json(await graphifyIndexRepo(String(body.repo || '')));
    if (action === 'report') return c.json(graphifyReportRepo(String(body.repo || '')));
    if (action === 'query') {
      return c.json(
        await graphifyQueryRepo(String(body.repo || ''), String(body.query || ''), {
          budget: typeof body.budget === 'number' ? body.budget : undefined,
          depth: typeof body.depth === 'number' ? body.depth : undefined,
        }),
      );
    }
    if (action === 'path') {
      return c.json(
        await graphifyPathRepo(String(body.repo || ''), String(body.fromNode || body.from_node || ''), String(body.toNode || body.to_node || '')),
      );
    }
    return c.json({ ok: false, error: `Unsupported repo-intel action: ${action}` }, 400);
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
  }
});

export default app;
