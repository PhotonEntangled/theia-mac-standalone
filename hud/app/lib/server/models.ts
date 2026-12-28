import OpenAI from 'openai';
import type { AiProxy } from '../aiProxy';

/**
 * Which model does which job, in one place.
 *
 * Every model call in Jarvis names a role from this table instead of a model
 * id, so moving to a new generation is a change here rather than a hunt through
 * twenty files. Each role can be overridden with an environment variable
 * (JARVIS_MODEL_<ROLE>, e.g. JARVIS_MODEL_VOICE) for testing.
 *
 * Cost is the reason there are several tiers. Per million tokens:
 *
 *   luna   $0.10 in / $0.50 out   sorting, triage, JSON extraction, rewrites
 *   terra  $1    in / $5    out   what people hear and read: voice, writing, vision
 *   sol    $2    in / $10   out   hard problems: escalations, code, deep thinking
 *
 * Cached input is 5% of the input price on all three, so prompts are laid out
 * with the parts that never change (instructions, tool definitions) first and
 * every call carries a prompt_cache_key for its role.
 *
 * Each role also names a fallback on the previous generation. If the new model
 * is refused (an account without access yet, or a parameter it rejects) the
 * call is retried there once, so nobody loses a feature while a rollout settles.
 */

export type Effort = 'none' | 'low' | 'medium' | 'high';

export interface ModelRole {
  id: string;
  effort: Effort;
  /** A previous-generation model reached through Chat Completions. */
  fallback: string;
}

const env = (role: string, fallback: string) =>
  process.env[`JARVIS_MODEL_${role.toUpperCase()}`]?.trim() || fallback;

const OWNER_MODE = process.env.JARVIS_LOCAL_OWNER_MODE === 'true';

const FORBIDDEN_MODEL_RE = /(?:^|[/:\-_])(grok|x-ai|xai|claude|anthropic)(?:$|[/:\-_0-9.])/i;

export function isForbiddenModel(model: string): boolean {
  return FORBIDDEN_MODEL_RE.test(model);
}

export const ALETHEIA_BYOK_MODELS = [
  'qwen/qwen4-35b-a3b',
  'z-ai/glm-5.3-flash',
  'z-ai/glm-5.3-prime',
  'z-ai/glm-5.4',
  'qwen/qwen4-max',
  'xiaomi/mimo-v2.6-pro',
  'google/gemini-3.8-flash',
] as const;

export const MODELS = {
  /** What Aletheia/Jarvis says out loud. Fast first token matters more than depth. */
  voice: {
    id: env('voice', OWNER_MODE ? 'qwen/qwen4-35b-a3b' : 'gpt-6.1-terra'),
    effort: 'none',
    fallback: OWNER_MODE ? 'z-ai/glm-5.3-flash' : 'gpt-4.1-mini',
  },
  /** Quicker spoken replies (Swift tier: Qwen 4 35B in owner mode). */
  voiceSwift: {
    id: env('voice_swift', OWNER_MODE ? 'qwen/qwen4-35b-a3b' : 'gpt-6-luna'),
    effort: 'none',
    fallback: OWNER_MODE ? 'z-ai/glm-5.3-flash' : 'gpt-4.1-mini',
  },
  /** Value tier spoken replies (GLM 5.3 Flash in owner mode). */
  voiceValue: {
    id: env('voice_value', OWNER_MODE ? 'z-ai/glm-5.3-flash' : 'gpt-6-luna'),
    effort: 'none',
    fallback: OWNER_MODE ? 'qwen/qwen4-35b-a3b' : 'gpt-4.1-mini',
  },
  /** Deep/Reasoning spoken replies (Qwen 4 Max in owner mode). */
  voiceDeep: {
    id: env('voice_deep', OWNER_MODE ? 'qwen/qwen4-max' : 'gpt-6.1-terra'),
    effort: 'low',
    fallback: OWNER_MODE ? 'z-ai/glm-5.3-prime' : 'gpt-4.1-mini',
  },
  /** Typed messages. */
  message: {
    id: env('message', OWNER_MODE ? 'qwen/qwen4-35b-a3b' : 'gpt-6.1-terra'),
    effort: 'low',
    fallback: OWNER_MODE ? 'z-ai/glm-5.3-flash' : 'gpt-4.1-mini',
  },
  /** Emails, replies, documents, posts. */
  writing: {
    id: env('writing', OWNER_MODE ? 'qwen/qwen4-35b-a3b' : 'gpt-6.1-terra'),
    effort: 'low',
    fallback: OWNER_MODE ? 'qwen/qwen4-max' : 'gpt-4.1',
  },
  /** Looking at pictures, screens and 3D previews. */
  vision: {
    id: env('vision', OWNER_MODE ? 'qwen/qwen4-max' : 'gpt-6.1-terra'),
    effort: 'low',
    fallback: OWNER_MODE ? 'xiaomi/mimo-v2.6-pro' : 'gpt-4.1',
  },
  /** Cheap and quick: triage, extraction, prompt rewrites, short replies. */
  quick: {
    id: env('quick', OWNER_MODE ? 'z-ai/glm-5.3-flash' : 'gpt-6-luna'),
    effort: 'none',
    fallback: OWNER_MODE ? 'qwen/qwen4-35b-a3b' : 'gpt-4.1-mini',
  },
  /** Pulling facts out of web pages into exact JSON. */
  lookup: {
    id: env('lookup', OWNER_MODE ? 'z-ai/glm-5.3-flash' : 'gpt-6-luna'),
    effort: 'low',
    fallback: OWNER_MODE ? 'qwen/qwen4-35b-a3b' : 'gpt-4.1-mini',
  },
  /** Writing widget code. */
  builder: {
    id: env('builder', OWNER_MODE ? 'qwen/qwen4-max' : 'gpt-6.1-sol'),
    effort: 'low',
    fallback: OWNER_MODE ? 'z-ai/glm-5.3-prime' : 'gpt-4.1',
  },
  /** The coding agent. */
  coder: {
    id: env('coder', OWNER_MODE ? 'qwen/qwen4-max' : 'gpt-6.1-sol'),
    effort: 'medium',
    fallback: OWNER_MODE ? 'z-ai/glm-5.3-prime' : 'gpt-4.1',
  },
  /** The CAD modeler. */
  cad: {
    id: env('cad', OWNER_MODE ? 'qwen/qwen4-max' : 'gpt-6.1-sol'),
    effort: 'high',
    fallback: OWNER_MODE ? 'z-ai/glm-5.3-prime' : 'gpt-4.1',
  },
  /** Hard reasoning escalation. */
  deep: {
    id: env('deep', OWNER_MODE ? 'qwen/qwen4-max' : 'gpt-6.1-sol'),
    effort: 'high',
    fallback: OWNER_MODE ? 'xiaomi/mimo-v2.6-pro' : 'gpt-4.1',
  },
} satisfies Record<string, ModelRole>;

export type RoleName = keyof typeof MODELS;

/** Image models. Flare is quick and suits everyday requests; Sunburst is for detail. */
export const IMAGE_MODELS = {
  fast: process.env.JARVIS_IMAGE_MODEL_FAST?.trim() || 'gpt-image-2.6-flare',
  best: process.env.JARVIS_IMAGE_MODEL_BEST?.trim() || 'gpt-image-2.6-sunburst',
  /** Kept until February 2027, for accounts the 2.6 models refuse. */
  fallback: 'gpt-image-2',
};

/** The agent that works on the computer: precise at clicking, escalates to sol when stuck. */
export const AGENT_MODELS = {
  primary: process.env.JARVIS_AGENT_MODEL?.trim() || (OWNER_MODE ? 'qwen/qwen4-max' : 'gpt-6.1-terra'),
  escalation: process.env.JARVIS_AGENT_ESCALATION_MODEL?.trim() || (OWNER_MODE ? 'z-ai/glm-5.3-prime' : 'gpt-6.1-sol'),
};

/** Dollars per million tokens, for estimating what a task has cost. The account server prices the real thing. */
const PRICES: Record<string, { input: number; cached: number; output: number }> = {
  'gpt-6-luna': { input: 0.1, cached: 0.01, output: 0.5 },
  'gpt-6.1-terra': { input: 1, cached: 0.05, output: 5 },
  'gpt-6.1-sol': { input: 2, cached: 0.1, output: 10 },
  'qwen/qwen4-35b-a3b': { input: 0.024, cached: 0.0012, output: 0.144 },
  'z-ai/glm-5.3-flash': { input: 0.105, cached: 0.02, output: 0.34 },
  'z-ai/glm-5.3-prime': { input: 1.68, cached: 0.336, output: 5.28 },
  'z-ai/glm-5.4': { input: 1.4, cached: 0.14, output: 4.4 },
  'qwen/qwen4-max': { input: 1.425, cached: 0.0713, output: 4.275 },
  'xiaomi/mimo-v2.6-pro': { input: 0.44, cached: 0.044, output: 0.87 },
  'google/gemini-3.8-flash': { input: 0.825, cached: 0.083, output: 4.125 },
};

export function estimateCostUsd(model: string, inputTokens: number, cachedTokens: number, outputTokens: number): number {
  const key = Object.keys(PRICES).filter((k) => model.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  const price = PRICES[key ?? 'gpt-6.1-sol'];
  const cached = Math.min(Math.max(cachedTokens, 0), inputTokens);
  return ((inputTokens - cached) * price.input + cached * price.cached + outputTokens * price.output) / 1_000_000;
}

/** True when an error means "this model or one of its parameters is not available", worth one retry elsewhere. */
export function isModelRefusal(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  if (status === 404) return true;
  if (status !== 400) return false;
  const message = String((error as { message?: string }).message ?? '').toLowerCase();
  return /model|unsupported|not supported|does not exist|unknown parameter|invalid value/.test(message);
}

export interface RespondOptions {
  instructions: string;
  /** Plain text, or Responses input items (for images). */
  input: string | OpenAI.Responses.ResponseInput;
  json?: boolean;
  maxOutputTokens?: number;
  /** Overrides the role's effort for this call. */
  effort?: Effort;
}

export interface RespondResult {
  text: string;
  model: string;
}

/** Converts Responses input into Chat Completions messages, for the fallback path. */
function toChatMessages(instructions: string, input: RespondOptions['input']): OpenAI.Chat.ChatCompletionMessageParam[] {
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [{ role: 'system', content: instructions }];
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input });
    return messages;
  }
  for (const item of input) {
    const message = item as { role?: string; content?: unknown };
    if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'system' && message.role !== 'developer') continue;
    if (typeof message.content === 'string') {
      messages.push({ role: message.role === 'developer' ? 'system' : message.role, content: message.content } as OpenAI.Chat.ChatCompletionMessageParam);
      continue;
    }
    if (!Array.isArray(message.content)) continue;
    const parts: OpenAI.Chat.ChatCompletionContentPart[] = [];
    for (const part of message.content as Array<Record<string, unknown>>) {
      if (part.type === 'input_text' && typeof part.text === 'string') parts.push({ type: 'text', text: part.text });
      if (part.type === 'input_image' && typeof part.image_url === 'string') parts.push({ type: 'image_url', image_url: { url: part.image_url } });
    }
    if (message.role === 'user') messages.push({ role: 'user', content: parts });
    else messages.push({ role: 'system', content: parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n') });
  }
  return messages;
}

/**
 * One non-streaming call for a role. Uses the Responses API on the current
 * model, and falls back to the role's previous-generation model if refused.
 */
export async function respond(proxy: AiProxy, role: RoleName, options: RespondOptions): Promise<RespondResult> {
  const spec: ModelRole = MODELS[role];
  const client = new OpenAI({
    ...proxy,
    timeout: role === 'deep' || role === 'cad' || role === 'coder' ? 240_000 : 120_000,
  });

  // In local owner mode, call OpenAI-compatible Chat Completions directly against
  // Aletheia's BYOK proxy instead of OpenAI's proprietary Responses endpoint.
  if (process.env.JARVIS_LOCAL_OWNER_MODE === 'true') {
    const messages = toChatMessages(options.instructions, options.input);
    const runChat = async (model: string) => {
      const completion = await client.chat.completions.create({
        model,
        messages,
        max_tokens: options.maxOutputTokens ?? 2000,
        ...(options.json ? { response_format: { type: 'json_object' as const } } : {}),
      });
      return { text: completion.choices[0]?.message?.content?.trim() ?? '', model };
    };
    try {
      return await runChat(spec.id);
    } catch (error) {
      if (!isModelRefusal(error) || spec.fallback === spec.id) throw error;
      return await runChat(spec.fallback);
    }
  }
  // JSON mode on the Responses API needs the word "json" in the input messages;
  // the instructions field does not count, and the call is refused with a 400.
  const input: RespondOptions['input'] = !options.json
    ? options.input
    : typeof options.input === 'string'
      ? `${options.input}\n\nReply with a single JSON object.`
      : [...options.input, { role: 'developer', content: 'Reply with a single JSON object.' }];
  try {
    const response = await client.responses.create({
      model: spec.id,
      instructions: options.instructions,
      input,
      reasoning: { effort: options.effort ?? spec.effort },
      max_output_tokens: options.maxOutputTokens ?? 2000,
      store: false,
      prompt_cache_key: `jarvis-${role}`,
      ...(options.json ? { text: { format: { type: 'json_object' as const } } } : {}),
    });
    const text = (response.output_text ?? '').trim();
    if (text) return { text, model: spec.id };
    throw Object.assign(new Error('The model returned nothing.'), { status: 502 });
  } catch (error) {
    if (!isModelRefusal(error) || spec.fallback === spec.id) throw error;
    console.warn(`[models] ${spec.id} refused for ${role}; using ${spec.fallback}.`, (error as Error).message);
  }
  const completion = await client.chat.completions.create({
    model: spec.fallback,
    messages: toChatMessages(options.instructions, options.input),
    max_completion_tokens: options.maxOutputTokens ?? 2000,
    ...(options.json ? { response_format: { type: 'json_object' as const } } : {}),
  });
  return { text: completion.choices[0]?.message?.content?.trim() ?? '', model: spec.fallback };
}
