import { NextRequest, NextResponse } from 'next/server';
import { modelWire, openAiAuthHeaders, requireAiProxy, type AiProxy } from '../../../lib/aiProxy';
import { MODELS } from '../../../lib/server/models';
import { packOf, packTools, type PackedTool } from '../../../lib/server/toolPacks';
import { buildTheiaSystemPrompt } from '../../../lib/theiaBranding';
import { toChatUsage } from '../../../lib/voiceUsage';
import { messagesHaveImage } from '../../../lib/multimodalFormat';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The thinking half of Jarvis's local voice.
 *
 * Hearing and speaking happen on this computer; the reply is a streamed model
 * call with Jarvis's tools attached, through the same loopback bridge as every
 * other AI call, so the signed-in account pays for it and no key is held here.
 *
 * The voice speaks Chat Completions (messages in, chat chunks out) and that
 * stays the contract with app/lib/localVoice.ts. The current voice model only
 * calls tools through the Responses API, so this route translates both ways:
 * chat messages become Responses input items, and the Responses event stream
 * is re-emitted as chat completion chunks. If the current model is refused, the
 * previous one answers through Chat Completions directly and nothing else
 * notices.
 *
 * The model is fixed on purpose: which model speaks for Jarvis is not something
 * a client gets to choose.
 *
 * Two things keep a reply cheap, and both are dropped for a plain request if
 * the provider refuses them (see `lean`):
 *
 *   - Abilities. Only the everyday ones are sent in full; the rest sit in packs
 *     that are loaded when Jarvis reaches for one (lib/server/toolPacks.ts).
 *   - The cache. The provider bills a twentieth for a conversation it has seen
 *     before, up to a marked point. The note about what is on screen changes
 *     every turn and goes last, so the point is marked just before it.
 */

const MAX_BODY_BYTES = 3_800_000;   // the bridge and the account server both stop at 4 MB
const MAX_OUTPUT_TOKENS = 8192;
const MAX_TEXT_OUTPUT_TOKENS = 16384;

type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
interface ChatToolCall { id: string; type?: string; function: { name: string; arguments: string } }
type ChatMessage =
  | { role: 'system' | 'developer'; content: string }
  | { role: 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
interface ChatTool { type: 'function'; function: { name: string; description?: string; parameters?: unknown } }

interface ChatBody {
  messages?: unknown;
  tools?: unknown;
  /** 'text' for the Message page: the reply is read, not spoken, so it may be longer. */
  mode?: unknown;
  /** 'auto' leaves model choice to JEV; the other values pin the selected voice tier. */
  speed?: unknown;
}

// ── Chat → Responses ────────────────────────────────────────────────────────

const CACHE_POINT = { mode: 'explicit' } as const;

/**
 * When Jarvis opens a pack, the provider records the search and what it loaded
 * as two items in its reply. Sending them back in the same place on later turns
 * keeps the pack open without changing the list of abilities at the top of the
 * request, which is what the cache is keyed on. The app's history does not
 * carry them, so they are remembered here against the call they led to. If they
 * are gone (the app was restarted), the pack is sent open instead: slower to
 * cache, same result.
 */
const searches = new Map<string, unknown[]>();
const MAX_SEARCHES = 400;

function rememberSearch(callId: string, items: unknown[]): void {
  if (!callId || items.length === 0) return;
  searches.set(callId, items);
  while (searches.size > MAX_SEARCHES) searches.delete(searches.keys().next().value as string);
}

/** The packs a remembered search loaded. */
function packsLoadedBy(items: unknown[]): string[] {
  const names: string[] = [];
  for (const item of items as Array<{ type?: string; tools?: Array<{ type?: string; name?: string }> }>) {
    if (item.type !== 'tool_search_output') continue;
    for (const tool of item.tools ?? []) if (tool.type === 'namespace' && tool.name) names.push(tool.name);
  }
  return names;
}

/**
 * Marks the last thing before a trailing note (what is on screen right now) as
 * a cache point. The note is different every turn, so without the mark nothing
 * in the conversation would be read from cache on the next one.
 */
function markBeforeNote(input: unknown[]): void {
  const last = input[input.length - 1] as { role?: string } | undefined;
  if (input.length < 3 || (last?.role !== 'developer' && last?.role !== 'system')) return;
  const at = input.length - 2;
  const item = input[at] as { role?: string; type?: string; content?: unknown; output?: unknown };
  // In a lean request every user message and tool result is already a list of
  // text blocks, so marking one never changes how the same text is written on
  // the next turn, when the mark has moved on.
  const blocks = item.type === 'function_call_output' ? item.output : item.role === 'user' ? item.content : null;
  if (!Array.isArray(blocks)) return;
  const parts = [...(blocks as Array<{ type?: string }>)];
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i].type !== 'input_text') continue;
    parts[i] = { ...parts[i], prompt_cache_breakpoint: CACHE_POINT } as { type?: string };
    input[at] = item.type === 'function_call_output' ? { ...item, output: parts } : { ...item, content: parts };
    return;
  }
}

/** `lean` adds what keeps a reply cheap: the pack each call came from, and the cache point. */
function toInput(messages: ChatMessage[], lean = false, packed?: Set<string>, mustOpen?: Set<string>): unknown[] {
  const input: unknown[] = [];
  const loaded = new Set<string>();
  for (const message of messages) {
    switch (message.role) {
      case 'system':
      case 'developer':
        if (message.content) input.push({ role: lean ? 'developer' : 'system', content: message.content });
        break;
      case 'user':
        if (typeof message.content === 'string') {
          input.push({ role: 'user', content: lean ? [{ type: 'input_text', text: message.content }] : message.content });
        } else {
          input.push({
            role: 'user',
            content: message.content.map((part) =>
              part.type === 'text'
                ? { type: 'input_text', text: part.text }
                : { type: 'input_image', image_url: part.image_url.url, detail: 'auto' },
            ),
          });
        }
        break;
      case 'assistant':
        if (typeof message.content === 'string' && message.content.trim()) {
          input.push({ role: 'assistant', content: message.content });
        }
        for (const call of message.tool_calls ?? []) {
          const pack = packed?.has(call.function.name) ? packOf(call.function.name) : undefined;
          const search = pack ? searches.get(call.id) : undefined;
          if (search) {
            input.push(...search);
            for (const name of packsLoadedBy(search)) loaded.add(name);
          }
          // Called from a pack with no record of it being opened: it has to be sent open.
          if (pack && !loaded.has(pack)) mustOpen?.add(pack);
          input.push({
            type: 'function_call',
            call_id: call.id,
            name: call.function.name,
            ...(pack ? { namespace: pack } : {}),
            arguments: call.function.arguments || '{}',
          });
        }
        break;
      case 'tool':
        input.push({
          type: 'function_call_output',
          call_id: message.tool_call_id,
          output: lean ? [{ type: 'input_text', text: message.content || ' ' }] : message.content ?? '',
        });
        break;
    }
  }
  if (lean) markBeforeNote(input);
  return input;
}

function toTools(tools: ChatTool[]): PackedTool[] {
  return tools
    .filter((tool) => tool?.type === 'function' && tool.function?.name)
    .map((tool) => ({
      type: 'function',
      name: tool.function.name,
      description: tool.function.description ?? '',
      parameters: tool.function.parameters ?? { type: 'object', properties: {} },
      strict: false,
    }));
}

const VOICE_ALWAYS_PACKS = new Set(['jarvis_widgets', 'jarvis_computer', 'jarvis_memory_files']);
const VOICE_PACK_TRIGGERS: ReadonlyArray<{ pack: string; re: RegExp }> = [
  {
    pack: 'jarvis_appearance',
    re: /\b(theme|color|colour|persona|voice|fullscreen|desktop mode|ambient|lock|present|slide|briefing|hologram|xray|x-ray)\b/i,
  },
  {
    pack: 'jarvis_projects',
    re: /\b(project|cad|3d|stl|step|model|pdf|datasheet|part|order)\b/i,
  },
  {
    pack: 'jarvis_machines',
    re: /\b(print|printer|bambu|filament|slice|workshop|3d)\b/i,
  },
  {
    pack: 'jarvis_connected_apps',
    re: /\b(email|gmail|inbox|mail|draft|reply|compose|calendar|schedule|event|meeting|skill|app)\b/i,
  },
  {
    pack: 'jarvis_home_and_places',
    re: /\b(home assistant|light|lamp|switch|thermostat|climate|room|map|route|direction|navigate|place|automation|routine)\b/i,
  },
];

function extractLastUserText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== 'user') continue;
    if (typeof msg.content === 'string') return msg.content;
    return msg.content.map((part) => (part.type === 'text' ? part.text : '')).join(' ');
  }
  return '';
}

/**
 * Trims unmentioned niche tool packs and trims oversized descriptions on spoken
 * voice turns so prompt size stays compact without losing any live capability.
 */
function filterVoiceModeTools(tools: ChatTool[], messages: ChatMessage[]): ChatTool[] {
  const usedTools = new Set<string>();
  for (const msg of messages) {
    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls)) {
      for (const call of msg.tool_calls) {
        if (call?.function?.name) usedTools.add(call.function.name);
      }
    }
  }
  const lastUserText = extractLastUserText(messages);
  const enabledPacks = new Set(VOICE_ALWAYS_PACKS);
  for (const entry of VOICE_PACK_TRIGGERS) {
    if (entry.re.test(lastUserText)) enabledPacks.add(entry.pack);
  }

  return tools
    .filter((tool) => {
      const name = tool?.function?.name;
      if (!name) return false;
      if (name.startsWith('aletheia_') || name.startsWith('studio_') || usedTools.has(name)) {
        return true;
      }
      const pack = packOf(name);
      return !pack || enabledPacks.has(pack);
    })
    .map((tool) => {
      const desc = tool.function.description;
      if (typeof desc === 'string' && desc.length > 320) {
        return {
          ...tool,
          function: {
            ...tool.function,
            description: `${desc.slice(0, 317).trimEnd()}...`,
          },
        };
      }
      return tool;
    });
}

/**
 * Set when the provider refuses a lean request, so the replies that follow go
 * out plain instead of each paying for a refusal first. Tried again later.
 */
let leanRefusedUntil = 0;
let leanRefusals = 0;
const leanAllowed = () => process.env.JARVIS_LEAN_REPLIES !== 'off' && Date.now() >= leanRefusedUntil;

// ── Responses → chat chunks ─────────────────────────────────────────────────

const encoder = new TextEncoder();
const chunk = (payload: unknown) => encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
const delta = (d: Record<string, unknown>, finish: string | null = null) =>
  chunk({ object: 'chat.completion.chunk', choices: [{ index: 0, delta: d, finish_reason: finish }] });

interface ResponsesEvent {
  type?: string;
  delta?: string;
  item_id?: string;
  output_index?: number;
  item?: { type?: string; id?: string; call_id?: string; name?: string; arguments?: string };
  response?: { error?: { message?: string } | null; incomplete_details?: { reason?: string } | null; usage?: unknown };
  message?: string;
}

/** Re-shapes a Responses event stream into the chat chunks the voice reads. */
function translate(upstream: ReadableStream<Uint8Array>, known?: Set<string>): ReadableStream<Uint8Array> {
  // An ability loaded from a pack should come back under its own name. If the
  // provider ever qualifies it with the pack ("widgets.build_widget"), the app
  // would not recognise it, so the pack is taken back off.
  const plainName = (name: string): string => {
    if (!known || known.has(name)) return name;
    const tail = name.split(/[.:/]|__/).pop() ?? name;
    return known.has(tail) ? tail : name;
  };
  const reader = upstream.getReader();
  const decoder = new TextDecoder();
  const slots = new Map<string, number>();       // item id → tool call index
  const streamedArgs = new Set<number>();
  let nextSlot = 0;
  let sawTool = false;
  let buffered = '';
  let finished = false;
  let pendingSearch: unknown[] = [];

  const slotFor = (event: ResponsesEvent): number | undefined => {
    const id = event.item_id || event.item?.id;
    return id ? slots.get(id) : undefined;
  };

  let emitted = 0;
  const send = (out: ReadableStreamDefaultController<Uint8Array>, bytes: Uint8Array) => {
    emitted++;
    out.enqueue(bytes);
  };

  // The counts the reply ended with (A68), passed on in the shape the older
  // request form ends with (a last chunk with no choices), so the voice reads
  // one shape whichever form answered.
  const sendUsage = (event: ResponsesEvent, out: ReadableStreamDefaultController<Uint8Array>) => {
    const usage = toChatUsage(event.response?.usage);
    if (usage) send(out, chunk({ object: 'chat.completion.chunk', choices: [], usage }));
  };

  const handle = (event: ResponsesEvent, out: ReadableStreamDefaultController<Uint8Array>) => {
    switch (event.type) {
      case 'response.output_text.delta':
        if (event.delta) send(out, delta({ content: event.delta }));
        break;
      case 'response.output_item.added':
        if (event.item?.type === 'function_call' && event.item.id) {
          // The first call after a search is the one the search was for.
          if (pendingSearch.length && event.item.call_id) {
            rememberSearch(event.item.call_id, pendingSearch);
            pendingSearch = [];
          }
          const slot = nextSlot++;
          slots.set(event.item.id, slot);
          sawTool = true;
          send(out, delta({
            tool_calls: [{ index: slot, id: event.item.call_id, type: 'function', function: { name: plainName(event.item.name ?? ''), arguments: '' } }],
          }));
        }
        break;
      case 'response.function_call_arguments.delta': {
        const slot = slotFor(event);
        if (slot !== undefined && event.delta) {
          streamedArgs.add(slot);
          send(out, delta({ tool_calls: [{ index: slot, function: { arguments: event.delta } }] }));
        }
        break;
      }
      case 'response.output_item.done': {
        if (event.item?.type === 'tool_search_call' || event.item?.type === 'tool_search_output') {
          const { id: _id, ...kept } = event.item as Record<string, unknown>;
          void _id;
          pendingSearch.push(kept);
          break;
        }
        // Some calls arrive whole, with no argument deltas.
        const slot = event.item?.type === 'function_call' ? slotFor(event) : undefined;
        if (slot !== undefined && !streamedArgs.has(slot) && event.item?.arguments) {
          send(out, delta({ tool_calls: [{ index: slot, function: { arguments: event.item.arguments } }] }));
        }
        break;
      }
      case 'response.completed':
      case 'response.incomplete':
        finished = true;
        send(out, delta({}, sawTool ? 'tool_calls' : event.type === 'response.incomplete' ? 'length' : 'stop'));
        sendUsage(event, out);
        break;
      case 'response.failed':
      case 'error': {
        finished = true;
        const message = event.response?.error?.message ?? event.message ?? 'Jarvis could not finish that reply.';
        send(out, chunk({ error: { message } }));
        // A reply that failed part-way may still have been counted.
        sendUsage(event, out);
        break;
      }
    }
  };

  return new ReadableStream<Uint8Array>({
    // A pull must enqueue something or the stream is never pulled again, so
    // keep reading upstream until at least one chunk has gone out.
    async pull(out) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            if (!finished) out.enqueue(delta({}, sawTool ? 'tool_calls' : 'stop'));
            out.enqueue(encoder.encode('data: [DONE]\n\n'));
            out.close();
            return;
          }
          const before = emitted;
          buffered += decoder.decode(value, { stream: true });
          let newline: number;
          while ((newline = buffered.indexOf('\n')) >= 0) {
            const line = buffered.slice(0, newline).trim();
            buffered = buffered.slice(newline + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (!data || data === '[DONE]') continue;
            try {
              handle(JSON.parse(data) as ResponsesEvent, out);
            } catch {
              // A malformed line is skipped; the next one may still be good.
            }
          }
          if (emitted !== before) return;
        }
      } catch (error) {
        out.error(error);
      }
    },
    cancel(reason) {
      void reader.cancel(reason);
    },
  });
}

// ── Upstream calls ──────────────────────────────────────────────────────────

/**
 * Why the upstream said no. `extra` carries the account server's own reason for
 * a limit or paywall (`reason`, `upgrade_url`, `resets_at`) so the window can
 * show the right card; it is empty for any other failure.
 */
async function errorDetail(upstream: Response): Promise<{ message: string; extra: Record<string, string> }> {
  const detail = (await upstream.json().catch(() => null)) as
    | { error?: { message?: string } | string; message?: string; [key: string]: unknown }
    | null;
  const message =
    (typeof detail?.error === 'string' ? detail.error : detail?.error?.message) ??
    detail?.message ??
    `The AI service returned an error (HTTP ${upstream.status}).`;
  const extra: Record<string, string> = {};
  for (const key of ['reason', 'upgrade_url', 'resets_at']) {
    const value = detail?.[key];
    if (typeof value === 'string') extra[key] = value;
  }
  return { message, extra };
}

function post(proxy: AiProxy, path: string, payload: string, signal: AbortSignal): Promise<Response> {
  return fetch(`${proxy.baseURL}/${path}`, {
    method: 'POST',
    headers: openAiAuthHeaders(proxy.apiKey),
    body: payload,
    signal,
    cache: 'no-store',
  });
}

const streamHeaders = { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' };

export async function POST(request: NextRequest) {
  const access = requireAiProxy();
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  let body: ChatBody;
  try {
    body = (await request.json()) as ChatBody;
  } catch {
    return NextResponse.json({ error: 'That request could not be read.' }, { status: 400 });
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return NextResponse.json({ error: 'There is nothing to reply to.' }, { status: 400 });
  }
  const messages = body.messages as ChatMessage[];
  const tools = Array.isArray(body.tools) ? (body.tools as ChatTool[]) : [];
  const typed = body.mode === 'text';
  const autoTier = !typed && body.speed === 'auto';
  const swift = !typed && body.speed === 'swift';
  const valueTier = !typed && body.speed === 'value';
  const deepTier = !typed && body.speed === 'reasoning';
  const spec = typed
    ? MODELS.message
    : autoTier
      ? MODELS.voice
      : valueTier
        ? MODELS.voiceValue
        : deepTier && process.env.JARVIS_LOCAL_OWNER_MODE === 'true'
          ? MODELS.voiceDeep
          : swift
            ? MODELS.voiceSwift
            : MODELS.voice;

  // In local owner mode, route directly to Aletheia's OpenAI-compatible BYOK
  // /chat/completions proxy (DeepSeek/GLM/MiMo), skipping OpenAI's /responses API.
  if (process.env.JARVIS_LOCAL_OWNER_MODE === 'true') {
    const useFallback = body.speed === 'fallback';
    const forceDeep = body.speed === 'reasoning';
    const hasSystem = messages.some((m) => m.role === 'system' || m.role === 'developer');
    const ownerMessages: ChatMessage[] = hasSystem
      ? messages
      : [{ role: 'system', content: buildTheiaSystemPrompt(typed ? 'text' : 'voice') }, ...messages];
    const hasImages = messagesHaveImage(ownerMessages);
    const ownerSpec = useFallback
      ? { id: MODELS.deep.fallback, effort: 'low' as const }
      : hasImages
        ? MODELS.vision
        : forceDeep
          ? MODELS.voiceDeep
          : spec;
    const omitModelForAuto =
      !useFallback && !hasImages && !forceDeep && (autoTier || (typed && (!body.speed || body.speed === 'auto')));
    const activeTools = typed ? tools : filterVoiceModeTools(tools, messages);
    const reasoning = !omitModelForAuto
      ? ownerSpec.effort === 'none' && !/glm-5\.3-flash/i.test(ownerSpec.id)
        ? { effort: 'none', exclude: true }
        : ownerSpec.effort !== 'none'
          ? { effort: ownerSpec.effort }
          : undefined
      : undefined;
    const direct = JSON.stringify({
      ...(omitModelForAuto ? {} : { model: ownerSpec.id }),
      messages: ownerMessages,
      ...(activeTools.length > 0 ? { tools: activeTools, tool_choice: 'auto' } : {}),
      ...(reasoning ? { reasoning } : {}),
      max_tokens: typed ? MAX_TEXT_OUTPUT_TOKENS : MAX_OUTPUT_TOKENS,
      stream: true,
      temperature: 0.7,
    });
    if (direct.length > MAX_BODY_BYTES) {
      return NextResponse.json({ error: 'That conversation is too large to send.' }, { status: 413 });
    }
    let directUpstream: Response;
    try {
      directUpstream = await post(access.proxy, modelWire(access.proxy.baseURL, 'chat').path, direct, request.signal);
    } catch {
      return NextResponse.json({ error: 'Could not reach the Aletheia AI proxy.' }, { status: 502 });
    }
    if (!directUpstream.ok || !directUpstream.body) {
      const detail = await errorDetail(directUpstream);
      return NextResponse.json({ error: detail.message, ...detail.extra }, { status: directUpstream.status || 502 });
    }
    const headers: Record<string, string> = { ...streamHeaders };
    const upstreamModel = directUpstream.headers.get('X-Aletheia-Model');
    const upstreamTier = directUpstream.headers.get('X-Aletheia-Tier');
    const upstreamJevChoice = directUpstream.headers.get('X-Aletheia-Jev-Choice');
    const upstreamJevConf = directUpstream.headers.get('X-Aletheia-Jev-Confidence');
    if (upstreamModel) headers['X-Aletheia-Model'] = upstreamModel;
    if (upstreamTier) headers['X-Aletheia-Tier'] = upstreamTier;
    if (upstreamJevChoice) headers['X-Aletheia-Jev-Choice'] = upstreamJevChoice;
    if (upstreamJevConf) headers['X-Aletheia-Jev-Confidence'] = upstreamJevConf;
    return new Response(directUpstream.body, { status: 200, headers });
  }

  // Instructions and tools first and in a stable order, so they are served from cache.
  const flat = toTools(tools);
  const known = new Set(flat.map((tool) => tool.name));
  const build = (lean: boolean) => {
    // A pack this conversation has already used is sent open, so the calls in
    // the history still have something to refer to.
    const packs = lean ? packTools(flat) : null;
    const mustOpen = new Set<string>();
    const input = toInput(messages, lean, packs?.packed, mustOpen);
    const sent = packs
      ? packs.tools.map((entry) => {
          const ns = entry as { type?: string; name?: string; tools?: Array<PackedTool & { defer_loading?: boolean }> };
          if (ns.type !== 'namespace' || !ns.name || !mustOpen.has(ns.name)) return entry;
          return { ...ns, tools: ns.tools?.map((tool) => ({ ...tool, defer_loading: false })) };
        })
      : flat;
    return JSON.stringify({
      ...(autoTier ? {} : { model: spec.id }),
      input,
      ...(flat.length > 0 ? { tools: sent, tool_choice: 'auto', parallel_tool_calls: true } : {}),
      reasoning: { effort: spec.effort },
      max_output_tokens: typed ? MAX_TEXT_OUTPUT_TOKENS : MAX_OUTPUT_TOKENS,
      store: false,
      stream: true,
      prompt_cache_key: typed ? 'jarvis-message' : autoTier ? 'jarvis-voice-auto' : swift ? 'jarvis-voice-swift' : 'jarvis-voice',
    });
  };
  // In development, ?lean=force tries the lean form even after a refusal, and
  // every answer says in a header which form was sent and why.
  const forced = process.env.NODE_ENV !== 'production' && request.nextUrl?.searchParams.get('lean') === 'force';
  const lean = forced || leanAllowed();
  let form = lean ? 'lean' : 'plain';
  const answer = (body: ReadableStream<Uint8Array>) =>
    new Response(body, { status: 200, headers: { ...streamHeaders, 'X-Jarvis-Reply-Form': form.replace(/[^\x20-\x7e]/g, ' ').slice(0, 400) } });
  const current = build(lean);
  if (current.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'That conversation is too large to send.' }, { status: 413 });
  }

  const isRefusal = (status: number, text: string) =>
    status === 404 ||
    (status === 400 && /model|unsupported|not supported|does not exist|unknown parameter|invalid value/i.test(text));

  let upstream: Response;
  try {
    upstream = await post(access.proxy, modelWire(access.proxy.baseURL, 'responses').path, current, request.signal);
  } catch {
    return NextResponse.json({ error: 'Could not reach the AI service.' }, { status: 502 });
  }
  if (upstream.ok && upstream.body) return answer(translate(upstream.body, known));

  let failure = await errorDetail(upstream);
  let message = failure.message;
  if (lean && upstream.status === 400) {
    // The provider would not take the lean form. Send the same reply plain, and
    // keep doing that for a while. Nothing the user asked for changes.
    console.warn(`[voice] The lean request was refused (${message}); sending it plain.`);
    // A quarter of an hour the first time, in case it was a passing fault; after
    // that it is not passing, and the rest of this run stays plain.
    leanRefusals += 1;
    leanRefusedUntil = leanRefusals > 1 ? Number.MAX_SAFE_INTEGER : Date.now() + 15 * 60_000;
    form = `plain (lean refused: ${message})`;
    const plain = build(false);
    if (plain.length > MAX_BODY_BYTES) {
      return NextResponse.json({ error: 'That conversation is too large to send.' }, { status: 413 });
    }
    try {
      upstream = await post(access.proxy, modelWire(access.proxy.baseURL, 'responses').path, plain, request.signal);
    } catch {
      return NextResponse.json({ error: 'Could not reach the AI service.' }, { status: 502 });
    }
    if (upstream.ok && upstream.body) return answer(translate(upstream.body, known));
    failure = await errorDetail(upstream);
    message = failure.message;
  }

  // Refusals worth retrying on the previous model: the model or a parameter is
  // unavailable to this account. Limits and paywalls (402, 429, 503) are not.
  const refused = isRefusal(upstream.status, message);
  if (!refused) return NextResponse.json({ error: message, ...failure.extra }, { status: upstream.status || 502 });
  console.warn(`[voice] ${spec.id} refused (${upstream.status}: ${message}); answering with ${spec.fallback}.`);

  const legacy = JSON.stringify({
    model: spec.fallback,
    messages,
    ...(tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
    stream: true,
    stream_options: { include_usage: true },
    temperature: 0.7,
  });
  try {
    upstream = await post(access.proxy, modelWire(access.proxy.baseURL, 'chat').path, legacy, request.signal);
  } catch {
    return NextResponse.json({ error: 'Could not reach the AI service.' }, { status: 502 });
  }
  if (!upstream.ok || !upstream.body) {
    const last = await errorDetail(upstream);
    return NextResponse.json({ error: last.message, ...last.extra }, { status: upstream.status || 502 });
  }
  return new Response(upstream.body, { status: 200, headers: streamHeaders });
}
