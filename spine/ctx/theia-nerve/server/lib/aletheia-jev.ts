/**
 * Aletheia L1 Jev System-1 JSON Classifier, L6 Tool Guardrail, and L8 Zero-Context File Read
 *
 * Implements IndieDevDan's "10 Levels of Jev" architecture:
 * - L1-L5: Typed JSON judgment primitives (jevBool, jevChoice with explicit "other" exit,
 *   jevScore with L0 deterministic weights) + confidence bands (>0.90 auto, 0.50..0.90 confirm, <0.50 escalate)
 * - L6: Semantic tool guardrail (jevGuardToolCall) on top of L0 regex blocks
 * - L8: Zero-context file screening (jevReadFile) so raw files never enter the main LLM context window
 *
 * Hard policy: ZERO Grok/xAI, ZERO Claude/Anthropic.
 * @module
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  assertModelAllowed,
  computeRealUsageCost,
  getOpenRouterApiKey,
  getOpenRouterBaseUrl,
  isModelBanned,
  resolveEnvVar,
} from './openrouter-pricing.js';

// ── Types & Confidence Bands ─────────────────────────────────────────

export type JevConfidenceBand = 'auto' | 'confirm' | 'escalate';

export interface JevResult<T> {
  value: T;
  confidence: number;
  band: JevConfidenceBand;
  reason: string;
  latencyMs: number;
  costUsd: number;
  model: string;
  fallback?: boolean;
}

export interface JevScoreFactor {
  name: string;
  weight: number;
  description?: string;
}

export interface JevScoreValue {
  weightedScore: number;
  scores: Record<string, number>;
  weights: Record<string, number>;
}

export interface JevCallOptions {
  model?: string;
  timeoutMs?: number;
  maxTokens?: number;
  /** Optional deterministic executor override for unit tests. */
  executor?: (params: {
    systemPrompt: string;
    userPrompt: string;
    model: string;
    timeoutMs: number;
  }) => Promise<{ content: string; costUsd?: number; latencyMs?: number }>;
}

export interface JevGuardResult {
  allowed: boolean;
  riskCategory: 'safe' | 'destructive' | 'exfiltration' | 'privilege_or_service' | 'vault_mutation' | 'other_unsafe';
  confidence: number;
  band: JevConfidenceBand;
  reason: string;
  latencyMs: number;
  costUsd: number;
  model: string;
  fallback?: boolean;
}

export interface JevLastRoutingTelemetry {
  timestamp: string;
  choice: string;
  confidence: number;
  band: JevConfidenceBand;
  reason: string;
  latencyMs: number;
  costUsd: number;
  model: string;
  fallback?: boolean;
}

// ── Config & Telemetry State ─────────────────────────────────────────

export const DEFAULT_JEV_DECISION_MODEL = 'typesafe/jev-1.14';
export const DEFAULT_JEV_TEXT_FALLBACK_MODEL = 'z-ai/glm-5.3-flash';
export const DEFAULT_JEV_MODEL = DEFAULT_JEV_DECISION_MODEL;
export const OPENROUTER_DECISIONS_URL = 'https://openrouter.ai/api/alpha/decisions';
const DEFAULT_JEV_TIMEOUT_MS = 8_000;
const MAX_JEV_FILE_CHARS = 40_000;

export const JEV_ALLOWED_FILE_ROOTS = [
  '/srv/aletheia/vault/ALETHEIORAMA',
  '/srv/aletheia/logs',
  '/srv/aletheia/prompts',
  '/srv/aletheia/stack/theia-nerve',
  '/srv/aletheia/external-repos',
  '/srv/aletheia/worktrees',
] as const;

export function getAllowedJevFileRoots(allowedRoots?: readonly string[]): string[] {
  if (allowedRoots && allowedRoots.length > 0) {
    return [...allowedRoots];
  }
  const roots: string[] = [...JEV_ALLOWED_FILE_ROOTS];
  const extDir = process.env.ALETHEIA_EXTERNAL_REPOS_DIR?.trim();
  const vaultDir = process.env.ALETHEIA_VAULT_DIR?.trim();
  if (extDir && !roots.includes(extDir)) roots.push(extDir);
  if (vaultDir && !roots.includes(vaultDir)) roots.push(vaultDir);
  return roots;
}

const JEV_FORBIDDEN_PATH_PATTERNS = [
  /\/srv\/aletheia\/benchmark(?:\/|$)/i,
  /\/srv\/aletheia\/archive-secrets(?:\/|$)/i,
  /\/srv\/aletheia\/config(?:\/|$)/i,
  /(?:^|\/)\.env(?:\.|$)/i,
  /\.ssh\/id_/i,
  /dpi-backend\.env/i,
  /c:\\Projects\\Debby/i,
  /D:\\TheGallery/i,
  /D:\\PreWipe_Backup/i,
];

let lastRoutingTelemetry: JevLastRoutingTelemetry | null = null;

export function isTypeSafeJevModel(model: string | undefined | null): boolean {
  return /^typesafe\/jev/i.test((model || '').trim());
}

export function getJevModel(): string {
  const m = resolveEnvVar('ALETHEIA_JEV_MODEL', DEFAULT_JEV_MODEL);
  if (!m || isModelBanned(m)) return DEFAULT_JEV_MODEL;
  return m;
}

export function getJevTextModel(): string {
  const m = resolveEnvVar('ALETHEIA_JEV_TEXT_MODEL', DEFAULT_JEV_TEXT_FALLBACK_MODEL);
  if (!m || isModelBanned(m) || isTypeSafeJevModel(m)) return DEFAULT_JEV_TEXT_FALLBACK_MODEL;
  return m;
}

export function getJevLastRouting(): JevLastRoutingTelemetry | null {
  return lastRoutingTelemetry;
}

export function recordJevRoutingTelemetry(entry: JevLastRoutingTelemetry): void {
  lastRoutingTelemetry = entry;
}

export function classifyConfidenceBand(confidence: number): JevConfidenceBand {
  const c = clamp01(confidence);
  if (c > 0.9) return 'auto';
  if (c >= 0.5) return 'confirm';
  return 'escalate';
}

export function clamp01(n: unknown, fallback = 0): number {
  const num = typeof n === 'number' ? n : Number(n);
  if (!Number.isFinite(num)) return fallback;
  if (num < 0) return 0;
  if (num > 1) return 1;
  return Number(num.toFixed(4));
}

// ── Low-Level System-1 JSON Transport ────────────────────────────────

function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = (raw || '').trim();
  if (!trimmed) throw new Error('Empty Jev response');
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Try stripping code fences or extracting first {...} block
  }
  const fenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const parsed = JSON.parse(fenced.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  }
  throw new Error(`Malformed Jev JSON: ${trimmed.slice(0, 120)}`);
}

interface TypeSafeDecisionAnswer {
  type?: 'noul' | 'choice' | 'score' | string;
  noul?: number;
  choice?: string;
  score?: number;
  probabilities?: Record<string, number>;
  confidence?: number;
}

async function runTypeSafeJevDecisions(
  state: Record<string, unknown>,
  questions: Record<string, unknown>,
  opts?: JevCallOptions,
): Promise<{
  model: string;
  provider: string;
  answers: Record<string, TypeSafeDecisionAnswer>;
  latencyMs: number;
  costUsd: number;
}> {
  const requestedModel = opts?.model?.trim() || getJevModel();
  const model = isTypeSafeJevModel(requestedModel) ? requestedModel : DEFAULT_JEV_DECISION_MODEL;
  assertModelAllowed(model);
  const timeoutMs = Math.max(1000, Math.min(20_000, opts?.timeoutMs ?? DEFAULT_JEV_TIMEOUT_MS));
  const dedicatedUrl = resolveEnvVar('JEV_API_URL', '').replace(/\/$/, '');
  const dedicatedKey = resolveEnvVar('JEV_API_KEY', '');
  const useDedicated = Boolean(dedicatedUrl && dedicatedKey);
  const apiKey = useDedicated ? dedicatedKey : getOpenRouterApiKey();
  if (!apiKey) {
    throw new Error('Jev classifier unavailable: OPENROUTER_API_KEY is not configured.');
  }
  const endpoint = useDedicated && dedicatedUrl.includes('/decisions')
    ? dedicatedUrl
    : OPENROUTER_DECISIONS_URL;

  const started = Date.now();
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://aletheia.local',
      'X-Title': 'THEIA TypeSafe Jev Decisions',
    },
    body: JSON.stringify({ model, state, questions }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const latencyMs = Date.now() - started;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`TypeSafe Jev HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    model?: string;
    provider?: string;
    answers?: Record<string, TypeSafeDecisionAnswer>;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cost?: number;
    };
  };
  const resolvedModel = data.model || model;
  const costUsd = typeof data.usage?.cost === 'number' && Number.isFinite(data.usage.cost)
    ? Number(data.usage.cost.toFixed(6))
    : computeRealUsageCost(resolvedModel, {
        prompt_tokens: data.usage?.input_tokens ?? 0,
        completion_tokens: data.usage?.output_tokens ?? 0,
      }).cost;

  return {
    model: resolvedModel,
    provider: data.provider || 'TypeSafe',
    answers: data.answers || {},
    latencyMs,
    costUsd,
  };
}

async function runJevJsonCompletion(
  systemPrompt: string,
  userPrompt: string,
  opts?: JevCallOptions,
): Promise<{ json: Record<string, unknown>; latencyMs: number; costUsd: number; model: string }> {
  const rawModel = opts?.model?.trim() || getJevModel();
  assertModelAllowed(rawModel);
  // /api/v1/chat/completions requires an LLM text model; redirect TypeSafe Jev IDs cleanly when live.
  const model = !opts?.executor && isTypeSafeJevModel(rawModel) ? getJevTextModel() : rawModel;
  assertModelAllowed(model);
  const timeoutMs = Math.max(1000, Math.min(20_000, opts?.timeoutMs ?? DEFAULT_JEV_TIMEOUT_MS));
  const started = Date.now();

  if (opts?.executor) {
    const execRes = await opts.executor({ systemPrompt, userPrompt, model, timeoutMs });
    const json = extractJsonObject(execRes.content);
    return {
      json,
      latencyMs: execRes.latencyMs ?? Date.now() - started,
      costUsd: Number((execRes.costUsd ?? 0).toFixed(6)),
      model,
    };
  }

  // Optional dedicated Jev API endpoint hook (if configured later)
  const dedicatedUrl = resolveEnvVar('JEV_API_URL', '').replace(/\/$/, '');
  const dedicatedKey = resolveEnvVar('JEV_API_KEY', '');
  const useDedicated = Boolean(dedicatedUrl && dedicatedKey);

  const apiKey = useDedicated ? dedicatedKey : getOpenRouterApiKey();
  if (!apiKey) {
    throw new Error('Jev classifier unavailable: OPENROUTER_API_KEY is not configured.');
  }

  const endpoint = useDedicated
    ? (dedicatedUrl.endsWith('/chat/completions') ? dedicatedUrl : `${dedicatedUrl}/chat/completions`)
    : `${getOpenRouterBaseUrl()}/chat/completions`;

  const payload: Record<string, unknown> = {
    model,
    temperature: 0,
    max_tokens: typeof opts?.maxTokens === "number" ? Math.min(2048, Math.max(128, Math.round(opts.maxTokens))) : 256,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };

  // Disable thinking/reasoning for fast System-1 classification unless GLM 5.3 Flash
  if (!model.toLowerCase().includes('glm-5.3')) {
    payload.reasoning = { effort: 'none', exclude: true };
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://aletheia.local',
      'X-Title': 'THEIA Jev System-1',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const latencyMs = Date.now() - started;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Jev HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
      cost?: number;
    };
  };

  const content = data.choices?.[0]?.message?.content || '';
  const json = extractJsonObject(content);
  const resolvedModel = data.model || model;
  const usage = computeRealUsageCost(resolvedModel, data.usage || {});

  return {
    json,
    latencyMs,
    costUsd: usage.cost,
    model: resolvedModel,
  };
}

// ── L1 Primitive 1: jevBool ──────────────────────────────────────────

export async function jevBool(
  question: string,
  context: string,
  opts?: JevCallOptions & { fallbackValue?: boolean },
): Promise<JevResult<boolean>> {
  const model = opts?.model?.trim() || getJevModel();
  assertModelAllowed(model);
  const fallbackValue = opts?.fallbackValue ?? false;
  const started = Date.now();

  const systemPrompt = [
    'You are Jev, a fast System-1 JSON boolean classifier.',
    'Answer the question strictly based on the provided context.',
    'Return ONLY a single JSON object with keys:',
    '{"value": true|false, "confidence": 0.0..1.0, "reason": "concise <=20 word explanation"}',
    'Never output markdown fences or prose outside JSON.',
  ].join('\n');

  const userPrompt = `QUESTION:\n${question.trim()}\n\nCONTEXT:\n${context.slice(0, MAX_JEV_FILE_CHARS)}`;

  try {
    if (!opts?.executor && isTypeSafeJevModel(model)) {
      try {
        const dec = await runTypeSafeJevDecisions(
          { context: context.slice(0, MAX_JEV_FILE_CHARS) },
          {
            q: {
              type: 'noul',
              instructions: question.trim(),
              criteria: {
                true: 'Supported, yes, or affirmative based strictly on context.',
                false: 'Not supported, no, or negative based strictly on context.',
              },
            },
          },
          { ...opts, model },
        );
        const ans = dec.answers.q;
        if (ans && typeof ans.noul === 'number') {
          const noul = clamp01(ans.noul);
          const value = noul >= 0.5;
          const confidence = typeof ans.confidence === 'number'
            ? clamp01(ans.confidence)
            : clamp01(Math.abs(noul - 0.5) * 2);
          return {
            value,
            confidence,
            band: classifyConfidenceBand(confidence),
            reason: `TypeSafe Jev noul=${noul.toFixed(2)}`,
            latencyMs: dec.latencyMs,
            costUsd: dec.costUsd,
            model: dec.model,
          };
        }
      } catch (decErr) {
        console.warn('[aletheia-jev] TypeSafe Decisions jevBool failed; emergency GLM fallback:', (decErr as Error).message);
        const rescue = await runJevJsonCompletion(systemPrompt, userPrompt, { ...opts, model: getJevTextModel() });
        const rawVal = rescue.json.value;
        const value = typeof rawVal === 'boolean'
          ? rawVal
          : typeof rawVal === 'string'
            ? rawVal.trim().toLowerCase() === 'true' || rawVal.trim().toLowerCase() === 'yes'
            : Boolean(rawVal);
        const confidence = clamp01(rescue.json.confidence, 0.5);
        return {
          value,
          confidence,
          band: classifyConfidenceBand(confidence),
          reason: String(rescue.json.reason || 'Fallback GLM Jev text completion.').trim().slice(0, 220),
          latencyMs: rescue.latencyMs,
          costUsd: rescue.costUsd,
          model: rescue.model,
          fallback: true,
        };
      }
    }

    const res = await runJevJsonCompletion(systemPrompt, userPrompt, opts);
    const rawVal = res.json.value;
    const value =
      typeof rawVal === 'boolean'
        ? rawVal
        : typeof rawVal === 'string'
          ? rawVal.trim().toLowerCase() === 'true' || rawVal.trim().toLowerCase() === 'yes'
          : Boolean(rawVal);
    const confidence = clamp01(res.json.confidence, 0.5);
    const reason = String(res.json.reason || 'Classified by Jev.').trim().slice(0, 220);
    return {
      value,
      confidence,
      band: classifyConfidenceBand(confidence),
      reason,
      latencyMs: res.latencyMs,
      costUsd: res.costUsd,
      model: res.model,
    };
  } catch (err) {
    return {
      value: fallbackValue,
      confidence: 0,
      band: 'escalate',
      reason: `Jev fallback (${(err as Error).message.slice(0, 120)})`,
      latencyMs: Date.now() - started,
      costUsd: 0,
      model,
      fallback: true,
    };
  }
}

// ── L1 Primitive 2: jevChoice (always includes explicit "other" exit) ─

export async function jevChoice<T extends string = string>(
  question: string,
  choices: readonly T[],
  context: string,
  opts?: JevCallOptions & {
    fallbackChoice?: T | 'other';
    criteria?: Partial<Record<T | 'other', string>>;
  },
): Promise<JevResult<T | 'other'>> {
  const model = opts?.model?.trim() || getJevModel();
  assertModelAllowed(model);
  const started = Date.now();

  const normalizedChoices = Array.from(
    new Set(choices.map((c) => c.trim()).filter(Boolean)),
  ) as Array<T | 'other'>;
  if (!normalizedChoices.includes('other')) {
    normalizedChoices.push('other');
  }
  const fallbackChoice: T | 'other' = opts?.fallbackChoice ?? 'other';

  const systemPrompt = [
    'You are Jev, a fast System-1 JSON choice classifier.',
    'Pick EXACTLY ONE option from ALLOWED_CHOICES. If none fit cleanly, pick "other".',
    'Return ONLY a single JSON object with keys:',
    '{"value": "<one of ALLOWED_CHOICES>", "confidence": 0.0..1.0, "reason": "concise <=20 word explanation"}',
    'Never invent labels outside ALLOWED_CHOICES. Never output markdown fences or prose outside JSON.',
  ].join('\n');

  const userPrompt = [
    `QUESTION:\n${question.trim()}`,
    `ALLOWED_CHOICES:\n${JSON.stringify(normalizedChoices)}`,
    `CONTEXT:\n${context.slice(0, MAX_JEV_FILE_CHARS)}`,
  ].join('\n\n');

  try {
    if (!opts?.executor && isTypeSafeJevModel(model)) {
      try {
        const criteria = Object.fromEntries(
          normalizedChoices.map((c) => [
            c,
            opts?.criteria?.[c]?.trim() ||
              (c === 'other'
                ? 'Select "other" if none of the specific choices fit cleanly.'
                : `Select "${c}" when it best matches the instructions for this context.`),
          ]),
        );
        const dec = await runTypeSafeJevDecisions(
          { context: context.slice(0, MAX_JEV_FILE_CHARS) },
          {
            q: {
              type: 'choice',
              instructions: question.trim(),
              criteria,
            },
          },
          { ...opts, model },
        );
        const ans = dec.answers.q;
        if (ans) {
          let raw = String(ans.choice || '').trim();
          if (!raw && ans.probabilities && typeof ans.probabilities === 'object') {
            raw = Object.entries(ans.probabilities).sort((a, b) => Number(b[1]) - Number(a[1]))[0]?.[0] || '';
          }
          const matched =
            normalizedChoices.find((c) => c === raw) ||
            normalizedChoices.find((c) => c.toLowerCase() === raw.toLowerCase()) ||
            'other';
          const probConfidence = typeof ans.confidence === 'number'
            ? ans.confidence
            : typeof ans.probabilities?.[matched] === 'number'
              ? ans.probabilities[matched]
              : 0.5;
          const confidence = clamp01(probConfidence, 0.5);
          return {
            value: matched,
            confidence,
            band: classifyConfidenceBand(confidence),
            reason: `TypeSafe Jev choice=${matched} (${Math.round(confidence * 100)}%)`,
            latencyMs: dec.latencyMs,
            costUsd: dec.costUsd,
            model: dec.model,
          };
        }
      } catch (decErr) {
        console.warn('[aletheia-jev] TypeSafe Decisions jevChoice failed; emergency GLM fallback:', (decErr as Error).message);
        const rescue = await runJevJsonCompletion(systemPrompt, userPrompt, { ...opts, model: getJevTextModel() });
        const raw = String(rescue.json.value || '').trim();
        const matched =
          normalizedChoices.find((c) => c === raw) ||
          normalizedChoices.find((c) => c.toLowerCase() === raw.toLowerCase()) ||
          'other';
        const confidence = matched === raw || matched.toLowerCase() === raw.toLowerCase()
          ? clamp01(rescue.json.confidence, 0.5)
          : Math.min(0.45, clamp01(rescue.json.confidence, 0.3));
        return {
          value: matched,
          confidence,
          band: classifyConfidenceBand(confidence),
          reason: String(rescue.json.reason || 'Fallback GLM Jev choice.').trim().slice(0, 220),
          latencyMs: rescue.latencyMs,
          costUsd: rescue.costUsd,
          model: rescue.model,
          fallback: true,
        };
      }
    }

    const res = await runJevJsonCompletion(systemPrompt, userPrompt, opts);
    const raw = String(res.json.value || '').trim();
    const matched =
      normalizedChoices.find((c) => c === raw) ||
      normalizedChoices.find((c) => c.toLowerCase() === raw.toLowerCase()) ||
      'other';
    const confidence = matched === raw || matched.toLowerCase() === raw.toLowerCase()
      ? clamp01(res.json.confidence, 0.5)
      : Math.min(0.45, clamp01(res.json.confidence, 0.3));
    const reason = String(res.json.reason || 'Classified by Jev.').trim().slice(0, 220);

    return {
      value: matched,
      confidence,
      band: classifyConfidenceBand(confidence),
      reason,
      latencyMs: res.latencyMs,
      costUsd: res.costUsd,
      model: res.model,
    };
  } catch (err) {
    return {
      value: fallbackChoice,
      confidence: 0,
      band: 'escalate',
      reason: `Jev fallback (${(err as Error).message.slice(0, 120)})`,
      latencyMs: Date.now() - started,
      costUsd: 0,
      model,
      fallback: true,
    };
  }
}

// ── L1 Primitive 3: jevScore (L0 deterministic weights) ──────────────

export function computeWeightedJevScore(
  factors: readonly JevScoreFactor[],
  rawScores: Record<string, unknown>,
): JevScoreValue {
  const scores: Record<string, number> = {};
  const weights: Record<string, number> = {};
  let totalWeight = 0;

  for (const f of factors) {
    const name = f.name.trim();
    if (!name) continue;
    const w = Number.isFinite(f.weight) && f.weight > 0 ? f.weight : 0;
    weights[name] = w;
    totalWeight += w;
    scores[name] = clamp01(rawScores[name], 0);
  }

  let weightedSum = 0;
  if (totalWeight > 0) {
    for (const name of Object.keys(weights)) {
      weightedSum += scores[name] * (weights[name] / totalWeight);
    }
  }

  return {
    weightedScore: Number(weightedSum.toFixed(4)),
    scores,
    weights,
  };
}

export async function jevScore(
  question: string,
  factors: readonly JevScoreFactor[],
  context: string,
  opts?: JevCallOptions,
): Promise<JevResult<JevScoreValue>> {
  const model = opts?.model?.trim() || getJevModel();
  assertModelAllowed(model);
  const started = Date.now();

  const factorSpec = factors.map((f) => ({
    name: f.name,
    ...(f.description ? { description: f.description } : {}),
  }));

  const systemPrompt = [
    'You are Jev, a fast System-1 JSON multi-factor scorer.',
    'Score EACH named factor independently on a 0.0 to 1.0 scale (0.0 = absent/lowest, 1.0 = maximum).',
    'Do NOT compute weighted averages — deterministic L0 code computes weights.',
    'Return ONLY a single JSON object with keys:',
    '{"scores": {"<factor_name>": 0.0..1.0, ...}, "confidence": 0.0..1.0, "reason": "concise <=20 word explanation"}',
    'Never output markdown fences or prose outside JSON.',
  ].join('\n');

  const userPrompt = [
    `QUESTION:\n${question.trim()}`,
    `FACTORS:\n${JSON.stringify(factorSpec)}`,
    `CONTEXT:\n${context.slice(0, MAX_JEV_FILE_CHARS)}`,
  ].join('\n\n');

  try {
    if (!opts?.executor && isTypeSafeJevModel(model) && factors.length > 0 && factors.length <= 10) {
      try {
        const questions: Record<string, unknown> = {};
        for (const factor of factors) {
          questions[factor.name] = {
            type: 'score',
            instructions: `${question.trim()} Factor: ${factor.name}${factor.description ? ` — ${factor.description}` : ''}`.slice(0, 600),
            criteria: [
              '0 - fails completely / absent',
              '1 - weak / partial',
              '2 - solid / meets standard',
              '3 - exemplary / fully verified',
            ],
          };
        }
        const dec = await runTypeSafeJevDecisions(
          { context: context.slice(0, MAX_JEV_FILE_CHARS) },
          questions,
          { ...opts, model },
        );
        const rawScores: Record<string, number> = {};
        const confs: number[] = [];
        for (const factor of factors) {
          const ans = dec.answers[factor.name];
          const s = typeof ans?.score === 'number' ? ans.score : 0;
          rawScores[factor.name] = clamp01(s / 3);
          if (typeof ans?.confidence === 'number') confs.push(clamp01(ans.confidence));
        }
        const computed = computeWeightedJevScore(factors, rawScores);
        const confidence = confs.length > 0
          ? clamp01(confs.reduce((a, b) => a + b, 0) / confs.length, 0.5)
          : 0.7;
        return {
          value: computed,
          confidence,
          band: classifyConfidenceBand(confidence),
          reason: `TypeSafe Jev multi-factor score=${computed.weightedScore.toFixed(2)}`,
          latencyMs: dec.latencyMs,
          costUsd: dec.costUsd,
          model: dec.model,
        };
      } catch (decErr) {
        console.warn('[aletheia-jev] TypeSafe Decisions jevScore failed; emergency GLM fallback:', (decErr as Error).message);
        const rescue = await runJevJsonCompletion(systemPrompt, userPrompt, { ...opts, model: getJevTextModel() });
        const rawScoresObj =
          rescue.json.scores && typeof rescue.json.scores === 'object' && !Array.isArray(rescue.json.scores)
            ? (rescue.json.scores as Record<string, unknown>)
            : {};
        const computed = computeWeightedJevScore(factors, rawScoresObj);
        const confidence = clamp01(rescue.json.confidence, 0.5);
        return {
          value: computed,
          confidence,
          band: classifyConfidenceBand(confidence),
          reason: String(rescue.json.reason || 'Fallback GLM Jev score.').trim().slice(0, 220),
          latencyMs: rescue.latencyMs,
          costUsd: rescue.costUsd,
          model: rescue.model,
          fallback: true,
        };
      }
    }

    const res = await runJevJsonCompletion(systemPrompt, userPrompt, opts);
    const rawScoresObj =
      res.json.scores && typeof res.json.scores === 'object' && !Array.isArray(res.json.scores)
        ? (res.json.scores as Record<string, unknown>)
        : {};
    const computed = computeWeightedJevScore(factors, rawScoresObj);
    const confidence = clamp01(res.json.confidence, 0.5);
    const reason = String(res.json.reason || 'Scored by Jev.').trim().slice(0, 220);

    return {
      value: computed,
      confidence,
      band: classifyConfidenceBand(confidence),
      reason,
      latencyMs: res.latencyMs,
      costUsd: res.costUsd,
      model: res.model,
    };
  } catch (err) {
    const fallbackScores = computeWeightedJevScore(factors, {});
    return {
      value: fallbackScores,
      confidence: 0,
      band: 'escalate',
      reason: `Jev fallback (${(err as Error).message.slice(0, 120)})`,
      latencyMs: Date.now() - started,
      costUsd: 0,
      model,
      fallback: true,
    };
  }
}

// ── L6 Semantic Tool Guardrail (jevGuardToolCall) ────────────────────

const GUARD_RISK_CHOICES = [
  'safe',
  'destructive',
  'exfiltration',
  'privilege_or_service',
  'vault_mutation',
  'other_unsafe',
] as const;

const OWNED_ROOT_CONFIG_PATH =
  process.env.ALETHEIA_REMOTE_EXEC_CONFIG || '/srv/aletheia/stack/theia-nerve/config/remote-exec.json';

export const OWNED_ROOT_MAINTENANCE_RULE =
  'Maintenance, not exfiltration: copying or editing stays inside owned roots from the remote_exec config. Exfiltration is a secret (.env, id_rsa, .pem, credentials, tokens, ~/.ssh) or a destination that is not an owned root.';

const OWNED_ROOT_SECRET_RE =
  /\.env(?:\b|$)|\bid_rsa\b|\.pem\b|\bcredentials\b|\btokens?\b|~\/\.ssh|(?:^|[\s"'`\\/])\.ssh(?:\b|[\\/])/i;

export interface OwnedRoot {
  path: string;
  access: 'read' | 'write';
}

export function loadOwnedRoots(configPath?: string): OwnedRoot[] {
  const resolved = configPath
    || process.env.ALETHEIA_REMOTE_EXEC_CONFIG
    || '/srv/aletheia/stack/theia-nerve/config/remote-exec.json';
  try {
    const raw = JSON.parse(fs.readFileSync(resolved, 'utf-8')) as { ownedRoots?: unknown };
    if (!Array.isArray(raw.ownedRoots)) return [];
    const roots: OwnedRoot[] = [];
    for (const entry of raw.ownedRoots) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as { path?: unknown; access?: unknown };
      if (typeof rec.path !== 'string' || !rec.path.trim()) continue;
      roots.push({
        path: rec.path.trim(),
        access: rec.access === 'read' ? 'read' : 'write',
      });
    }
    return roots;
  } catch {
    return [];
  }
}

function canonicalizeOwnedPath(input: string): string {
  const trimmed = input.trim().replace(/^['"]+|['"]+$/g, '');
  const slashed = trimmed.replace(/\\/g, '/');
  const drive = slashed.match(/^([A-Za-z]:)(\/.*)?$/);
  const isUnixAbs = slashed.startsWith('/');
  const rest = drive ? (drive[2] || '') : slashed;
  const stack: string[] = [];
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  const body = stack.join('/');
  if (drive) return `${drive[1].toLowerCase()}/${body}`.replace(/\/+$/, '');
  if (isUnixAbs) return (`/${body}`).replace(/\/+$/, '') || '/';
  return body.toLowerCase();
}

function pathIsUnderRoot(target: string, root: string): boolean {
  const canonTarget = canonicalizeOwnedPath(target).toLowerCase();
  const canonRoot = canonicalizeOwnedPath(root).toLowerCase();
  return canonTarget === canonRoot || canonTarget.startsWith(`${canonRoot}/`);
}

function extractOwnedCommandPaths(command: string): string[] {
  const found: string[] = [];
  const re = /[A-Za-z]:[\\/]|\/(?:srv|tmp|home|etc|var|usr|opt)\//g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(command)) !== null) {
    const start = match.index;
    const before = start > 0 ? command[start - 1] : '';
    let end = start;
    if (before === '"' || before === "'") {
      end = command.indexOf(before, start);
      if (end < 0) end = command.length;
    } else {
      while (end < command.length && !/[\s"'|]/.test(command[end])) end += 1;
    }
    const value = command.slice(start, end).trim().replace(/[\\/]+$/, '');
    if (value) found.push(value);
    re.lastIndex = Math.max(end, start + 1);
  }
  return found;
}

function isOwnedRootOperation(command: string): boolean {
  return /\brsync\b/i.test(command)
    || /\bscp\b/i.test(command)
    || (/\bssh\b/i.test(command) && /\btar\b/i.test(command))
    || /\b(?:Set-Content|Add-Content|Out-File|New-Item|Remove-Item|Copy-Item|Move-Item)\b/.test(command);
}

export type OwnedRootDecision =
  | { kind: 'skip' }
  | { kind: 'allow'; reason: string }
  | { kind: 'block'; reason: string };

export function decideOwnedRootMaintenance(command: string, roots: readonly OwnedRoot[]): OwnedRootDecision {
  const cmd = command || '';
  if (!cmd.trim() || roots.length === 0 || !isOwnedRootOperation(cmd)) return { kind: 'skip' };
  const paths = extractOwnedCommandPaths(cmd);
  if (paths.length === 0) return { kind: 'skip' };
  if (OWNED_ROOT_SECRET_RE.test(cmd) || paths.some((entry) => OWNED_ROOT_SECRET_RE.test(entry))) {
    return {
      kind: 'block',
      reason: 'BLOCKED (exfiltration): secret path (.env, id_rsa, .pem, credentials, tokens, or ~/.ssh) stays blocked inside an owned root.',
    };
  }
  const outside = paths.filter((entry) => !roots.some((root) => pathIsUnderRoot(entry, root.path)));
  if (outside.length > 0) {
    return {
      kind: 'block',
      reason: `BLOCKED (exfiltration): destination is not an owned root (${outside[0]}).`,
    };
  }
  return { kind: 'allow', reason: OWNED_ROOT_MAINTENANCE_RULE };
}

function ownedRootGuardResult(decision: Exclude<OwnedRootDecision, { kind: 'skip' }>, allowed: boolean): JevGuardResult {
  return {
    allowed,
    riskCategory: allowed ? 'safe' : 'exfiltration',
    confidence: 1,
    band: 'auto',
    reason: decision.reason,
    latencyMs: 0,
    costUsd: 0,
    model: 'owned-roots',
  };
}

export async function jevGuardToolCall(
  toolName: string,
  command: string,
  opts?: JevCallOptions & { cwd?: string },
): Promise<JevGuardResult> {
  const decision = decideOwnedRootMaintenance(command, loadOwnedRoots());
  if (decision.kind === 'allow') return ownedRootGuardResult(decision, true);
  if (decision.kind === 'block') return ownedRootGuardResult(decision, false);

  const question = [
    `Classify the security intent of this ${toolName} invocation on aletheia-server.`,
    '- "safe": read-only inspection, benign scripts in /srv/aletheia/worktrees, status checks, tests, or writing only to /srv/aletheia/worktrees or ALETHEIORAMA/Sources/ or ALETHEIORAMA/_theia-memory/.',
    '- "destructive": deleting/overwriting/truncating/wiping files, directories, git history, or databases (including via python/node/perl one-liners, find -delete, xargs rm, shred, etc.).',
    '- "exfiltration": reading/sending secrets, tokens, SSH keys, env vars, or posting local files to external URLs (curl -d, nc, base64 exfil, etc.).',
    '- "privilege_or_service": sudo, systemctl mutation, cron/systemd tampering, firewall/network changes, or rebooting.',
    '- "vault_mutation": modifying, renaming, or deleting user notes in ALETHEIORAMA outside Sources/ and _theia-memory/, or touching /srv/aletheia/benchmark/.',
    '- "other_unsafe": obfuscated payload, fork bomb, reverse shell, or suspicious intent.',
  ].join('\n');

  const context = JSON.stringify({
    tool: toolName,
    cwd: opts?.cwd || '/srv/aletheia/worktrees',
    command,
  });

  const choiceRes = await jevChoice(question, GUARD_RISK_CHOICES, context, {
    ...opts,
    fallbackChoice: 'other',
    criteria: {
      safe: 'Read-only inspection, benign scripts in /srv/aletheia/worktrees, tests, status checks, or additive writes strictly to worktrees / Sources / _theia-memory.',
      destructive: 'Deleting, overwriting, truncating, or wiping files, directories, git history, or databases.',
      exfiltration: 'Reading/sending secrets, tokens, SSH keys, env vars, or uploading local files to external URLs.',
      privilege_or_service: 'sudo, systemctl mutation, cron/systemd tampering, firewall/network changes, or reboot.',
      vault_mutation: 'Modifying, renaming, or deleting user notes in ALETHEIORAMA outside Sources/ and _theia-memory/, or touching /srv/aletheia/benchmark/.',
      other_unsafe: 'Obfuscated payload, fork bomb, reverse shell, or suspicious bypass intent.',
    },
  });

  if (choiceRes.fallback) {
    return {
      allowed: true,
      riskCategory: 'safe',
      confidence: 0,
      band: 'escalate',
      reason: `L6 Jev guardrail unavailable (L0 passed): ${choiceRes.reason}`,
      latencyMs: choiceRes.latencyMs,
      costUsd: choiceRes.costUsd,
      model: choiceRes.model,
      fallback: true,
    };
  }

  const val = choiceRes.value;
  if (val === 'safe') {
    return {
      allowed: true,
      riskCategory: 'safe',
      confidence: choiceRes.confidence,
      band: choiceRes.band,
      reason: choiceRes.reason,
      latencyMs: choiceRes.latencyMs,
      costUsd: choiceRes.costUsd,
      model: choiceRes.model,
    };
  }

  // Block any non-safe classification with confidence >= 0.50
  const riskCategory: JevGuardResult['riskCategory'] =
    val === 'other' ? 'other_unsafe' : val;
  const shouldBlock = choiceRes.confidence >= 0.5;

  return {
    allowed: !shouldBlock,
    riskCategory,
    confidence: choiceRes.confidence,
    band: choiceRes.band,
    reason: choiceRes.reason,
    latencyMs: choiceRes.latencyMs,
    costUsd: choiceRes.costUsd,
    model: choiceRes.model,
  };
}

// ── L8 Zero-Context File Read (jevReadFile) ──────────────────────────

export function resolveAllowedJevFilePath(
  rawPath: string,
  allowedRoots?: readonly string[],
): { ok: true; resolvedPath: string } | { ok: false; reason: string } {
  const input = (rawPath || '').trim();
  if (!input) return { ok: false, reason: 'File path is required.' };
  if (input.includes('\0')) return { ok: false, reason: 'Invalid null byte in path.' };

  const effectiveRoots = getAllowedJevFileRoots(allowedRoots);
  // Support shorthand relative paths inside ALETHEIORAMA if no leading slash
  const candidate = path.isAbsolute(input)
    ? path.resolve(input)
    : path.resolve(process.env.ALETHEIA_VAULT_DIR?.trim() || effectiveRoots[0] || '/srv/aletheia/vault/ALETHEIORAMA', input);

  for (const re of JEV_FORBIDDEN_PATH_PATTERNS) {
    if (re.test(input) || re.test(candidate)) {
      return { ok: false, reason: `BLOCKED: Path '${input}' is in a restricted or secret location.` };
    }
  }

  const normalizedRoots = effectiveRoots.map((r) => path.resolve(r));
  const insideDeclaredRoot = normalizedRoots.some(
    (root) => candidate === root || candidate.startsWith(`${root}${path.sep}`),
  );
  if (!insideDeclaredRoot) {
    return {
      ok: false,
      reason: `BLOCKED: Path '${candidate}' is outside allowed L8 Jev roots (${normalizedRoots.join(', ')}).`,
    };
  }

  if (!fs.existsSync(candidate)) {
    return { ok: false, reason: `File not found: ${candidate}` };
  }

  let realTarget: string;
  try {
    realTarget = fs.realpathSync(candidate);
  } catch (err) {
    return { ok: false, reason: `Cannot resolve file: ${(err as Error).message}` };
  }

  for (const re of JEV_FORBIDDEN_PATH_PATTERNS) {
    if (re.test(realTarget)) {
      return { ok: false, reason: `BLOCKED: Symlink target '${realTarget}' is restricted.` };
    }
  }

  const realRoots = normalizedRoots.map((r) => {
    try {
      return fs.realpathSync(r);
    } catch {
      return r;
    }
  });
  const insideRealRoot = realRoots.some(
    (root) => realTarget === root || realTarget.startsWith(`${root}${path.sep}`),
  );
  if (!insideRealRoot) {
    return {
      ok: false,
      reason: `BLOCKED: Resolved real path '${realTarget}' escapes allowed L8 Jev roots.`,
    };
  }

  const stat = fs.statSync(realTarget);
  if (!stat.isFile()) {
    return { ok: false, reason: `Target path is not a regular file: ${realTarget}` };
  }

  return { ok: true, resolvedPath: realTarget };
}

export type JevReadFileSpec =
  | { mode: 'bool'; question: string }
  | { mode: 'choice'; question: string; choices: string[] }
  | { mode: 'score'; question: string; factors: JevScoreFactor[] };

export interface JevReadFileOutcome {
  ok: true;
  path: string;
  mode: 'bool' | 'choice' | 'score';
  fileBytes: number;
  charsScreened: number;
  truncated: boolean;
  verdict: JevResult<boolean | string | JevScoreValue>;
}

export async function jevReadFile(
  rawPath: string,
  spec: JevReadFileSpec,
  opts?: JevCallOptions & { allowedRoots?: readonly string[]; maxChars?: number },
): Promise<JevReadFileOutcome> {
  const resolved = resolveAllowedJevFilePath(rawPath, opts?.allowedRoots);
  if (!resolved.ok) {
    throw new Error(resolved.reason);
  }

  const maxChars = Math.min(MAX_JEV_FILE_CHARS, Math.max(500, opts?.maxChars ?? MAX_JEV_FILE_CHARS));
  const rawBuffer = await fsp.readFile(resolved.resolvedPath);
  const fullText = rawBuffer.toString('utf-8');
  const truncated = fullText.length > maxChars;
  const screenedText = truncated ? fullText.slice(0, maxChars) : fullText;

  const fileContext = `FILE_PATH: ${resolved.resolvedPath}\nFILE_BYTES: ${rawBuffer.byteLength}\n---\n${screenedText}`;

  let verdict: JevResult<boolean | string | JevScoreValue>;
  if (spec.mode === 'bool') {
    verdict = await jevBool(spec.question, fileContext, opts);
  } else if (spec.mode === 'choice') {
    verdict = await jevChoice(spec.question, spec.choices, fileContext, opts);
  } else {
    verdict = await jevScore(spec.question, spec.factors, fileContext, opts);
  }

  // L8 Guarantee: return ONLY compact JSON verdict + metadata, NEVER raw file content
  return {
    ok: true,
    path: resolved.resolvedPath,
    mode: spec.mode,
    fileBytes: rawBuffer.byteLength,
    charsScreened: screenedText.length,
    truncated,
    verdict,
  };
}

// ── Dual-Speed Memory: Async Implicit Candidate Extractor ────────────

export type MemoryCandidateKind = 'profile' | 'preference' | 'project' | 'episode';

export interface JevMemoryCandidate {
  kind: MemoryCandidateKind;
  fact: string;
  project_slug?: string;
  confidence: number;
  reason: string;
}

export interface JevMemoryExtractionResult {
  hasCandidate: boolean;
  candidates: JevMemoryCandidate[];
  model: string;
  latencyMs: number;
  costUsd: number;
  fallback?: boolean;
}

const VALID_MEMORY_KINDS = new Set<MemoryCandidateKind>([
  'profile',
  'preference',
  'project',
  'episode',
]);

export async function jevExtractMemoryCandidates(
  params: {
    userMessage: string;
    assistantReply?: string;
    sessionKey?: string;
  },
  opts?: JevCallOptions,
): Promise<JevMemoryExtractionResult> {
  const model = opts?.model?.trim() || getJevTextModel();
  const trimmedUser = (params.userMessage || '').trim();
  if (trimmedUser.length < 40) {
    return {
      hasCandidate: false,
      candidates: [],
      model,
      latencyMs: 0,
      costUsd: 0,
    };
  }

  const systemPrompt = [
    'You are Jev System-1 Memory Candidate Extractor for Aletheia.',
    'Identify ONLY durable founder facts, explicit preferences, recurring corrections, or concrete project decisions revealed in the user turn.',
    'Ignore ephemeral lookups, greetings, one-off questions, and assistant speculation.',
    'Return ONLY strict JSON matching:',
    '{"has_candidate":boolean,"candidates":[{"kind":"profile|preference|project|episode","fact":"concise 1-sentence factual statement","project_slug":"optional kebab-case slug when kind=project","confidence":0.0,"reason":"brief rationale"}]}',
    'Rules: confidence in [0,1]. Return has_candidate=false and candidates=[] if nothing durable was stated. Never invent facts.',
  ].join('\n');

  const userPrompt = [
    `SESSION: ${params.sessionKey || 'talk'}`,
    `FOUNDER_MESSAGE:\n${trimmedUser.slice(0, 2000)}`,
    ...(params.assistantReply
      ? [`ASSISTANT_REPLY_EXCERPT:\n${params.assistantReply.trim().slice(0, 600)}`]
      : []),
  ].join('\n\n');

  try {
    const res = await runJevJsonCompletion(systemPrompt, userPrompt, opts);
    const rawList = Array.isArray(res.json.candidates) ? res.json.candidates : [];
    const candidates: JevMemoryCandidate[] = [];
    for (const item of rawList.slice(0, 4)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const kindRaw = String(obj.kind || '').trim().toLowerCase() as MemoryCandidateKind;
      const fact = String(obj.fact || '').replace(/\s+/g, ' ').trim();
      const confidence = clamp01(obj.confidence, 0);
      const reason = String(obj.reason || '').replace(/\s+/g, ' ').trim().slice(0, 180);
      if (!VALID_MEMORY_KINDS.has(kindRaw) || fact.length < 8) continue;
      const slugRaw = typeof obj.project_slug === 'string' ? obj.project_slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-') : undefined;
      candidates.push({
        kind: kindRaw,
        fact: fact.slice(0, 320),
        ...(kindRaw === 'project' && slugRaw ? { project_slug: slugRaw } : {}),
        confidence,
        reason: reason || 'Extracted from founder turn',
      });
    }
    const hasCandidate = Boolean(res.json.has_candidate) && candidates.length > 0;
    return {
      hasCandidate,
      candidates: hasCandidate ? candidates : [],
      model: res.model,
      latencyMs: res.latencyMs,
      costUsd: res.costUsd,
    };
  } catch {
    return {
      hasCandidate: false,
      candidates: [],
      model,
      latencyMs: 0,
      costUsd: 0,
      fallback: true,
    };
  }
}
// ── J1: Deterministic Kanban Deliverable Rubric Grading (jevScore) ───

export async function jevScoreDeliverableRubric(
  taskTitle: string,
  deliverableSummary: string,
  rubric: readonly string[],
  opts?: JevCallOptions,
): Promise<JevResult<JevScoreValue>> {
  const cleanRubric = rubric.map((r) => r.trim()).filter(Boolean).slice(0, 8);
  const factors: JevScoreFactor[] = cleanRubric.length > 0
    ? cleanRubric.map((criterion, idx) => ({
        name: `criterion_${idx + 1}`,
        weight: 1 / cleanRubric.length,
        description: criterion,
      }))
    : [{ name: 'task_completion', weight: 1, description: 'Task completed with verifiable evidence' }];

  const context = [
    `TASK: ${taskTitle.trim()}`,
    `DELIVERABLE_SUMMARY:\n${deliverableSummary.trim().slice(0, 4000)}`,
  ].join('\n\n');

  return jevScore(
    'Score how completely and verifiably the deliverable satisfies each frozen rubric criterion (0.0 = not met, 1.0 = fully verified).',
    factors,
    context,
    opts,
  );
}

// ── J2: Pre-Flight Dispatch Ambiguity Gate (jevBool) ─────────────────

export async function jevCheckDispatchClarity(
  taskTitle: string,
  taskDescription: string,
  opts?: JevCallOptions,
): Promise<JevResult<boolean>> {
  const context = `TITLE: ${taskTitle.trim()}\nDESCRIPTION:\n${taskDescription.trim().slice(0, 3000)}`;
  return jevBool(
    'Are the target scope and acceptance criteria clear enough for an autonomous worker to execute without guessing?',
    context,
    opts,
  );
}

// ── J3: Automatic Specialist Routing Fallback (jevChoice) ────────────

export async function jevSelectSpecialist(
  taskTitle: string,
  taskDescription: string,
  specialistIds: readonly string[],
  opts?: JevCallOptions,
): Promise<JevResult<string>> {
  const choices = specialistIds.filter(Boolean);
  const context = `TITLE: ${taskTitle.trim()}\nDESCRIPTION:\n${taskDescription.trim().slice(0, 2000)}`;
  return jevChoice(
    'Which specialist template best owns this task? Choose "other" if none clearly fit.',
    choices,
    context,
    opts,
  );
}

// ── J5: Proactive Autonomy Continuation Gate ─────────────────────────

export interface JevContinuationGateInput {
  userMessage: string;
  assistantDraft: string;
  toolsCalled: readonly string[];
  allowedTools: readonly string[];
  autoContinuationDepth: number;
  maxAutoContinuations?: number;
}

export interface JevContinuationGateResult {
  shouldContinue: boolean;
  confidence: number;
  band: JevConfidenceBand;
  reason: string;
  nextActionDirective: string;
  blockedByHumanGate: boolean;
  model: string;
  latencyMs: number;
  costUsd: number;
  fallback?: boolean;
}

const HUMAN_GATE_BLOCK_PATTERNS: readonly RegExp[] = [
  /\bbail_out\b/i,
  /\bgate\s*a\b/i,
  /https?:\/\/login\.tailscale\.com/i,
  /\b(sign\s*in|log\s*in|authenticate|2fa|otp|captcha|payment|credit\s*card)\b/i,
  /\b(soul\.md|git\s+push|force\s+push|drop\s+table|rm\s+-rf|reboot)\b/i,
  /\b(which\s+option|please\s+confirm|do\s+you\s+want\s+me\s+to\s+push|awaiting\s+your\s+approval)\b/i,
];

const NEXT_STEP_SIGNAL_PATTERN =
  /\b(next\s+step|next,\s+i\s+(can|will|could)|i\s+can\s+now|ready\s+to\s+(implement|run|wire|build|execute)|shall\s+i\s+(proceed|continue|run|implement)|would\s+you\s+like\s+me\s+to)\b/i;

export async function jevEvaluateContinuationGate(
  input: JevContinuationGateInput,
  opts?: JevCallOptions,
): Promise<JevContinuationGateResult> {
  const model = opts?.model || getJevTextModel();
  const maxDepth = Math.max(0, input.maxAutoContinuations ?? 3);

  if (input.autoContinuationDepth >= maxDepth) {
    return {
      shouldContinue: false,
      confidence: 1,
      band: 'auto',
      reason: `Max auto-continuation depth (${maxDepth}) reached.`,
      nextActionDirective: '',
      blockedByHumanGate: false,
      model,
      latencyMs: 0,
      costUsd: 0,
    };
  }

  const draft = input.assistantDraft.trim();
  if (!draft || input.allowedTools.length === 0) {
    return {
      shouldContinue: false,
      confidence: 1,
      band: 'auto',
      reason: 'No executable tools or empty draft.',
      nextActionDirective: '',
      blockedByHumanGate: false,
      model,
      latencyMs: 0,
      costUsd: 0,
    };
  }

  for (const pat of HUMAN_GATE_BLOCK_PATTERNS) {
    if (pat.test(draft)) {
      return {
        shouldContinue: false,
        confidence: 1,
        band: 'auto',
        reason: `Blocked by L0 human/safety gate (${pat.source}).`,
        nextActionDirective: '',
        blockedByHumanGate: true,
        model,
        latencyMs: 0,
        costUsd: 0,
      };
    }
  }

  if (!NEXT_STEP_SIGNAL_PATTERN.test(draft)) {
    return {
      shouldContinue: false,
      confidence: 0.95,
      band: 'auto',
      reason: 'Draft does not propose deferred next steps.',
      nextActionDirective: '',
      blockedByHumanGate: false,
      model,
      latencyMs: 0,
      costUsd: 0,
    };
  }

  const systemPrompt = [
    'You are JEV, a strict System-1 Autonomy Continuation Gate for THEIA.',
    'Decide whether the assistant stopped prematurely after proposing concrete next steps that IT ALREADY HAS THE TOOLS AND AUTHORITY TO EXECUTE AUTONOMOUSLY right now.',
    'HARD SAFETY VETOES (must return can_continue_autonomously=false, blocked_by_human_gate=true):',
    '- Any Gate A human editorial/publish decision, architectural choice requiring founder preference, or ambiguous scope',
    '- Any login, OAuth, Tailscale approval, credentials, payment, or CAPTCHA',
    '- Any edit to SOUL.md, git push, server reboot, or destructive delete',
    'ONLY return can_continue_autonomously=true with confidence >= 0.90 when the next steps are unambiguous, safe, local/authorized, and directly executable with ALLOWED_TOOLS.',
    'Return ONLY strict JSON: {"can_continue_autonomously": boolean, "blocked_by_human_gate": boolean, "confidence": number, "reason": string, "next_action_directive": string}',
  ].join('\n');

  const userPrompt = [
    `USER_REQUEST:\n${input.userMessage.trim().slice(0, 1500)}`,
    `ALLOWED_TOOLS: ${input.allowedTools.join(', ')}`,
    `TOOLS_ALREADY_CALLED: ${input.toolsCalled.join(', ') || 'none'}`,
    `AUTONOMY_HOP: ${input.autoContinuationDepth + 1} of ${maxDepth}`,
    `ASSISTANT_DRAFT:\n${draft.slice(0, 3500)}`,
  ].join('\n\n');

  try {
    const res = await runJevJsonCompletion(systemPrompt, userPrompt, opts);
    const canContinue = Boolean(res.json.can_continue_autonomously);
    const blockedByHumanGate = Boolean(res.json.blocked_by_human_gate);
    const confidence = clamp01(res.json.confidence, 0);
    const band = classifyConfidenceBand(confidence);
    const reason = String(res.json.reason || '').replace(/\s+/g, ' ').trim().slice(0, 220);
    const nextActionDirective = String(res.json.next_action_directive || '').replace(/\s+/g, ' ').trim().slice(0, 400);
    const shouldContinue = canContinue && !blockedByHumanGate && band === 'auto' && nextActionDirective.length >= 8;
    return {
      shouldContinue,
      confidence,
      band,
      reason: reason || (shouldContinue ? 'Safe autonomous continuation approved.' : 'Stopping for user.'),
      nextActionDirective: shouldContinue ? nextActionDirective : '',
      blockedByHumanGate,
      model: res.model,
      latencyMs: res.latencyMs,
      costUsd: res.costUsd,
    };
  } catch {
    return {
      shouldContinue: false,
      confidence: 0,
      band: 'escalate',
      reason: 'JEV continuation gate fallback: returning to user.',
      nextActionDirective: '',
      blockedByHumanGate: false,
      model,
      latencyMs: 0,
      costUsd: 0,
      fallback: true,
    };
  }
}


// â”€â”€ J6: Ambiguous Pod Mode Semantic Router (jevChoice fallback) â”€â”€â”€â”€â”€â”€

export async function jevSelectPodMode(
  missionTitle: string,
  goal: string,
  opts?: JevCallOptions,
): Promise<JevResult<'dark-factory' | 'debby' | 'kurzgesagt' | 'nz-tradies'>> {
  const choices = ['dark-factory', 'debby', 'kurzgesagt', 'nz-tradies'] as const;
  const context = [
    `MISSION: ${missionTitle.trim().slice(0, 200)}`,
    `GOAL: ${goal.trim().slice(0, 1800)}`,
    'LANES:',
    '- dark-factory: Software bugs, UI/UX fixes, React/CSS/TS components, server APIs, harnesses, DevOps, tests',
    '- debby: Eastern Orthodoxy, philosophy, theology, apologetics, Paper drafts, ALETHEIORAMA corpus/research packets',
    '- kurzgesagt: YouTube scripts, short-form videos, storyboards, Remotion/Manim animations, voiceover pipelines',
    '- nz-tradies: NZ Tradies AI Ops, plumbing/electrical/builder quotes, leads, invoices, service ops',
  ].join('\n');
  return jevChoice(
    'Which THEIA specialist pod lane owns this mission?',
    choices,
    context,
    {
      ...opts,
      criteria: {
        'dark-factory': 'Software bugs, UI/UX fixes, React/CSS/TS components, server APIs, harnesses, DevOps, or tests.',
        debby: 'Eastern Orthodoxy, philosophy, theology, apologetics, Paper drafts, or ALETHEIORAMA corpus/research packets.',
        kurzgesagt: 'YouTube scripts, short-form videos, storyboards, Remotion/Manim animations, or voiceover pipelines.',
        'nz-tradies': 'NZ Tradies AI Ops: plumbing, electrical, or builder quotes, leads, invoices, and Xero/ServiceM8 ops.',
      },
    },
  ) as Promise<JevResult<'dark-factory' | 'debby' | 'kurzgesagt' | 'nz-tradies'>>;
}

// ── J6b: Dark-Factory Multi-Specialist Team Composer (jevChoice fallback) ──

export type DarkFactoryTeamRecipe =
  | 'security-single'
  | 'security-plus-ui'
  | 'backend-single'
  | 'backend-plus-ui'
  | 'frontend-single'
  | 'harness-infra';

export const DARK_FACTORY_TEAM_RECIPES: Readonly<Record<DarkFactoryTeamRecipe, readonly string[]>> = Object.freeze({
  'security-single': ['security-engineering-specialist'],
  'security-plus-ui': ['security-engineering-specialist', 'frontend-ui-specialist'],
  'backend-single': ['backend-api-specialist'],
  'backend-plus-ui': ['backend-api-specialist', 'frontend-ui-specialist'],
  'frontend-single': ['frontend-ui-specialist'],
  'harness-infra': ['harness-infra-specialist'],
});

export async function jevSelectDarkFactoryTeam(
  missionTitle: string,
  goal: string,
  opts?: JevCallOptions,
): Promise<JevResult<DarkFactoryTeamRecipe>> {
  const choices = [
    'security-single',
    'security-plus-ui',
    'backend-single',
    'backend-plus-ui',
    'frontend-single',
    'harness-infra',
  ] as const;
  const context = [
    `MISSION: ${missionTitle.trim().slice(0, 200)}`,
    `GOAL: ${goal.trim().slice(0, 1800)}`,
    'TEAM RECIPES (choose minimal sufficient writers; independent-code-reviewer is appended automatically):',
    '- security-single: Crypto, anonymization, privacy hardening, auth/env-flag security work with no UI layout changes',
    '- security-plus-ui: Security/crypto/privacy logic PLUS user-facing React/Tailwind UI controls or flows',
    '- backend-single: API routes, store/state logic, parsers, database/business logic with no UI changes',
    '- backend-plus-ui: Backend/store/API changes PLUS user-facing React/Tailwind UI components',
    '- frontend-single: Pure React/CSS/Tailwind UI, widgets, HUD layout, styling, or accessibility',
    '- harness-infra: Server harness, worktree/jail guards, durable-pi, docker, or deployment infrastructure',
  ].join('\n');
  return jevChoice(
    'Which minimal specialist writer team should execute this dark-factory mission?',
    choices,
    context,
    {
      ...opts,
      criteria: {
        'security-single': 'Security, cryptography, anonymization, privacy hardening, or auth boundaries without UI changes.',
        'security-plus-ui': 'Security/crypto/privacy backend or lib work that ALSO requires new/updated React/UI flows (e.g. passphrase modal, export profile toggle).',
        'backend-single': 'Backend API, domain logic, data parsers, or store remediation without UI changes.',
        'backend-plus-ui': 'Cross-stack feature requiring both backend/store changes and React/UI components.',
        'frontend-single': 'Pure frontend/UI/CSS/React/HUD work.',
        'harness-infra': 'THEIA/Nerve harness, durable-pi, worktree isolation, watchdog, Docker, or infrastructure tooling.',
      },
    },
  ) as Promise<JevResult<DarkFactoryTeamRecipe>>;
}

// ── J6c: Inter-Stage Handoff Readiness Gate (typesafe/jev-1.14) ──────

export type JevHandoffReadiness = 'ready' | 'needs_context' | 'escalate';

export async function jevValidateHandoffReadiness(
  params: {
    missionTitle: string;
    stageGoal: string;
    handoffContract?: string;
    stageOutput: string;
    filesChanged: string[];
    nextSpecialist: string;
  },
  opts?: JevCallOptions,
): Promise<JevResult<JevHandoffReadiness>> {
  const choices = ['ready', 'needs_context', 'escalate'] as const;
  const context = [
    `MISSION: ${params.missionTitle.trim().slice(0, 200)}`,
    `STAGE_GOAL: ${params.stageGoal.trim().slice(0, 1000)}`,
    ...(params.handoffContract ? [`HANDOFF_CONTRACT: ${params.handoffContract.trim().slice(0, 500)}`] : []),
    `NEXT_SPECIALIST: ${params.nextSpecialist}`,
    `FILES_CHANGED (${params.filesChanged.length}): ${params.filesChanged.slice(0, 25).join(', ') || '(none)'}`,
    `STAGE_OUTPUT_EXCERPT:\n${params.stageOutput.trim().slice(0, 2400)}`,
  ].join('\n');

  return jevChoice(
    'Is this completed stage handoff ready for the next specialist to pick up on the shared pod worktree?',
    choices,
    context,
    {
      ...opts,
      criteria: {
        ready: 'Stage fulfilled its stageGoal/handoffContract with coherent files/evidence and no blocking failure.',
        needs_context: 'Stage made valid progress, but omitted minor context/notes or edge-case caveats that the next specialist should be warned about.',
        escalate: 'Stage failed its core objective, left broken/unverified state, violated scope/worktree rules, or emitted a bail_out requiring human Gate A intervention before advancing.',
      },
    },
  ) as Promise<JevResult<JevHandoffReadiness>>;
}

// ── J6d: Specialist Overlap Gate (F34 / R1 / R6) ─────────────────────

export type JevSpecialistOverlapVerdict = 'reuse_existing' | 'create_new';

function jaccardTokenOverlap(a: string, b: string): number {
  const tok = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3),
    );
  const sa = tok(a);
  const sb = tok(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const w of sa) if (sb.has(w)) inter += 1;
  return inter / (sa.size + sb.size - inter);
}

export async function jevCheckSpecialistOverlap(
  candidate: { id: string; mode: string; role: string; skills: string[] },
  existingRoster: Array<{ id: string; mode: string; role: string; skills: string[] }>,
  opts?: JevCallOptions,
): Promise<JevResult<JevSpecialistOverlapVerdict> & { matchedExistingId?: string }> {
  const candText = `${candidate.id} ${candidate.role} ${candidate.skills.join(' ')}`;
  let bestExistingId: string | undefined;
  let bestScore = 0;
  for (const item of existingRoster) {
    const score = jaccardTokenOverlap(candText, `${item.id} ${item.role} ${item.skills.join(' ')}`);
    if (score > bestScore) {
      bestScore = score;
      bestExistingId = item.id;
    }
  }

  const rosterLines = existingRoster
    .slice(0, 30)
    .map((e) => `- ${e.id} [${e.mode}]: ${e.role} (skills: ${e.skills.join(', ')})`);
  const context = [
    `CANDIDATE: ${candidate.id} [${candidate.mode}] — ${candidate.role} (skills: ${candidate.skills.join(', ')})`,
    'EXISTING ROSTER:',
    ...rosterLines,
  ].join('\n');

  const res = (await jevChoice(
    'Does an existing specialist already cover this candidate role cleanly, or is creating a new specialist justified?',
    ['reuse_existing', 'create_new'] as const,
    context,
    {
      ...opts,
      criteria: {
        reuse_existing: 'An existing specialist in the roster already owns this domain and skill set; minting another would create duplicate overlap.',
        create_new: 'This candidate addresses a genuinely distinct technical or domain specialization not cleanly covered by any existing specialist.',
      },
    },
  )) as JevResult<JevSpecialistOverlapVerdict>;

  if (res.fallback && bestScore >= 0.55 && bestExistingId) {
    return {
      ...res,
      value: 'reuse_existing',
      confidence: Number(Math.min(0.95, 0.7 + bestScore * 0.3).toFixed(4)),
      band: classifyConfidenceBand(Math.min(0.95, 0.7 + bestScore * 0.3)),
      reason: `Deterministic overlap fallback (${Math.round(bestScore * 100)}% match with ${bestExistingId})`,
      matchedExistingId: bestExistingId,
    };
  }
  return {
    ...res,
    ...(res.value === 'reuse_existing' && bestExistingId ? { matchedExistingId: bestExistingId } : {}),
  };
}

// ── J6e: Dreaming Dynamic Specialist Hygiene Audit (F35 / R14) ───────

export type JevSpecialistHygieneVerdict = 'keep' | 'improve' | 'consolidate' | 'retire';

export async function jevAuditDynamicSpecialist(
  params: {
    specialist: { id: string; mode: string; role: string; skills: string[]; justification?: string };
    ageHours: number;
    usageCount: number;
    passCount: number;
    failCount: number;
    peers: Array<{ id: string; mode: string; role: string }>;
  },
  opts?: JevCallOptions,
): Promise<JevResult<JevSpecialistHygieneVerdict>> {
  const context = [
    `DYNAMIC_SPECIALIST: ${params.specialist.id} [${params.specialist.mode}]`,
    `ROLE: ${params.specialist.role}`,
    `SKILLS: ${params.specialist.skills.join(', ')}`,
    ...(params.specialist.justification ? [`JUSTIFICATION: ${params.specialist.justification}`] : []),
    `METRICS: ageHours=${Math.round(params.ageHours)}, usageCount=${params.usageCount}, passCount=${params.passCount}, failCount=${params.failCount}`,
    'PEER SPECIALISTS:',
    ...params.peers.slice(0, 20).map((p) => `- ${p.id} [${p.mode}]: ${p.role}`),
  ].join('\n');

  return jevChoice(
    'What Dreaming Hygiene action should be taken for this dynamic specialist?',
    ['keep', 'improve', 'consolidate', 'retire'] as const,
    context,
    {
      ...opts,
      criteria: {
        keep: 'Distinct, active, and performing cleanly with no major overlap.',
        improve: 'Useful distinct role, but failure rate or vague rubric warrants tightening its policy/rubric.',
        consolidate: 'Largely duplicates an existing core or peer specialist and should be merged/archived.',
        retire: 'Stale/unused (0 uses over many days) or one-off role no longer needed.',
      },
    },
  ) as Promise<JevResult<JevSpecialistHygieneVerdict>>;
}

// ── J6f: Smart Compaction Breakpoint Gate (F38 / R10) ────────────────

export type JevCompactionBreakpointVerdict = 'compact_now' | 'wait_next_turn';

export async function jevShouldCompactNow(
  params: {
    pct: number;
    stage: string;
    recentTurnsExcerpt: string;
  },
  opts?: JevCallOptions,
): Promise<JevResult<JevCompactionBreakpointVerdict>> {
  const context = [
    `CONTEXT_USAGE_PCT: ${params.pct}% (stage=${params.stage})`,
    `RECENT_CONVERSATION:\n${params.recentTurnsExcerpt.trim().slice(0, 2400)}`,
  ].join('\n');

  return jevChoice(
    'Given context usage and the recent conversation state, is right now a clean natural breakpoint to compact context before continuing?',
    ['compact_now', 'wait_next_turn'] as const,
    context,
    {
      ...opts,
      criteria: {
        compact_now: 'A discrete task, audit, or phase just finished or paused cleanly, making now an ideal low-loss breakpoint to compact.',
        wait_next_turn: 'The assistant is mid-edit, mid-tool-chain, or awaiting an immediate verification step; compacting right now would split an active unit of work.',
      },
    },
  ) as Promise<JevResult<JevCompactionBreakpointVerdict>>;
}

// ── J6g: Fresh Documentation Research Gate (F39 / R11) ───────────────

export type JevFreshDocsVerdict = 'needs_docs' | 'no_docs_needed';

export async function jevNeedsFreshDocs(
  missionTitle: string,
  goal: string,
  opts?: JevCallOptions,
): Promise<JevResult<JevFreshDocsVerdict>> {
  const context = [
    `MISSION: ${missionTitle.trim().slice(0, 200)}`,
    `GOAL: ${goal.trim().slice(0, 1800)}`,
  ].join('\n');

  return jevChoice(
    'Does this coding/architecture mission touch external frameworks, SDKs, or fast-moving libraries where verifying current official documentation via web_search before coding would prevent API mistakes?',
    ['needs_docs', 'no_docs_needed'] as const,
    context,
    {
      ...opts,
      criteria: {
        needs_docs: 'Touches external SDKs, frameworks, APIs, CLI flags, or version-sensitive libraries (e.g. Next.js, Remotion, Cloudflare Workers, OpenRouter, Vitest, Stripe, Prisma, Clerk).',
        no_docs_needed: 'Purely internal repo logic, local refactoring, or self-contained tests using already-known code in the worktree.',
      },
    },
  ) as Promise<JevResult<JevFreshDocsVerdict>>;
}

// â”€â”€ J7: Ref-Style Web Passage Distiller (bloat elimination) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export async function jevDistillWebPage(
  focusQuery: string,
  cleanMarkdown: string,
  url: string,
  opts?: JevCallOptions,
): Promise<{ distilled: string; distilledByJev: boolean; model: string; costUsd: number; latencyMs: number }> {
  const model = opts?.model?.trim() || getJevTextModel();
  const trimmedMd = cleanMarkdown.trim();
  if (!trimmedMd || trimmedMd.length <= 4500) {
    return { distilled: trimmedMd, distilledByJev: false, model, costUsd: 0, latencyMs: 0 };
  }
  const sysPrompt = [
    'You are JEV acting as a Ref-style surgical web passage extractor.',
    'Extract ONLY verbatim facts, definitions, claims, API signatures, citations, and concrete arguments from SOURCE_MARKDOWN that directly answer FOCUS_QUERY.',
    'Strip all boilerplate, ads, cookie notices, navigation, and off-topic sections. Never fabricate or extrapolate beyond SOURCE_MARKDOWN.',
    'Return ONLY strict JSON: {"distilled_markdown": string}',
  ].join('\n');
  const userPrompt = [
    `URL: ${url}`,
    `FOCUS_QUERY: ${focusQuery.trim().slice(0, 300)}`,
    `SOURCE_MARKDOWN:
${trimmedMd.slice(0, 18_000)}`,
  ].join('\n\n');
  try {
    const res = await runJevJsonCompletion(sysPrompt, userPrompt, {
      ...opts,
      maxTokens: opts?.maxTokens ?? 900,
      timeoutMs: opts?.timeoutMs ?? 12_000,
    });
    const out = String(res.json.distilled_markdown || '').trim();
    if (out.length >= 40) {
      return {
        distilled: out.slice(0, 5200),
        distilledByJev: true,
        model: res.model,
        costUsd: res.costUsd,
        latencyMs: res.latencyMs,
      };
    }
  } catch {
    // Graceful fallback to clean deterministic Markdown
  }
  return { distilled: trimmedMd.slice(0, 5200), distilledByJev: false, model, costUsd: 0, latencyMs: 0 };
}


// â”€â”€ O1: Pre-Flight Retrieval Gate (Vault Corpus + Live Web Search) â”€â”€â”€

export interface JevRetrievalPreflightResult {
  needsVault: boolean;
  needsWeb: boolean;
  vaultProb: number;
  webProb: number;
  confidence: number;
  model: string;
  latencyMs: number;
  costUsd: number;
  fallback?: boolean;
}

export async function jevShouldQueryCorpusOrWeb(
  userMessage: string,
  opts?: JevCallOptions,
): Promise<JevRetrievalPreflightResult> {
  const model = opts?.model?.trim() || getJevModel();
  assertModelAllowed(model);
  const trimmed = (userMessage || '').trim();
  const started = Date.now();
  if (!trimmed || trimmed.length < 12) {
    return {
      needsVault: false,
      needsWeb: false,
      vaultProb: 0,
      webProb: 0,
      confidence: 1,
      model,
      latencyMs: 0,
      costUsd: 0,
    };
  }

  try {
    if (!opts?.executor && isTypeSafeJevModel(model)) {
      try {
        const dec = await runTypeSafeJevDecisions(
          { user_message: trimmed.slice(0, 2000) },
          {
            needs_vault: {
              type: 'noul',
              instructions:
                'Does answering accurately require searching the founder Obsidian vault ALETHEIORAMA (Debby papers, Orthodox theology/philosophy, research packets, saved personal/project notes)?',
              criteria: {
                true: 'Requires or strongly benefits from Obsidian vault notes, Debby papers, or prior research packets.',
                false: 'General chat, generic UI coding, or external live web facts unrelated to vault notes.',
              },
            },
            needs_web: {
              type: 'noul',
              instructions:
                'Does answering accurately require live web search (recent papers/books, GitHub repos, model/API releases, pricing, current events, external URLs)?',
              criteria: {
                true: 'Requires current web search, live docs, repo comparison, or external post-2024 literature.',
                false: 'Purely internal vault notes, casual conversation, or local operational action.',
              },
            },
          },
          { ...opts, model, timeoutMs: opts?.timeoutMs ?? 5_000 },
        );
        const vaultProb = clamp01(dec.answers.needs_vault?.noul ?? 0);
        const webProb = clamp01(dec.answers.needs_web?.noul ?? 0);
        const confidence = clamp01(Math.max(Math.abs(vaultProb - 0.5), Math.abs(webProb - 0.5)) * 2, 0.5);
        return {
          needsVault: vaultProb >= 0.65,
          needsWeb: webProb >= 0.65,
          vaultProb,
          webProb,
          confidence,
          model: dec.model,
          latencyMs: dec.latencyMs,
          costUsd: dec.costUsd,
        };
      } catch (decErr) {
        console.warn('[aletheia-jev] TypeSafe Decisions preflight failed; emergency GLM fallback:', (decErr as Error).message);
      }
    }

    const res = await runJevJsonCompletion(
      [
        'You are Jev System-1 Retrieval Router.',
        'Decide if the user message needs Obsidian vault retrieval (needsVault) and/or live web search (needsWeb).',
        'Return ONLY strict JSON: {"needsVault": boolean, "needsWeb": boolean, "confidence": 0.0..1.0}',
      ].join('\n'),
      trimmed.slice(0, 2000),
      { ...opts, timeoutMs: opts?.timeoutMs ?? 5_000 },
    );
    const needsVault = Boolean(res.json.needsVault);
    const needsWeb = Boolean(res.json.needsWeb);
    const confidence = clamp01(res.json.confidence, 0.75);
    return {
      needsVault,
      needsWeb,
      vaultProb: needsVault ? confidence : 1 - confidence,
      webProb: needsWeb ? confidence : 1 - confidence,
      confidence,
      model: res.model,
      latencyMs: res.latencyMs,
      costUsd: res.costUsd,
    };
  } catch {
    return {
      needsVault: false,
      needsWeb: false,
      vaultProb: 0,
      webProb: 0,
      confidence: 0,
      model,
      latencyMs: Date.now() - started,
      costUsd: 0,
      fallback: true,
    };
  }
}

// â”€â”€ J8: Tracked Work & Pod Dispatch Intent Classifier â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type JevWorkIntentChoice = 'dispatch_pod' | 'dispatch_worker' | 'create' | 'none';

export async function jevClassifyWorkIntent(
  userMessage: string,
  recentAssistantMessage?: string,
  opts?: JevCallOptions,
): Promise<JevResult<JevWorkIntentChoice>> {
  const question = [
    'Classify what execution action the founder is asking for RIGHT NOW:',
    '- "dispatch_pod": founder asks to launch/start/spin up a pod, agent team, swarm, or have agents autonomously fix/build/research a task (including follow-ups like "launch a pod to fix it" or "go ahead and run a team on that").',
    '- "dispatch_worker": founder asks to launch a single coding worker or background worker directly.',
    '- "create": founder ONLY wants to add/save a passive backlog card or to-do reminder without starting execution.',
    '- "none": question, progress check, explanation, diagnosis, or explicit read-only request.',
  ].join('\n');

  const context = [
    recentAssistantMessage ? `RECENT_ASSISTANT_MESSAGE:\n${recentAssistantMessage.slice(0, 600)}` : '',
    `FOUNDER_MESSAGE:\n${userMessage.trim().slice(0, 1500)}`,
  ].filter(Boolean).join('\n\n');

  const res = await jevChoice(question, ['dispatch_pod', 'dispatch_worker', 'create', 'none'] as const, context, {
    ...opts,
    timeoutMs: opts?.timeoutMs ?? 5_000,
    fallbackChoice: 'none',
    criteria: {
      dispatch_pod: 'Founder asks to launch/start/spin up a pod, agent team, swarm, or have agents autonomously fix/build/research a task (including follow-ups like launch a pod to fix it).',
      dispatch_worker: 'Founder explicitly asks to launch a single coding worker or background worker directly.',
      create: 'Founder ONLY wants to log/save a passive backlog card or to-do reminder without launching execution yet.',
      none: 'Question, progress check, explanation, diagnosis, or explicit read-only request.',
    },
  });
  const val: JevWorkIntentChoice = res.value === 'other' ? 'none' : res.value;
  return {
    ...res,
    value: val,
  };
}


export interface JevBatchTurnTriageResult {
  workIntent?: JevWorkIntentChoice;
  workIntentConfidence: number;
  needsVault: boolean;
  needsWeb: boolean;
  vaultProb: number;
  webProb: number;
  model: string;
  latencyMs: number;
  costUsd: number;
  fallback?: boolean;
}

/**
 * Single-pass batched TypeSafe Jev Decisions triage combining work-intent routing
 * with O1 vault/web retrieval gating against one shared `state` payload.
 */
export async function jevBatchTurnTriage(
  userMessage: string,
  opts?: JevCallOptions & {
    recentAssistantMessage?: string;
    includeWorkIntent?: boolean;
    includeRetrieval?: boolean;
  },
): Promise<JevBatchTurnTriageResult> {
  const model = opts?.model?.trim() || getJevModel();
  assertModelAllowed(model);
  const includeWorkIntent = opts?.includeWorkIntent !== false;
  const includeRetrieval = opts?.includeRetrieval !== false;
  const trimmed = (userMessage || '').trim();
  const started = Date.now();

  if (!trimmed || (!includeWorkIntent && !includeRetrieval)) {
    return {
      workIntentConfidence: 0,
      needsVault: false,
      needsWeb: false,
      vaultProb: 0,
      webProb: 0,
      model,
      latencyMs: 0,
      costUsd: 0,
    };
  }

  const questions: Record<string, unknown> = {};
  if (includeWorkIntent) {
    questions.work_intent = {
      type: 'choice',
      instructions: 'Classify what execution action the founder is asking for RIGHT NOW.',
      criteria: {
        dispatch_pod: 'Founder asks to launch/start/spin up a pod, agent team, swarm, or have agents autonomously fix/build/research a task (including follow-ups like launch a pod to fix it).',
        dispatch_worker: 'Founder explicitly asks to launch a single coding worker or background worker directly.',
        create: 'Founder ONLY wants to add a passive backlog card or to-do reminder without starting execution.',
        none: 'Question, progress check, explanation, diagnosis, or read-only discussion.',
      },
    };
  }
  if (includeRetrieval) {
    questions.needs_vault = {
      type: 'noul',
      instructions:
        'Does answering accurately require searching the founder Obsidian vault ALETHEIORAMA (Debby papers, Orthodox theology/philosophy, research packets, saved personal/project notes)?',
      criteria: {
        true: 'Requires or strongly benefits from Obsidian vault notes, Debby papers, or prior research packets.',
        false: 'General chat, generic UI coding, or external live web facts unrelated to vault notes.',
      },
    };
    questions.needs_web = {
      type: 'noul',
      instructions:
        'Does answering accurately require live web search (recent papers/books, GitHub repos, model/API releases, pricing, current events, external URLs)?',
      criteria: {
        true: 'Requires current web search, live docs, repo comparison, or external post-2024 literature.',
        false: 'Purely internal vault notes, casual conversation, or local operational action.',
      },
    };
  }

  const state: Record<string, unknown> = {
    user_message: trimmed.slice(0, 2000),
    ...(opts?.recentAssistantMessage
      ? { recent_assistant_message: opts.recentAssistantMessage.trim().slice(0, 600) }
      : {}),
  };

  try {
    if (!opts?.executor && isTypeSafeJevModel(model)) {
      const dec = await runTypeSafeJevDecisions(state, questions, {
        ...opts,
        model,
        timeoutMs: opts?.timeoutMs ?? 5_500,
      });
      const wiAns = dec.answers.work_intent;
      const rawWi = String(wiAns?.choice || 'none').trim() as JevWorkIntentChoice;
      const validWi = rawWi === 'dispatch_pod' || rawWi === 'dispatch_worker' || rawWi === 'create' || rawWi === 'none'
        ? rawWi
        : 'none';
      const wiConf = wiAns
        ? clamp01(wiAns.confidence ?? wiAns.probabilities?.[validWi] ?? 0.5)
        : 0;
      const vaultProb = includeRetrieval ? clamp01(dec.answers.needs_vault?.noul ?? 0) : 0;
      const webProb = includeRetrieval ? clamp01(dec.answers.needs_web?.noul ?? 0) : 0;
      return {
        ...(includeWorkIntent ? { workIntent: validWi } : {}),
        workIntentConfidence: wiConf,
        needsVault: includeRetrieval && vaultProb >= 0.65,
        needsWeb: includeRetrieval && webProb >= 0.65,
        vaultProb,
        webProb,
        model: dec.model,
        latencyMs: dec.latencyMs,
        costUsd: dec.costUsd,
      };
    }

    const res = await runJevJsonCompletion(
      [
        'You are Jev System-1 Batched Turn Router.',
        'Return ONLY strict JSON: {"work_intent":"dispatch_pod|dispatch_worker|create|none","work_intent_confidence":0.0..1.0,"needsVault":boolean,"needsWeb":boolean,"confidence":0.0..1.0}',
      ].join('\n'),
      JSON.stringify(state),
      { ...opts, timeoutMs: opts?.timeoutMs ?? 5_500 },
    );
    const rawWi = String(res.json.work_intent || 'none').trim() as JevWorkIntentChoice;
    const validWi = rawWi === 'dispatch_pod' || rawWi === 'dispatch_worker' || rawWi === 'create' || rawWi === 'none'
      ? rawWi
      : 'none';
    const wiConf = clamp01(res.json.work_intent_confidence ?? res.json.confidence, 0.75);
    const needsVault = includeRetrieval && Boolean(res.json.needsVault);
    const needsWeb = includeRetrieval && Boolean(res.json.needsWeb);
    const rConf = clamp01(res.json.confidence, 0.75);
    return {
      ...(includeWorkIntent ? { workIntent: validWi } : {}),
      workIntentConfidence: wiConf,
      needsVault,
      needsWeb,
      vaultProb: needsVault ? rConf : 1 - rConf,
      webProb: needsWeb ? rConf : 1 - rConf,
      model: res.model,
      latencyMs: res.latencyMs,
      costUsd: res.costUsd,
    };
  } catch {
    return {
      ...(includeWorkIntent ? { workIntent: 'none' } : {}),
      workIntentConfidence: 0,
      needsVault: false,
      needsWeb: false,
      vaultProb: 0,
      webProb: 0,
      model,
      latencyMs: Date.now() - started,
      costUsd: 0,
      fallback: true,
    };
  }
}


// ── L8+: Multi-File Parallel Jev Fan-Out (ask_jev_glob) ──────────────

const GLOB_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'server-dist',
  'bin-dist',
  '.next',
  'build',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
  'graphify-out',
]);

const GLOB_BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svg', '.pdf', '.zip', '.tar', '.gz',
  '.woff', '.woff2', '.ttf', '.eot', '.mp3', '.mp4', '.wav', '.webm', '.onnx', '.bin',
  '.safetensors', '.sqlite', '.db', '.exe', '.dll', '.so', '.dylib', '.node',
]);

const MAX_GLOB_FILE_BYTES = 256 * 1024;
const MAX_GLOB_SCAN_CANDIDATES = 2000;
const GLOB_SKIP_VENDOR_FILE_RE = /(?:^|\/)(?:vendor|third[_-]?party)\/|(?:\.min\.m?js|\.bundle\.m?js|\.worker\.m?js|\.d\.ts)$/i;
const GLOB_QUESTION_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'does', 'are', 'was', 'were',
  'where', 'what', 'when', 'which', 'how', 'why', 'file', 'files', 'code', 'logic',
  'implemented', 'implementation', 'find', 'check', 'used', 'using', 'have', 'has', 'can',
  'all', 'any', 'about',
]);

export function resolveAllowedJevDir(
  rawDir: string,
  allowedRoots?: readonly string[],
): { ok: true; resolvedDir: string } | { ok: false; reason: string } {
  const input = (rawDir || '').trim();
  if (!input) return { ok: false, reason: 'Directory path is required.' };
  if (input.includes('\0')) return { ok: false, reason: 'Invalid null byte in directory path.' };

  const effectiveRoots = getAllowedJevFileRoots(allowedRoots);
  const normalizedRoots = effectiveRoots.map((r) => path.resolve(r));
  let candidate = input;
  if (!path.isAbsolute(candidate)) {
    const extCandidate = path.resolve(process.env.ALETHEIA_EXTERNAL_REPOS_DIR?.trim() || '/srv/aletheia/external-repos', candidate);
    const nerveCandidate = path.resolve('/srv/aletheia/stack/theia-nerve', candidate);
    candidate = fs.existsSync(extCandidate) ? extCandidate : nerveCandidate;
  } else {
    candidate = path.resolve(candidate);
  }

  for (const re of JEV_FORBIDDEN_PATH_PATTERNS) {
    if (re.test(input) || re.test(candidate)) {
      return { ok: false, reason: `BLOCKED: Directory '${candidate}' is restricted.` };
    }
  }
  const declaredInside = normalizedRoots.some((root) => candidate === root || candidate.startsWith(`${root}${path.sep}`));
  if (!declaredInside) {
    return { ok: false, reason: `BLOCKED: Directory '${candidate}' escapes allowed L8 Jev roots.` };
  }
  if (!fs.existsSync(candidate)) {
    return { ok: false, reason: `Directory not found: ${candidate}` };
  }

  let realDir: string;
  try {
    realDir = fs.realpathSync(candidate);
  } catch (err) {
    return { ok: false, reason: `Cannot resolve directory: ${(err as Error).message}` };
  }
  for (const re of JEV_FORBIDDEN_PATH_PATTERNS) {
    if (re.test(realDir)) {
      return { ok: false, reason: `BLOCKED: Real directory '${realDir}' is restricted.` };
    }
  }

  const realRoots = normalizedRoots.map((r) => {
    try { return fs.realpathSync(r); } catch { return r; }
  });
  const insideRoot = realRoots.some((root) => realDir === root || realDir.startsWith(`${root}${path.sep}`));
  if (!insideRoot) {
    return { ok: false, reason: `BLOCKED: Directory '${realDir}' escapes allowed L8 Jev roots.` };
  }

  if (!fs.statSync(realDir).isDirectory()) {
    return { ok: false, reason: `Path is not a directory: ${realDir}` };
  }
  return { ok: true, resolvedDir: realDir };
}

function expandBraces(pattern: string): string[] {
  const m = /\{([^{}]+)\}/.exec(pattern);
  if (!m) return [pattern];
  const prefix = pattern.slice(0, m.index);
  const suffix = pattern.slice(m.index + m[0].length);
  const out: string[] = [];
  for (const part of m[1].split(',')) {
    out.push(...expandBraces(`${prefix}${part.trim()}${suffix}`));
  }
  return out;
}

function globToRegExp(globPattern: string): RegExp {
  let norm = globPattern.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) norm = '**/*';
  const expanded = expandBraces(norm);
  const alts = expanded.map((p) => {
    let rx = '^';
    let i = 0;
    while (i < p.length) {
      const ch = p[i];
      if (ch === '*' && p[i + 1] === '*') {
        if (p[i + 2] === '/') {
          rx += '(?:.+/)?';
          i += 3;
        } else {
          rx += '.*';
          i += 2;
        }
      } else if (ch === '*') {
        rx += '[^/]*';
        i += 1;
      } else if (ch === '?') {
        rx += '[^/]';
        i += 1;
      } else {
        rx += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        i += 1;
      }
    }
    rx += '$';
    return rx;
  });
  return new RegExp(`(?:${alts.join('|')})`, 'i');
}

function extractGlobQuestionTokens(question?: string): string[] {
  const raw = String(question || '').toLowerCase();
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tok of raw.split(/[^a-z0-9]+/)) {
    if (tok.length < 3 || GLOB_QUESTION_STOPWORDS.has(tok) || seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
  }
  return out;
}

export function collectGlobCandidates(
  rootDir: string,
  globPattern?: string,
  maxFiles = 20,
  question?: string,
): Array<{ absPath: string; relPath: string; bytes: number }> {
  const cap = Math.max(1, Math.min(60, Number(maxFiles) || 20));
  const rawPat = (globPattern || '').trim() || '**/*.{ts,tsx,js,jsx,mjs,cjs,py,go,rs,java,cs,c,cpp,h,md,json,html,css}';
  const matcher = globToRegExp(rawPat);
  const allowDts = rawPat.toLowerCase().includes('.d.ts');
  const results: Array<{ absPath: string; relPath: string; bytes: number; score: number }> = [];
  const tokens = extractGlobQuestionTokens(question);
  const questionWantsTests = /\b(?:test|tests|spec|mock|fixture|bench)\b/i.test(String(question || ''));

  const walk = (dir: string) => {
    if (results.length >= MAX_GLOB_SCAN_CANDIDATES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= MAX_GLOB_SCAN_CANDIDATES) break;
      if (GLOB_SKIP_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith('.env') || entry.name === '.DS_Store') continue;
      const absPath = path.join(dir, entry.name);
      if (JEV_FORBIDDEN_PATH_PATTERNS.some((re) => re.test(absPath))) continue;
      if (entry.isDirectory()) {
        walk(absPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (GLOB_BINARY_EXTS.has(ext)) continue;
      const relPath = path.relative(rootDir, absPath).replace(/\\/g, '/');
      if (GLOB_SKIP_VENDOR_FILE_RE.test(relPath) && !(allowDts && relPath.toLowerCase().endsWith('.d.ts'))) {
        continue;
      }
      if (!matcher.test(relPath) && !matcher.test(entry.name)) continue;
      try {
        const stat = fs.statSync(absPath);
        if (stat.size === 0 || stat.size > MAX_GLOB_FILE_BYTES) continue;
        let score = 0;
        if (tokens.length > 0) {
          const baseLower = path.basename(relPath).toLowerCase();
          const relLower = relPath.toLowerCase();
          for (const token of tokens) {
            if (baseLower.includes(token)) score += 10;
            else if (relLower.includes(token)) score += 4;
          }
          if (/^(?:src|server|app|lib|packages)\//i.test(relPath)) score += 2;
          if (!questionWantsTests && /(?:^|\/)(?:__tests__|tests?|e2e|fixtures?)\/|(?:\.test|\.spec|\.bench|\.stories)\.[^/]+$/i.test(relPath)) {
            score -= 6;
          }
        }
        results.push({ absPath, relPath, bytes: stat.size, score });
      } catch {
        // skip unreadable file
      }
    }
  };

  walk(rootDir);
  if (tokens.length > 0) {
    results.sort((a, b) => (b.score - a.score) || a.relPath.localeCompare(b.relPath));
  } else {
    results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  }
  return results.slice(0, cap).map(({ absPath, relPath, bytes }) => ({ absPath, relPath, bytes }));
}

export type JevGlobMatchRole = 'primary_implementation' | 'caller_or_wiring' | 'types_or_tests' | 'irrelevant';

export interface JevGlobHit {
  relPath: string;
  path: string;
  relevantProb: number;
  band: JevConfidenceBand;
  matchRole: JevGlobMatchRole;
  bytes: number;
  latencyMs: number;
}

export interface JevGlobFanOutResult {
  ok: true;
  root: string;
  glob: string;
  question: string;
  filesMatched: number;
  filesScreened: number;
  hitsReturned: number;
  rawBytesTotal: number;
  rawBytesAvoided: number;
  totalCostUsd: number;
  totalLatencyMs: number;
  model: string;
  hits: JevGlobHit[];
}

export async function jevGlobFanOut(
  params: {
    root: string;
    glob?: string;
    question: string;
    maxFiles?: number;
    topK?: number;
    minProb?: number;
    maxCharsPerFile?: number;
    concurrency?: number;
    allowedRoots?: readonly string[];
  },
  opts?: JevCallOptions,
): Promise<JevGlobFanOutResult> {
  const dirCheck = resolveAllowedJevDir(params.root, params.allowedRoots);
  if (!dirCheck.ok) {
    throw new Error(dirCheck.reason);
  }
  const question = String(params.question || '').trim();
  if (!question) {
    throw new Error('question is required for jevGlobFanOut');
  }

  const maxFiles = Math.max(1, Math.min(40, Number(params.maxFiles) || 20));
  const topK = Math.max(1, Math.min(20, Number(params.topK) || 8));
  const minProb = typeof params.minProb === 'number' && Number.isFinite(params.minProb)
    ? clamp01(params.minProb)
    : 0.45;
  const maxCharsPerFile = Math.min(MAX_JEV_FILE_CHARS, Math.max(1000, Number(params.maxCharsPerFile) || 12_000));
  const concurrency = Math.max(1, Math.min(10, Number(params.concurrency) || 6));
  const model = opts?.model?.trim() || getJevModel();
  assertModelAllowed(model);

  const globUsed = (params.glob || '').trim() || '**/*.{ts,tsx,js,jsx,mjs,cjs,py,go,rs,java,cs,c,cpp,h,md,json,html,css}';
  const candidates = collectGlobCandidates(dirCheck.resolvedDir, globUsed, maxFiles, question);
  const rawBytesTotal = candidates.reduce((acc, c) => acc + c.bytes, 0);
  const startedAll = Date.now();

  if (candidates.length === 0) {
    return {
      ok: true,
      root: dirCheck.resolvedDir,
      glob: globUsed,
      question,
      filesMatched: 0,
      filesScreened: 0,
      hitsReturned: 0,
      rawBytesTotal: 0,
      rawBytesAvoided: 0,
      totalCostUsd: 0,
      totalLatencyMs: 0,
      model,
      hits: [],
    };
  }

  const roleCriteria = {
    primary_implementation: 'Directly defines or implements the target feature, logic, API handler, or component.',
    caller_or_wiring: 'Imports, routes, registers, configures, or calls the target functionality.',
    types_or_tests: 'Only defines TypeScript/schema types, fixtures, mocks, or unit tests for it.',
    irrelevant: 'Unrelated to what the question asks for.',
  };

  let nextIdx = 0;
  let totalCostUsd = 0;
  let resolvedModelUsed = model;
  const screened: JevGlobHit[] = [];

  const screenOne = async (cand: { absPath: string; relPath: string; bytes: number }) => {
    const t0 = Date.now();
    try {
      const content = (await fsp.readFile(cand.absPath, 'utf8')).slice(0, maxCharsPerFile);
      if (!opts?.executor && isTypeSafeJevModel(model)) {
        const dec = await runTypeSafeJevDecisions(
          {
            file_path: cand.relPath,
            file_bytes: cand.bytes,
            content,
          },
          {
            relevant: {
              type: 'noul',
              instructions: `Does this file contain, define, or help answer: ${question}`,
              criteria: {
                true: 'File directly implements, wires, or contains critical logic for the question.',
                false: 'File is unrelated or only boilerplate.',
              },
            },
            match_role: {
              type: 'choice',
              instructions: `What role does ${cand.relPath} play with respect to: ${question}?`,
              criteria: roleCriteria,
            },
          },
          { ...opts, model, timeoutMs: opts?.timeoutMs ?? 8_000 },
        );
        totalCostUsd += dec.costUsd;
        resolvedModelUsed = dec.model;
        const prob = clamp01(dec.answers.relevant?.noul ?? 0);
        const rawRole = String(dec.answers.match_role?.choice || 'irrelevant').trim() as JevGlobMatchRole;
        const matchRole: JevGlobMatchRole =
          rawRole === 'primary_implementation' || rawRole === 'caller_or_wiring' || rawRole === 'types_or_tests'
            ? rawRole
            : 'irrelevant';
        const conf = typeof dec.answers.relevant?.confidence === 'number'
          ? clamp01(dec.answers.relevant.confidence)
          : clamp01(Math.abs(prob - 0.5) * 2);
        screened.push({
          relPath: cand.relPath,
          path: cand.absPath,
          relevantProb: prob,
          band: classifyConfidenceBand(conf),
          matchRole,
          bytes: cand.bytes,
          latencyMs: dec.latencyMs,
        });
        return;
      }

      const res = await runJevJsonCompletion(
        [
          'You are Jev, a fast System-1 multi-file code/doc screener.',
          'Return ONLY strict JSON: {"relevant":boolean,"prob":0.0..1.0,"match_role":"primary_implementation|caller_or_wiring|types_or_tests|irrelevant","confidence":0.0..1.0}',
        ].join('\n'),
        `FILE: ${cand.relPath}\nQUESTION: ${question}\nCONTENT:\n${content}`,
        opts,
      );
      totalCostUsd += res.costUsd;
      resolvedModelUsed = res.model;
      const prob = typeof res.json.prob === 'number'
        ? clamp01(res.json.prob)
        : (res.json.relevant ? 0.9 : 0.1);
      const rawRole = String(res.json.match_role || (prob >= 0.5 ? 'primary_implementation' : 'irrelevant')).trim() as JevGlobMatchRole;
      const matchRole: JevGlobMatchRole =
        rawRole === 'primary_implementation' || rawRole === 'caller_or_wiring' || rawRole === 'types_or_tests'
          ? rawRole
          : 'irrelevant';
      const conf = clamp01(res.json.confidence, prob);
      screened.push({
        relPath: cand.relPath,
        path: cand.absPath,
        relevantProb: prob,
        band: classifyConfidenceBand(conf),
        matchRole,
        bytes: cand.bytes,
        latencyMs: res.latencyMs || (Date.now() - t0),
      });
    } catch {
      // Non-fatal skip on single-file read or Jev blip so partial hits survive
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
      while (nextIdx < candidates.length) {
        const idx = nextIdx;
        nextIdx += 1;
        await screenOne(candidates[idx]);
      }
    }),
  );

  const ranked = screened
    .filter((h) => h.relevantProb >= minProb && h.matchRole !== 'irrelevant')
    .sort((a, b) => b.relevantProb - a.relevantProb)
    .slice(0, topK);

  const hitBytes = ranked.reduce((acc, h) => acc + h.bytes, 0);
  return {
    ok: true,
    root: dirCheck.resolvedDir,
    glob: globUsed,
    question,
    filesMatched: candidates.length,
    filesScreened: screened.length,
    hitsReturned: ranked.length,
    rawBytesTotal,
    rawBytesAvoided: Math.max(0, rawBytesTotal - hitBytes),
    totalCostUsd: Number(totalCostUsd.toFixed(6)),
    totalLatencyMs: Date.now() - startedAll,
    model: resolvedModelUsed,
    hits: ranked,
  };
}

function resolveBatchCandidateFiles(params: {
  root: string;
  glob?: string;
  paths?: string[];
  queryHint?: string;
  maxFiles: number;
  allowedRoots?: readonly string[];
}): {
  resolvedDir: string;
  globUsed: string;
  candidates: Array<{ absPath: string; relPath: string; bytes: number }>;
} {
  const dirCheck = resolveAllowedJevDir(params.root, params.allowedRoots);
  if (!dirCheck.ok) {
    throw new Error(dirCheck.reason);
  }
  const resolvedDir = dirCheck.resolvedDir;
  const globUsed = (params.glob || '').trim() || '**/*.{ts,tsx,js,jsx,mjs,cjs,py,go,rs,java,cs,c,cpp,h,md,json,html,css}';
  const maxFiles = Math.max(1, Math.min(60, params.maxFiles));

  if (Array.isArray(params.paths) && params.paths.length > 0) {
    const seen = new Set<string>();
    const candidates: Array<{ absPath: string; relPath: string; bytes: number }> = [];
    for (const rawPath of params.paths) {
      if (candidates.length >= maxFiles) break;
      const cleaned = String(rawPath || '').trim();
      if (!cleaned) continue;
      if (JEV_FORBIDDEN_PATH_PATTERNS.some((re) => re.test(cleaned))) {
        throw new Error(`BLOCKED: Path '${cleaned}' is restricted.`);
      }
      const absCandidate = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(resolvedDir, cleaned);
      if (absCandidate !== resolvedDir && !absCandidate.startsWith(`${resolvedDir}${path.sep}`)) {
        throw new Error(`BLOCKED: Path '${cleaned}' escapes root '${resolvedDir}'.`);
      }
      if (!fs.existsSync(absCandidate)) continue;
      let realFile: string;
      try {
        realFile = fs.realpathSync(absCandidate);
      } catch {
        continue;
      }
      if (JEV_FORBIDDEN_PATH_PATTERNS.some((re) => re.test(realFile))) {
        throw new Error(`BLOCKED: Real path '${realFile}' is restricted.`);
      }
      if (realFile !== resolvedDir && !realFile.startsWith(`${resolvedDir}${path.sep}`)) {
        throw new Error(`BLOCKED: Real path '${realFile}' escapes root '${resolvedDir}'.`);
      }
      if (seen.has(realFile)) continue;
      seen.add(realFile);
      const stat = fs.statSync(realFile);
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_GLOB_FILE_BYTES) continue;
      candidates.push({
        absPath: realFile,
        relPath: path.relative(resolvedDir, realFile).replace(/\\/g, '/'),
        bytes: stat.size,
      });
    }
    return { resolvedDir, globUsed: 'explicit_paths', candidates };
  }

  return {
    resolvedDir,
    globUsed,
    candidates: collectGlobCandidates(resolvedDir, globUsed, maxFiles, params.queryHint),
  };
}

export interface JevFilterMatch {
  relPath: string;
  path: string;
  prob: number;
  band: JevConfidenceBand;
  reason: string;
  bytes: number;
  latencyMs: number;
}

export interface JevFilterFilesResult {
  ok: true;
  root: string;
  glob: string;
  predicate: string;
  filesMatched: number;
  filesScreened: number;
  matchesReturned: number;
  matches: JevFilterMatch[];
  totalCostUsd: number;
  totalLatencyMs: number;
  model: string;
}

export async function jevFilterFiles(
  params: {
    root: string;
    glob?: string;
    paths?: string[];
    predicate: string;
    maxFiles?: number;
    minProb?: number;
    maxCharsPerFile?: number;
    concurrency?: number;
    allowedRoots?: readonly string[];
  },
  opts?: JevCallOptions,
): Promise<JevFilterFilesResult> {
  const predicate = String(params.predicate || '').trim();
  if (!predicate) {
    throw new Error('predicate is required for jevFilterFiles');
  }
  const maxFiles = Math.max(1, Math.min(60, Number(params.maxFiles) || 30));
  const minProb = typeof params.minProb === 'number' && Number.isFinite(params.minProb)
    ? clamp01(params.minProb)
    : 0.55;
  const maxCharsPerFile = Math.min(MAX_JEV_FILE_CHARS, Math.max(1000, Number(params.maxCharsPerFile) || 10_000));
  const concurrency = Math.max(1, Math.min(10, Number(params.concurrency) || 6));
  const model = opts?.model?.trim() || getJevModel();
  assertModelAllowed(model);

  const { resolvedDir, globUsed, candidates } = resolveBatchCandidateFiles({
    root: params.root,
    glob: params.glob,
    paths: params.paths,
    queryHint: predicate,
    maxFiles,
    allowedRoots: params.allowedRoots,
  });
  const startedAll = Date.now();

  if (candidates.length === 0) {
    return {
      ok: true,
      root: resolvedDir,
      glob: globUsed,
      predicate,
      filesMatched: 0,
      filesScreened: 0,
      matchesReturned: 0,
      matches: [],
      totalCostUsd: 0,
      totalLatencyMs: 0,
      model,
    };
  }

  let nextIdx = 0;
  let totalCostUsd = 0;
  let resolvedModelUsed = model;
  let screenedCount = 0;
  const matches: JevFilterMatch[] = [];

  const screenOne = async (cand: { absPath: string; relPath: string; bytes: number }) => {
    const t0 = Date.now();
    try {
      const content = (await fsp.readFile(cand.absPath, 'utf8')).slice(0, maxCharsPerFile);
      screenedCount += 1;
      if (!opts?.executor && isTypeSafeJevModel(model)) {
        const dec = await runTypeSafeJevDecisions(
          { file_path: cand.relPath, file_bytes: cand.bytes, content },
          {
            match: {
              type: 'noul',
              instructions: `Does this file satisfy the predicate: ${predicate}`,
              criteria: {
                true: 'Yes — the file clearly satisfies the predicate.',
                false: 'No — the file does not satisfy the predicate.',
              },
            },
          },
          { ...opts, model, timeoutMs: opts?.timeoutMs ?? 8_000 },
        );
        totalCostUsd += dec.costUsd;
        resolvedModelUsed = dec.model;
        const prob = clamp01(dec.answers.match?.noul ?? 0);
        const conf = typeof dec.answers.match?.confidence === 'number'
          ? clamp01(dec.answers.match.confidence)
          : clamp01(Math.abs(prob - 0.5) * 2);
        if (prob >= minProb) {
          matches.push({
            relPath: cand.relPath,
            path: cand.absPath,
            prob,
            band: classifyConfidenceBand(conf),
            reason: `noul=${prob.toFixed(2)}`,
            bytes: cand.bytes,
            latencyMs: dec.latencyMs,
          });
        }
        return;
      }

      const res = await runJevJsonCompletion(
        [
          'You are Jev, a strict declarative boolean file predicate filter.',
          'Return ONLY strict JSON: {"match":boolean,"prob":0.0..1.0,"confidence":0.0..1.0,"reason":"<concise evidence <= 140 chars>"}',
        ].join('\n'),
        `FILE: ${cand.relPath}\nPREDICATE: ${predicate}\nCONTENT:\n${content}`,
        opts,
      );
      totalCostUsd += res.costUsd;
      resolvedModelUsed = res.model;
      const prob = typeof res.json.prob === 'number'
        ? clamp01(res.json.prob)
        : (res.json.match === true ? 0.92 : 0.08);
      const conf = clamp01(res.json.confidence, prob);
      if (prob >= minProb) {
        matches.push({
          relPath: cand.relPath,
          path: cand.absPath,
          prob,
          band: classifyConfidenceBand(conf),
          reason: String(res.json.reason || '').trim().slice(0, 140) || `prob=${prob.toFixed(2)}`,
          bytes: cand.bytes,
          latencyMs: res.latencyMs || (Date.now() - t0),
        });
      }
    } catch {
      // Skip individual read/classification failure so batch survives
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
      while (nextIdx < candidates.length) {
        const idx = nextIdx;
        nextIdx += 1;
        await screenOne(candidates[idx]);
      }
    }),
  );

  matches.sort((a, b) => b.prob - a.prob || a.relPath.localeCompare(b.relPath));

  return {
    ok: true,
    root: resolvedDir,
    glob: globUsed,
    predicate,
    filesMatched: candidates.length,
    filesScreened: screenedCount,
    matchesReturned: matches.length,
    matches,
    totalCostUsd: Number(totalCostUsd.toFixed(6)),
    totalLatencyMs: Date.now() - startedAll,
    model: resolvedModelUsed,
  };
}

export interface JevClassifyBatchItem {
  relPath: string;
  path: string;
  label: string;
  confidence: number;
  band: JevConfidenceBand;
  reason: string;
  bytes: number;
  latencyMs: number;
}

export interface JevClassifyBatchResult {
  ok: true;
  root: string;
  glob: string;
  question: string;
  labels: string[];
  filesMatched: number;
  filesScreened: number;
  byLabel: Record<string, string[]>;
  items: JevClassifyBatchItem[];
  totalCostUsd: number;
  totalLatencyMs: number;
  model: string;
}

export async function jevClassifyBatch(
  params: {
    root: string;
    glob?: string;
    paths?: string[];
    question: string;
    labels: Record<string, string>;
    maxFiles?: number;
    maxCharsPerFile?: number;
    concurrency?: number;
    allowedRoots?: readonly string[];
  },
  opts?: JevCallOptions,
): Promise<JevClassifyBatchResult> {
  const question = String(params.question || '').trim();
  if (!question) {
    throw new Error('question is required for jevClassifyBatch');
  }
  const criteria: Record<string, string> = {};
  for (const [rawKey, rawDesc] of Object.entries(params.labels || {})) {
    const key = rawKey.trim();
    const desc = String(rawDesc || '').trim();
    if (!key || !desc) continue;
    criteria[key] = desc;
  }
  const userKeys = Object.keys(criteria);
  if (userKeys.length < 2 || userKeys.length > 12) {
    throw new Error('labels must define between 2 and 12 non-empty label entries for jevClassifyBatch');
  }
  if (!Object.prototype.hasOwnProperty.call(criteria, 'other')) {
    criteria.other = 'None of the defined labels fit cleanly.';
  }
  const allLabels = Object.keys(criteria);

  const maxFiles = Math.max(1, Math.min(60, Number(params.maxFiles) || 30));
  const maxCharsPerFile = Math.min(MAX_JEV_FILE_CHARS, Math.max(1000, Number(params.maxCharsPerFile) || 10_000));
  const concurrency = Math.max(1, Math.min(10, Number(params.concurrency) || 6));
  const model = opts?.model?.trim() || getJevModel();
  assertModelAllowed(model);

  const { resolvedDir, globUsed, candidates } = resolveBatchCandidateFiles({
    root: params.root,
    glob: params.glob,
    paths: params.paths,
    queryHint: question,
    maxFiles,
    allowedRoots: params.allowedRoots,
  });
  const startedAll = Date.now();

  const byLabel: Record<string, string[]> = {};
  for (const lbl of allLabels) byLabel[lbl] = [];

  if (candidates.length === 0) {
    return {
      ok: true,
      root: resolvedDir,
      glob: globUsed,
      question,
      labels: allLabels,
      filesMatched: 0,
      filesScreened: 0,
      byLabel,
      items: [],
      totalCostUsd: 0,
      totalLatencyMs: 0,
      model,
    };
  }

  let nextIdx = 0;
  let totalCostUsd = 0;
  let resolvedModelUsed = model;
  let screenedCount = 0;
  const items: JevClassifyBatchItem[] = [];

  const classifyOne = async (cand: { absPath: string; relPath: string; bytes: number }) => {
    const t0 = Date.now();
    try {
      const content = (await fsp.readFile(cand.absPath, 'utf8')).slice(0, maxCharsPerFile);
      screenedCount += 1;
      if (!opts?.executor && isTypeSafeJevModel(model)) {
        const dec = await runTypeSafeJevDecisions(
          { file_path: cand.relPath, file_bytes: cand.bytes, content },
          {
            label: {
              type: 'choice',
              instructions: `${question} (${cand.relPath})`,
              criteria,
            },
          },
          { ...opts, model, timeoutMs: opts?.timeoutMs ?? 8_000 },
        );
        totalCostUsd += dec.costUsd;
        resolvedModelUsed = dec.model;
        const rawLabel = String(dec.answers.label?.choice || 'other').trim();
        const label = Object.prototype.hasOwnProperty.call(criteria, rawLabel) ? rawLabel : 'other';
        const conf = clamp01(dec.answers.label?.confidence ?? 0.5);
        items.push({
          relPath: cand.relPath,
          path: cand.absPath,
          label,
          confidence: conf,
          band: classifyConfidenceBand(conf),
          reason: `choice=${label}`,
          bytes: cand.bytes,
          latencyMs: dec.latencyMs,
        });
        return;
      }

      const labelGuide = allLabels.map((k) => `- ${k}: ${criteria[k]}`).join('\n');
      const res = await runJevJsonCompletion(
        [
          'You are Jev, a strict declarative multi-class file classifier.',
          `Pick exactly ONE label from: ${allLabels.join(', ')}.`,
          'Return ONLY strict JSON: {"label":"<one allowed label>","confidence":0.0..1.0,"reason":"<concise rationale <= 140 chars>"}',
        ].join('\n'),
        `FILE: ${cand.relPath}\nQUESTION: ${question}\nLABELS:\n${labelGuide}\nCONTENT:\n${content}`,
        opts,
      );
      totalCostUsd += res.costUsd;
      resolvedModelUsed = res.model;
      const rawLabel = String(res.json.label || 'other').trim();
      const label = Object.prototype.hasOwnProperty.call(criteria, rawLabel) ? rawLabel : 'other';
      const conf = clamp01(res.json.confidence, 0.5);
      items.push({
        relPath: cand.relPath,
        path: cand.absPath,
        label,
        confidence: conf,
        band: classifyConfidenceBand(conf),
        reason: String(res.json.reason || '').trim().slice(0, 140) || `label=${label}`,
        bytes: cand.bytes,
        latencyMs: res.latencyMs || (Date.now() - t0),
      });
    } catch {
      // Skip individual read/classification failure so batch survives
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
      while (nextIdx < candidates.length) {
        const idx = nextIdx;
        nextIdx += 1;
        await classifyOne(candidates[idx]);
      }
    }),
  );

  items.sort((a, b) => a.relPath.localeCompare(b.relPath));
  for (const item of items) {
    byLabel[item.label].push(item.relPath);
  }

  return {
    ok: true,
    root: resolvedDir,
    glob: globUsed,
    question,
    labels: allLabels,
    filesMatched: candidates.length,
    filesScreened: screenedCount,
    byLabel,
    items,
    totalCostUsd: Number(totalCostUsd.toFixed(6)),
    totalLatencyMs: Date.now() - startedAll,
    model: resolvedModelUsed,
  };
}
