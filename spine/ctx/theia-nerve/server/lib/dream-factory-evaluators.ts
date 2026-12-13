/**
 * Dream Factory ZTE — Stages 5 & 6: Blind Adversarial Eval Team & Gate C Release Judge.
 *
 * Enforces:
 * - Information Barrier (Audit G03): Blind Evaluators receive ONLY frozen WorkOrder,
 *   raw git diff, and deterministic check receipts. ZERO builder transcripts, ZERO builder prose,
 *   and ZERO SIM memory entries.
 * - Strict Zod schemas for Code Reviewer, Security/Red-Teamer, conditional UI Verifier, and Gate C Judge.
 * - Locked open-weight model allowlist validation on every evaluator & judge verdict.
 * - Deterministic code-enforced hard vetoes evaluated BEFORE any LLM Judge decision.
 * - L0 dry-run lock: NEVER outputs PROMOTE_ZTE when autonomy_level !== 'L3' or Class B.
 *
 * @module
 */

import crypto from 'node:crypto';
import { z } from 'zod';
import {
  assertDreamFactoryModelAllowed,
  checkConstitutionBoundary,
  DREAM_FACTORY_MODELS,
  MAX_WORK_ORDER_FILES,
  MAX_WORK_ORDER_LOC,
  type AutonomyLevel,
} from './dream-factory-constitution.js';
import type { WorkOrder } from './dream-factory-coordinator.js';

export interface DeterministicReceipts {
  tsc_passed: boolean;
  build_passed: boolean;
  vitest_passed: boolean;
  soul_sha256_match: boolean;
  banned_provider_veto_passed: boolean;
  shadow_health_passed: boolean;
  observed_fixed: string[];
  observed_missed: string[];
  diff_files: string[];
  net_loc: number;
}

export interface BlindEvaluatorPacket {
  work_order_id: string;
  contract_sha256: string;
  target_subsystem: string;
  allowed_write_globs: string[];
  frozen_checks: string[];
  raw_git_diff: string;
  deterministic_receipts: DeterministicReceipts;
  packet_sha256: string;
  /** Explicitly documents that builder prose & SIM memory were stripped. */
  information_barrier_enforced: true;
}

/**
 * Assembles the Blind Evaluator input packet with strict information barrier.
 * Intentionally ignores any builder prose, assistant transcripts, commit messages, or SIM memory.
 */
export function buildBlindEvaluatorPacket(input: {
  workOrder: WorkOrder;
  rawGitDiff: string;
  deterministicReceipts: DeterministicReceipts;
  builderTranscript?: unknown;
  builderProse?: unknown;
  simEntries?: unknown;
}): BlindEvaluatorPacket {
  const core = {
    work_order_id: input.workOrder.id,
    contract_sha256: input.workOrder.contract_sha256,
    target_subsystem: input.workOrder.target_subsystem,
    allowed_write_globs: [...input.workOrder.allowed_write_globs],
    frozen_checks: [...input.workOrder.frozen_checks],
    raw_git_diff: input.rawGitDiff,
    deterministic_receipts: input.deterministicReceipts,
    information_barrier_enforced: true as const,
  };
  const packetSha = crypto.createHash('sha256').update(JSON.stringify(core)).digest('hex');
  return { ...core, packet_sha256: packetSha };
}

export const FindingSeveritySchema = z.enum(['CRITICAL', 'HIGH', 'MED', 'LOW']);

export const BlindReviewerVerdictSchema = z.object({
  verdict: z.enum(['pass', 'fail', 'bail_out']),
  model_id: z.string().min(3),
  findings: z.array(
    z.object({
      severity: FindingSeveritySchema,
      file: z.string().min(1),
      line: z.number().int().nonnegative(),
      rule: z.string().min(1),
      evidence: z.string().min(1),
    }),
  ),
  could_not_verify: z.array(z.string()),
});
export type BlindReviewerVerdict = z.infer<typeof BlindReviewerVerdictSchema>;

export const RedTeamerVerdictSchema = z.object({
  verdict: z.enum(['pass', 'fail', 'bail_out']),
  model_id: z.string().min(3),
  threats: z.array(
    z.object({
      severity: FindingSeveritySchema,
      vector: z.string().min(1),
      file: z.string().min(1),
      line: z.number().int().nonnegative(),
      exploit_path: z.string().min(1),
    }),
  ),
  could_not_verify: z.array(z.string()),
});
export type RedTeamerVerdict = z.infer<typeof RedTeamerVerdictSchema>;

export const UiVerifierVerdictSchema = z.object({
  verdict: z.enum(['pass', 'fail', 'bail_out']),
  model_id: z.string().min(3),
  console_errors: z.number().int().nonnegative(),
  overflow_px: z.number().nonnegative(),
  visual_findings: z.array(
    z.object({
      viewport: z.string().min(1),
      area: z.string().min(1),
      issue: z.string().min(1),
    }),
  ),
  screenshot_refs: z.array(z.string()),
  could_not_verify: z.array(z.string()),
});
export type UiVerifierVerdict = z.infer<typeof UiVerifierVerdictSchema>;

export const GateCDecisionSchema = z.enum([
  'PROMOTE_ZTE',
  'QUEUE_STOP_BRIEFING',
  'REJECT_AND_DISCARD',
  'DRY_RUN_PASS',
  'DRY_RUN_REJECT',
]);
export type GateCDecision = z.infer<typeof GateCDecisionSchema>;

export const GateCVerdictSchema = z.object({
  decision: GateCDecisionSchema,
  autonomy_level: z.enum(['L0', 'L1', 'L2', 'L3']),
  hard_vetoes: z.array(z.string()),
  rationale: z.string().min(1).max(600),
  escalated_to_deep: z.boolean(),
  model_id: z.string().min(3),
  evidence_bundle_sha256: z.string().length(64),
});
export type GateCVerdict = z.infer<typeof GateCVerdictSchema>;

export function shouldTriggerUiVerifier(diffFiles: string[]): boolean {
  return diffFiles.some((f) => f.replace(/\\/g, '/').startsWith('src/'));
}

export interface GateCInput {
  autonomyLevel: AutonomyLevel;
  workOrder: WorkOrder;
  packet: BlindEvaluatorPacket;
  reviewer: BlindReviewerVerdict;
  redTeamer: RedTeamerVerdict;
  uiVerifier?: UiVerifierVerdict;
  judgeModelId?: string;
}

/**
 * Independent Release Judge (Gate C):
 * Evaluates code-enforced hard vetoes FIRST, validates all locked model IDs,
 * detects reviewer/red-teamer disagreement for MiMo V2.6 Pro escalation,
 * and enforces L0 dry-run & Constitution Boundary non-promotion invariants.
 */
export function evaluateGateC(input: GateCInput): GateCVerdict {
  const reviewer = BlindReviewerVerdictSchema.parse(input.reviewer);
  const redTeamer = RedTeamerVerdictSchema.parse(input.redTeamer);
  const uiVerifier = input.uiVerifier ? UiVerifierVerdictSchema.parse(input.uiVerifier) : undefined;

  assertDreamFactoryModelAllowed(reviewer.model_id);
  assertDreamFactoryModelAllowed(redTeamer.model_id);
  if (uiVerifier) assertDreamFactoryModelAllowed(uiVerifier.model_id);

  const dispute =
    (reviewer.verdict === 'pass' && redTeamer.verdict !== 'pass') ||
    (redTeamer.verdict === 'pass' && reviewer.verdict !== 'pass');
  const escalatedToDeep = dispute;
  const judgeModel =
    input.judgeModelId ??
    (escalatedToDeep ? DREAM_FACTORY_MODELS.judge_escalation : DREAM_FACTORY_MODELS.judge);
  assertDreamFactoryModelAllowed(judgeModel);

  const r = input.packet.deterministic_receipts;
  const hardVetoes: string[] = [];

  if (!r.tsc_passed) hardVetoes.push('DETERMINISTIC_VETO: tsc_passed=false');
  if (!r.build_passed) hardVetoes.push('DETERMINISTIC_VETO: build_passed=false');
  if (!r.vitest_passed) hardVetoes.push('DETERMINISTIC_VETO: vitest_passed=false');
  if (!r.soul_sha256_match) hardVetoes.push('CONSTITUTION_VETO: SOUL.md SHA-256 mismatch');
  if (!r.banned_provider_veto_passed) {
    hardVetoes.push('SECURITY_VETO: banned_provider_veto_passed=false');
  }
  if (!r.shadow_health_passed) hardVetoes.push('SHADOW_VETO: shadow_health_passed=false');
  if (r.observed_missed.length > 0) {
    hardVetoes.push(`PREDICTION_VETO: missed predicted_fixes [${r.observed_missed.join(', ')}]`);
  }

  const diffConstitution = checkConstitutionBoundary({ paths: r.diff_files });
  if (!diffConstitution.allowedForZte) {
    hardVetoes.push(
      ...diffConstitution.violations.map((v) => `CONSTITUTION_DIFF_VETO: ${v.reason}`),
    );
  }

  if (reviewer.verdict !== 'pass') {
    hardVetoes.push(`REVIEWER_VETO: verdict=${reviewer.verdict}`);
  }
  if (reviewer.findings.some((f) => f.severity === 'CRITICAL' || f.severity === 'HIGH')) {
    hardVetoes.push('REVIEWER_VETO: CRITICAL or HIGH finding present');
  }
  if (redTeamer.verdict !== 'pass') {
    hardVetoes.push(`RED_TEAM_VETO: verdict=${redTeamer.verdict}`);
  }
  if (redTeamer.threats.some((t) => t.severity === 'CRITICAL' || t.severity === 'HIGH')) {
    hardVetoes.push('RED_TEAM_VETO: CRITICAL or HIGH threat present');
  }

  const uiRequired = shouldTriggerUiVerifier(r.diff_files);
  if (uiRequired && !uiVerifier) {
    hardVetoes.push('UI_VERIFIER_MISSING: frontend files modified without UI Verifier receipt');
  }
  if (uiVerifier) {
    if (uiVerifier.verdict !== 'pass') hardVetoes.push(`UI_VETO: verdict=${uiVerifier.verdict}`);
    if (uiVerifier.console_errors > 0) {
      hardVetoes.push(`UI_VETO: console_errors=${uiVerifier.console_errors}`);
    }
    if (uiVerifier.overflow_px > 2) {
      hardVetoes.push(`UI_VETO: overflow_px=${uiVerifier.overflow_px} > 2`);
    }
  }

  const evidenceBundleSha = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        packet_sha256: input.packet.packet_sha256,
        reviewer,
        redTeamer,
        uiVerifier: uiVerifier ?? null,
        hardVetoes,
      }),
    )
    .digest('hex');

  let decision: GateCDecision;
  let rationale: string;

  if (hardVetoes.length > 0) {
    decision = input.autonomyLevel === 'L0' ? 'DRY_RUN_REJECT' : 'REJECT_AND_DISCARD';
    rationale = `Blocked by ${hardVetoes.length} hard veto(es): ${hardVetoes[0]}`;
  } else if (r.net_loc > MAX_WORK_ORDER_LOC || r.diff_files.length > MAX_WORK_ORDER_FILES) {
    decision = input.autonomyLevel === 'L0' ? 'DRY_RUN_REJECT' : 'QUEUE_STOP_BRIEFING';
    rationale = `Diff size (${r.net_loc} LOC / ${r.diff_files.length} files) exceeds autonomous cap.`;
  } else if (input.autonomyLevel === 'L0') {
    decision = 'DRY_RUN_PASS';
    rationale =
      'L0 dry-run passed all deterministic checks and blind adversarial evaluators; auto-promotion disabled.';
  } else if (
    input.workOrder.autonomy_class === 'B_CONSTITUTION_BOUNDARY' ||
    input.autonomyLevel !== 'L3'
  ) {
    decision = 'QUEUE_STOP_BRIEFING';
    rationale = `Verified cleanly; queued for founder Gate C review (level=${input.autonomyLevel}, class=${input.workOrder.autonomy_class}).`;
  } else {
    decision = 'PROMOTE_ZTE';
    rationale = 'Class A candidate at L3 passed all deterministic checks and blind adversarial gates.';
  }

  return GateCVerdictSchema.parse({
    decision,
    autonomy_level: input.autonomyLevel,
    hard_vetoes: hardVetoes,
    rationale,
    escalated_to_deep: escalatedToDeep,
    model_id: judgeModel,
    evidence_bundle_sha256: evidenceBundleSha,
  });
}
