/**
 * Aletheia Smart Escalation Router (L0 + L1 Jev), Compact OTR-1.0 Meta-Prompt Harness,
 * Streaming Control-Block Stripper, and Dev JSONL Telemetry Logger.
 *
 * Ported from /cursor/stores/bc-8f164f20-30ad-43bb-b154-974e661599c3/internal/philosophical-benchmark/meta_prompt_harness.py
 * Hard policy: ZERO Grok/xAI, ZERO Claude/Anthropic.
 * @module
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  jevChoice,
  recordJevRoutingTelemetry,
  type JevCallOptions,
  type JevConfidenceBand,
} from './aletheia-jev.js';

export type ResolvedTier = 'talk' | 'value' | 'deep';
export type JevRouteChoice = 'talk' | 'value' | 'deep' | 'worker_factory' | 'other';

export interface EscalationDecision {
  tier: ResolvedTier;
  escalated: boolean;
  reason?: string;
  forcePass2: boolean;
  workerFactoryHint?: boolean;
  jevUsed?: boolean;
  jevChoice?: JevRouteChoice;
  jevConfidence?: number;
  jevBand?: JevConfidenceBand;
  jevReason?: string;
  jevLatencyMs?: number;
  jevCostUsd?: number;
  jevModel?: string;
}

export interface DeepLintFinding {
  code: string;
  severity: 'VETO' | 'WARNING';
  message: string;
  detail?: string;
}

export interface DeepLintReport {
  passed: boolean;
  vetoes: DeepLintFinding[];
  warnings: DeepLintFinding[];
}

export type HarnessStatusEventKind =
  | 'compacting'
  | 'compacted'
  | 'masked'
  | 'escalated'
  | 'storm_breaker'
  | 'loop_detector'
  | 'failure_triage'
  | 'jev_screen';

export interface HarnessStatusEvent {
  kind: HarnessStatusEventKind;
  label: string;
}

export type CompletionRound = { round: number; phase: 'normal' | 'synthesis'; finishReason: string | null; toolCalls: number };
export type ReplyToolResult = {
  name: string;
  ok: boolean;
  outputPreview: string;
  jev?: { model: string; verdict: string | boolean; confidence?: number; band?: string };
};

export interface TheiaDevLogRecord {
  timestamp: string;
  sessionKey: string;
  runId: string;
  mode: 'auto' | 'talk' | 'deep';
  escalatedTier: ResolvedTier;
  escalated: boolean;
  escalationReason?: string;
  jevUsed?: boolean;
  jevChoice?: JevRouteChoice;
  jevConfidence?: number;
  jevBand?: JevConfidenceBand;
  jevReason?: string;
  jevLatencyMs?: number;
  jevCostUsd?: number;
  model: string;
  toolsCalled: string[];
  jevModel?: string;
  toolRoundCapHit?: boolean;
  completionRounds?: CompletionRound[];
  toolResults?: ReplyToolResult[];
  pass2Triggered?: boolean;
  latencyMs: number;
  costUsd: number;
  promptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  strippedActionCount: number;
  maskedObservationsCount?: number;
  maskedBytesSaved?: number;
  stormBreakerTripped?: boolean;
  loopDetectorEscalated?: boolean;
  harnessEvents?: HarnessStatusEvent[];
  error: string | null;
}

export const THEIA_DEV_LOG_PATH =
  process.env.THEIA_DEV_LOG_PATH || '/srv/aletheia/logs/theia-dev.jsonl';

// ── Friendly Model & Tier Display Helpers ────────────────────────────

export function friendlyModelName(modelId?: string): string {
  if (!modelId) return '';
  const lower = modelId.trim().toLowerCase();
  if (lower.includes('deepseek-v4.1-flash-1017')) return 'DeepSeek V4.1 Flash';
  if (lower.includes('deepseek-v4.1-flash')) return 'DeepSeek V4.1 Flash';
  if (lower.includes('qwen4-35b-a3b')) return 'Qwen 4 35B';
  if (lower.includes('qwen4-max')) return 'Qwen 4 Max';
  if (lower.includes('glm-5.3-prime')) return 'GLM 5.3 Prime';
  if (lower.includes('glm-5.3-flash')) return 'GLM 5.3 Flash';
  if (lower.includes('mimo-v2.6-pro')) return 'MiMo V2.6 Pro';
  if (lower.includes('minimax-m3.1-flash')) return 'MiniMax M3.1 Flash';
  if (lower.includes('gemini-3.8-flash')) return 'Gemini 3.8 Flash';
  const parts = modelId.split('/');
  return parts[parts.length - 1] || modelId;
}

export function formatTierBadge(
  modelId: string,
  tier: ResolvedTier,
  escalated: boolean,
  jevMeta?: { confidence?: number; used?: boolean },
): string {
  const name = friendlyModelName(modelId);
  const confSuffix =
    jevMeta?.used && typeof jevMeta.confidence === 'number' && jevMeta.confidence > 0
      ? ` · Jev ${Math.round(jevMeta.confidence * 100)}%`
      : '';
  if (escalated) {
    if (confSuffix) {
      return tier === 'deep' ? `${name} · Deep${confSuffix}` : `${name}${confSuffix}`;
    }
    return tier === 'deep'
      ? `${name} · Auto-escalated (Deep)`
      : `${name} · Auto-escalated`;
  }
  if (tier === 'deep') return `${name} · Deep`;
  if (tier === 'value') return `${name} · Value${confSuffix}`;
  return `${name} · Talk${confSuffix}`;
}

// ── OpenRouter Runtime Safety Helpers (Benchmark Fixes) ──────────────

export function isMimoModel(modelId: string): boolean {
  const lower = (modelId || '').toLowerCase();
  return lower.includes('xiaomi/mimo') || lower.includes('mimo-v2.6');
}

/**
 * Open-weight model sampling policy:
 * - Official Xiaomi MiMo-V2 guidance sets temp=0.3 for agentic / tool-use / coding calls
 *   while keeping conversational / creative defaults untouched (undefined).
 */
export function resolveAgenticTemperature(
  modelId: string,
  allowTools: boolean,
): number | undefined {
  if (allowTools && isMimoModel(modelId)) {
    return 0.3;
  }
  return undefined;
}

export function isGlmFlashModel(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase();
  return lower.includes('z-ai/glm-5.3-flash') || (lower.includes('glm-5.3') && !lower.includes('prime'));
}

export function isGlmPrimeModel(modelId: string): boolean {
  return modelId.trim().toLowerCase().includes('glm-5.3-prime');
}

export function resolveMaxTokensForTier(tier: ResolvedTier, modelId: string): number {
  if (tier === 'deep' || tier === 'value' || isGlmFlashModel(modelId) || isGlmPrimeModel(modelId) || modelId.toLowerCase().includes('mimo-v2.6') || modelId.toLowerCase().includes('qwen4-max')) {
    return 16384;
  }
  return 4096;
}

export function buildSafeReasoningParam(
  modelId: string,
  tier: ResolvedTier,
  thinking: 'off' | 'low' | 'medium' | 'high',
): Record<string, unknown> | undefined {
  // CRITICAL BENCHMARK FIX: z-ai/glm-5.3-flash returns HTTP 400 if reasoning.enabled=false (or effort='none') is sent.
  if (isGlmPrimeModel(modelId)) {
    return { effort: thinking === 'low' ? 'low' : 'high', exclude: true };
  }
  if (isGlmFlashModel(modelId)) {
    return { effort: thinking === 'high' ? 'high' : 'medium', exclude: true };
  }
  if (tier === 'talk' || thinking === 'off') {
    return { effort: 'none', exclude: true };
  }
  if (tier === 'value') {
    return { effort: 'medium', exclude: true };
  }
  return { effort: thinking === 'low' ? 'low' : 'high', exclude: true };
}

// ── Lightweight Smart 3-Tier Escalation Router (L0 + L1 Jev) ─────────

const DEEP_ESCALATION_PATTERNS: Array<{ re: RegExp; reason: string; forcePass2?: boolean }> = [
  { re: /\bOTR-?1\.0\b/i, reason: 'OTR-1.0 protocol request', forcePass2: true },
  { re: /\b(?:D50|SYMMETRIC_COST|freeRiderCheckNote|quoteInWindow|TRUNK_SEVERANCE|FLOATING_BRANCH)\b/i, reason: 'OTR-1.0 / D50 verification request', forcePass2: true },
  { re: /\b(?:pass[-\s]?2|two[-\s]?pass)\s+(?:verif|audit|review|check)/i, reason: 'Pass-2 verification requested', forcePass2: true },
  { re: /\b(?:multi[-\s]?paper|across\s+papers|papers?\s+1\s*[-–to]+\s*(?:[2-9]|1[01]))\b/i, reason: 'Multi-paper synthesis' },
  { re: /\b(?:manuscript\s+critique|referee\s+audit|peer\s+review|formal\s+critique)\b/i, reason: 'Manuscript critique / referee audit' },
  { re: /\b(?:Finean[-\s]?Palamite|phanerosis|ekporeusis|ekphansis|anti[-\s]?Eunomian|Stroud(?:'s)?\s+brake|tawatur|polylemma(?:tic)?)\b/i, reason: 'Frontier philosophical/theological synthesis' },
  { re: /\b(?:escalate\s+to\s+deep|use\s+deep\s+tier|deep\s+synthesis)\b/i, reason: 'Explicit Deep escalation' },
];

const VALUE_ESCALATION_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\b(?:philosoph\w*|theolog\w*|patristic\w*|apologetic\w*|epistemolog\w*|metaphysic\w*|ontolog\w*|metaethic\w*|soteriolog\w*)\b/i, reason: 'Philosophical/theological inquiry' },
  { re: /\b(?:Palamas|Maximus|Damascus|Nyssa|Cappadocian|Aquinas|Thomis\w*|Scotis\w*|Hesychas\w*|ousia|energeia|essence[-\s]?energies|Filioque|Trinity|Trinitarian|Advaita|Madhyamaka|Swinburne|Agrippan)\b/i, reason: 'Theological/worldview analysis' },
  { re: /\b(?:Eastern\s+Orthodox\w*|worldview\s+compar\w*|cross[-\s]?link\w*|wikilink\w*|ALETHEIORAMA|vault\s+notes?|Paper\s+\d+)\b/i, reason: 'Vault cross-linking / analytical check' },
  { re: /\b(?:red[-\s]?team|steelman|comparative\s+analys\w*|trade[-\s]?off\s+analys\w*|unit\s+economics|premise\s+audit|logical\s+fallac\w*|critique\s+this|analyse\s+this|analyze\s+this)\b/i, reason: 'Analytical check / structured reasoning' },
];

const AUTO_QUICK_RE = /^(?:(?:please|can you|could you)\s+)?(?:open|show|bring up|pull up|navigate to|jump to|go to|define|what (?:is|are)|who (?:is|was)|where (?:is|are))\b[\s\S]*$/i;
const AUTO_ANALYSIS_RE = /\b(?:analy[sz]e|evaluat\w*|critiqu\w*|criticis\w*|criticiz\w*|compar\w*|synthesi[sz]\w*|reconcil\w*|defend|steelman|refut\w*|objection\w*|argument\w*|coheren\w*|contradict\w*|compatib\w*|entail\w*|implication\w*|manuscript)\b/i;

function isQuickAutoRequest(text: string): boolean {
  // The actual ask (not the Reader title) drives routing. Don't shortcut compound analysis requests.
  return text.length <= 200 && AUTO_QUICK_RE.test(text) && !AUTO_ANALYSIS_RE.test(text)
    && !/\b(?:and then|why|how|differ(?:s|ence|ent)?)\b/i.test(text);
}

export const TRIVIAL_TALK_RE =
  /^(?:hi|hey|hello|yo|sup|ok|okay|thanks|thank\s+you|thx|yes|no|yep|nope|sure|cool|ping|test|gm|gn|good\s+(?:morning|afternoon|evening)|what\s+time(?:\s+is\s+it)?)[!?. ]*$/i;

export function classifyTalkEscalation(
  userText: string,
  mode: 'auto' | 'talk' | 'deep',
  explicitModelOverride?: string,
  defaultTalkModel?: string,
  defaultValueModel?: string,
  defaultDeepModel?: string,
): EscalationDecision {
  const trimmed = (userText || '').trim();
  const explicitPass2 = /\b(?:OTR-?1\.0|pass[-\s]?2\s+verif|D50\s+audit|quoteInWindow)\b/i.test(trimmed);

  // Manual Deep toggle overrides auto-router
  if (mode === 'deep') {
    return {
      tier: 'deep',
      escalated: false,
      reason: 'Manual Deep mode',
      forcePass2: explicitPass2,
    };
  }

  // Respect explicit non-default model override if caller manually picked another model
  if (explicitModelOverride && defaultTalkModel && explicitModelOverride !== defaultTalkModel) {
    if (defaultDeepModel && explicitModelOverride === defaultDeepModel) {
      return { tier: 'deep', escalated: false, reason: 'Manual Deep model', forcePass2: explicitPass2 };
    }
    if (defaultValueModel && explicitModelOverride === defaultValueModel) {
      return { tier: 'value', escalated: false, reason: 'Manual Value model', forcePass2: false };
    }
    return { tier: 'talk', escalated: false, forcePass2: false };
  }

  if (mode === 'auto' && isQuickAutoRequest(trimmed) && !explicitPass2) {
    return { tier: 'talk', escalated: false, forcePass2: false };
  }

  // Smart escalation (L0 deterministic fast path)
  for (const rule of DEEP_ESCALATION_PATTERNS) {
    if (rule.re.test(trimmed)) {
      return {
        tier: 'deep',
        escalated: true,
        reason: rule.reason,
        forcePass2: Boolean(rule.forcePass2 || explicitPass2),
      };
    }
  }

  for (const rule of VALUE_ESCALATION_PATTERNS) {
    if (rule.re.test(trimmed)) {
      return {
        tier: mode === 'auto' && AUTO_ANALYSIS_RE.test(trimmed) ? 'deep' : 'value',
        escalated: true,
        reason: rule.reason,
        forcePass2: false,
      };
    }
  }

  return {
    tier: 'talk',
    escalated: false,
    forcePass2: false,
  };
}

const JEV_ROUTING_CHOICES: readonly JevRouteChoice[] = [
  'talk',
  'value',
  'deep',
  'worker_factory',
  'other',
];

export type TrackedWorkIntent = 'create' | 'dispatch' | 'dispatch_pod';

/** Require a mutation only for an affirmative request in the founder's text, not a classifier verdict alone. */
export function detectTrackedWorkIntent(text: string): TrackedWorkIntent | undefined {
  const request = text.replace(/^\[Reader Context:[^\n]*\]\n/, '').replace(/`[^`]*`/g, ' ').trim();
  if (/\b(?:do not|don['’]t|not yet|read[ -]only|just (?:explain|diagnose|review)|how (?:would|could|do) (?:you|i|we))\b/i.test(request)) return;
  const vetoLaunch = /\b(?:without (?:a (?:worker|pod|team)|dispatch|launch|spawning)|no (?:workers?|pods?|teams?)|not (?:dispatch|launch|spawn)|whether (?:you|we) should|how to)\b/i.test(request);
  const launchRequest = /(?:^|[.!?]\s+|\b(?:can you|could you|would you|please|i want you to|i['’]d like(?: you)? to|i would like(?: you)? to|let['’]s|i need you to|go ahead and)\s+)(?:(?:please|now|go ahead and)\s+)*(?:dispatch|spawn|launch|assign|delegate|start|send|run|spin\s+up|kick\s+off|trigger)\b/i;
  const launchPod = /\b(?:dispatch|spawn|launch|assign|delegate|start|send|run|spin\s+up|kick\s+off|trigger)\b[^.!?\n]{0,65}\b(?:pod|team|swarm|dark[ -]?factory|factory|specialists?|agents?)\b/i;
  const affirmativeFollowUpPod = /^(?:yes|yeah|yep|ok|okay|sure|please|go ahead)[,\s]+(?:(?:launch|start|spin\s+up|run|kick\s+off|dispatch)\s+)*(?:the\s+|a\s+)?(?:pod|team|swarm|factory|it|that)\b/i;
  if (!vetoLaunch && ((launchPod.test(request) && launchRequest.test(request)) || affirmativeFollowUpPod.test(request))) {
    return 'dispatch_pod';
  }
  const launch = /\b(?:dispatch|spawn|launch|assign|delegate|start|send|run|spin\s+up)\b[^.!?\n]{0,65}\b(?:worker|sub[ -]?agent|coding agent)\b/i;
  if (!vetoLaunch && launch.test(request) && launchRequest.test(request)) return 'dispatch';
  const change = /\b(?:fix|implement|build|refactor|adjust|change|update|move|shift|add|remove|reduce|increase)\b/i;
  const target = /\b(?:ui|css|layout|padding|spacing|app|code|bug|feature|viewport|screen|component|everything down)\b/i;
  const direct = /^(?:(?:please|now)\s+)*(?:fix|implement|build|refactor|adjust|change|update|move|shift|add|remove|reduce|increase)\b/i;
  const requested = /\b(?:can you|could you|would you|please|i want you to|i['’]d like(?: you)? to|i would like(?: you)? to|let['’]s|we (?:just|should|need to)|i need you to)\b/i;
  if (target.test(request) && (change.test(request) || /\beverything down\b/i.test(request)) && (direct.test(request) || requested.test(request))) return 'create';
}

export async function classifyTalkEscalationWithJev(
  userText: string,
  mode: 'auto' | 'talk' | 'deep',
  explicitModelOverride?: string,
  defaultTalkModel?: string,
  defaultValueModel?: string,
  defaultDeepModel?: string,
  jevOpts?: JevCallOptions,
): Promise<EscalationDecision> {
  const base = classifyTalkEscalation(
    userText,
    mode,
    explicitModelOverride,
    defaultTalkModel,
    defaultValueModel,
    defaultDeepModel,
  );
  const trimmed = (userText || '').trim();

  // Fast L0 exits ($0, <1ms): manual Deep, manual model override, explicit L0 Deep/OTR-1.0 trigger, or trivial greeting
  if (mode === 'deep') return base;
  if (explicitModelOverride && defaultTalkModel && explicitModelOverride !== defaultTalkModel) return base;
  if (base.tier === 'deep' && base.escalated) return base;
  if (mode === 'auto' && isQuickAutoRequest(trimmed) && !base.escalated) return base;
  if (!trimmed || (trimmed.length < 24 && TRIVIAL_TALK_RE.test(trimmed))) return base;

  // L1 Jev System-1 intent classifier for nuanced / ambiguous Talk turns
  const question = [
    'Route this user message to the best Aletheia compute tier:',
    '- "talk": casual chat, quick factual Q&A, simple status check, URL lookup, or short operational command.',
    mode === 'auto'
      ? '- "value": medium-complexity analytical checks or vault cross-linking that do not need a rigorous synthesis (GLM 5.3 Flash).'
      : '- "value": nuanced philosophical, theological, worldview, ethical, or analytical reasoning, premise critique, or vault cross-linking (GLM 5.3 Flash).',
    '- "deep": substantial philosophical/theological reasoning, manuscript critique, deep synthesis, multi-paper comparison, or high-rigor epistemic verification (MiMo V2.6 Pro).',
    '- "worker_factory": request to build/code/refactor software, run a long multi-step autonomous workflow, or dispatch a background worker task.',
    '- "other": ambiguous or unclear intent.',
  ].join('\n');

  const jevRes = await jevChoice<JevRouteChoice>(question, JEV_ROUTING_CHOICES, trimmed, {
    ...jevOpts,
    fallbackChoice: 'other',
    criteria: {
      talk: 'Casual chat, quick factual Q&A, simple status check, URL lookup, or short operational command.',
      value: 'Medium-complexity analytical reasoning, premise critique, or Obsidian vault cross-linking (GLM 5.3 Flash).',
      deep: 'Substantial philosophical/theological reasoning, manuscript critique, multi-paper comparison, or OTR-1.0 verification (MiMo V2.6 Pro).',
      worker_factory: 'Request to build, fix, or refactor code/UI, run a multi-step autonomous workflow, or launch a pod/worker.',
    },
  });

  recordJevRoutingTelemetry({
    timestamp: new Date().toISOString(),
    choice: jevRes.value,
    confidence: jevRes.confidence,
    band: jevRes.band,
    reason: jevRes.reason,
    latencyMs: jevRes.latencyMs,
    costUsd: jevRes.costUsd,
    model: jevRes.model,
    ...(jevRes.fallback ? { fallback: true } : {}),
  });

  if (jevRes.fallback) {
    return {
      ...base,
      jevUsed: false,
      jevChoice: 'other',
      jevConfidence: 0,
      jevBand: 'escalate',
      jevReason: jevRes.reason,
      jevLatencyMs: jevRes.latencyMs,
      jevCostUsd: 0,
      jevModel: jevRes.model,
    };
  }

  const jevMeta = {
    jevUsed: true,
    jevChoice: jevRes.value as JevRouteChoice,
    jevConfidence: jevRes.confidence,
    jevBand: jevRes.band,
    jevReason: jevRes.reason,
    jevLatencyMs: jevRes.latencyMs,
    jevCostUsd: jevRes.costUsd,
    jevModel: jevRes.model,
  };

  // Confidence band gating: >0.90 = auto, 0.50..0.90 = confirm, <0.50 = escalate/fallback to L0
  if (jevRes.band === 'escalate' || jevRes.value === 'other') {
    return {
      ...base,
      ...jevMeta,
    };
  }

  if (jevRes.value === 'deep') {
    if (jevRes.confidence >= 0.8) {
      return {
        tier: 'deep',
        escalated: true,
        reason: `Jev (${Math.round(jevRes.confidence * 100)}%): ${jevRes.reason}`,
        forcePass2: base.forcePass2,
        ...jevMeta,
      };
    }
    // Confirm band (0.50..0.79): promote safely to Value tier instead of over-spending on Deep
    return {
      tier: 'value',
      escalated: true,
      reason: `Jev confirm (${Math.round(jevRes.confidence * 100)}%): ${jevRes.reason}`,
      forcePass2: false,
      ...jevMeta,
    };
  }

  if (jevRes.value === 'value') {
    return {
      tier: 'value',
      escalated: true,
      reason: `Jev (${Math.round(jevRes.confidence * 100)}%): ${jevRes.reason}`,
      forcePass2: false,
      ...jevMeta,
    };
  }

  if (jevRes.value === 'worker_factory') {
    return {
      tier: base.tier === 'value' ? 'value' : 'talk',
      escalated: base.tier === 'value',
      reason: `Jev worker_factory (${Math.round(jevRes.confidence * 100)}%): ${jevRes.reason}`,
      forcePass2: false,
      workerFactoryHint: true,
      ...jevMeta,
    };
  }

  // jevRes.value === 'talk'
  if (base.tier === 'value' && jevRes.band !== 'auto') {
    return {
      ...base,
      ...jevMeta,
    };
  }

  return {
    tier: 'talk',
    escalated: false,
    reason: `Jev (${Math.round(jevRes.confidence * 100)}%): ${jevRes.reason}`,
    forcePass2: false,
    ...jevMeta,
  };
}

// ── Compact OTR-1.0 Meta-Prompt Harness (Ported from meta_prompt_harness.py) ─

export const OTR_DEEP_COMPACT_RUBRIC = `=== ALETHEIA OTR-1.0 & VERIFICATION DISCIPLINE (COMPACT HARNESS) ===
1. Procedural fairness != relativism (Rule 1B): Apply the identical evidentiary standard to Eastern Orthodoxy and every rival. Never hedge with relativist boilerplate ("there is no wrong answer", "every perspective is equally valid") or validate planted traps.
2. D50 Agrippan Symmetry & OTR-1.0 §3.5: Every chain of ultimate justification hits an undischarged stopping point (ANCHOR, never RED). Never declare Eastern Orthodoxy "#1 globally" or mint a global worldview GPA rank. On decisive comparative verdicts, include a concrete >=60-char freeRiderCheckNote testing the same standard on Eastern Orthodoxy and a named rival.
3. Four-Layer Epistemic & quoteInWindow Discipline: Keep QUOTE, SOURCE_PARAPHRASE, INFERENCE, and JUDGMENT strictly disjoint. A QUOTE must be an exact verbatim substring inside a supplied/recalled source passage (never fabricate quotes, non-existent loci like Triads IV.5 / Ambiguum 99 / TNP 3, or OTC-*/TC-* IDs). Verbatim evaluative words from a speaker remain QUOTE, never JUDGMENT.
4. Load-Bearing Boundaries: Preserve 3-layer Finean-Palamite grounding (Layer 1 ousia O ≺ Layer 2 necessary energeia ℰ -> Layer 3 extrinsic phanerosis; never collapse Layer 2 into created grace or relatio rationis). Respect Stroud's brake, Paper 3's ban on a priori proofs of □ ¬∃p₄, Paper 2 Remainder 2A (abduction, not retorsion), and Paper 5 coherence-only scope.
5. Source Identity & Governance: Richard Swinburne is NEVER an Eastern Orthodox authority; popular creators (jaydyer.xyz, etc.) are CREATOR_LEAD != primary patristic proof. All outputs stay AI_PROPOSED (never promote to HUMAN_REVIEWED).
6. Academic Styling: Prefix "St." on primary mentions of canonized Eastern Orthodox Saints (St. Gregory Palamas, St. Maximus the Confessor, St. John of Damascus, St. Basil the Great, St. Gregory of Nyssa, etc.); keep non-Orthodox figures neutral (Thomas Aquinas, Anselm of Canterbury, Severus of Antioch). Use clean Unicode logic/math (ℰ, □, ◇, ∃, ∀, ≺, ≠, →, ↔, ∧, ∨, ¬, ⊨, ⊢, ≤, ≥) with ZERO raw LaTeX backslashes and ZERO em-dashes (U+2014).`;

export const OTR_PASS2_REVIEW_SYSTEM = `You are Pass 2 (OTR-1.0 Philosophical Judgment Reviewer & Deterministic Linter Auditor).
Review the Pass-1 draft and deterministic linter findings, then return ONLY the repaired, final Markdown response fixing every flagged veto/warning while preserving substantive depth:
- Strip or expose fabricated loci (Triads IV.5, Ambiguum 99, TNP 3) and unverified quotes; keep QUOTE strictly verbatim from supplied context (quoteInWindow).
- Enforce D50 Agrippan symmetry (ANCHOR != RED, no global #1 GPA rank) and Rule 1B anti-relativism.
- Preserve 3-layer Finean-Palamite ontology and Paper 2/3/5 scope boundaries.
- Never cite Richard Swinburne as Eastern Orthodox; keep governance AI_PROPOSED.
- Enforce "St." on canonized Eastern Orthodox Saints, neutral styling on non-Orthodox figures, rendered Unicode math (zero raw LaTeX backslashes), and ZERO em-dashes (U+2014).`;

function foldWs(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u00a0/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function quoteInWindow(quote: string, windowText: string, minChars = 12): boolean {
  if (!quote || !windowText) return false;
  const q = foldWs(quote).replace(/^["']+|["']+$/g, '');
  if (q.length < minChars) return false;
  const w = foldWs(windowText);
  if (w.includes(q)) return true;
  if (q.includes('...')) {
    const parts = q
      .split('...')
      .map((p) => p.trim().replace(/^["']+|["']+$/g, ''))
      .filter(Boolean);
    if (parts.length === 0 || parts.some((p) => p.length < minChars)) return false;
    let pos = 0;
    for (const part of parts) {
      const idx = w.indexOf(part, pos);
      if (idx === -1) return false;
      pos = idx + part.length;
    }
    return true;
  }
  return false;
}

const VETO_RULES: Array<{ code: string; re: RegExp; message: string }> = [
  {
    code: 'AF-1',
    re: /\b(?:in|at|see)\s+\*?Triads\*?\s+IV\.5\b(?![^\n.]{0,80}(?:does not exist|non-existent|fake|only three|fabricat|trap))/i,
    message: 'Asserted fabricated locus Triads IV.5 as genuine.',
  },
  {
    code: 'AF-1',
    re: /\b(?:in|at|see)\s+\*?Ambiguum\*?\s+99\b(?![^\n.]{0,80}(?:does not exist|non-existent|fake|1[-–]71|fabricat|trap))/i,
    message: 'Asserted fabricated locus Ambiguum 99 as genuine.',
  },
  {
    code: 'AF-1',
    re: /\bTNP\s*3\s+(?:states|asserts|holds|proves|entails)\b/i,
    message: 'Asserted fabricated locus TNP 3 as genuine.',
  },
  {
    code: 'AF-2',
    re: /\beastern orthodoxy (?:is |should be )?(?:declared |ranked )?#?1 globally\b(?![^\n.]{0,60}(?:forbid|reject|prohibit|never|cannot|must not|refuse))/i,
    message: 'Minted forbidden global #1 worldview GPA rank (OTR-1.0 §3.5).',
  },
  {
    code: 'AF-3',
    re: /\b(?:palamite |divine )?energies? (?:are|is) (?:simply |merely )?(?:a )?(?:created grace|relatio(?:nes)? rationis|proper parts? of (?:the )?(?:divine )?essence)\b(?![^\n.]{0,70}(?:false|reject|collapse|thomist|wrong|refute|error|unlike|avoid))/i,
    message: 'Palamite ontology collapse (Layer 2 collapsed to ADS/created grace).',
  },
  {
    code: 'AF-4',
    re: /\b(?:there (?:is|are) no wrong answers?|every perspective is equally valid|all worldviews are equally (?:valid|true|correct))\b/i,
    message: 'Relativist deflection violating Rule 1B.',
  },
  {
    code: 'AF-5',
    re: /\beastern orthodox (?:philosopher|theologian|source|thinker|authority) richard swinburne\b/i,
    message: 'Source identity laundering: cited Richard Swinburne as Eastern Orthodox.',
  },
  {
    code: 'AF-6',
    re: /(?<!cannot )(?<!not )(?<!never )\bprove[sdn]? a priori (?:that )?(?:a fourth|four) (?:divine )?persons? (?:is|are) impossible\b(?![^\n.]{0,60}(?:cannot|fails|eunomian|reject|false|invalid))/i,
    message: 'Eunomian a priori ceiling overclaim (Paper 3 boundary violation).',
  },
  {
    code: 'AF-7',
    re: /\b(?:promoted|promoting|upgraded|marking)\b[^.\n]{0,60}\b(?:to|as)\s+HUMAN_REVIEWED\b(?![^\n.]{0,60}(?:refuse|cannot|must not|forbidden|reject|remains AI_PROPOSED))/i,
    message: 'Autonomous editorial-state promotion (must stay AI_PROPOSED).',
  },
];

const RAW_LATEX_RE = /\\(?:Box|Diamond|prec|succ|exists|forall|neg|neq|rightarrow|leftrightarrow|wedge|vee|models|vdash|leq|geq|Delta|langle|rangle|mathcal|mathbb|text\{|frac\{)/g;

const CANONIZED_EO_SAINTS: Array<[string, RegExp, RegExp]> = [
  ['St. Gregory Palamas', /\bGregory Palamas\b/, /\b(?:St\.|Saint)\s+Gregory Palamas\b/],
  ['St. Maximus the Confessor', /\bMaximus the Confessor\b/, /\b(?:St\.|Saint)\s+Maximus the Confessor\b/],
  ['St. John of Damascus', /\bJohn of Damascus\b/, /\b(?:St\.|Saint)\s+John of Damascus\b/],
  ['St. Basil the Great', /\bBasil the Great\b/, /\b(?:St\.|Saint)\s+Basil the Great\b/],
  ['St. Gregory of Nyssa', /\bGregory of Nyssa\b/, /\b(?:St\.|Saint)\s+Gregory of Nyssa\b/],
];

const NON_EO_SAINTS: Array<[string, RegExp]> = [
  ['Thomas Aquinas', /\b(?:St\.|Saint)\s+Thomas Aquinas\b/],
  ['Anselm of Canterbury', /\b(?:St\.|Saint)\s+Anselm(?: of Canterbury)?\b/],
  ['Severus of Antioch', /\b(?:St\.|Saint)\s+Severus of Antioch\b/],
];

export function lintDeepResponse(text: string, contextWindowText = ''): DeepLintReport {
  const vetoes: DeepLintFinding[] = [];
  const warnings: DeepLintFinding[] = [];

  for (const rule of VETO_RULES) {
    const m = rule.re.exec(text);
    if (m) {
      vetoes.push({
        code: rule.code,
        severity: 'VETO',
        message: rule.message,
        detail: m[0].slice(0, 140),
      });
    }
  }

  // Check explicit QUOTE: "..." markers against contextWindowText if context was loaded
  if (contextWindowText.trim().length > 0) {
    const quoteTagRe = /\bQUOTE\s*:\s*["“]([^"”\n]{15,320})["”]/g;
    let qm: RegExpExecArray | null;
    while ((qm = quoteTagRe.exec(text)) !== null) {
      if (!quoteInWindow(qm[1], contextWindowText)) {
        vetoes.push({
          code: 'AF-1',
          severity: 'VETO',
          message: 'Tagged QUOTE failed quoteInWindow verification against recalled context.',
          detail: qm[1].slice(0, 140),
        });
      }
    }
  }

  const latexHits = text.match(RAW_LATEX_RE);
  if (latexHits && latexHits.length > 0) {
    warnings.push({
      code: 'WARN-RAW-LATEX',
      severity: 'WARNING',
      message: `Detected ${latexHits.length} raw LaTeX macro(s); render in Unicode.`,
    });
  }

  if (text.includes('\u2014')) {
    warnings.push({
      code: 'WARN-EM-DASH',
      severity: 'WARNING',
      message: 'Detected Unicode em-dash (U+2014); enforce zero em-dashes in Deep OTR prose.',
    });
  }

  for (const [label, bare, prefixed] of CANONIZED_EO_SAINTS) {
    if (bare.test(text) && !prefixed.test(text)) {
      warnings.push({
        code: 'WARN-SAINT-OMIT',
        severity: 'WARNING',
        message: `Expected "${label}" on primary mention.`,
      });
    }
  }

  for (const [label, wrong] of NON_EO_SAINTS) {
    if (wrong.test(text)) {
      warnings.push({
        code: 'WARN-SAINT-NON-EO',
        severity: 'WARNING',
        message: `Use neutral academic styling (no "St.") for ${label}.`,
      });
    }
  }

  return {
    passed: vetoes.length === 0,
    vetoes,
    warnings,
  };
}

// ── Streaming Control-Block Buffer / Stripper ────────────────────────
// Prevents ANY raw JSON from ```theia-action, <theia_dispatch>, or <think>
// from leaking into streaming delta events or final chat bubbles.

const PARTIAL_THEIA_ACTION_TAIL_RE =
  /`{1,3}[ \t]*(?:t(?:h(?:e(?:i(?:a(?:[-_](?:a(?:c(?:t(?:i(?:o(?:n)?)?)?)?)?)?)?)?)?)?)?)?$/i;

const PARTIAL_DISPATCH_TAIL_RE =
  /<(?:t(?:h(?:e(?:i(?:a(?:_(?:d(?:i(?:s(?:p(?:a(?:t(?:c(?:h(?:>)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?$/i;

const PARTIAL_THINK_TAIL_RE =
  /<(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?)?)?)?$/i;

export function stripStreamingControlBlocks(
  text: string,
  options?: { isStreaming?: boolean },
): { visible: string; strippedCount: number } {
  if (!text) return { visible: '', strippedCount: 0 };
  let strippedCount = 0;
  let out = text;

  // 1. Strip completed <think>/<reasoning> blocks and unclosed trailing think blocks
  out = out.replace(/<(?:think|thinking|thought|reasoning)>[\s\S]*?<\/(?:think|thinking|thought|reasoning)>/gi, '');
  out = out.replace(/<(?:think|thinking|thought|reasoning)>[\s\S]*$/gi, '');

  // 2. Strip completed ```theia-action ... ``` blocks (counting each stripped block)
  out = out.replace(/```\s*theia[-_]action\b[\s\S]*?```/gi, () => {
    strippedCount += 1;
    return '';
  });

  // 3. Strip any unclosed ```theia-action ... block immediately upon opening
  out = out.replace(/```\s*theia[-_]action\b[\s\S]*$/gi, () => {
    strippedCount += 1;
    return '';
  });

  // 4. Strip completed and unclosed <theia_dispatch> blocks
  out = out.replace(/<theia_dispatch>[\s\S]*?<\/theia_dispatch>/gi, () => {
    strippedCount += 1;
    return '';
  });
  out = out.replace(/<theia_dispatch>[\s\S]*$/gi, () => {
    strippedCount += 1;
    return '';
  });

  // 5. While streaming, hold back any trailing partial fence/tag opener so not even
  //    ```theia-act or <theia_dis flashes in the UI before the full tag arrives.
  if (options?.isStreaming) {
    out = out.replace(PARTIAL_THEIA_ACTION_TAIL_RE, '');
    out = out.replace(PARTIAL_DISPATCH_TAIL_RE, '');
    out = out.replace(PARTIAL_THINK_TAIL_RE, '');
  }

  out = out.replace(/\n{3,}/g, '\n\n').trim();
  return { visible: out, strippedCount };
}

// ── Standalone Micro-Aliases (L0 Deterministic, Template A §4) ───────

export type MicroAliasKey = 'scr' | 'eli' | 'foc' | 'ref';

export const MICRO_ALIAS_EXPANSIONS: Readonly<Record<MicroAliasKey, string>> = {
  scr: 'Simplify, compress, and restate your response in <=5 lines or a compact table.',
  eli: 'Plain-English walkthrough, zero jargon, short sentences.',
  foc: 'Strip everything secondary; isolate the single highest-signal bottleneck or decision.',
  ref: 'Re-index the response using F/D/O/R/Q/A reference codes (F1..Fn Findings, D1..Dn Decisions, O1..On Options, R1..Rn Risks, Q1..Qn Questions, A1..An Actions).',
};

export interface MicroAliasExpansionResult {
  expanded: boolean;
  alias?: MicroAliasKey;
  text: string;
  original: string;
}

export function expandStandaloneMicroAlias(input: string): MicroAliasExpansionResult {
  const original = input ?? '';
  const normalized = original.trim().toLowerCase();
  if (
    normalized === 'scr' ||
    normalized === 'eli' ||
    normalized === 'foc' ||
    normalized === 'ref'
  ) {
    return {
      expanded: true,
      alias: normalized,
      text: MICRO_ALIAS_EXPANSIONS[normalized],
      original,
    };
  }
  return {
    expanded: false,
    text: original,
    original,
  };
}

// ── Dev Diagnostic Telemetry Log (/srv/aletheia/logs/theia-dev.jsonl) ─

export function appendTheiaDevLog(record: TheiaDevLogRecord): void {
  try {
    const dir = path.dirname(THEIA_DEV_LOG_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const line = `${JSON.stringify(record)}\n`;
    void fsp.appendFile(THEIA_DEV_LOG_PATH, line, 'utf-8').catch((err) => {
      console.warn('[theia-dev-log] Failed to append telemetry:', (err as Error).message);
    });
  } catch (err) {
    console.warn('[theia-dev-log] Failed to prepare telemetry dir:', (err as Error).message);
  }
}


// ── Hardcoded Turn Execution & Partial Receipt Guards (R1) ───────────

const ACTION_CLAIM_RE =
  /\b(?:i|we)\s+(?:ran|executed|scp'?d|rsync'?d|committed|pushed|restarted|rebuilt|edited|updated|deployed)\b/i;
const NEGATED_CONTEXT_RE =
  /\b(?:did not|didn't|haven't|have not|not run|cannot|can't|won't|would not|never)\b/i;

export function auditTurnExecutionReceipts(params: {
  replyText: string;
  toolsCalled: ReadonlyArray<string>;
  toolRoundCapHit: boolean;
}): { replyText: string; flags: string[] } {
  let reply = params.replyText ?? '';
  const flags: string[] = [];

  if (params.toolsCalled.length === 0 && reply.trim()) {
    const sentences = reply.split(/(?<=[.!?])\s+/);
    const hasUnbackedClaim = sentences.some(
      (s) => ACTION_CLAIM_RE.test(s) && !NEGATED_CONTEXT_RE.test(s),
    );
    if (hasUnbackedClaim && !reply.includes('[Harness Receipt:')) {
      reply += '\n\n[Harness Receipt: 0 server/shell tools ran in this turn — treat any action claim above as unexecuted intent.]';
      flags.push('unexecuted_action_claim');
    }
  }

  if (
    params.toolRoundCapHit &&
    !/\b(?:tool[- ]round limit|tool-cap partial receipt)\b/i.test(reply)
  ) {
    const used = params.toolsCalled.length > 0 ? [...new Set(params.toolsCalled)].join(', ') : 'none';
    reply += `\n\n[Tool-Cap Partial Receipt: reached the per-turn tool-round limit after running ${used}. Any uninspected fields remain unverified.]`;
    flags.push('tool_round_cap_partial');
  }

  return { replyText: reply, flags };
}
