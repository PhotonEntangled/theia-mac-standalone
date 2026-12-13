import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  agentProxy,
  agentShareUsed,
  getBridge,
  modelWire,
  modelWireErrorMessage,
  AGENT_LIMIT,
  AI_UNAVAILABLE,
  type MeteredAgent,
  type ModelWire,
} from '@/app/lib/aiProxy';
import type {
  ApprovalDecision,
  CodeApproval,
  CodeFile,
  CodeSession,
  CodeStatus,
  FeedItem,
  FeedKind,
} from '@/app/lib/coder';
import { MODELS } from '../models';
import { approvalRules } from '../approvals';
import { cadEnv, writeLauncher } from '../cad/env';
import { resolveJarvisDataDir } from '../dataDir';
import {
  engineLog,
  findEngine,
  sidecarAbortSession,
  sidecarAnswerApproval,
  sidecarCloseSession,
  sidecarOpenSession,
  sidecarStreamEvents,
  sidecarSubmitTurn,
  type SidecarFrame,
} from './engine';
import { gitFailureNote, worthAnotherStart } from './recovery';
import { addTokenReport, compactLimitFor, newUsage, plainSessionError, usageLine } from './usage';

/**
 * Jarvis's coding & CAD sessions, driven cleanly through the local Windows
 * `durable-pi` sidecar instead of `codex.exe`.
 *
 * Preserves the full external API contract for CodingWidget, /api/coder/*,
 * /api/cad, and harnessPull.ts: live feed updates, mid-turn approval gating,
 * file diff tracking, CAD launcher preparation, and SQLite-backed continuation.
 */

export class CoderError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly unavailable?: 'no_engine' | 'signed_out',
    readonly detail?: string,
  ) {
    super(message);
  }
}

const HOUSE_RULES = [
  'You are the coding agent inside Jarvis, a desktop assistant. The user watches your progress live and hears a spoken summary at the end.',
  'Inspect the repository structure and target files before changing code. Find the root cause first, then make the smallest surgical edit that fixes it cleanly without reverting unrelated working-tree changes.',
  'Run the project build or test command after editing, and report honestly whether it passed or failed.',
  'Do not commit, push, or publish unless the task explicitly asks; leave changes in the working tree for review.',
  'For multi-step tasks, use update_plan at the start and update each step as it moves to inProgress or completed.',
  'If blocked by something only the user can provide (a decision, credential, or hardware connected), stop and state the exact blocker.',
  'End with a short plain-language summary naming what was wrong, which files changed, and how you verified it (no tables or long code blocks).',
].join(' ');

const TIME_LIMIT_MS = 45 * 60_000;
const CAD_TIME_LIMIT_MS = 90 * 60_000;
const APPROVAL_WAIT_MS = 15 * 60_000;
const MAX_FEED = 160;
const MAX_KEPT = 30;
const DETAIL_MAX = 2_400;
const DIFF_MAX = 200_000;

type Json = Record<string, unknown>;

interface PendingToolMeta {
  toolName: string;
  args: Json;
  targetRel?: string;
  existedBefore?: boolean;
}

interface Live {
  session: CodeSession;
  controller: AbortController;
  done: Promise<void>;
  sidecarSessionId?: string;
  answers: Map<string, (decision: ApprovalDecision) => void>;
  rules?: string;
  pendingTools: Map<string, PendingToolMeta>;
  touchedFiles: Map<string, CodeFile & { diff: string }>;
}

interface Store {
  sessions: Map<string, CodeSession>;
  threads: Map<string, string>;
  diffs: Map<string, Map<string, string>>;
  live: Map<string, Live>;
  waiters: Map<string, Set<() => void>>;
  loaded: boolean;
}

const KEY = Symbol.for('jarvis.coder.sessions');
const storeFile = () => path.join(resolveJarvisDataDir(), 'jarvis-coder-sessions.json');

function store(): Store {
  const g = globalThis as unknown as Record<symbol, Store | undefined>;
  const s = (g[KEY] ??= {
    sessions: new Map(),
    threads: new Map(),
    diffs: new Map(),
    live: new Map(),
    waiters: new Map(),
    loaded: false,
  });
  if (!s.loaded) {
    s.loaded = true;
    try {
      const saved = JSON.parse(fs.readFileSync(storeFile(), 'utf8')) as Array<CodeSession & { threadId?: string }>;
      for (const item of saved) {
        if (!item || typeof item.id !== 'string') continue;
        const { threadId, ...session } = item;
        if (threadId) s.threads.set(session.id, threadId);
        if (session.status === 'starting' || session.status === 'running' || session.status === 'waiting') {
          session.status = 'stopped';
          session.error = 'Jarvis was closed before this finished.';
          session.endedAt ??= Date.now();
        }
        session.approvals = [];
        session.saying = '';
        s.sessions.set(session.id, session);
      }
    } catch {
      /* first run */
    }
  }
  return s;
}

function save(): void {
  const s = store();
  const all = [...s.sessions.values()].sort((a, b) => b.startedAt - a.startedAt);
  for (const old of all.slice(MAX_KEPT)) {
    if (s.live.has(old.id)) continue;
    s.sessions.delete(old.id);
    s.threads.delete(old.id);
    s.diffs.delete(old.id);
  }
  try {
    const file = storeFile();
    const out = all.slice(0, MAX_KEPT).map((x) => ({
      ...x,
      feed: x.feed.slice(-60),
      saying: '',
      approvals: [],
      threadId: s.threads.get(x.id),
    }));
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(out));
    fs.renameSync(`${file}.tmp`, file);
  } catch (err) {
    console.warn('[coder] could not save sessions', err);
  }
}

function touch(session: CodeSession): void {
  session.rev++;
  const set = store().waiters.get(session.id);
  if (!set) return;
  store().waiters.delete(session.id);
  for (const wake of set) wake();
}

export function listSessions(): CodeSession[] {
  return [...store().sessions.values()].sort((a, b) => b.startedAt - a.startedAt);
}

export function getSession(id: string): CodeSession | null {
  return store().sessions.get(id) ?? null;
}

export function findResumable(id?: string): CodeSession | null {
  if (id) return getSession(id);
  return listSessions().find((x) => x.resumable) ?? null;
}

export function waitForChange(id: string, sinceRev: number, ms: number): Promise<void> {
  const session = getSession(id);
  if (!session || session.rev > sinceRev || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const s = store();
    const set = s.waiters.get(id) ?? new Set<() => void>();
    s.waiters.set(id, set);
    const wake = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      set.delete(wake);
      resolve();
    }, ms);
    set.add(wake);
  });
}

export async function waitForSessionCompletion(id: string): Promise<CodeSession> {
  const live = store().live.get(id);
  if (live) await live.done;
  const session = getSession(id);
  if (!session) throw new CoderError('The coding session disappeared before it finished.', 500);
  return session;
}

export function stopSession(id: string): boolean {
  const live = store().live.get(id);
  if (!live) return false;
  live.controller.abort();
  return true;
}

export function answerApproval(sessionId: string, approvalId: string, decision: ApprovalDecision): boolean {
  const live = store().live.get(sessionId);
  const answer = live?.answers.get(approvalId);
  if (!live || !answer) return false;
  answer(decision);
  return true;
}

// ── Event & Diff Helpers ───────────────────────────────────────────────────

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const short = (v: unknown, max: number) => {
  const s = str(v).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
};
const tail = (s: string, max: number) => (s.length > max ? `…${s.slice(-max)}` : s);

function rel(folder: string, file: string): string {
  const abs = path.isAbsolute(file) ? file : path.resolve(folder, file);
  const r = path.relative(folder, abs);
  return (r && !r.startsWith('..') && !path.isAbsolute(r) ? r : file).replace(/\\/g, '/');
}

function countLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added++;
    else if (line.startsWith('-') && !line.startsWith('---')) removed++;
  }
  return { added, removed };
}

export function splitDiff(diff: string, folder: string): Array<CodeFile & { diff: string }> {
  const out: Array<CodeFile & { diff: string }> = [];
  const chunks = diff.split(/^(?=diff --git )/m).filter((c) => c.startsWith('diff --git '));
  for (const chunk of chunks) {
    const head = chunk.match(/^diff --git a\/(.+?) b\/(.+)$/m);
    if (!head) continue;
    const kind: CodeFile['kind'] = /^new file mode/m.test(chunk)
      ? 'add'
      : /^deleted file mode/m.test(chunk)
        ? 'delete'
        : 'update';
    out.push({ path: rel(folder, kind === 'delete' ? head[1] : head[2]), kind, ...countLines(chunk), diff: chunk });
  }
  return out;
}

function setFiles(session: CodeSession, files: Array<CodeFile & { diff: string }>, replace: boolean): void {
  const s = store();
  const diffs = replace ? new Map<string, string>() : (s.diffs.get(session.id) ?? new Map<string, string>());
  const list = replace ? [] : [...session.files];
  for (const { diff, ...file } of files) {
    diffs.set(file.path, diff.slice(0, DIFF_MAX));
    const at = list.findIndex((f) => f.path === file.path);
    if (at >= 0) {
      list[at] = { ...file, kind: list[at].kind === 'add' && file.kind === 'update' ? 'add' : file.kind };
    } else {
      list.push(file);
    }
  }
  s.diffs.set(session.id, diffs);
  session.files = list;
}

function upsert(session: CodeSession, id: string, kind: FeedKind, patch: Partial<FeedItem>): FeedItem {
  let item = session.feed.find((f) => f.id === id);
  if (!item) {
    item = { id, kind, text: '', at: Date.now() };
    session.feed.push(item);
    if (session.feed.length > MAX_FEED) session.feed.splice(0, session.feed.length - MAX_FEED);
  }
  Object.assign(item, patch);
  return item;
}

function ask(live: Live, approval: Omit<CodeApproval, 'id' | 'requestedAt'>, fixedId?: string): Promise<ApprovalDecision> {
  const session = live.session;
  if (approvalRules().fullAuto) return Promise.resolve('approve');
  const id = fixedId || `ap_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return new Promise((resolve) => {
    const finish = (decision: ApprovalDecision) => {
      if (!live.answers.delete(id)) return;
      clearTimeout(timer);
      live.controller.signal.removeEventListener('abort', onAbort);
      session.approvals = session.approvals.filter((a) => a.id !== id);
      if (session.status === 'waiting' && !session.approvals.length) session.status = 'running';
      session.activity = decision === 'deny' ? 'Finding another way' : 'Carrying on';
      touch(session);
      resolve(decision);
    };
    const onAbort = () => finish('deny');
    const timer = setTimeout(() => finish('deny'), APPROVAL_WAIT_MS);
    live.controller.signal.addEventListener('abort', onAbort, { once: true });
    live.answers.set(id, finish);
    session.approvals.push({ ...approval, id, requestedAt: Date.now() });
    session.status = 'waiting';
    session.activity = 'Waiting for your OK';
    touch(session);
  });
}

function git(folder: string, args: string[]): Promise<{ out: string; failed?: string }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', folder, ...args],
      { timeout: 15_000, maxBuffer: 8_000_000, windowsHide: true },
      (err, stdout, stderr) => {
        resolve(err ? { out: '', failed: `${err.message}\n${String(stderr ?? '')}` } : { out: String(stdout) });
      },
    );
  });
}

function buildWriteSyntheticDiff(relPath: string, content: string, isAdd: boolean): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const header = isAdd
    ? `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n`
    : `diff --git a/${relPath} b/${relPath}\n--- a/${relPath}\n+++ b/${relPath}\n@@ -1 +1,${lines.length} @@\n`;
  return `${header}${lines.map((l) => `+${l}`).join('\n')}\n`;
}

async function refreshWorkspaceDiffs(live: Live): Promise<void> {
  const session = live.session;
  const tracked = [...live.touchedFiles.values()];
  const gitRes = await git(session.folder, ['diff', '--no-ext-diff', '--']);
  if (!gitRes.failed && gitRes.out.trim()) {
    const parsed = splitDiff(gitRes.out, session.folder);
    for (const file of parsed) {
      live.touchedFiles.set(file.path, file);
    }
    setFiles(session, [...live.touchedFiles.values()], false);
    return;
  }
  if (tracked.length > 0) {
    setFiles(session, tracked, false);
  }
}

export async function fileDiff(id: string, file: string): Promise<string | null> {
  const session = getSession(id);
  if (!session || !session.files.some((f) => f.path === file)) return null;
  const kept = store().diffs.get(id)?.get(file);
  if (kept) return kept;
  const asked = await git(session.folder, ['diff', '--', file]);
  if (asked.failed) {
    engineLog(`git diff failed in ${session.folder}: ${asked.failed.slice(0, 300)}`);
    upsert(session, 'git-failed', 'note', { text: gitFailureNote(asked.failed), status: 'failed' });
    touch(session);
  }
  return asked.out.slice(0, DIFF_MAX) || '';
}

const agentOf = (kind: CodeSession['kind'] | undefined): MeteredAgent => (kind === 'cad' ? 'cad' : 'coder');

function extractTextFromContent(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => {
      if (!b || typeof b !== 'object') return '';
      const blk = b as { type?: unknown; text?: unknown };
      return blk.type === 'text' && typeof blk.text === 'string' ? blk.text : '';
    })
    .filter(Boolean)
    .join('\n')
    .trim();
}

async function drive(live: Live, resume?: string): Promise<void> {
  const session = live.session;
  const { engine } = await findEngine();
  const bridge = getBridge();
  if (!engine) throw new CoderError(NO_ENGINE, 503, 'no_engine');
  if (!bridge) throw new CoderError(AI_UNAVAILABLE, 503, 'signed_out');

  const role = session.kind === 'cad' ? MODELS.cad : MODELS.coder;
  const limitMs = session.kind === 'cad' ? CAD_TIME_LIMIT_MS : TIME_LIMIT_MS;
  const agent = agentOf(session.kind);
  const proxy = await agentProxy(agent);
  if (!proxy) throw new CoderError(AI_UNAVAILABLE, 503, 'signed_out');
  const wire: ModelWire = modelWire(proxy.baseURL, 'chat');

  const openOnce = async () =>
    sidecarOpenSession({
      cwd: session.folder,
      model: role.id,
      effort: role.effort,
      systemPrompt: live.rules ?? HOUSE_RULES,
      compactAt: compactLimitFor(session.kind, process.env),
      fullAuto: approvalRules().fullAuto,
      ...(resume ? { resumeSessionId: resume } : {}),
      llmBaseUrl: proxy.baseURL,
      llmApiKey: proxy.apiKey,
    });

  let opened: { sessionId: string; resumed: boolean; model: string };
  try {
    opened = await openOnce();
  } catch (err) {
    if (!worthAnotherStart(err, live.controller.signal.aborted)) throw err;
    engineLog(`sidecar reopen retry after: ${err instanceof Error ? err.message : String(err)}`);
    session.activity = 'Starting the coding engine again';
    touch(session);
    const refreshed = await findEngine(true);
    if (!refreshed.engine) throw new CoderError(NO_ENGINE, 503, 'no_engine');
    if (live.controller.signal.aborted) throw err;
    opened = await openOnce();
  }

  const sid = opened.sessionId;
  live.sidecarSessionId = sid;
  store().threads.set(session.id, sid);
  session.resumable = true;
  session.status = 'running';
  session.activity = resume ? 'Picking up where it left off' : 'Reading the project';
  touch(session);
  save();

  const streamAbort = new AbortController();
  const onParentAbort = () => {
    void sidecarAbortSession(sid);
    streamAbort.abort();
  };
  live.controller.signal.addEventListener('abort', onParentAbort, { once: true });

  const limit = setTimeout(() => {
    session.error = `It was still working after ${Math.round(limitMs / 60_000)} minutes, so Jarvis stopped it. Ask to continue and it will pick up where it left off.`;
    live.controller.abort();
  }, limitMs);

  let runSettled = false;
  let turnFailure = '';
  let lastUsage = newUsage();
  let msgSeq = 0;

  let resolveSnapshotReady: () => void = () => {};
  const snapshotReady = new Promise<void>((r) => {
    resolveSnapshotReady = r;
  });

  let resolveTurnDone: () => void = () => {};
  const turnDone = new Promise<void>((r) => {
    resolveTurnDone = r;
  });

  const handleFrame = (frame: SidecarFrame) => {
    if (frame.type === 'snapshot') {
      resolveSnapshotReady();
      return;
    }

    if (frame.type === 'approval_request') {
      const req = frame.approval;
      void ask(
        live,
        {
          kind: req.kind,
          title: req.title,
          detail: req.detail,
          reason: req.reason,
          canRemember: req.canRemember,
        },
        req.id,
      ).then((decision) => sidecarAnswerApproval(sid, req.id, decision));
      return;
    }

    if (frame.type === 'plan_updated' && Array.isArray(frame.steps)) {
      session.plan = frame.steps.map((s) => ({
        step: String(s.step || ''),
        status: s.status === 'completed' || s.status === 'inProgress' ? s.status : 'pending',
      }));
      touch(session);
      return;
    }

    if (frame.type !== 'batch' || !Array.isArray(frame.events)) return;

    for (const ev of frame.events) {
      const kind = str(ev.type);
      switch (kind) {
        case 'message_start': {
          const msg = ev.message as Json | undefined;
          if (msg?.role === 'assistant') {
            msgSeq++;
            session.saying = '';
            session.activity = 'Thinking';
            touch(session);
          }
          break;
        }
        case 'message_update': {
          const changes = Array.isArray(ev.changes) ? (ev.changes as Json[]) : [];
          let changed = false;
          for (const ch of changes) {
            const ctype = str(ch.type);
            if (ctype === 'text_delta') {
              session.saying = tail(session.saying + str(ch.delta), 3_000);
              session.activity = 'Writing';
              changed = true;
            } else if (ctype === 'thinking_delta') {
              session.activity = 'Thinking';
              changed = true;
            } else if (ctype === 'toolcall_start') {
              session.activity = 'Preparing tool';
              changed = true;
            }
          }
          if (changed) touch(session);
          break;
        }
        case 'message_end': {
          const entry = ev.entry as Json | undefined;
          const entryKind = str(entry?.kind);
          const msg = Array.isArray(entry?.model) ? (entry.model[0] as Json | undefined) : undefined;
          if (entryKind === 'pi.assistant' || msg?.role === 'assistant') {
            session.saying = '';
            const text = extractTextFromContent(msg?.content);
            if (text) {
              const id = `msg_${str(entry?.id) || msgSeq}`;
              upsert(session, id, 'say', { text });
              session.summary = text;
            }
            const u = msg?.usage as Json | undefined;
            if (u && typeof u.totalTokens === 'number') {
              const inTok = Number(u.input ?? 0) + Number(u.cacheRead ?? 0);
              const cachedTok = Number(u.cacheRead ?? 0);
              const outTok = Number(u.output ?? 0);
              const totalTok = Number(u.totalTokens ?? inTok + outTok);
              lastUsage = addTokenReport(lastUsage, {
                total: {
                  totalTokens: lastUsage.total + totalTok,
                  inputTokens: lastUsage.input + inTok,
                  cachedInputTokens: lastUsage.cached + cachedTok,
                  outputTokens: lastUsage.output + outTok,
                },
                last: { inputTokens: inTok },
              });
              session.usage = lastUsage;
              session.tokens = lastUsage.total;
            }
            if (str(msg?.stopReason) === 'error') {
              turnFailure = short(msg?.errorMessage, 400) || 'The coding model failed on this step.';
            }
            touch(session);
          }
          break;
        }
        case 'tool_execution_start': {
          const toolCallId = str(ev.toolCallId) || `tc_${Date.now()}`;
          const toolName = str(ev.toolName);
          const args = (ev.args && typeof ev.args === 'object' ? ev.args : {}) as Json;
          let targetRel: string | undefined;
          let existedBefore: boolean | undefined;

          if (toolName === 'bash') {
            const cmd = short(args.command, 160);
            upsert(session, toolCallId, 'command', { text: cmd, status: 'running' });
            session.activity = `Running ${short(cmd, 60)}`;
          } else if (toolName === 'write' || toolName === 'edit') {
            const rawPath = str(args.path);
            targetRel = rawPath ? rel(session.folder, rawPath) : undefined;
            if (rawPath) {
              const abs = path.isAbsolute(rawPath) ? rawPath : path.resolve(session.folder, rawPath);
              existedBefore = fs.existsSync(abs);
            }
            upsert(session, toolCallId, 'edit', { text: targetRel || 'file', status: 'running' });
            session.activity = `Editing ${path.basename(targetRel || 'file')}`;
          } else {
            const label = args.path ? `${toolName} · ${path.basename(str(args.path))}` : toolName;
            upsert(session, toolCallId, 'tool', { text: label, status: 'running' });
            session.activity = `Using ${toolName}`;
          }

          live.pendingTools.set(toolCallId, { toolName, args, targetRel, existedBefore });
          touch(session);
          break;
        }
        case 'tool_execution_update': {
          const toolCallId = str(ev.toolCallId);
          const item = session.feed.find((f) => f.id === toolCallId);
          const output = ev.output as { set?: unknown; append?: unknown } | undefined;
          if (item && output) {
            if (typeof output.set === 'string') {
              item.detail = tail(output.set, DETAIL_MAX);
              touch(session);
            } else if (typeof output.append === 'string') {
              item.detail = tail(`${item.detail ?? ''}${output.append}`, DETAIL_MAX);
              touch(session);
            }
          }
          break;
        }
        case 'tool_execution_end': {
          const toolCallId = str(ev.toolCallId);
          const toolName = str(ev.toolName);
          const meta = live.pendingTools.get(toolCallId);
          live.pendingTools.delete(toolCallId);

          const entry = ev.entry as Json | undefined;
          const resultMsg = Array.isArray(entry?.model) ? (entry.model[0] as Json | undefined) : undefined;
          const isError = resultMsg?.isError === true;
          const resultText = extractTextFromContent(resultMsg?.content);
          const item = session.feed.find((f) => f.id === toolCallId);

          if (item) {
            item.status = isError ? 'failed' : 'ok';
            if (resultText && !item.detail) item.detail = tail(resultText, DETAIL_MAX);
          }

          if (!isError && (toolName === 'write' || toolName === 'edit' || toolName === 'bash')) {
            if (meta?.targetRel && (toolName === 'write' || toolName === 'edit')) {
              const details = (resultMsg?.details && typeof resultMsg.details === 'object' ? resultMsg.details : {}) as Json;
              const patchText = str(details.patch) || str(details.diff);
              const fileDiffText =
                patchText ||
                (toolName === 'write'
                  ? buildWriteSyntheticDiff(meta.targetRel, str(meta.args.content), !meta.existedBefore)
                  : '');
              live.touchedFiles.set(meta.targetRel, {
                path: meta.targetRel,
                kind: meta.existedBefore ? 'update' : 'add',
                ...countLines(fileDiffText),
                diff: fileDiffText,
              });
            }
            void refreshWorkspaceDiffs(live).then(() => touch(session));
          } else {
            session.activity = 'Reading the result';
            touch(session);
          }
          break;
        }
        case 'compaction_end': {
          upsert(session, `cmp_${Date.now()}`, 'note', { text: 'Condensed its notes to keep going' });
          lastUsage = { ...lastUsage, condensed: lastUsage.condensed + 1 };
          session.usage = lastUsage;
          touch(session);
          break;
        }
        case 'task_failed': {
          const message = short(ev.message, 400);
          if (message) turnFailure = message;
          break;
        }
        case 'run_end': {
          runSettled = true;
          resolveTurnDone();
          break;
        }
        default:
          break;
      }
    }
  };

  try {
    const streamTask = sidecarStreamEvents(sid, streamAbort.signal, handleFrame).catch((err) => {
      if (!streamAbort.signal.aborted && !runSettled) {
        turnFailure = turnFailure || (err instanceof Error ? err.message : String(err));
        resolveTurnDone();
      }
    });

    // Wait briefly for the initial SSE snapshot before submitting the turn so zero events are missed.
    await Promise.race([snapshotReady, new Promise<void>((r) => setTimeout(r, 1_500))]);
    await sidecarSubmitTurn(sid, session.task, approvalRules().fullAuto);
    await turnDone;
    await refreshWorkspaceDiffs(live);
    streamAbort.abort();
    await streamTask.catch(() => {});

    if (live.controller.signal.aborted) {
      session.status = 'stopped';
      session.error ??= 'Stopped.';
    } else if (!turnFailure) {
      session.status = 'completed';
      session.error = undefined;
    } else {
      session.status = 'failed';
      const detail = modelWireErrorMessage(turnFailure, wire);
      session.error = plainSessionError(detail);
      if (await agentShareUsed(agent)) session.error = AGENT_LIMIT[agent];
    }
  } finally {
    clearTimeout(limit);
    streamAbort.abort();
    live.controller.signal.removeEventListener('abort', onParentAbort);
    await sidecarCloseSession(sid);
  }
}

export interface StartRequest {
  task: string;
  folder: string;
  project?: string;
  resume?: CodeSession;
  kind?: 'code' | 'cad';
  title?: string;
  rules?: string;
}

const newId = () => `cs_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const NO_ENGINE = 'The durable-pi sidecar engine is missing or failed to start.';

export interface CoderReady {
  ready: boolean;
  unavailable?: 'no_engine' | 'signed_out';
  engine?: { path: string; version?: string; bundled: boolean };
  rejected?: { path: string; reason: string }[];
}

export async function coderReady(fresh = false): Promise<CoderReady> {
  const { engine, rejected } = await findEngine(fresh);
  if (!engine) return { ready: false, unavailable: 'no_engine', rejected };
  if (!getBridge()) return { ready: false, unavailable: 'signed_out', engine, rejected };
  return { ready: true, engine, rejected };
}

export async function startSession(req: StartRequest): Promise<CodeSession> {
  const task = req.task.trim().slice(0, 8_000);
  if (!task) throw new CoderError('Say what the coding agent should do.');
  const folder = path.resolve(req.folder);
  let isDir = false;
  try {
    isDir = fs.statSync(folder).isDirectory();
  } catch {
    /* below */
  }
  if (!isDir) throw new CoderError(`The folder ${folder} does not exist.`, 404);

  const ready = await coderReady();
  if (ready.unavailable === 'no_engine') {
    const old = ready.rejected?.[0];
    throw new CoderError(
      NO_ENGINE,
      503,
      'no_engine',
      old ? `${old.path}: ${old.reason}` : 'Ensure packages/durable-pi-sidecar is installed.',
    );
  }
  if (ready.unavailable === 'signed_out') throw new CoderError(AI_UNAVAILABLE, 503, 'signed_out');

  const s = store();
  const busy = [...s.live.values()][0];
  if (busy) {
    throw new CoderError(
      `The coding agent is already working on "${short(busy.session.task, 80)}". Stop that first, or wait for it to finish.`,
      409,
    );
  }

  const resume = req.resume ? s.threads.get(req.resume.id) : undefined;
  if (req.resume && !resume) {
    throw new CoderError('That session never got far enough to be continued. Start it again instead.', 409);
  }

  const kind = req.kind ?? req.resume?.kind ?? 'code';
  let launcherFailed = '';
  if (await agentShareUsed(agentOf(kind))) throw new CoderError(AGENT_LIMIT[agentOf(kind)], 402);

  if (kind === 'cad') {
    const inner = path.join(folder, 'source');
    const tidy = !fs.existsSync(path.join(folder, 'model.py')) && fs.existsSync(inner);
    try {
      writeLauncher(tidy ? inner : folder, cadEnv());
    } catch (err) {
      console.warn('[cad] could not write the launcher', err);
      launcherFailed = err instanceof Error ? err.message : String(err);
    }
  }

  const session: CodeSession = {
    id: newId(),
    ...(kind === 'cad' ? { kind, title: req.title ?? req.resume?.title } : {}),
    task,
    project: req.project,
    folder,
    status: 'starting',
    activity: 'Starting up',
    feed: [],
    saying: '',
    files: [],
    plan: [],
    approvals: [],
    continues: req.resume?.id,
    resumable: false,
    rev: 1,
    startedAt: Date.now(),
  };
  s.sessions.set(session.id, session);
  if (launcherFailed) {
    upsert(session, 'launcher-failed', 'note', {
      text: 'Could not set up the modeling tools in this folder, so the model may not rebuild.',
      detail: launcherFailed.slice(0, 600),
      status: 'failed',
    });
  }

  const controller = new AbortController();
  const live: Live = {
    session,
    controller,
    done: Promise.resolve(),
    answers: new Map(),
    rules: req.rules,
    pendingTools: new Map(),
    touchedFiles: new Map(),
  };

  const end = (status?: CodeStatus, error?: string) => {
    if (status) session.status = status;
    if (error) session.error = error;
    if (session.status === 'starting' || session.status === 'running' || session.status === 'waiting') {
      session.status = 'failed';
    }
    for (const item of session.feed) {
      if (item.status === 'running') item.status = session.status === 'completed' ? 'ok' : 'declined';
    }
    session.approvals = [];
    session.saying = '';
    session.activity = '';
    session.endedAt = Date.now();
    engineLog(
      usageLine(
        session.id,
        session.kind ?? 'code',
        session.status,
        Math.round((session.endedAt - session.startedAt) / 60_000),
        session.usage ?? newUsage(),
      ),
    );
  };

  live.done = drive(live, resume)
    .then(() => end())
    .catch((err) =>
      end(
        controller.signal.aborted ? 'stopped' : 'failed',
        controller.signal.aborted ? (session.error ?? 'Stopped.') : err instanceof Error ? err.message : String(err),
      ),
    )
    .finally(() => {
      s.live.delete(session.id);
      touch(session);
      save();
    });
  s.live.set(session.id, live);
  save();
  return session;
}
