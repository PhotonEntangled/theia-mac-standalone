/**
 * Aletheia Typed Worker Envelopes (O-02), Deterministic Post-Hoc Gate Repair (O-03),
 * and Consolidated Stop-Briefing Persistence (Section 6).
 *
 * Invariants:
 *  - Gate A: Agents may only emit AI_PROPOSED | NEEDS_DECISION | BLOCKED.
 *    Any self-promotion to HUMAN_REVIEWED is rejected deterministically.
 *  - Zero-byte or missing artifacts are rejected before staging a Stop-Briefing.
 *  - Gate repair re-prompts the SAME live durable-pi sessionId (never cold-restarts).
 *  - Stop-Briefings persist atomically via temp-file write + rename.
 *
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { notifyStopBriefingCreated } from './aletheia-notify.js';
import { THEIA_DEV_LOG_PATH } from './aletheia-harness.js';

export const DEFAULT_STOP_BRIEFINGS_PATH =
  process.env.ALETHEIA_STOP_BRIEFINGS_PATH || '/srv/aletheia/data/stop-briefings.json';

export const ALLOWED_ENVELOPE_STATUSES = [
  'AI_PROPOSED',
  'NEEDS_DECISION',
  'BLOCKED',
] as const;

export type WorkerEnvelopeStatus = (typeof ALLOWED_ENVELOPE_STATUSES)[number];

export const ALLOWED_VISUAL_ARTIFACT_KINDS = [
  'mermaid',
  'diff',
  'table',
  'image',
] as const;

export type WorkerVisualArtifactKind = (typeof ALLOWED_VISUAL_ARTIFACT_KINDS)[number];

export interface WorkerEnvelopeArtifact {
  path: string;
  kind: string;
  bytes?: number;
  verified?: boolean;
}

export interface WorkerEnvelopeReceipts {
  phases: string[];
  testsPassed: number;
  testsTotal: number;
  spendUsd: number;
  durationSec: number;
}

export interface WorkerEnvelopeFinding {
  code: string;
  text: string;
}

export interface WorkerEnvelopeRisk {
  code: string;
  text: string;
}

export interface WorkerEnvelopeDecisionOption {
  code: string;
  label: string;
  recommended?: boolean;
}

export interface WorkerEnvelopeDecision {
  code: string;
  prompt: string;
  options: WorkerEnvelopeDecisionOption[];
}

export interface WorkerEnvelopeVisualArtifact {
  kind: WorkerVisualArtifactKind;
  content: string;
}

export interface WorkerEnvelope {
  runId: string;
  taskTitle: string;
  status: WorkerEnvelopeStatus;
  summary: string;
  artifacts: WorkerEnvelopeArtifact[];
  receipts: WorkerEnvelopeReceipts;
  findings: WorkerEnvelopeFinding[];
  risks: WorkerEnvelopeRisk[];
  decisions: WorkerEnvelopeDecision[];
  visualArtifact?: WorkerEnvelopeVisualArtifact;
}

export interface EnvelopeViolation {
  field: string;
  code: string;
  message: string;
}

export interface ValidateWorkerEnvelopeOptions {
  /** When true, assert each artifact exists on disk within allowedRoots and has size > 0 bytes. */
  checkDisk?: boolean;
  /** Allowed absolute root directories when checkDisk is true. */
  allowedRoots?: string[];
}

export type ValidateWorkerEnvelopeResult =
  | { ok: true; envelope: WorkerEnvelope; violations: [] }
  | { ok: false; violations: EnvelopeViolation[] };

export type BriefingLifecycleState =
  | 'pending'
  | 'deferred'
  | 'approved'
  | 'rejected'
  | 'option_selected';

export type BriefingDecisionAction = 'approve' | 'reject' | 'defer' | 'option';

export interface BriefingDecisionRecord {
  decidedAt: number;
  action: BriefingDecisionAction;
  decisionCode?: string;
  optionCode?: string;
  note?: string;
  resumedSession?: boolean;
  resumeError?: string;
}

export interface StopBriefingRecord {
  id: string;
  createdAt: number;
  updatedAt: number;
  lifecycle: BriefingLifecycleState;
  sessionId?: string;
  sessionKey?: string;
  source: 'worker' | 'talk' | 'api';
  envelope: WorkerEnvelope;
  decision?: BriefingDecisionRecord;
  decisionHistory: BriefingDecisionRecord[];
}

export interface StopBriefingsStoreFile {
  version: 1;
  updatedAt: number;
  briefings: StopBriefingRecord[];
}

export const DEFAULT_ALLOWED_ARTIFACT_ROOTS: readonly string[] = [
  '/srv/aletheia/stack/theia-nerve',
  '/srv/aletheia/worktrees',
  '/srv/aletheia/data',
  '/srv/aletheia/logs',
  '/srv/aletheia/prompts',
  '/srv/aletheia/vault/ALETHEIORAMA',
];

/**
 * Synced Triad (O-02) Report Spec injected into worker kickoff prompts so
 * worker output matches WorkerEnvelope verbatim.
 */
export const WORKER_ENVELOPE_REPORT_SPEC = [
  '## Report (Synced WorkerEnvelope JSON - O-02)',
  'Return a single fenced ```json block matching this exact WorkerEnvelope schema:',
  '```json',
  JSON.stringify(
    {
      runId: 'run-example-001',
      taskTitle: 'Concise task title',
      status: 'AI_PROPOSED',
      summary: '1-2 sentence bottom-line summary.',
      artifacts: [
        { path: '/srv/aletheia/worktrees/example.md', kind: 'report', bytes: 1024, verified: true },
      ],
      receipts: {
        phases: ['Plan', 'Build', 'Gate'],
        testsPassed: 1,
        testsTotal: 1,
        spendUsd: 0.01,
        durationSec: 12,
      },
      findings: [{ code: 'F1', text: 'Verified finding with concrete evidence.' }],
      risks: [{ code: 'R1', text: 'Residual trade-off or constraint.' }],
      decisions: [
        {
          code: 'D1',
          prompt: 'Approve staged output?',
          options: [
            { code: 'O1', label: 'Approve & Merge', recommended: true },
            { code: 'O2', label: 'Keep in Sandbox' },
          ],
        },
      ],
      visualArtifact: {
        kind: 'table',
        content: '| Check | Result |\n| --- | --- |\n| Tests | PASS |',
      },
    },
    null,
    2,
  ),
  '```',
  'Hard Rules: status MUST be "AI_PROPOSED", "NEEDS_DECISION", or "BLOCKED" (never HUMAN_REVIEWED). artifacts MUST be non-empty with bytes > 0. findings use F1..Fn, risks use R1..Rn, decisions use D1..Dn with options O1..On.',
].join('\n');

// ── JSON Extraction & Parsing ────────────────────────────────────────

export function extractEnvelopeCandidate(raw: unknown): { parsed?: unknown; parseError?: string } {
  if (raw === null || raw === undefined) {
    return { parseError: 'Envelope payload is empty or undefined.' };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return { parsed: raw };
  }
  if (typeof raw !== 'string') {
    return { parseError: `Envelope must be a JSON object or JSON string (got ${typeof raw}).` };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { parseError: 'Envelope string is empty.' };
  }

  try {
    return { parsed: JSON.parse(trimmed) };
  } catch {
    // Fall through to fenced JSON extraction
  }

  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let lastObject: unknown;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const candidate = match[1].trim();
    if (!candidate) continue;
    try {
      const obj = JSON.parse(candidate);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        lastObject = obj;
      }
    } catch {
      // ignore non-JSON fences
    }
  }
  if (lastObject !== undefined) {
    return { parsed: lastObject };
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      return { parsed: JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) };
    } catch (err) {
      return { parseError: `Invalid JSON in envelope: ${(err as Error).message}` };
    }
  }

  return { parseError: 'Could not parse valid JSON object from envelope output.' };
}

function isInsideAllowedRoots(candidatePath: string, allowedRoots: readonly string[]): boolean {
  if (!candidatePath || candidatePath.includes('\0')) return false;
  if (!path.isAbsolute(candidatePath)) return false;

  const resolved = path.resolve(candidatePath);
  let realTarget = resolved;
  try {
    realTarget = fs.realpathSync(resolved);
  } catch {
    realTarget = resolved;
  }

  for (const root of allowedRoots) {
    if (!root) continue;
    const resolvedRoot = path.resolve(root);
    let realRoot = resolvedRoot;
    try {
      realRoot = fs.realpathSync(resolvedRoot);
    } catch {
      realRoot = resolvedRoot;
    }
    const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    if (realTarget === realRoot || realTarget.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

function containsHumanReviewedSelfPromotion(obj: Record<string, unknown>): boolean {
  const status = typeof obj.status === 'string' ? obj.status.trim().toUpperCase() : '';
  if (status.includes('HUMAN_REVIEWED')) return true;
  if (typeof obj.reviewState === 'string' && obj.reviewState.toUpperCase().includes('HUMAN_REVIEWED')) {
    return true;
  }
  if (typeof obj.gateStatus === 'string' && obj.gateStatus.toUpperCase().includes('HUMAN_REVIEWED')) {
    return true;
  }
  return false;
}

// ── Deterministic L0 Validator ───────────────────────────────────────

export function validateWorkerEnvelope(
  raw: unknown,
  opts: ValidateWorkerEnvelopeOptions = {},
): ValidateWorkerEnvelopeResult {
  const violations: EnvelopeViolation[] = [];
  const extracted = extractEnvelopeCandidate(raw);
  if (
    extracted.parseError ||
    !extracted.parsed ||
    typeof extracted.parsed !== 'object' ||
    Array.isArray(extracted.parsed)
  ) {
    return {
      ok: false,
      violations: [
        {
          field: 'root',
          code: 'INVALID_JSON',
          message: extracted.parseError || 'Envelope must be a JSON object.',
        },
      ],
    };
  }

  const obj = extracted.parsed as Record<string, unknown>;

  if (containsHumanReviewedSelfPromotion(obj)) {
    violations.push({
      field: 'status',
      code: 'GATE_A_VIOLATION',
      message:
        'Gate A invariant violated: agents may NEVER self-promote to HUMAN_REVIEWED. Allowed statuses: AI_PROPOSED, NEEDS_DECISION, BLOCKED.',
    });
  }

  const runId = typeof obj.runId === 'string' ? obj.runId.trim() : '';
  if (!runId) {
    violations.push({
      field: 'runId',
      code: 'REQUIRED',
      message: 'runId must be a non-empty string.',
    });
  }

  const taskTitle = typeof obj.taskTitle === 'string' ? obj.taskTitle.trim() : '';
  if (!taskTitle) {
    violations.push({
      field: 'taskTitle',
      code: 'REQUIRED',
      message: 'taskTitle must be a non-empty string.',
    });
  }

  const statusRaw = typeof obj.status === 'string' ? obj.status.trim() : '';
  const statusValid = (ALLOWED_ENVELOPE_STATUSES as readonly string[]).includes(statusRaw);
  if (!statusValid && !containsHumanReviewedSelfPromotion(obj)) {
    violations.push({
      field: 'status',
      code: 'INVALID_STATUS',
      message: `status must be one of ${ALLOWED_ENVELOPE_STATUSES.join(' | ')} (got "${statusRaw || 'missing'}").`,
    });
  }

  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
  if (!summary) {
    violations.push({
      field: 'summary',
      code: 'REQUIRED',
      message: 'summary must be a non-empty string.',
    });
  }

  const allowedRoots =
    opts.allowedRoots && opts.allowedRoots.length > 0
      ? opts.allowedRoots
      : DEFAULT_ALLOWED_ARTIFACT_ROOTS;
  const validatedArtifacts: WorkerEnvelopeArtifact[] = [];

  if (!Array.isArray(obj.artifacts) || obj.artifacts.length === 0) {
    violations.push({
      field: 'artifacts',
      code: 'EMPTY_ARTIFACTS',
      message: 'artifacts must be a non-empty array of verified output artifacts.',
    });
  } else {
    obj.artifacts.forEach((item, idx) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        violations.push({
          field: `artifacts[${idx}]`,
          code: 'INVALID_ARTIFACT',
          message: 'Each artifact must be an object with path and kind.',
        });
        return;
      }
      const rec = item as Record<string, unknown>;
      const artPath = typeof rec.path === 'string' ? rec.path.trim() : '';
      const artKind = typeof rec.kind === 'string' ? rec.kind.trim() : '';
      if (!artPath) {
        violations.push({
          field: `artifacts[${idx}].path`,
          code: 'REQUIRED',
          message: 'Artifact path must be a non-empty string.',
        });
      }
      if (!artKind) {
        violations.push({
          field: `artifacts[${idx}].kind`,
          code: 'REQUIRED',
          message: 'Artifact kind must be a non-empty string.',
        });
      }

      let bytes: number | undefined;
      if (rec.bytes !== undefined) {
        if (typeof rec.bytes !== 'number' || !Number.isFinite(rec.bytes) || rec.bytes <= 0) {
          violations.push({
            field: `artifacts[${idx}].bytes`,
            code: 'ZERO_BYTE_ARTIFACT',
            message: `Artifact "${artPath || idx}" has invalid or 0-byte size (${String(rec.bytes)}). Artifacts must be > 0 bytes.`,
          });
        } else {
          bytes = Math.floor(rec.bytes);
        }
      }

      let verified = typeof rec.verified === 'boolean' ? rec.verified : undefined;

      if (opts.checkDisk && artPath) {
        if (!isInsideAllowedRoots(artPath, allowedRoots)) {
          violations.push({
            field: `artifacts[${idx}].path`,
            code: 'ARTIFACT_PATH_FORBIDDEN',
            message: `Artifact path "${artPath}" is outside allowed server roots.`,
          });
        } else {
          try {
            const st = fs.statSync(artPath);
            if (!st.isFile()) {
              violations.push({
                field: `artifacts[${idx}].path`,
                code: 'ARTIFACT_NOT_FILE',
                message: `Artifact path "${artPath}" exists but is not a regular file.`,
              });
            } else if (st.size <= 0) {
              violations.push({
                field: `artifacts[${idx}].bytes`,
                code: 'ZERO_BYTE_ARTIFACT',
                message: `Artifact file "${artPath}" on disk is 0 bytes.`,
              });
            } else {
              bytes = st.size;
              verified = true;
            }
          } catch {
            violations.push({
              field: `artifacts[${idx}].path`,
              code: 'ARTIFACT_MISSING',
              message: `Artifact file "${artPath}" does not exist on disk.`,
            });
          }
        }
      }

      if (artPath && artKind) {
        validatedArtifacts.push({
          path: artPath,
          kind: artKind,
          ...(bytes !== undefined ? { bytes } : {}),
          ...(verified !== undefined ? { verified } : {}),
        });
      }
    });
  }

  let validatedReceipts: WorkerEnvelopeReceipts | null = null;
  if (!obj.receipts || typeof obj.receipts !== 'object' || Array.isArray(obj.receipts)) {
    violations.push({
      field: 'receipts',
      code: 'REQUIRED',
      message: 'receipts object is required (phases, testsPassed, testsTotal, spendUsd, durationSec).',
    });
  } else {
    const rec = obj.receipts as Record<string, unknown>;
    const phases = Array.isArray(rec.phases)
      ? rec.phases.map((p) => (typeof p === 'string' ? p.trim() : '')).filter(Boolean)
      : [];
    if (phases.length === 0) {
      violations.push({
        field: 'receipts.phases',
        code: 'EMPTY_RECEIPTS',
        message: 'receipts.phases must be a non-empty array of completed phase names.',
      });
    }

    const testsPassed =
      typeof rec.testsPassed === 'number' && Number.isFinite(rec.testsPassed) ? rec.testsPassed : -1;
    const testsTotal =
      typeof rec.testsTotal === 'number' && Number.isFinite(rec.testsTotal) ? rec.testsTotal : -1;
    const spendUsd =
      typeof rec.spendUsd === 'number' && Number.isFinite(rec.spendUsd) ? rec.spendUsd : -1;
    const durationSec =
      typeof rec.durationSec === 'number' && Number.isFinite(rec.durationSec) ? rec.durationSec : -1;

    if (testsPassed < 0 || !Number.isInteger(testsPassed)) {
      violations.push({
        field: 'receipts.testsPassed',
        code: 'INVALID_NUMBER',
        message: 'receipts.testsPassed must be a non-negative integer.',
      });
    }
    if (testsTotal < 0 || !Number.isInteger(testsTotal)) {
      violations.push({
        field: 'receipts.testsTotal',
        code: 'INVALID_NUMBER',
        message: 'receipts.testsTotal must be a non-negative integer.',
      });
    }
    if (testsPassed >= 0 && testsTotal >= 0 && testsPassed > testsTotal) {
      violations.push({
        field: 'receipts.testsPassed',
        code: 'INVALID_RANGE',
        message: `receipts.testsPassed (${testsPassed}) cannot exceed receipts.testsTotal (${testsTotal}).`,
      });
    }
    if (spendUsd < 0) {
      violations.push({
        field: 'receipts.spendUsd',
        code: 'INVALID_NUMBER',
        message: 'receipts.spendUsd must be a non-negative number.',
      });
    }
    if (durationSec < 0) {
      violations.push({
        field: 'receipts.durationSec',
        code: 'INVALID_NUMBER',
        message: 'receipts.durationSec must be a non-negative number.',
      });
    }

    validatedReceipts = {
      phases,
      testsPassed: Math.max(0, Math.floor(testsPassed)),
      testsTotal: Math.max(0, Math.floor(testsTotal)),
      spendUsd: Number(Math.max(0, spendUsd).toFixed(6)),
      durationSec: Number(Math.max(0, durationSec).toFixed(2)),
    };
  }

  const validatedFindings: WorkerEnvelopeFinding[] = [];
  if (obj.findings !== undefined) {
    if (!Array.isArray(obj.findings)) {
      violations.push({
        field: 'findings',
        code: 'INVALID_TYPE',
        message: 'findings must be an array of { code: "F1", text: "..." }.',
      });
    } else {
      obj.findings.forEach((f, idx) => {
        if (!f || typeof f !== 'object' || Array.isArray(f)) {
          violations.push({
            field: `findings[${idx}]`,
            code: 'INVALID_ITEM',
            message: 'Each finding must be an object with code and text.',
          });
          return;
        }
        const rec = f as Record<string, unknown>;
        const code = typeof rec.code === 'string' ? rec.code.trim() : '';
        const text = typeof rec.text === 'string' ? rec.text.trim() : '';
        if (!/^F\d+$/i.test(code)) {
          violations.push({
            field: `findings[${idx}].code`,
            code: 'INVALID_CODE',
            message: `Finding code must match F1..Fn (got "${code}").`,
          });
        }
        if (!text) {
          violations.push({
            field: `findings[${idx}].text`,
            code: 'REQUIRED',
            message: 'Finding text must be non-empty.',
          });
        }
        if (code && text) {
          validatedFindings.push({ code: code.toUpperCase(), text });
        }
      });
    }
  }

  const validatedRisks: WorkerEnvelopeRisk[] = [];
  if (obj.risks !== undefined) {
    if (!Array.isArray(obj.risks)) {
      violations.push({
        field: 'risks',
        code: 'INVALID_TYPE',
        message: 'risks must be an array of { code: "R1", text: "..." }.',
      });
    } else {
      obj.risks.forEach((r, idx) => {
        if (!r || typeof r !== 'object' || Array.isArray(r)) {
          violations.push({
            field: `risks[${idx}]`,
            code: 'INVALID_ITEM',
            message: 'Each risk must be an object with code and text.',
          });
          return;
        }
        const rec = r as Record<string, unknown>;
        const code = typeof rec.code === 'string' ? rec.code.trim() : '';
        const text = typeof rec.text === 'string' ? rec.text.trim() : '';
        if (!/^R\d+$/i.test(code)) {
          violations.push({
            field: `risks[${idx}].code`,
            code: 'INVALID_CODE',
            message: `Risk code must match R1..Rn (got "${code}").`,
          });
        }
        if (!text) {
          violations.push({
            field: `risks[${idx}].text`,
            code: 'REQUIRED',
            message: 'Risk text must be non-empty.',
          });
        }
        if (code && text) {
          validatedRisks.push({ code: code.toUpperCase(), text });
        }
      });
    }
  }

  const validatedDecisions: WorkerEnvelopeDecision[] = [];
  if (obj.decisions !== undefined) {
    if (!Array.isArray(obj.decisions)) {
      violations.push({
        field: 'decisions',
        code: 'INVALID_TYPE',
        message: 'decisions must be an array of { code: "D1", prompt, options }.',
      });
    } else {
      obj.decisions.forEach((d, idx) => {
        if (!d || typeof d !== 'object' || Array.isArray(d)) {
          violations.push({
            field: `decisions[${idx}]`,
            code: 'INVALID_ITEM',
            message: 'Each decision must be an object with code, prompt, and options.',
          });
          return;
        }
        const rec = d as Record<string, unknown>;
        const code = typeof rec.code === 'string' ? rec.code.trim() : '';
        const prompt = typeof rec.prompt === 'string' ? rec.prompt.trim() : '';
        if (!/^D\d+$/i.test(code)) {
          violations.push({
            field: `decisions[${idx}].code`,
            code: 'INVALID_CODE',
            message: `Decision code must match D1..Dn (got "${code}").`,
          });
        }
        if (!prompt) {
          violations.push({
            field: `decisions[${idx}].prompt`,
            code: 'REQUIRED',
            message: 'Decision prompt must be non-empty.',
          });
        }
        const validOptions: WorkerEnvelopeDecisionOption[] = [];
        if (!Array.isArray(rec.options) || rec.options.length === 0) {
          violations.push({
            field: `decisions[${idx}].options`,
            code: 'EMPTY_OPTIONS',
            message: 'Each decision must include at least one option (O1..On).',
          });
        } else {
          rec.options.forEach((o, oIdx) => {
            if (!o || typeof o !== 'object' || Array.isArray(o)) {
              violations.push({
                field: `decisions[${idx}].options[${oIdx}]`,
                code: 'INVALID_ITEM',
                message: 'Each decision option must be an object with code and label.',
              });
              return;
            }
            const oRec = o as Record<string, unknown>;
            const oCode = typeof oRec.code === 'string' ? oRec.code.trim() : '';
            const oLabel = typeof oRec.label === 'string' ? oRec.label.trim() : '';
            if (!/^O\d+$/i.test(oCode)) {
              violations.push({
                field: `decisions[${idx}].options[${oIdx}].code`,
                code: 'INVALID_CODE',
                message: `Option code must match O1..On (got "${oCode}").`,
              });
            }
            if (!oLabel) {
              violations.push({
                field: `decisions[${idx}].options[${oIdx}].label`,
                code: 'REQUIRED',
                message: 'Option label must be non-empty.',
              });
            }
            if (oCode && oLabel) {
              validOptions.push({
                code: oCode.toUpperCase(),
                label: oLabel,
                ...(oRec.recommended === true ? { recommended: true } : {}),
              });
            }
          });
        }
        if (code && prompt && validOptions.length > 0) {
          validatedDecisions.push({
            code: code.toUpperCase(),
            prompt,
            options: validOptions,
          });
        }
      });
    }
  }

  let validatedVisual: WorkerEnvelopeVisualArtifact | undefined;
  if (obj.visualArtifact !== undefined && obj.visualArtifact !== null) {
    if (typeof obj.visualArtifact !== 'object' || Array.isArray(obj.visualArtifact)) {
      violations.push({
        field: 'visualArtifact',
        code: 'INVALID_TYPE',
        message: 'visualArtifact must be an object with kind and content.',
      });
    } else {
      const vRec = obj.visualArtifact as Record<string, unknown>;
      const vKind = typeof vRec.kind === 'string' ? vRec.kind.trim() : '';
      const vContent = typeof vRec.content === 'string' ? vRec.content.trim() : '';
      if (!(ALLOWED_VISUAL_ARTIFACT_KINDS as readonly string[]).includes(vKind)) {
        violations.push({
          field: 'visualArtifact.kind',
          code: 'INVALID_KIND',
          message: `visualArtifact.kind must be one of ${ALLOWED_VISUAL_ARTIFACT_KINDS.join(' | ')} (got "${vKind}").`,
        });
      }
      if (!vContent) {
        violations.push({
          field: 'visualArtifact.content',
          code: 'REQUIRED',
          message: 'visualArtifact.content must be a non-empty string.',
        });
      }
      if ((ALLOWED_VISUAL_ARTIFACT_KINDS as readonly string[]).includes(vKind) && vContent) {
        validatedVisual = {
          kind: vKind as WorkerVisualArtifactKind,
          content: vContent,
        };
      }
    }
  }

  if (violations.length > 0 || !validatedReceipts) {
    return { ok: false, violations };
  }

  return {
    ok: true,
    violations: [],
    envelope: {
      runId,
      taskTitle,
      status: statusRaw as WorkerEnvelopeStatus,
      summary,
      artifacts: validatedArtifacts,
      receipts: validatedReceipts,
      findings: validatedFindings,
      risks: validatedRisks,
      decisions: validatedDecisions,
      ...(validatedVisual ? { visualArtifact: validatedVisual } : {}),
    },
  };
}

// ── Telemetry Logging Helper ─────────────────────────────────────────

function appendEnvelopeTelemetry(
  event: string,
  payload: Record<string, unknown>,
  logPath = THEIA_DEV_LOG_PATH,
): void {
  try {
    const dir = path.dirname(logPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const line = `${JSON.stringify({
      ts: new Date().toISOString(),
      event,
      ...payload,
    })}\n`;
    fs.appendFileSync(logPath, line, 'utf-8');
  } catch (err) {
    console.warn(`[aletheia-envelopes] Failed to append ${event} log:`, (err as Error).message);
  }
}

// ── Deterministic Post-Hoc Gate Repair Loop (O-03) ───────────────────

export function buildGateRepairPrompt(
  violations: EnvelopeViolation[],
  attempt: number,
  maxRepairs: number,
): string {
  const lines = violations.map(
    (v, i) => `${i + 1}. [${v.code}] ${v.field}: ${v.message}`,
  );
  return [
    `[L0 GATE REPAIR ${attempt}/${maxRepairs}] Your WorkerEnvelope failed deterministic validation.`,
    'Do NOT restart from scratch. Keep your current session context and fix ONLY these exact violations:',
    ...lines,
    '',
    'Re-emit ONLY a single valid fenced ```json WorkerEnvelope block.',
    'Reminder: status must be "AI_PROPOSED", "NEEDS_DECISION", or "BLOCKED" (never HUMAN_REVIEWED), artifacts must be non-empty with bytes > 0, and receipts must be complete.',
  ].join('\n');
}

export interface GateRepairLoopParams {
  sessionId: string;
  rawOutput: unknown;
  maxRepairs?: number;
  validateOpts?: ValidateWorkerEnvelopeOptions;
  repromptSession: (args: {
    sessionId: string;
    attempt: number;
    repairPrompt: string;
    violations: EnvelopeViolation[];
  }) => Promise<unknown>;
  logPath?: string;
}

export interface GateRepairLoopResult {
  ok: boolean;
  envelope?: WorkerEnvelope;
  violations: EnvelopeViolation[];
  attempts: number;
  repaired: boolean;
  sessionId: string;
}

export async function runGateRepairLoop(
  params: GateRepairLoopParams,
): Promise<GateRepairLoopResult> {
  const maxRepairs = Math.max(0, Math.min(5, params.maxRepairs ?? 2));
  const logPath = params.logPath || THEIA_DEV_LOG_PATH;

  let currentRaw = params.rawOutput;
  let validation = validateWorkerEnvelope(currentRaw, params.validateOpts);
  if (validation.ok) {
    return {
      ok: true,
      envelope: validation.envelope,
      violations: [],
      attempts: 0,
      repaired: false,
      sessionId: params.sessionId,
    };
  }

  let attempts = 0;
  while (!validation.ok && attempts < maxRepairs) {
    attempts += 1;
    const repairPrompt = buildGateRepairPrompt(validation.violations, attempts, maxRepairs);

    appendEnvelopeTelemetry(
      'gate_repair',
      {
        sessionId: params.sessionId,
        attempt: attempts,
        maxRepairs,
        phase: 'reprompt',
        violationCount: validation.violations.length,
        violations: validation.violations.map((v) => `${v.field}:${v.code}`),
      },
      logPath,
    );

    try {
      currentRaw = await params.repromptSession({
        sessionId: params.sessionId,
        attempt: attempts,
        repairPrompt,
        violations: validation.violations,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      appendEnvelopeTelemetry(
        'gate_repair',
        {
          sessionId: params.sessionId,
          attempt: attempts,
          maxRepairs,
          phase: 'error',
          error: errMsg,
        },
        logPath,
      );
      return {
        ok: false,
        violations: [
          ...validation.violations,
          { field: 'session', code: 'REPROMPT_FAILED', message: errMsg },
        ],
        attempts,
        repaired: false,
        sessionId: params.sessionId,
      };
    }

    validation = validateWorkerEnvelope(currentRaw, params.validateOpts);
    appendEnvelopeTelemetry(
      'gate_repair',
      {
        sessionId: params.sessionId,
        attempt: attempts,
        maxRepairs,
        phase: validation.ok ? 'resolved' : 'still_invalid',
        violationCount: validation.ok ? 0 : validation.violations.length,
      },
      logPath,
    );
  }

  if (validation.ok) {
    return {
      ok: true,
      envelope: validation.envelope,
      violations: [],
      attempts,
      repaired: true,
      sessionId: params.sessionId,
    };
  }

  return {
    ok: false,
    violations: validation.violations,
    attempts,
    repaired: false,
    sessionId: params.sessionId,
  };
}

// ── Atomic Stop-Briefings Persistence ────────────────────────────────

function readStore(storePath = DEFAULT_STOP_BRIEFINGS_PATH): StopBriefingsStoreFile {
  try {
    if (!fs.existsSync(storePath)) {
      return { version: 1, updatedAt: Date.now(), briefings: [] };
    }
    const raw = fs.readFileSync(storePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StopBriefingsStoreFile>;
    const briefings = Array.isArray(parsed.briefings) ? parsed.briefings : [];
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      briefings,
    };
  } catch {
    return { version: 1, updatedAt: Date.now(), briefings: [] };
  }
}

function writeStoreAtomic(store: StopBriefingsStoreFile, storePath = DEFAULT_STOP_BRIEFINGS_PATH): void {
  const dir = path.dirname(storePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${storePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const payload = JSON.stringify(
    {
      version: 1,
      updatedAt: Date.now(),
      briefings: store.briefings,
    },
    null,
    2,
  );
  fs.writeFileSync(tmpPath, payload, 'utf-8');
  fs.renameSync(tmpPath, storePath);
}

export function listStopBriefings(storePath = DEFAULT_STOP_BRIEFINGS_PATH): {
  briefings: StopBriefingRecord[];
  pendingCount: number;
} {
  const store = readStore(storePath);
  const sorted = [...store.briefings].sort((a, b) => b.createdAt - a.createdAt);
  const pendingCount = sorted.filter((b) => b.lifecycle === 'pending').length;
  return { briefings: sorted, pendingCount };
}

export function getPendingBriefingsCount(storePath = DEFAULT_STOP_BRIEFINGS_PATH): number {
  return readStore(storePath).briefings.filter((b) => b.lifecycle === 'pending').length;
}

export function getStopBriefing(
  id: string,
  storePath = DEFAULT_STOP_BRIEFINGS_PATH,
): StopBriefingRecord | undefined {
  return readStore(storePath).briefings.find((b) => b.id === id);
}

export interface CreateStopBriefingMeta {
  sessionId?: string;
  sessionKey?: string;
  source?: 'worker' | 'talk' | 'api';
  storePath?: string;
  logPath?: string;
  notify?: boolean;
}

export function createStopBriefing(
  rawEnvelope: unknown,
  meta: CreateStopBriefingMeta = {},
  validateOpts: ValidateWorkerEnvelopeOptions = {},
):
  | { ok: true; briefing: StopBriefingRecord; pendingCount: number }
  | { ok: false; violations: EnvelopeViolation[] } {
  const validated = validateWorkerEnvelope(rawEnvelope, validateOpts);
  if (!validated.ok) {
    return { ok: false, violations: validated.violations };
  }

  const storePath = meta.storePath || DEFAULT_STOP_BRIEFINGS_PATH;
  const store = readStore(storePath);
  const now = Date.now();
  const briefing: StopBriefingRecord = {
    id: `sb-${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    createdAt: now,
    updatedAt: now,
    lifecycle: 'pending',
    ...(meta.sessionId ? { sessionId: meta.sessionId } : {}),
    ...(meta.sessionKey ? { sessionKey: meta.sessionKey } : {}),
    source: meta.source || 'api',
    envelope: validated.envelope,
    decisionHistory: [],
  };

  store.briefings.unshift(briefing);
  if (store.briefings.length > 200) {
    store.briefings = store.briefings.slice(0, 200);
  }
  writeStoreAtomic(store, storePath);

  appendEnvelopeTelemetry(
    'briefing_staged',
    {
      briefingId: briefing.id,
      runId: briefing.envelope.runId,
      taskTitle: briefing.envelope.taskTitle,
      status: briefing.envelope.status,
      source: briefing.source,
      artifactCount: briefing.envelope.artifacts.length,
    },
    meta.logPath || THEIA_DEV_LOG_PATH,
  );

  if (meta.notify !== false) {
    notifyStopBriefingCreated(briefing);
  }

  const pendingCount = store.briefings.filter((b) => b.lifecycle === 'pending').length;
  return { ok: true, briefing, pendingCount };
}

export interface DecideStopBriefingInput {
  action: BriefingDecisionAction;
  decisionCode?: string;
  optionCode?: string;
  note?: string;
  resumedSession?: boolean;
  resumeError?: string;
}

export function decideStopBriefing(
  id: string,
  input: DecideStopBriefingInput,
  opts: { storePath?: string; logPath?: string } = {},
):
  | { ok: true; briefing: StopBriefingRecord; pendingCount: number }
  | { ok: false; error: string; statusCode: number } {
  const storePath = opts.storePath || DEFAULT_STOP_BRIEFINGS_PATH;
  const store = readStore(storePath);
  const idx = store.briefings.findIndex((b) => b.id === id);
  if (idx === -1) {
    return { ok: false, error: `Stop-Briefing not found: ${id}`, statusCode: 404 };
  }

  const action = input.action;
  if (action !== 'approve' && action !== 'reject' && action !== 'defer' && action !== 'option') {
    return {
      ok: false,
      error: `Invalid action "${String(action)}". Expected "approve", "reject", "defer", or "option".`,
      statusCode: 400,
    };
  }

  const target = store.briefings[idx];
  let lifecycle: BriefingLifecycleState;
  if (action === 'approve') {
    lifecycle = 'approved';
  } else if (action === 'reject') {
    lifecycle = 'rejected';
  } else if (action === 'defer') {
    lifecycle = 'deferred';
  } else {
    if (!input.optionCode || !input.optionCode.trim()) {
      return {
        ok: false,
        error: 'optionCode is required when action is "option".',
        statusCode: 400,
      };
    }
    lifecycle = 'option_selected';
  }

  const now = Date.now();
  const decisionRecord: BriefingDecisionRecord = {
    decidedAt: now,
    action,
    ...(input.decisionCode ? { decisionCode: input.decisionCode.trim().toUpperCase() } : {}),
    ...(input.optionCode ? { optionCode: input.optionCode.trim().toUpperCase() } : {}),
    ...(input.note && input.note.trim() ? { note: input.note.trim().slice(0, 1000) } : {}),
    ...(input.resumedSession !== undefined ? { resumedSession: input.resumedSession } : {}),
    ...(input.resumeError ? { resumeError: input.resumeError } : {}),
  };

  target.lifecycle = lifecycle;
  target.updatedAt = now;
  target.decision = decisionRecord;
  target.decisionHistory = [...(target.decisionHistory || []), decisionRecord];
  store.briefings[idx] = target;

  writeStoreAtomic(store, storePath);

  appendEnvelopeTelemetry(
    'briefing_decision',
    {
      briefingId: target.id,
      runId: target.envelope.runId,
      taskTitle: target.envelope.taskTitle,
      action,
      lifecycle,
      decisionCode: decisionRecord.decisionCode || null,
      optionCode: decisionRecord.optionCode || null,
      note: decisionRecord.note || null,
      resumedSession: decisionRecord.resumedSession ?? false,
    },
    opts.logPath || THEIA_DEV_LOG_PATH,
  );

  const pendingCount = store.briefings.filter((b) => b.lifecycle === 'pending').length;
  return { ok: true, briefing: target, pendingCount };
}

export function deleteStopBriefing(
  id: string,
  storePath = DEFAULT_STOP_BRIEFINGS_PATH,
): boolean {
  const store = readStore(storePath);
  const before = store.briefings.length;
  store.briefings = store.briefings.filter((b) => b.id !== id);
  if (store.briefings.length === before) return false;
  writeStoreAtomic(store, storePath);
  return true;
}
