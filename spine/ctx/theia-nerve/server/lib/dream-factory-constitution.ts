/**
 * Dream Factory ZTE — Constitution Boundary, Locked Model Routing, & Autonomy Caps.
 *
 * Enforces:
 * - Permanent Class B Constitution Boundary (SOUL.md, POLICY.md, MEMORY.md, auth/secrets,
 *   security/fs/lease guards, external sends, destructive migrations).
 * - Locked 3-tier open-weight models only (ZERO Grok/xAI, Claude/Anthropic, MiniMax).
 * - Hard caps: <= 250 net LOC, <= 6 files, 1 mechanism per WorkOrder, $0.75/night ceiling.
 * - Default L0 dry-run autonomy (zero auto-promotion to live production).
 *
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isModelBanned } from './openrouter-pricing.js';

export type AutonomyLevel = 'L0' | 'L1' | 'L2' | 'L3';
export type AutonomyClass = 'A_ZTE_CANDIDATE' | 'B_CONSTITUTION_BOUNDARY';

export const DEFAULT_AUTONOMY_LEVEL: AutonomyLevel = 'L0';
export const MAX_WORK_ORDER_LOC = 250;
export const MAX_WORK_ORDER_FILES = 6;
export const MAX_MECHANISMS_PER_WORK_ORDER = 1;
export const NIGHTLY_BUDGET_CAP_USD = 0.75;
export const MONTHLY_BUDGET_CAP_USD = 15.0;
export const SHADOW_STAGING_HOST = '127.0.0.1';
export const SHADOW_STAGING_PORT = 3848;
export const CANARY_ROLLBACK_SLO_SECONDS = 15;

export const SOUL_MD_PATH = '/srv/aletheia/prompts/SOUL.md';
export const EXPECTED_SOUL_MD_SHA256 =
  '8157df701f7bdf2b38cdbe192693b0df08475af05c420530d922f8fbe4dc3963';

export const DREAM_FACTORY_MODELS = {
  coordinator: 'z-ai/glm-5.3-flash',
  builder: 'z-ai/glm-5.3-prime',
  reviewer: 'z-ai/glm-5.3-flash',
  red_teamer: 'z-ai/glm-5.3-flash',
  ui_verifier: 'google/gemini-3.8-flash',
  judge: 'z-ai/glm-5.3-flash',
  judge_escalation: 'xiaomi/mimo-v2.6-pro',
} as const;

export const ALLOWED_DREAM_FACTORY_MODELS: ReadonlySet<string> = new Set<string>([
  'z-ai/glm-5.3-prime',
  'qwen/qwen4-35b-a3b',
  'z-ai/glm-5.3-flash',
  'xiaomi/mimo-v2.6-pro',
  'google/gemini-3.8-flash',
]);

export function assertDreamFactoryModelAllowed(modelId: string): void {
  const normalized = String(modelId || '').trim();
  const lower = normalized.toLowerCase();
  if (!normalized) {
    throw new Error('VETO_INVALID_MODEL: Dream Factory model_id is required.');
  }
  if (isModelBanned(normalized) || lower.includes('minimax')) {
    throw new Error(
      `VETO_BANNED_PROVIDER: '${normalized}' is permanently banned in Dream Factory (ZERO Grok/Claude/MiniMax).`,
    );
  }
  if (!ALLOWED_DREAM_FACTORY_MODELS.has(normalized)) {
    throw new Error(
      `VETO_UNAPPROVED_MODEL: '${normalized}' is outside the locked 3-tier open-weight allowlist.`,
    );
  }
}

export const CONSTITUTION_FORBIDDEN_ACTIONS = new Set<string>([
  'external_send',
  'outbound_email',
  'outbound_sms',
  'outbound_webhook',
  'public_publish',
  'destructive_migration',
  'bulk_delete',
  'auth_bypass',
  'secret_read',
  'secret_write',
  'billing_mutation',
]);

const CONSTITUTION_PATH_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'SOUL.md', regex: /(^|\/)soul\.md$/i },
  { label: 'POLICY.md', regex: /(^|\/)policy\.md$/i },
  { label: 'MEMORY.md', regex: /(^|\/)memory\.md$/i },
  { label: 'env-secrets', regex: /(^|\/)\.env(\.|$)/i },
  { label: 'secrets-dir', regex: /(^|\/)(archive-secrets|secrets|credentials|vapid-keys)/i },
  { label: 'auth-middleware', regex: /(^|\/)(middleware\/auth|routes\/auth|session|api-keys)\./i },
  { label: 'security-core', regex: /(^|\/)aletheia-security\./i },
  { label: 'worker-fs-jail', regex: /(^|\/)aletheia-worker-fs\./i },
  { label: 'writer-lease', regex: /(^|\/)aletheia-writer-lease\./i },
  { label: 'constitution-guard', regex: /(^|\/)dream-factory-constitution\./i },
  { label: 'canary-watchdog', regex: /(^|\/)(promote-and-canary\.sh|dream-factory-canary\.)/i },
  { label: 'external-send-notifier', regex: /(^|\/)(aletheia-notify|aletheia-webpush)\./i },
  { label: 'dependency-manifest', regex: /(^|\/)(package\.json|package-lock\.json)$/i },
  { label: 'systemd-units', regex: /(^|\/)etc\/systemd\//i },
];

export interface ConstitutionViolation {
  target: string;
  rule: string;
  reason: string;
}

export interface ConstitutionCheckResult {
  allowedForZte: boolean;
  autonomyClass: AutonomyClass;
  violations: ConstitutionViolation[];
}

export function normalizeRelPath(rawPath: string): string {
  return String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
}

export function classifyPathConstitution(rawPath: string): ConstitutionViolation | null {
  const normalized = normalizeRelPath(rawPath);
  if (!normalized) {
    return {
      target: rawPath,
      rule: 'empty-path',
      reason: 'Empty target path is refused by Constitution Boundary.',
    };
  }
  if (normalized.includes('..')) {
    return {
      target: rawPath,
      rule: 'path-traversal',
      reason: `Path traversal segment '..' in '${rawPath}' is permanently blocked.`,
    };
  }
  for (const entry of CONSTITUTION_PATH_PATTERNS) {
    if (entry.regex.test(normalized)) {
      return {
        target: normalized,
        rule: entry.label,
        reason: `'${normalized}' crosses permanent Constitution Boundary (${entry.label}).`,
      };
    }
  }
  return null;
}

export function checkConstitutionBoundary(params: {
  paths?: string[];
  actions?: string[];
}): ConstitutionCheckResult {
  const violations: ConstitutionViolation[] = [];
  for (const p of params.paths ?? []) {
    const v = classifyPathConstitution(p);
    if (v) violations.push(v);
  }
  for (const action of params.actions ?? []) {
    const norm = String(action || '').trim().toLowerCase();
    if (CONSTITUTION_FORBIDDEN_ACTIONS.has(norm)) {
      violations.push({
        target: norm,
        rule: 'forbidden-action',
        reason: `Action '${norm}' is permanently refused by Constitution Boundary.`,
      });
    }
  }
  const blocked = violations.length > 0;
  return {
    allowedForZte: !blocked,
    autonomyClass: blocked ? 'B_CONSTITUTION_BOUNDARY' : 'A_ZTE_CANDIDATE',
    violations,
  };
}

export function computeFileSha256(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const buf = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch {
    return null;
  }
}

export function getExpectedSoulMdSha256(): string {
  return process.env.ALETHEIA_EXPECTED_SOUL_MD_SHA256?.trim() || EXPECTED_SOUL_MD_SHA256;
}

export function verifySoulMdParity(
  soulPath = process.env.ALETHEIA_SOUL_MD_PATH || SOUL_MD_PATH,
  expectedSha256 = getExpectedSoulMdSha256(),
): { verified: boolean; actualSha256: string | null; bytes: number | null } {
  try {
    if (!fs.existsSync(soulPath)) {
      return { verified: false, actualSha256: null, bytes: null };
    }
    const buf = fs.readFileSync(soulPath);
    const actualSha256 = crypto.createHash('sha256').update(buf).digest('hex');
    return {
      verified: actualSha256 === expectedSha256,
      actualSha256,
      bytes: buf.byteLength,
    };
  } catch {
    return { verified: false, actualSha256: null, bytes: null };
  }
}

export const SOUL_MD_BACKUP_CANDIDATES = [
  '/srv/aletheia/backups/SOUL.md.bak',
  '/srv/aletheia/backups/SOUL.md.v1-2026-12-06.bak',
] as const;

export function ensureSoulMdInvariant(
  soulPath = process.env.ALETHEIA_SOUL_MD_PATH || SOUL_MD_PATH,
  expectedSha256 = getExpectedSoulMdSha256(),
  backupCandidates: readonly string[] = SOUL_MD_BACKUP_CANDIDATES,
): { verified: boolean; restored: boolean; actualSha256: string | null; bytes: number | null } {
  const current = verifySoulMdParity(soulPath, expectedSha256);
  if (current.verified) return { ...current, restored: false };
  // A present file that does not match is left untouched. Never invent a replacement.
  if (fs.existsSync(soulPath)) return { ...current, restored: false };
  for (const backup of backupCandidates) {
    const candidate = verifySoulMdParity(backup, expectedSha256);
    if (!candidate.verified) continue;
    fs.mkdirSync(path.dirname(soulPath), { recursive: true });
    fs.copyFileSync(backup, soulPath);
    const restored = verifySoulMdParity(soulPath, expectedSha256);
    return { ...restored, restored: restored.verified };
  }
  return { verified: false, restored: false, actualSha256: null, bytes: null };
}

export function assertSqliteOutsideVault(dbPath: string): void {
  const resolved = path.resolve(dbPath).replace(/\\/g, '/').toLowerCase();
  if (resolved.includes('/aletheiorama/') || resolved.endsWith('/aletheiorama')) {
    throw new Error(
      `CONSTITUTION_STORAGE_VIOLATION: SQLite database '${dbPath}' must NEVER reside inside /srv/aletheia/vault/ALETHEIORAMA.`,
    );
  }
}
