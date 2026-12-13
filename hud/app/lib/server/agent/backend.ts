import OpenAI from 'openai';
import type { AiProxy } from '@/app/lib/aiProxy';

/**
 * The model side of the agent, behind an interface so the engine does not care
 * who runs the reasoning. A session is started once, then fed tool results
 * until the model stops asking for tools.
 *
 * ResponsesBackend is the one in use. OpenAI's managed Agents API has the same
 * shape (function tools surface as `requires_action`, results go back as
 * `tool_result` events) and can slot in here once the account proxy forwards
 * `agents/*` and bills a session rather than a request.
 */

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  callId: string;
  name: string;
  /** Raw JSON from the model. Parsed and validated by the engine. */
  arguments: string;
}

export interface TurnResult {
  text: string;
  /** The model's own summary of its reasoning for this turn, when the provider gives one. */
  reasoning: string;
  toolCalls: ToolCall[];
  inputTokens: number;
  outputTokens: number;
  /** Input tokens that were read from the provider's cache. */
  cachedTokens: number;
}

export type TurnInput =
  | { kind: 'message'; text: string }
  /** `note` is a word from the engine that rides along with the results (for example, that the task is near its limit). */
  | { kind: 'tool_results'; results: { callId: string; output: string }[]; note?: string };

export interface AgentSession {
  send(input: TurnInput, signal: AbortSignal): Promise<TurnResult>;
}

export interface SessionOptions {
  model: string;
  instructions: string;
  tools: ToolSpec[];
  reasoningEffort: 'minimal' | 'low' | 'medium' | 'high';
  /** Ties the provider's records to a user without sending who they are. */
  safetyIdentifier: string;
}

export interface AgentBackend {
  readonly name: string;
  startSession(options: SessionOptions): AgentSession;
}

export class ResponsesBackend implements AgentBackend {
  readonly name = 'openai-responses';
  private client: OpenAI;

  constructor(proxy: AiProxy) {
    this.client = new OpenAI({ ...proxy, maxRetries: 1, timeout: 90_000 });
  }

  /** Set once the provider refuses reasoning summaries, so later calls do not ask again. */
  private static summariesRefused = false;
  /** Set if the provider refuses the cache-friendly layout, so sessions after that use the plain one. */
  private static plainLayout = false;

  startSession(options: SessionOptions): AgentSession {
    const client = this.client;
    let previousId: string | null = null;
    const tools = options.tools.map((t) => ({
      type: 'function' as const,
      name: t.name,
      description: t.description,
      parameters: t.parameters,
      strict: false,
    }));

    // The instructions open the conversation as its first message, marked as a
    // cache point: the provider then bills the tools and instructions at the
    // cached rate on every later step and for every other task, instead of in
    // full. They are sent once; the conversation the provider keeps carries them.
    let lean = !ResponsesBackend.plainLayout;

    return {
      async send(input, signal) {
        const turn: unknown[] =
          input.kind === 'message'
            ? [{ role: 'user', content: input.text }]
            : [
                ...input.results.map((r) => ({ type: 'function_call_output', call_id: r.callId, output: r.output })),
                ...(input.note ? [{ role: 'developer', content: input.note }] : []),
              ];
        const opening = lean && !previousId
          ? [{ role: 'developer', content: [{ type: 'input_text', text: options.instructions, prompt_cache_breakpoint: { mode: 'explicit' } }] }]
          : [];
        const request = (withSummary: boolean) => ({
          model: options.model,
          ...(lean ? {} : { instructions: options.instructions }),
          input: [...opening, ...turn],
          tools,
          // Look-ups that do not depend on each other come back in one step instead of one each.
          parallel_tool_calls: true,
          // The summary is what the debug terminal shows as the agent's thinking.
          reasoning: withSummary ? { effort: options.reasoningEffort, summary: 'auto' } : { effort: options.reasoningEffort },
          safety_identifier: options.safetyIdentifier,
          prompt_cache_key: 'jarvis-agent',
          ...(previousId ? { previous_response_id: previousId } : {}),
        });
        const create = async (withSummary: boolean) => {
          try {
            return await client.responses.create(request(withSummary) as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming, { signal });
          } catch (err) {
            // Only the very first call can fall back: after that the conversation already has its opening.
            const status = (err as { status?: number } | null)?.status;
            const message = err instanceof Error ? err.message : String(err);
            if (!lean || previousId || status !== 400 || signal.aborted || /summar/i.test(message)) throw err;
            console.warn(`[agent] The cache-friendly layout was refused (${message}); using the plain one.`);
            ResponsesBackend.plainLayout = true;
            lean = false;
            return client.responses.create(request(withSummary) as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming, { signal });
          }
        };
        let response: Awaited<ReturnType<typeof create>>;
        if (ResponsesBackend.summariesRefused) {
          response = await create(false);
        } else {
          try {
            response = await create(true);
          } catch (err) {
            // Some accounts and proxies do not allow reasoning summaries; carry on without them.
            const message = err instanceof Error ? err.message : String(err);
            if (signal.aborted || !/summar/i.test(message)) throw err;
            ResponsesBackend.summariesRefused = true;
            response = await create(false);
          }
        }
        previousId = response.id;
        const toolCalls: ToolCall[] = [];
        const reasoning: string[] = [];
        for (const item of response.output) {
          if (item.type === 'function_call') toolCalls.push({ callId: item.call_id, name: item.name, arguments: item.arguments });
          if (item.type === 'reasoning') {
            for (const part of item.summary ?? []) if (part.text?.trim()) reasoning.push(part.text.trim());
          }
        }
        return {
          text: response.output_text ?? '',
          reasoning: reasoning.join(' '),
          toolCalls,
          inputTokens: response.usage?.input_tokens ?? 0,
          outputTokens: response.usage?.output_tokens ?? 0,
          cachedTokens: response.usage?.input_tokens_details?.cached_tokens ?? 0,
        };
      },
    };
  }
}
