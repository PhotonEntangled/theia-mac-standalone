/**
 * OpenAI-compatible BYOK Proxy Helpers for Jarvis V5 (JARVIS_AI_PROXY).
 *
 * - Maps Jarvis role aliases and model IDs to Aletheia's promoted OpenRouter stack.
 * - Enforces permanent Grok/xAI and Claude/Anthropic veto (HTTP 403 VETO_BANNED_PROVIDER).
 * - Enforces max_tokens >= 16384 where appropriate and never sends reasoning.enabled=false
 *   (or effort='none') to GLM-5.3-Flash.
 * - Integrates with daily/per-run USD spend circuit breakers and theia-dev.jsonl telemetry.
 * @module
 */

import { isGlmFlashModel, isGlmPrimeModel, resolveAgenticTemperature } from './aletheia-harness.js';
import {
  assertModelAllowed,
  getModelPricing,
  isModelBanned,
  resolveEnvVar,
} from './openrouter-pricing.js';

export const DEFAULT_PROXY_TALK_MODEL =
  resolveEnvVar('ALETHEIA_TALK_MODEL', 'qwen/qwen4-35b-a3b') ||
  'qwen/qwen4-35b-a3b';

export const DEFAULT_PROXY_VALUE_MODEL =
  resolveEnvVar('ALETHEIA_VALUE_MODEL', 'z-ai/glm-5.3-flash') || 'z-ai/glm-5.3-flash';

export const DEFAULT_PROXY_DEEP_MODEL =
  resolveEnvVar('ALETHEIA_DEEP_MODEL', 'z-ai/glm-5.3-prime') || 'z-ai/glm-5.3-prime';

export const DEFAULT_PROXY_VISION_MODEL =
  resolveEnvVar('ALETHEIA_VISION_MODEL', 'google/gemini-3.8-flash') || 'google/gemini-3.8-flash';

export const MIN_PROXY_MAX_TOKENS = 16384;

export class VetoBannedProviderError extends Error {
  readonly statusCode = 403;
  readonly code = 'VETO_BANNED_PROVIDER';
  readonly requestedModel: string;

  constructor(requestedModel: string) {
    super(
      `VETO_BANNED_PROVIDER: '${requestedModel}' violates permanent Grok/xAI and Claude/Anthropic ban.`,
    );
    this.name = 'VetoBannedProviderError';
    this.requestedModel = requestedModel;
  }
}

export interface PromotedModelDescriptor {
  id: string;
  object: 'model';
  created: number;
  owned_by: string;
  aletheia_tier: 'talk' | 'value' | 'deep' | 'vision';
  aliases: string[];
  context_length: number;
  pricing: {
    prompt_per_1m_usd: number;
    completion_per_1m_usd: number;
  };
}

export interface ResolvedProxyModel {
  requestedModel: string;
  resolvedModel: string;
  tier: 'talk' | 'value' | 'deep' | 'vision';
  mappedFromAlias: boolean;
}

const ROLE_ALIAS_TO_TIER: Record<string, 'talk' | 'value' | 'deep' | 'vision'> = {
  // Talk / fast / default Jarvis roles
  voice: 'talk',
  voiceswift: 'talk',
  'voice-swift': 'talk',
  quick: 'talk',
  lookup: 'talk',
  talk: 'talk',
  message: 'talk',
  writing: 'talk',
  builder: 'talk',
  coder: 'talk',
  worker: 'talk',
  default: 'talk',
  deepseek: 'talk',
  'deepseek-v4.1-flash-1017': 'talk',
  'qwen4-35b-a3b': 'talk',
  'gpt-6-luna': 'talk',
  'gpt-6.1-terra': 'talk',
  'gpt-4.1': 'talk',
  'gpt-4.1-mini': 'talk',
  'gpt-4.1-nano': 'talk',
  'gpt-4o': 'talk',
  'gpt-4o-mini': 'talk',

  // Value tier
  value: 'value',
  glm: 'value',
  'glm-5.3-flash': 'value',

  // Deep / CAD / heavy reasoning
  deep: 'deep',
  cad: 'deep',
  mimo: 'deep',
  'mimo-v2.6-pro': 'deep',
  'glm-5.3-prime': 'deep',
  'qwen4-max': 'deep',
  'gpt-6.1-sol': 'deep',
  o3: 'deep',
  'o3-mini': 'deep',
  'o4-mini': 'deep',

  // Vision / multimodal
  vision: 'vision',
  multimodal: 'vision',
  gemini: 'vision',
  'gemini-3.8-flash': 'vision',
};

function tierToModel(tier: 'talk' | 'value' | 'deep' | 'vision'): string {
  switch (tier) {
    case 'value':
      return DEFAULT_PROXY_VALUE_MODEL;
    case 'deep':
      return DEFAULT_PROXY_DEEP_MODEL;
    case 'vision':
      return DEFAULT_PROXY_VISION_MODEL;
    case 'talk':
    default:
      return DEFAULT_PROXY_TALK_MODEL;
  }
}

export function hasMultimodalContent(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false;
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    const content = (msg as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      const type = String((part as { type?: unknown }).type ?? '').toLowerCase();
      if (
        type === 'image_url' ||
        type === 'input_image' ||
        type === 'image' ||
        type === 'input_video' ||
        type === 'video_url' ||
        type === 'input_audio'
      ) {
        return true;
      }
    }
  }
  return false;
}

export function inferTierForModelId(modelId: string): 'talk' | 'value' | 'deep' | 'vision' {
  const lower = modelId.trim().toLowerCase();
  if (isGlmFlashModel(lower)) return 'value';
  if (lower.includes('glm-5.3-prime') || lower.includes('qwen4-max') || lower.includes('mimo-v2.6') || lower.includes('mimo')) return 'deep';
  if (lower.includes('gemini')) return 'vision';
  return 'talk';
}

export function resolveProxyModel(
  requestedModel: string | undefined | null,
  messages?: unknown,
): ResolvedProxyModel {
  const raw = typeof requestedModel === 'string' ? requestedModel.trim() : '';

  if (raw && isModelBanned(raw)) {
    throw new VetoBannedProviderError(raw);
  }

  if (!raw) {
    const tier: 'talk' | 'vision' = hasMultimodalContent(messages) ? 'vision' : 'talk';
    const resolved = tierToModel(tier);
    assertModelAllowed(resolved);
    return {
      requestedModel: tier,
      resolvedModel: resolved,
      tier,
      mappedFromAlias: true,
    };
  }

  const lower = raw.toLowerCase();
  const aliasTier = ROLE_ALIAS_TO_TIER[lower];
  if (aliasTier) {
    const resolved = tierToModel(aliasTier);
    assertModelAllowed(resolved);
    return {
      requestedModel: raw,
      resolvedModel: resolved,
      tier: aliasTier,
      mappedFromAlias: true,
    };
  }

  // OpenRouter-qualified model slug (e.g. deepseek/deepseek-v4.1-flash-1017)
  if (raw.includes('/')) {
    assertModelAllowed(raw);
    return {
      requestedModel: raw,
      resolvedModel: raw,
      tier: inferTierForModelId(raw),
      mappedFromAlias: false,
    };
  }

  // Fallback for unknown non-banned short model names: route to multimodal or talk tier
  const fallbackTier: 'talk' | 'vision' = hasMultimodalContent(messages) ? 'vision' : 'talk';
  const resolved = tierToModel(fallbackTier);
  assertModelAllowed(resolved);
  return {
    requestedModel: raw,
    resolvedModel: resolved,
    tier: fallbackTier,
    mappedFromAlias: true,
  };
}

export function getPromotedProxyModels(): PromotedModelDescriptor[] {
  const created = 1764892800; // 2025-12-05T00:00:00Z stable epoch
  const specs: Array<{
    id: string;
    owned_by: string;
    tier: 'talk' | 'value' | 'deep' | 'vision';
    aliases: string[];
  }> = [
    {
      id: DEFAULT_PROXY_TALK_MODEL,
      owned_by: DEFAULT_PROXY_TALK_MODEL.split('/')[0] || 'qwen',
      tier: 'talk',
      aliases: ['talk', 'voice', 'voiceSwift', 'quick', 'lookup', 'message', 'writing', 'builder', 'coder'],
    },
    {
      id: DEFAULT_PROXY_VALUE_MODEL,
      owned_by: 'z-ai',
      tier: 'value',
      aliases: ['value', 'glm'],
    },
    {
      id: DEFAULT_PROXY_DEEP_MODEL,
      owned_by: DEFAULT_PROXY_DEEP_MODEL.split('/')[0] || 'z-ai',
      tier: 'deep',
      aliases: ['deep', 'cad', 'glm-5.3-prime'],
    },
    {
      id: 'qwen/qwen4-max',
      owned_by: 'qwen',
      tier: 'deep',
      aliases: ['audit', 'qwen4-max'],
    },
    {
      id: 'xiaomi/mimo-v2.6-pro',
      owned_by: 'xiaomi',
      tier: 'deep',
      aliases: ['mimo', 'worker'],
    },
    {
      id: DEFAULT_PROXY_VISION_MODEL,
      owned_by: 'google',
      tier: 'vision',
      aliases: ['vision', 'multimodal', 'gemini'],
    },
  ];

  const seen = new Set<string>();
  const models: PromotedModelDescriptor[] = [];

  for (const spec of specs) {
    if (seen.has(spec.id) || isModelBanned(spec.id)) continue;
    seen.add(spec.id);
    const pricing = getModelPricing(spec.id);
    models.push({
      id: spec.id,
      object: 'model',
      created,
      owned_by: spec.owned_by,
      aletheia_tier: spec.tier,
      aliases: spec.aliases,
      context_length: pricing.contextLength ?? 1_048_576,
      pricing: {
        prompt_per_1m_usd: pricing.promptPer1M,
        completion_per_1m_usd: pricing.completionPer1M,
      },
    });
  }

  return models;
}

export function sanitizeProxyReasoning(
  resolvedModel: string,
  rawReasoning: unknown,
  tier?: 'talk' | 'value' | 'deep' | 'vision',
): Record<string, unknown> | undefined {
  const isGlm = isGlmFlashModel(resolvedModel);

  if (isGlm) {
    if (!rawReasoning || typeof rawReasoning !== 'object' || Array.isArray(rawReasoning)) {
      return { effort: 'medium', exclude: true };
    }
    const copy: Record<string, unknown> = { ...(rawReasoning as Record<string, unknown>) };
    // CRITICAL: z-ai/glm-5.3-flash rejects reasoning.enabled=false or effort='none' with HTTP 400.
    if (copy.enabled === false) {
      delete copy.enabled;
    }
    if (typeof copy.effort === 'string' && copy.effort.trim().toLowerCase() === 'none') {
      copy.effort = 'medium';
    }
    if (!copy.effort && copy.max_tokens === undefined) {
      copy.effort = 'medium';
    }
    if (copy.exclude === undefined) {
      copy.exclude = true;
    }
    return copy;
  }

  if (rawReasoning && typeof rawReasoning === 'object' && !Array.isArray(rawReasoning)) {
    return { ...(rawReasoning as Record<string, unknown>) };
  }

  // Keep talk-tier Qwen 4 responsive by default unless caller explicitly asked to reason.
  if (tier === 'talk' && !isGlmPrimeModel(resolvedModel)) {
    return { effort: 'none', exclude: true };
  }

  return undefined;
}

export function buildUpstreamChatPayload(
  rawBody: Record<string, unknown>,
  resolvedModel: string,
  tier: 'talk' | 'value' | 'deep' | 'vision',
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: resolvedModel,
    messages: rawBody.messages,
  };

  // Enforce max_tokens >= 16384 for proxy calls so reasoning/tool turns are never truncated
  const rawMax =
    typeof rawBody.max_tokens === 'number' && Number.isFinite(rawBody.max_tokens)
      ? rawBody.max_tokens
      : typeof rawBody.max_completion_tokens === 'number' &&
          Number.isFinite(rawBody.max_completion_tokens)
        ? rawBody.max_completion_tokens
        : undefined;

  payload.max_tokens = Math.max(Math.round(rawMax ?? MIN_PROXY_MAX_TOKENS), MIN_PROXY_MAX_TOKENS);

  // Forward standard OpenAI chat completion fields cleanly
  const passthroughKeys = [
    'temperature',
    'top_p',
    'n',
    'stop',
    'presence_penalty',
    'frequency_penalty',
    'logit_bias',
    'user',
    'seed',
    'tools',
    'tool_choice',
    'parallel_tool_calls',
    'response_format',
    'logprobs',
    'top_logprobs',
    'modalities',
    'audio',
    'metadata',
  ] as const;

  for (const key of passthroughKeys) {
    if (rawBody[key] !== undefined) {
      payload[key] = rawBody[key];
    }
  }

  if (payload.temperature === undefined) {
    const hasTools = Array.isArray(payload.tools) && payload.tools.length > 0;
    const agenticTemp = resolveAgenticTemperature(resolvedModel, hasTools);
    if (agenticTemp !== undefined) {
      payload.temperature = agenticTemp;
    }
  }

  const sanitizedReasoning = sanitizeProxyReasoning(resolvedModel, rawBody.reasoning, tier);
  if (sanitizedReasoning) {
    payload.reasoning = sanitizedReasoning;
  }

  const isStream = rawBody.stream === true;
  payload.stream = isStream;
  if (isStream) {
    const existingOpts =
      rawBody.stream_options &&
      typeof rawBody.stream_options === 'object' &&
      !Array.isArray(rawBody.stream_options)
        ? (rawBody.stream_options as Record<string, unknown>)
        : {};
    payload.stream_options = {
      ...existingOpts,
      include_usage: true,
    };
  }

  return payload;
}

export function extractToolCallNamesFromResponse(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices)) return [];
  const names: string[] = [];
  for (const choice of choices) {
    if (!choice || typeof choice !== 'object') continue;
    const msg = (choice as { message?: unknown }).message;
    if (!msg || typeof msg !== 'object') continue;
    const toolCalls = (msg as { tool_calls?: unknown }).tool_calls;
    if (!Array.isArray(toolCalls)) continue;
    for (const tc of toolCalls) {
      const fnName = (tc as { function?: { name?: unknown } })?.function?.name;
      if (typeof fnName === 'string' && fnName.trim()) {
        names.push(fnName.trim());
      }
    }
  }
  return names;
}
