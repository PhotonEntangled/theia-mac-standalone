/**
 * Dream Factory ZTE — Stage 2: RO Dream Coordinator & Strict Zod WorkOrder Schema.
 *
 * Enforces:
 * - Strict Zod WorkOrder validation: <= 250 LOC, <= 6 files, $0.75/night budget cap.
 * - RRSI 1-mechanism-per-WorkOrder sparsity (mechanisms array length === 1).
 * - AHE + SIM pre-eval falsifiable predicted_fixes[] (non-empty).
 * - Hard Constitution Boundary enforcement (permanent refusal for SOUL.md, POLICY.md,
 *   auth/secrets, external sends).
 * - Read-only coordinator: never mutates code or prompts; emits frozen SHA-256 contract.
 *
 * @module
 */

import crypto from 'node:crypto';
import { z } from 'zod';
import {
  assertDreamFactoryModelAllowed,
  checkConstitutionBoundary,
  DREAM_FACTORY_MODELS,
  MAX_MECHANISMS_PER_WORK_ORDER,
  MAX_WORK_ORDER_FILES,
  MAX_WORK_ORDER_LOC,
  NIGHTLY_BUDGET_CAP_USD,
  type AutonomyClass,
  type ConstitutionViolation,
} from './dream-factory-constitution.js';
import type { HarvestedAnomaly } from './dream-factory-harvester.js';
import type { DreamSimEntryRow } from './dream-factory-sim.js';

export const SpecialistIdSchema = z.enum([
  'dream-backend-builder',
  'dream-frontend-builder',
  'dream-harness-builder',
]);
export type SpecialistId = z.infer<typeof SpecialistIdSchema>;

export const RiskTierSchema = z.enum(['trivial', 'standard']);
export type RiskTier = z.infer<typeof RiskTierSchema>;

export const WorkOrderSchema = z.object({
  id: z.string().min(3).max(80),
  run_id: z.string().min(3).max(80),
  anomaly_fingerprint: z.string().min(8).max(64),
  target_subsystem: z.string().min(2).max(64),
  autonomy_class: z.enum(['A_ZTE_CANDIDATE', 'B_CONSTITUTION_BOUNDARY']),
  specialist_id: SpecialistIdSchema,
  coordinator_model_id: z.string().min(3),
  builder_model_id: z.string().min(3),
  risk_tier: RiskTierSchema,
  root_cause_hypothesis: z.string().min(8).max(400),
  // RRSI sparsity: strictly 1 mechanism per WorkOrder
  mechanisms: z
    .array(z.string().min(4).max(240))
    .length(MAX_MECHANISMS_PER_WORK_ORDER, 'WorkOrder must specify exactly 1 mechanism (RRSI sparsity).'),
  // AHE + SIM: mandatory pre-eval falsifiable predictions
  predicted_fixes: z
    .array(z.string().min(3).max(160))
    .min(1, 'WorkOrder must declare at least 1 falsifiable predicted_fix.')
    .max(20),
  allowed_write_globs: z
    .array(z.string().min(2).max(200))
    .min(1)
    .max(MAX_WORK_ORDER_FILES, `WorkOrder cannot touch more than ${MAX_WORK_ORDER_FILES} files.`),
  actions: z.array(z.string().min(1)).default([]),
  max_loc: z.number().int().min(1).max(MAX_WORK_ORDER_LOC),
  max_files: z.number().int().min(1).max(MAX_WORK_ORDER_FILES),
  budget_cap_usd: z.number().positive().max(NIGHTLY_BUDGET_CAP_USD),
  frozen_checks: z.array(z.string().min(2)).min(1),
  repro_evidence_refs: z.array(z.string().min(1)).max(12),
  sim_context_ids: z.array(z.number().int().positive()).max(10).default([]),
  contract_sha256: z.string().length(64),
  created_at: z.string().min(10),
});

export type WorkOrder = z.infer<typeof WorkOrderSchema>;

export interface WorkOrderDecision {
  status: 'APPROVED_FOR_BUILD' | 'CONSTITUTION_REFUSED' | 'BAIL_OUT_OVERSIZED' | 'BUDGET_DEFERRED';
  workOrder?: WorkOrder;
  autonomyClass?: AutonomyClass;
  violations?: ConstitutionViolation[];
  reason?: string;
}

export function selectSpecialistForSubsystem(subsystem: string, files: string[]): SpecialistId {
  if (subsystem === 'ui-components' || files.some((f) => f.startsWith('src/'))) {
    return 'dream-frontend-builder';
  }
  if (subsystem === 'skill-cookbooks' || files.some((f) => f.includes('prompts/skills/'))) {
    return 'dream-harness-builder';
  }
  return 'dream-backend-builder';
}

export function computeWorkOrderContractSha256(
  unsignedOrder: Omit<WorkOrder, 'contract_sha256'>,
): string {
  const canonical = JSON.stringify({
    id: unsignedOrder.id,
    run_id: unsignedOrder.run_id,
    anomaly_fingerprint: unsignedOrder.anomaly_fingerprint,
    target_subsystem: unsignedOrder.target_subsystem,
    autonomy_class: unsignedOrder.autonomy_class,
    specialist_id: unsignedOrder.specialist_id,
    root_cause_hypothesis: unsignedOrder.root_cause_hypothesis,
    mechanisms: unsignedOrder.mechanisms,
    predicted_fixes: unsignedOrder.predicted_fixes,
    allowed_write_globs: unsignedOrder.allowed_write_globs,
    max_loc: unsignedOrder.max_loc,
    max_files: unsignedOrder.max_files,
    budget_cap_usd: unsignedOrder.budget_cap_usd,
    frozen_checks: unsignedOrder.frozen_checks,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export interface CreateWorkOrderParams {
  id: string;
  run_id: string;
  anomaly: HarvestedAnomaly;
  root_cause_hypothesis: string;
  mechanisms: string[];
  predicted_fixes: string[];
  allowed_write_globs: string[];
  actions?: string[];
  estimated_loc?: number;
  max_loc?: number;
  max_files?: number;
  nightly_spent_usd?: number;
  budget_cap_usd?: number;
  coordinator_model_id?: string;
  builder_model_id?: string;
  sim_context?: DreamSimEntryRow[];
  created_at?: string;
}

/**
 * RO Dream Coordinator: validates budget, size, Constitution Boundary, model allowlist,
 * 1-mechanism sparsity, and falsifiable predictions before freezing a WorkOrder.
 */
export function createFrozenWorkOrder(params: CreateWorkOrderParams): WorkOrderDecision {
  const coordinatorModel = params.coordinator_model_id ?? DREAM_FACTORY_MODELS.coordinator;
  const builderModel = params.builder_model_id ?? DREAM_FACTORY_MODELS.builder;
  assertDreamFactoryModelAllowed(coordinatorModel);
  assertDreamFactoryModelAllowed(builderModel);

  const nightlySpent = params.nightly_spent_usd ?? 0;
  const requestedCap = params.budget_cap_usd ?? NIGHTLY_BUDGET_CAP_USD;
  if (requestedCap > NIGHTLY_BUDGET_CAP_USD || nightlySpent >= NIGHTLY_BUDGET_CAP_USD) {
    return {
      status: 'BUDGET_DEFERRED',
      reason: `Nightly budget ceiling ($${NIGHTLY_BUDGET_CAP_USD.toFixed(2)}) reached or exceeded (spent=$${nightlySpent.toFixed(2)}, cap=$${requestedCap.toFixed(2)}).`,
    };
  }

  const estimatedLoc = params.estimated_loc ?? 40;
  if (estimatedLoc > MAX_WORK_ORDER_LOC || params.allowed_write_globs.length > MAX_WORK_ORDER_FILES) {
    return {
      status: 'BAIL_OUT_OVERSIZED',
      reason: `Candidate exceeds hard diff caps (estimatedLoc=${estimatedLoc}/${MAX_WORK_ORDER_LOC}, files=${params.allowed_write_globs.length}/${MAX_WORK_ORDER_FILES}).`,
    };
  }

  // Hard Constitution Boundary check
  const constitution = checkConstitutionBoundary({
    paths: params.allowed_write_globs,
    actions: params.actions ?? [],
  });
  if (!constitution.allowedForZte) {
    return {
      status: 'CONSTITUTION_REFUSED',
      autonomyClass: 'B_CONSTITUTION_BOUNDARY',
      violations: constitution.violations,
      reason: constitution.violations.map((v) => v.reason).join('; '),
    };
  }

  const specialistId = selectSpecialistForSubsystem(
    params.anomaly.subsystem,
    params.allowed_write_globs,
  );
  const touchesUi = params.allowed_write_globs.some((g) => g.startsWith('src/'));
  const riskTier: RiskTier =
    estimatedLoc <= 40 && params.allowed_write_globs.length <= 2 && !touchesUi
      ? 'trivial'
      : 'standard';

  const frozenChecks = [
    'constitution-diff@1',
    'tsc-noemit@1',
    'vitest-targeted@1',
    'soul-sha256@1',
    'banned-provider-veto@1',
    ...(touchesUi ? ['vite-build@1', 'chromium-visual@1'] : []),
  ];

  const unsigned: Omit<WorkOrder, 'contract_sha256'> = {
    id: params.id,
    run_id: params.run_id,
    anomaly_fingerprint: params.anomaly.fingerprint,
    target_subsystem: params.anomaly.subsystem,
    autonomy_class: constitution.autonomyClass,
    specialist_id: specialistId,
    coordinator_model_id: coordinatorModel,
    builder_model_id: builderModel,
    risk_tier: riskTier,
    root_cause_hypothesis: params.root_cause_hypothesis,
    mechanisms: params.mechanisms,
    predicted_fixes: params.predicted_fixes,
    allowed_write_globs: params.allowed_write_globs,
    actions: params.actions ?? [],
    max_loc: Math.min(params.max_loc ?? MAX_WORK_ORDER_LOC, MAX_WORK_ORDER_LOC),
    max_files: Math.min(params.max_files ?? MAX_WORK_ORDER_FILES, MAX_WORK_ORDER_FILES),
    budget_cap_usd: Math.min(requestedCap, NIGHTLY_BUDGET_CAP_USD),
    frozen_checks: frozenChecks,
    repro_evidence_refs: params.anomaly.evidence_refs.slice(0, 12),
    sim_context_ids: (params.sim_context ?? []).slice(0, 10).map((e) => e.id),
    created_at: params.created_at ?? new Date().toISOString(),
  };

  const contractSha256 = computeWorkOrderContractSha256(unsigned);
  const validated = WorkOrderSchema.parse({
    ...unsigned,
    contract_sha256: contractSha256,
  });

  return {
    status: 'APPROVED_FOR_BUILD',
    autonomyClass: validated.autonomy_class,
    workOrder: validated,
  };
}
