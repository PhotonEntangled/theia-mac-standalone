/**
 * OpenRouter live model pricing cache, real token cost computation,
 * masked API key helper, and permanent Grok/xAI & Claude/Anthropic hard ban.
 * @module
 */

import fs from 'node:fs';

// ── Permanent Hard Ban: Grok/xAI & Claude/Anthropic ──────────────────

export const BANNED_MODEL_PATTERNS = [
  'x-ai/',
  'x-ai',
  'xai/',
  'xai',
  'grok',
  'supergrok',
  'anthropic/',
  'anthropic',
  'claude',
] as const;

export function isModelBanned(value: string | undefined | null): boolean {
  if (!value) return false;
  const lower = value.trim().toLowerCase();
  return BANNED_MODEL_PATTERNS.some((p) => lower.includes(p));
}

export function assertModelAllowed(value: string | undefined | null): void {
  if (isModelBanned(value)) {
    throw new Error(
      `VETO_BANNED_PROVIDER: '${value}' violates permanent Grok/xAI and Claude/Anthropic ban.`,
    );
  }
}

// ── Safe Env / Key Loader (NEVER logs or exposes full key) ───────────

export function readEnvFileKey(filePath: string, key: string): string {
  try {
    if (!fs.existsSync(filePath)) return '';
    const lines = fs.readFileSync(filePath, 'utf-8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const idx = line.indexOf('=');
      const k = line.slice(0, idx).trim();
      if (k === key) {
        return line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      }
    }
  } catch {
    // ignore
  }
  return '';
}

export function resolveEnvVar(key: string, fallback = ''): string {
  return (
    readEnvFileKey('/srv/aletheia/data/runtime.env', key) ||
    process.env[key]?.trim() ||
    readEnvFileKey('/srv/aletheia/stack/theia-nerve/.env', key) ||
    readEnvFileKey('/srv/aletheia/config/.env', key) ||
    fallback
  );
}

export function getOpenRouterApiKey(): string {
  return resolveEnvVar('OPENROUTER_API_KEY', '');
}

export function getOpenRouterBaseUrl(): string {
  return resolveEnvVar('OPENROUTER_BASE_URL', 'https://openrouter.ai/api/v1').replace(/\/$/, '');
}

export function getMaskedOpenRouterKey(): string {
  const key = getOpenRouterApiKey();
  if (!key) return 'not-configured';
  if (key.length <= 14) return 'sk-or-***';
  const prefix = key.startsWith('sk-or-v1-') ? 'sk-or-v1-' : key.slice(0, 8);
  const suffix = key.slice(-4);
  return `${prefix}...${suffix}`;
}

// ── Live OpenRouter Pricing Cache ────────────────────────────────────

export interface ModelPricing {
  id: string;
  name?: string;
  promptPer1M: number;
  completionPer1M: number;
  contextLength?: number;
  source: 'openrouter-live' | 'fallback';
}

const FALLBACK_PRICING: Record<string, { promptPer1M: number; completionPer1M: number; contextLength: number }> = {
  'deepseek/deepseek-v4.1-flash-1017': { promptPer1M: 0.02, completionPer1M: 0.2, contextLength: 1_050_000 },
  'qwen/qwen4-35b-a3b': { promptPer1M: 0.024, completionPer1M: 0.144, contextLength: 1_048_576 },
  'qwen/qwen4-max': { promptPer1M: 1.425, completionPer1M: 4.275, contextLength: 1_048_576 },
  'z-ai/glm-5.3-prime': { promptPer1M: 1.68, completionPer1M: 5.28, contextLength: 1_048_576 },
  'z-ai/glm-5.3-flash': { promptPer1M: 0.105, completionPer1M: 0.34, contextLength: 1_050_000 },
  'xiaomi/mimo-v2.6-pro': { promptPer1M: 0.44, completionPer1M: 0.87, contextLength: 1_050_000 },
  'minimax/minimax-m3.1-flash': { promptPer1M: 0.15, completionPer1M: 0.6, contextLength: 1_000_000 },
  'qwen/qwen3.8-flash': { promptPer1M: 0.15, completionPer1M: 0.47, contextLength: 1_000_000 },
  'deepseek/deepseek-v4.1-flash': { promptPer1M: 0.0505, completionPer1M: 0.48, contextLength: 1_048_576 },
  'google/gemini-3.8-flash': { promptPer1M: 0.825, completionPer1M: 4.125, contextLength: 1_048_576 },
  'google/gemini-4-hydrogen': { promptPer1M: 1.5, completionPer1M: 7.5, contextLength: 1_048_576 },
  'google/gemini-4-carbon': { promptPer1M: 2.0, completionPer1M: 10.0, contextLength: 1_048_576 },
  'google/gemini-4-neon': { promptPer1M: 3.0, completionPer1M: 15.0, contextLength: 1_048_576 },
  'typesafe/jev-1.14': { promptPer1M: 0.042, completionPer1M: 0, contextLength: 128_000 },
  'typesafe/jev-1.14-20261014': { promptPer1M: 0.042, completionPer1M: 0, contextLength: 128_000 },
};

const pricingCache = new Map<string, ModelPricing>();
let lastPricingFetchMs = 0;
let pricingFetchInFlight: Promise<void> | null = null;
const PRICING_TTL_MS = 6 * 60 * 60 * 1000;

for (const [id, p] of Object.entries(FALLBACK_PRICING)) {
  pricingCache.set(id, { id, ...p, source: 'fallback' });
}

export async function refreshOpenRouterPricing(force = false): Promise<void> {
  if (!force && lastPricingFetchMs > 0 && Date.now() - lastPricingFetchMs < PRICING_TTL_MS) {
    return;
  }
  if (pricingFetchInFlight) return pricingFetchInFlight;

  pricingFetchInFlight = (async () => {
    try {
      const res = await fetch(`${getOpenRouterBaseUrl()}/models`, {
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return;
      const body = (await res.json()) as {
        data?: Array<{
          id?: string;
          name?: string;
          context_length?: number;
          pricing?: { prompt?: string; completion?: string };
        }>;
      };
      if (!Array.isArray(body.data)) return;
      let count = 0;
      for (const m of body.data) {
        if (!m.id || isModelBanned(m.id)) continue;
        const pIn = Number.parseFloat(m.pricing?.prompt ?? '');
        const pOut = Number.parseFloat(m.pricing?.completion ?? '');
        if (!Number.isFinite(pIn) || !Number.isFinite(pOut) || pIn < 0 || pOut < 0) continue;
        pricingCache.set(m.id, {
          id: m.id,
          name: m.name,
          promptPer1M: Number((pIn * 1_000_000).toFixed(6)),
          completionPer1M: Number((pOut * 1_000_000).toFixed(6)),
          contextLength: typeof m.context_length === 'number' ? m.context_length : undefined,
          source: 'openrouter-live',
        });
        count += 1;
      }
      if (count > 0) {
        lastPricingFetchMs = Date.now();
        console.log(`[openrouter-pricing] Cached live pricing for ${count} allowed models`);
      }
    } catch (err) {
      console.warn('[openrouter-pricing] Live pricing fetch failed (using fallback):', (err as Error).message);
    } finally {
      pricingFetchInFlight = null;
    }
  })();

  return pricingFetchInFlight;
}

export function getModelPricing(modelId: string): ModelPricing {
  const exact = pricingCache.get(modelId);
  if (exact) return exact;
  const lower = modelId.toLowerCase();
  if (lower.includes('flash')) {
    return { id: modelId, promptPer1M: 0.15, completionPer1M: 0.5, source: 'fallback' };
  }
  if (lower.includes('neon')) {
    return { id: modelId, promptPer1M: 3.0, completionPer1M: 15.0, source: 'fallback' };
  }
  return { id: modelId, promptPer1M: 2.0, completionPer1M: 10.0, source: 'fallback' };
}

export interface RealTokenUsage {
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  cost: number;
  estimated?: boolean;
}

export function computeRealUsageCost(
  modelId: string,
  usage: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    reasoning_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
    cost?: number;
  },
): RealTokenUsage {
  const promptTokens = Math.max(0, Math.round(usage.prompt_tokens ?? 0));
  const completionTokens = Math.max(0, Math.round(usage.completion_tokens ?? 0));
  const reasoningTokens = Math.max(
    0,
    Math.round(usage.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens ?? 0),
  );
  const totalTokens = Math.max(promptTokens + completionTokens, Math.round(usage.total_tokens ?? 0));

  let cost: number;
  if (typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0) {
    cost = usage.cost;
  } else {
    const pricing = getModelPricing(modelId);
    cost =
      (promptTokens / 1_000_000) * pricing.promptPer1M +
      (completionTokens / 1_000_000) * pricing.completionPer1M;
  }

  return {
    promptTokens,
    completionTokens,
    reasoningTokens,
    totalTokens,
    cost: Number(cost.toFixed(6)),
    estimated: false,
  };
}

void refreshOpenRouterPricing();
