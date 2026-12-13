/**
 * Unified Context Map, Mode x Specialist Projection & Working-Memory Pins
 *
 * - Combines Layer-0 Vault Map (`aletheia-vault-index.ts`) and Scoped Repo Map
 *   (`aletheia-code-graph.ts`) under strict per-mode token budgets.
 * - Enforces hard isolation: `nz-tradies` receives 0 map tokens; `kurzgesagt`
 *   filters out `doNotProject: true` working notes.
 * - Manages server-owned `mode_pins` (max 6 pins, <= 250 tokens) with SHA-256
 *   drift detection (`stale: true` when underlying file changes).
 * - Exposes `runImpactCheckTool()` for the advertised `impact_check` agent tool.
 *
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_DATA_DIR,
  DEFAULT_VAULT_DIR,
  DEFAULT_VAULT_GRAPH_DB_PATH,
  estimateTokens,
  generateVaultIndexMd,
  getVaultGraphSummary,
  openVaultGraphDb,
  rebuildVaultIndex,
} from './aletheia-vault-index.js';
import {
  DEFAULT_CODE_GRAPH_DB_PATH,
  DEFAULT_CODE_REPO_ROOT,
  getCodeGraphSummary,
  getGitHeadSha,
  impactCheck,
  rebuildCodeGraph,
  renderRepoMap,
  type ImpactCheckResult,
} from './aletheia-code-graph.js';

export type ContextMapModeId =
  | 'operator'
  | 'debby'
  | 'kurzgesagt'
  | 'dark-factory'
  | 'nz-tradies';

export interface ModePin {
  id: string;
  modeId: ContextMapModeId;
  refPath: string;
  sha256: string;
  note: string;
  createdAt: string;
  expiresAt?: string | null;
}

export interface ModePinWithStatus extends ModePin {
  stale: boolean;
  missing: boolean;
  currentSha256: string | null;
}

export interface ScopedContextMapResult {
  modeId: ContextMapModeId;
  kind: 'none' | 'vault' | 'code' | 'hybrid';
  content: string;
  tokens: number;
  maxTokens: number;
  indexDigest: string | null;
  pins: ModePinWithStatus[];
  stalePinsCount: number;
}

export const DEFAULT_MODE_PINS_PATH = path.join(DEFAULT_DATA_DIR, 'mode-pins.json');
export const MAX_PINS_PER_MODE = 6;
export const MAX_PINS_TOKENS = 250;

function computeFileSha256(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const buf = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch {
    return null;
  }
}

export function loadModePins(pinsPath: string = DEFAULT_MODE_PINS_PATH): ModePin[] {
  try {
    if (!fs.existsSync(pinsPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(pinsPath, 'utf8')) as { pins?: ModePin[] } | ModePin[];
    if (Array.isArray(parsed)) return parsed;
    return Array.isArray(parsed?.pins) ? parsed.pins : [];
  } catch {
    return [];
  }
}

export function saveModePins(pins: ModePin[], pinsPath: string = DEFAULT_MODE_PINS_PATH): void {
  fs.mkdirSync(path.dirname(pinsPath), { recursive: true });
  fs.writeFileSync(pinsPath, JSON.stringify({ version: 1, pins }, null, 2), 'utf8');
}

export function upsertModePin(params: {
  modeId: ContextMapModeId;
  refPath: string;
  note: string;
  expiresAt?: string | null;
  pinsPath?: string;
}): ModePin {
  const pinsPath = params.pinsPath ?? DEFAULT_MODE_PINS_PATH;
  const all = loadModePins(pinsPath);
  const resolved = path.resolve(params.refPath);
  const sha = computeFileSha256(resolved) || '';
  const now = new Date().toISOString();

  const sameMode = all.filter((p) => p.modeId === params.modeId && p.refPath !== resolved);
  const others = all.filter((p) => p.modeId !== params.modeId);

  const pin: ModePin = {
    id: `pin-${crypto.createHash('sha256').update(`${params.modeId}:${resolved}`).digest('hex').slice(0, 8)}`,
    modeId: params.modeId,
    refPath: resolved,
    sha256: sha,
    note: params.note.replace(/\s+/g, ' ').trim().slice(0, 140),
    createdAt: now,
    expiresAt: params.expiresAt ?? null,
  };

  const nextForMode = [pin, ...sameMode].slice(0, MAX_PINS_PER_MODE);
  saveModePins([...others, ...nextForMode], pinsPath);
  return pin;
}

export function evaluateModePins(
  modeId: ContextMapModeId,
  pinsPath: string = DEFAULT_MODE_PINS_PATH,
): ModePinWithStatus[] {
  const nowMs = Date.now();
  const pins = loadModePins(pinsPath)
    .filter((p) => p.modeId === modeId)
    .filter((p) => !p.expiresAt || Date.parse(p.expiresAt) > nowMs)
    .slice(0, MAX_PINS_PER_MODE);

  return pins.map((pin) => {
    const currentSha = computeFileSha256(pin.refPath);
    const missing = currentSha === null;
    const stale = !missing && Boolean(pin.sha256) && currentSha !== pin.sha256;
    return {
      ...pin,
      stale,
      missing,
      currentSha256: currentSha,
    };
  });
}

export function renderModePinsBlock(
  pins: ModePinWithStatus[],
  maxTokens: number = MAX_PINS_TOKENS,
): string {
  if (pins.length === 0) return '';
  const lines: string[] = ['### Active Mode Pins'];
  for (const pin of pins) {
    const badge = pin.missing ? ' [MISSING]' : pin.stale ? ' [STALE PIN]' : '';
    const candidate = `- \`${path.basename(pin.refPath)}\`${badge}: ${pin.note}`;
    if (estimateTokens([...lines, candidate].join('\n')) > maxTokens) break;
    lines.push(candidate);
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

export function buildScopedContextMap(params: {
  modeId: ContextMapModeId;
  scopeRoots?: ReadonlyArray<string>;
  maxTokens?: number;
  vaultDir?: string;
  vaultDbPath?: string;
  codeRepoRoot?: string;
  codeDbPath?: string;
  pinsPath?: string;
  ensureFreshCodeGraph?: boolean;
}): ScopedContextMapResult {
  const modeId = params.modeId;
  const vaultDir = params.vaultDir ?? DEFAULT_VAULT_DIR;
  const vaultDbPath = params.vaultDbPath ?? DEFAULT_VAULT_GRAPH_DB_PATH;
  const codeRepoRoot = params.codeRepoRoot ?? DEFAULT_CODE_REPO_ROOT;
  const codeDbPath = params.codeDbPath ?? DEFAULT_CODE_GRAPH_DB_PATH;
  const pinsPath = params.pinsPath ?? DEFAULT_MODE_PINS_PATH;

  // Hard isolation: nz-tradies receives strictly 0 map tokens
  if (modeId === 'nz-tradies') {
    return {
      modeId,
      kind: 'none',
      content: '',
      tokens: 0,
      maxTokens: 0,
      indexDigest: null,
      pins: [],
      stalePinsCount: 0,
    };
  }

  const pins = evaluateModePins(modeId, pinsPath);
  const stalePinsCount = pins.filter((p) => p.stale || p.missing).length;
  const pinsBlock = renderModePinsBlock(pins, MAX_PINS_TOKENS);

  if (modeId === 'debby' || modeId === 'kurzgesagt') {
    const publicOnly = modeId === 'kurzgesagt';
    const maxTokens = params.maxTokens ?? (publicOnly ? 350 : 450);
    if (vaultDbPath !== ':memory:' && !fs.existsSync(vaultDbPath) && fs.existsSync(vaultDir)) {
      rebuildVaultIndex({ vaultDir, dbPath: vaultDbPath, writeIndexMd: false });
    }
    let vaultMap = '';
    let digest: string | null = null;
    if (vaultDbPath === ':memory:' || fs.existsSync(vaultDbPath)) {
      const db = openVaultGraphDb(vaultDbPath, vaultDir);
      try {
        vaultMap = generateVaultIndexMd(db, { maxTokens, publicOnly })
          .replace(/^---[\s\S]*?---\s*/m, '')
          .trim();
        const shaRow = db
          .prepare("SELECT value FROM meta WHERE key = 'vault_tree_sha'")
          .get() as { value?: string } | undefined;
        digest = shaRow?.value || null;
      } finally {
        db.close();
      }
    }
    const combined = [vaultMap, pinsBlock].filter(Boolean).join('\n\n').trim();
    return {
      modeId,
      kind: 'vault',
      content: combined,
      tokens: estimateTokens(combined),
      maxTokens,
      indexDigest: digest,
      pins,
      stalePinsCount,
    };
  }

  if (modeId === 'dark-factory') {
    const maxTokens = params.maxTokens ?? 600;
    const summary = getCodeGraphSummary(codeDbPath);
    const liveHead = getGitHeadSha(codeRepoRoot);
    if (
      params.ensureFreshCodeGraph !== false &&
      fs.existsSync(codeRepoRoot) &&
      (!summary.exists || (liveHead && summary.gitHead && summary.gitHead !== liveHead))
    ) {
      rebuildCodeGraph({ repoRoot: codeRepoRoot, dbPath: codeDbPath });
    }
    const repoMap = renderRepoMap({
      dbPath: codeDbPath,
      scopeRoots: params.scopeRoots,
      maxTokens,
    });
    const refreshed = getCodeGraphSummary(codeDbPath);
    const combined = [repoMap, pinsBlock].filter(Boolean).join('\n\n').trim();
    return {
      modeId,
      kind: 'code',
      content: combined,
      tokens: estimateTokens(combined),
      maxTokens,
      indexDigest: refreshed.gitHead,
      pins,
      stalePinsCount,
    };
  }

  // Operator mode: compact standing status + active pins (<= 350 tokens)
  const maxTokens = params.maxTokens ?? 350;
  const vaultSummary = getVaultGraphSummary({ dbPath: vaultDbPath, vaultDir });
  const codeSummary = getCodeGraphSummary(codeDbPath);
  const lines: string[] = ['=== CONTEXT MAP STATUS ==='];
  if (vaultSummary.exists) {
    lines.push(
      `- Vault Map: ${vaultSummary.noteCount} notes, ${vaultSummary.linkCount} links (tree=${(vaultSummary.vaultTreeSha || 'unknown').slice(0, 10)})`,
    );
  }
  if (codeSummary.exists) {
    lines.push(
      `- Code Graph: ${codeSummary.fileCount} files, ${codeSummary.symbolCount} symbols, ${codeSummary.cochangePairs} co-change pairs (head=${(codeSummary.gitHead || 'working').slice(0, 10)}) — use \`impact_check\` before editing code.`,
    );
  }
  if (pinsBlock) {
    lines.push('', pinsBlock);
  }
  const combined = lines.length > 1 ? lines.join('\n').trim() : '';
  return {
    modeId,
    kind: 'hybrid',
    content: combined,
    tokens: estimateTokens(combined),
    maxTokens,
    indexDigest: codeSummary.gitHead || vaultSummary.vaultTreeSha,
    pins,
    stalePinsCount,
  };
}

export function runImpactCheckTool(params: {
  file: string;
  symbol?: string;
  repoRoot?: string;
  dbPath?: string;
}): ImpactCheckResult {
  const file = String(params.file || '').trim();
  if (!file) {
    return {
      ok: false,
      targetFile: '',
      gitHead: null,
      directImporters: [],
      outgoingDependencies: [],
      cochangeNeighbors: [],
      rationaleNodes: [],
      blindSpots: [],
      symbolsInTarget: [],
      error: 'Missing required parameter: file',
    };
  }
  return impactCheck({
    file,
    symbol: params.symbol?.trim() || undefined,
    repoRoot: params.repoRoot,
    dbPath: params.dbPath,
    autoBuildIfMissing: true,
  });
}