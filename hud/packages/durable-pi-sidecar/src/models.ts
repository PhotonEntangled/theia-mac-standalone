import { createModels, createProvider, type MutableModels } from '@earendil-works/pi-ai/models';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import type { Model, ModelThinkingLevel } from '@earendil-works/pi-ai';

export interface CuratedModelSpec {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export const DEFAULT_CODER_MODEL = 'z-ai/glm-5.3-prime';

export const CURATED_MODELS: readonly CuratedModelSpec[] = [
  {
    id: 'z-ai/glm-5.3-prime',
    name: 'Z.AI GLM 5.3 Prime',
    contextWindow: 202_752,
    maxTokens: 32_768,
    reasoning: true,
    cost: { input: 1.68, output: 5.28, cacheRead: 0.168, cacheWrite: 1.68 },
  },
  {
    id: 'z-ai/glm-5.3-flash',
    name: 'Z.AI GLM 5.3 Flash',
    contextWindow: 202_752,
    maxTokens: 32_768,
    reasoning: true,
    cost: { input: 0.15, output: 0.5, cacheRead: 0.015, cacheWrite: 0.15 },
  },
  {
    id: 'qwen/qwen4-35b-a3b',
    name: 'Qwen 4 35B A3B',
    contextWindow: 262_144,
    maxTokens: 32_768,
    reasoning: true,
    cost: { input: 0.06, output: 0.36, cacheRead: 0.006, cacheWrite: 0.06 },
  },
  {
    id: 'qwen/qwen4-max',
    name: 'Qwen 4 Max',
    contextWindow: 262_144,
    maxTokens: 32_768,
    reasoning: true,
    cost: { input: 1.425, output: 4.275, cacheRead: 0.1425, cacheWrite: 1.425 },
  },
  {
    id: 'xiaomi/mimo-v2.6-pro',
    name: 'Xiaomi MiMo V2.6 Pro',
    contextWindow: 262_144,
    maxTokens: 32_768,
    reasoning: true,
    cost: { input: 0.44, output: 0.87, cacheRead: 0.044, cacheWrite: 0.44 },
  },
  {
    id: 'google/gemini-3.8-flash',
    name: 'Google Gemini 3.8 Flash',
    contextWindow: 1_048_576,
    maxTokens: 65_536,
    reasoning: true,
    cost: { input: 0.825, output: 4.125, cacheRead: 0.083, cacheWrite: 0.825 },
  },
];

export const CURATED_MODEL_IDS = CURATED_MODELS.map((m) => m.id);

const FORBIDDEN_MODEL_RE = /(?:^|[/:\-_])(grok|x-ai|xai|claude|anthropic)(?:$|[/:\-_0-9.])/i;

export function isBannedModel(modelId: string): boolean {
  return FORBIDDEN_MODEL_RE.test(String(modelId || '').trim());
}

export function resolveModelSpec(requested?: string): CuratedModelSpec {
  const clean = String(requested || '').trim();
  if (clean && isBannedModel(clean)) {
    throw new Error(`VETO_BANNED_PROVIDER: "${clean}" is permanently banned.`);
  }
  const exact = CURATED_MODELS.find((m) => m.id === clean);
  if (exact) return exact;
  return CURATED_MODELS[0];
}

export function mapEffortToThinking(effort?: string): ModelThinkingLevel {
  switch (String(effort || '').toLowerCase()) {
    case 'none':
    case 'off':
      return 'off';
    case 'minimal':
      return 'minimal';
    case 'low':
      return 'low';
    case 'high':
      return 'high';
    case 'xhigh':
      return 'xhigh';
    case 'medium':
    default:
      return 'medium';
  }
}

export function normalizeBaseUrl(raw?: string): string {
  const clean = String(raw || '').trim().replace(/\/+$/, '');
  if (!clean) {
    return (process.env.DPI_LLM_BASE_URL || 'http://127.0.0.1:30190/api/aletheia/v1').replace(
      /\/+$/,
      '',
    );
  }
  return clean.endsWith('/v1') ? clean : `${clean}/v1`;
}

export function buildSessionModels(opts: {
  baseUrl?: string;
  apiKey?: string;
}): { models: MutableModels; baseUrl: string } {
  const baseUrl = normalizeBaseUrl(opts.baseUrl);
  const apiKey =
    String(opts.apiKey || '').trim() ||
    process.env.DPI_LLM_API_KEY?.trim() ||
    process.env.ALETHEIA_AUTH_TOKEN?.trim() ||
    process.env.JARVIS_AI_PROXY_SECRET?.trim() ||
    process.env.OPENROUTER_API_KEY?.trim() ||
    'aletheia-local-owner';

  const models = createModels();
  const catalog: Model<'openai-completions'>[] = CURATED_MODELS.map((spec) => ({
    id: spec.id,
    name: spec.name,
    api: 'openai-completions',
    provider: 'openrouter',
    baseUrl,
    reasoning: spec.reasoning,
    input: ['text', 'image'],
    cost: spec.cost,
    contextWindow: spec.contextWindow,
    maxTokens: spec.maxTokens,
    compat: {
      supportsDeveloperRole: false,
      thinkingFormat: 'openrouter',
      supportsStrictMode: true,
      supportsUsageInStreaming: true,
      sendSessionAffinityHeaders: false,
    },
  }));

  models.setProvider(
    createProvider({
      id: 'openrouter',
      name: 'Aletheia OpenRouter Proxy',
      baseUrl,
      auth: {
        apiKey: {
          name: 'Aletheia Proxy Key',
          resolve: async ({ signal }) => {
            signal.throwIfAborted();
            return {
              auth: { apiKey, baseUrl },
              source: 'aletheia-proxy',
            };
          },
        },
      },
      models: catalog,
      api: {
        'openai-completions': openAICompletionsApi(),
      },
    }),
  );

  return { models, baseUrl };
}
