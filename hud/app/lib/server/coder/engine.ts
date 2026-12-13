import { spawn } from 'child_process';
import { randomBytes } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { ApprovalDecision, CodeApproval } from '@/app/lib/coder';
import { resolveJarvisDataDir } from '../dataDir';
import { cacheMsFor } from './recovery';

/**
 * The engine behind Jarvis's coding and CAD agent: the native Windows
 * `durable-pi` sidecar (@aletheia/durable-pi-sidecar) running on 127.0.0.1.
 *
 * Replaces local `codex.exe` / `app-server` JSON-RPC with a persistent,
 * SQLite-backed durable agent daemon routed exclusively through Jarvis's
 * OpenRouter model config.
 */

export function engineHome(): string {
  const dir = path.join(resolveJarvisDataDir(), 'jarvis-coder');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const LOG_MAX = 400_000;

/** Appends to jarvis-coder/engine.log for session troubleshooting. */
export function engineLog(line: string): void {
  try {
    const file = path.join(engineHome(), 'engine.log');
    try {
      if (fs.statSync(file).size > LOG_MAX) fs.writeFileSync(file, '');
    } catch {
      /* not created yet */
    }
    fs.appendFileSync(file, `${new Date().toISOString()} ${line.replace(/\s+$/, '')}\n`);
  } catch {
    /* logging must never break a session */
  }
}

export interface EngineInfo {
  path: string;
  bundled: boolean;
  version?: string;
}

export interface EngineSearch {
  engine: EngineInfo | null;
  rejected: { path: string; reason: string; unsure?: boolean }[];
}

export interface EngineOptions {
  baseURL: string;
  apiKey: string;
  model: string;
  effort: string;
  cwd: string;
  compactAt?: number | null;
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

interface SidecarConfig {
  url: string;
  port: number;
  token: string;
}

const DEFAULT_PORT = 4781;

function resolveSidecarConfig(): SidecarConfig {
  const explicitUrl = process.env.JARVIS_DPI_URL?.trim();
  const explicitPort = Number(process.env.JARVIS_DPI_PORT || DEFAULT_PORT);
  const port = Number.isFinite(explicitPort) && explicitPort > 0 ? explicitPort : DEFAULT_PORT;
  const envToken = process.env.JARVIS_DPI_TOKEN?.trim();

  const file = path.join(engineHome(), 'dpi-sidecar.json');
  let storedToken = '';
  let storedPort = port;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { token?: unknown; port?: unknown };
    if (typeof raw.token === 'string' && raw.token.length >= 24) storedToken = raw.token;
    if (typeof raw.port === 'number' && Number.isFinite(raw.port) && raw.port > 0) storedPort = raw.port;
  } catch {
    /* first launch */
  }

  const finalPort = process.env.JARVIS_DPI_PORT ? port : storedPort;
  const token = envToken || storedToken || randomBytes(24).toString('hex');
  if (!envToken && token !== storedToken) {
    try {
      fs.writeFileSync(file, JSON.stringify({ port: finalPort, token }, null, 2), 'utf8');
    } catch {
      /* ignore write error */
    }
  }

  const url = (explicitUrl || `http://127.0.0.1:${finalPort}`).replace(/\/+$/, '');
  return { url, port: finalPort, token };
}

function resolveSidecarDir(): string | null {
  const candidates = [
    process.env.JARVIS_DPI_DIR?.trim(),
    path.join(process.cwd(), 'packages', 'durable-pi-sidecar'),
    path.resolve(process.cwd(), '..', '..', '..', 'packages', 'durable-pi-sidecar'),
    path.resolve(process.cwd(), '..', '..', 'packages', 'durable-pi-sidecar'),
    path.resolve(process.cwd(), '..', 'packages', 'durable-pi-sidecar'),
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, 'src', 'main.ts')) &&
      fs.existsSync(path.join(dir, 'node_modules', 'tsx', 'dist', 'cli.mjs'))
    ) {
      return dir;
    }
  }
  // Fallback if only src/main.ts exists so caller sees clear diagnostic.
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'src', 'main.ts'))) return dir;
  }
  return null;
}

async function probeHealth(origin: string): Promise<{ ok: boolean; version?: string } | null> {
  try {
    const res = await fetch(`${origin}/healthz`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(2_000),
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as { ok?: boolean; version?: string; engine?: string } | null;
    if (!json?.ok) return null;
    return { ok: true, version: json.version || json.engine || 'durable-pi-1.0.3' };
  } catch {
    return null;
  }
}

function resolveTsxCli(sidecarDir: string): string | null {
  const local = path.join(sidecarDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (fs.existsSync(local)) return local;
  const root = path.join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (fs.existsSync(root)) return root;
  return null;
}

async function spawnSidecar(cfg: SidecarConfig): Promise<EngineSearch> {
  const existing = await probeHealth(cfg.url);
  if (existing) {
    return { engine: { path: cfg.url, bundled: true, version: existing.version }, rejected: [] };
  }

  const sidecarDir = resolveSidecarDir();
  if (!sidecarDir) {
    const reason = 'packages/durable-pi-sidecar/src/main.ts was not found in this workspace.';
    engineLog(`sidecar missing: ${reason}`);
    return { engine: null, rejected: [{ path: 'packages/durable-pi-sidecar', reason }] };
  }

  const tsxCli = resolveTsxCli(sidecarDir);
  if (!tsxCli) {
    const reason = 'tsx runner missing in packages/durable-pi-sidecar/node_modules; run "npm install" inside packages/durable-pi-sidecar.';
    engineLog(`sidecar missing tsx: ${reason}`);
    return { engine: null, rejected: [{ path: sidecarDir, reason }] };
  }

  const logFile = path.join(engineHome(), 'sidecar.log');
  const logFd = fs.openSync(logFile, 'a');
  const dataDir = path.join(engineHome(), 'dpi-data');
  fs.mkdirSync(dataDir, { recursive: true });

  engineLog(`starting durable-pi sidecar on ${cfg.url} (dir=${sidecarDir})`);
  try {
    const child = spawn(process.execPath, [tsxCli, path.join(sidecarDir, 'src', 'main.ts')], {
      cwd: sidecarDir,
      env: {
        ...process.env,
        JARVIS_DPI_PORT: String(cfg.port),
        JARVIS_DPI_TOKEN: cfg.token,
        JARVIS_DPI_DATA_DIR: dataDir,
      },
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
    });
    child.unref();
  } finally {
    try {
      fs.closeSync(logFd);
    } catch {
      /* ignore */
    }
  }

  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    const health = await probeHealth(cfg.url);
    if (health) {
      engineLog(`durable-pi sidecar ready: ${cfg.url} (${health.version})`);
      return { engine: { path: cfg.url, bundled: true, version: health.version }, rejected: [] };
    }
  }

  const reason = `durable-pi sidecar on ${cfg.url} did not respond within 12s (see ${logFile})`;
  engineLog(reason);
  return { engine: null, rejected: [{ path: sidecarDir, reason, unsure: true }] };
}

let cached: { at: number; search: EngineSearch } | null = null;
let searching: Promise<EngineSearch> | null = null;

/** Finds or starts the native Windows durable-pi sidecar. */
export async function findEngine(fresh = false): Promise<EngineSearch> {
  const cfg = resolveSidecarConfig();
  if (!fresh && cached && Date.now() - cached.at < cacheMsFor(cached.search)) {
    const alive = await probeHealth(cfg.url);
    if (alive) return cached.search;
  }
  searching ??= spawnSidecar(cfg)
    .then((s) => {
      cached = { at: Date.now(), search: s };
      return s;
    })
    .finally(() => {
      searching = null;
    });
  return searching;
}

// ── Sidecar HTTP & SSE Client ──────────────────────────────────────────────

async function sidecarFetch<T>(
  cfg: SidecarConfig,
  endpoint: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<T> {
  const signal = init.signal ?? AbortSignal.timeout(init.timeoutMs ?? 20_000);
  const res = await fetch(`${cfg.url}${endpoint}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    cache: 'no-store',
    signal,
  });
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !json) {
    throw new RpcError(json?.error || `Sidecar returned HTTP ${res.status} on ${endpoint}`, res.status);
  }
  return json;
}

export async function sidecarOpenSession(req: {
  cwd: string;
  model: string;
  effort: string;
  systemPrompt?: string;
  compactAt?: number | null;
  fullAuto?: boolean;
  resumeSessionId?: string;
  llmBaseUrl: string;
  llmApiKey: string;
}): Promise<{ sessionId: string; resumed: boolean; model: string }> {
  const cfg = resolveSidecarConfig();
  return sidecarFetch(cfg, '/v1/sessions', { method: 'POST', body: req, timeoutMs: 25_000 });
}

export async function sidecarSubmitTurn(
  sessionId: string,
  input: string,
  fullAuto?: boolean,
): Promise<{ submissionId: number }> {
  const cfg = resolveSidecarConfig();
  return sidecarFetch(cfg, `/v1/sessions/${encodeURIComponent(sessionId)}/turns`, {
    method: 'POST',
    body: { input, fullAuto },
    timeoutMs: 20_000,
  });
}

export async function sidecarAnswerApproval(
  sessionId: string,
  approvalId: string,
  decision: ApprovalDecision,
): Promise<boolean> {
  const cfg = resolveSidecarConfig();
  const res = await sidecarFetch<{ resolved?: boolean }>(
    cfg,
    `/v1/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}`,
    { method: 'POST', body: { decision }, timeoutMs: 10_000 },
  );
  return res.resolved === true;
}

export async function sidecarAbortSession(sessionId: string): Promise<void> {
  const cfg = resolveSidecarConfig();
  await sidecarFetch(cfg, `/v1/sessions/${encodeURIComponent(sessionId)}/abort`, {
    method: 'POST',
    body: {},
    timeoutMs: 5_000,
  }).catch(() => {});
}

export async function sidecarCloseSession(sessionId: string): Promise<void> {
  const cfg = resolveSidecarConfig();
  await sidecarFetch(cfg, `/v1/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    timeoutMs: 5_000,
  }).catch(() => {});
}

export type SidecarFrame =
  | { type: 'snapshot'; snapshot: Record<string, unknown> }
  | { type: 'batch'; events: Array<Record<string, unknown>> }
  | { type: 'approval_request'; approval: Omit<CodeApproval, 'requestedAt'> & { requestedAt?: number } }
  | { type: 'approval_resolved'; id: string; decision: ApprovalDecision }
  | { type: 'plan_updated'; steps: Array<{ step: string; status: 'pending' | 'inProgress' | 'completed' }>; planPath?: string; markdown?: string };

export async function sidecarStreamEvents(
  sessionId: string,
  signal: AbortSignal,
  onFrame: (frame: SidecarFrame) => void,
): Promise<void> {
  const cfg = resolveSidecarConfig();
  const res = await fetch(`${cfg.url}/v1/sessions/${encodeURIComponent(sessionId)}/events`, {
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: 'text/event-stream',
    },
    cache: 'no-store',
    signal,
  });
  if (!res.ok || !res.body) {
    throw new RpcError(`Sidecar event stream failed with HTTP ${res.status}`, res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith('data: ')) continue;
        const payload = line.slice(6).trim();
        if (!payload) continue;
        try {
          onFrame(JSON.parse(payload) as SidecarFrame);
        } catch {
          /* ignore malformed frame */
        }
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
  }
}
