'use client';

/**
 * Typed conversations with Jarvis.
 *
 * The same Jarvis as the voice: the same persona, the same tools run through
 * the same wrapper, the same live context (what is on screen, what he
 * remembers), billed the same way. Only the ends differ: the words come from a
 * keyboard and the reply is shown instead of spoken.
 *
 * This is a module, not a component, so a reply keeps going when the user
 * leaves the Message page, and the mini box on the core and the full page
 * show the same conversations.
 *
 * Conversations are kept on this computer by /api/message, one file each.
 */

import { getMemoryAccountId } from '../functions';
import { hydrateHudFromSpine, liveContext, logTurn, priorConversation } from '../liveContext';
import { outOfRounds, outOfRoundsLine } from '../roundBudget';
import { isProviderStreamFault, isUnfulfilledActionClaim, parseToolArgumentsSafe } from '../voiceGuard';
import { resolveToolSource, type ToolIcon } from '../../components/fx/ToolActivity';
import { beginTextTool, setMessageSink, whenTextBridge } from './bridge';
import { computeLocalRollback } from './rollback';
import type { ComposerSendPayload, UserMessageAttachment } from '../multimodalFormat';

// ── Shapes ──────────────────────────────────────────────────────────────────

type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ActionItem {
  id: string;
  kind: 'action';
  tool: string;
  title: string;
  verb: string;
  icon: ToolIcon;
  /** The gist of what was asked of the tool: the search, the command, the task. */
  summary?: string;
  state: 'running' | 'ok' | 'failed';
  error?: string;
  at: number;
  ms?: number;
  /** Widgets this step put on the home screen. */
  widgets?: number;
  /** A page this step wanted to open; offered as a button rather than taken. */
  page?: Record<string, unknown>;
}

export type MessageItem =
  | { id: string; kind: 'user'; text: string; attachments?: UserMessageAttachment[]; at: number }
  | { id: string; kind: 'jarvis'; text: string; at: number; streaming?: boolean }
  | ActionItem
  | { id: string; kind: 'coding'; session: string; at: number }
  | { id: string; kind: 'error'; text: string; at: number };

export interface Conversation {
  id: string;
  title: string;
  /** False until the summary title has been written (or the user renamed it). */
  titled: boolean;
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
  items: MessageItem[];
  history: ChatMessage[];
}

export interface ConversationSummary {
  id: string;
  title: string;
  pinned?: boolean;
  updatedAt: number;
  preview: string;
}

const MAX_TOOL_RESULT_CHARS = 24_000;
const KEEP_MESSAGES = 70;
const KEEP_IMAGES = 4;
const NEW_TITLE = 'New message';

const TEXT_MODE =
  'This conversation is typed, not spoken. The user is reading your replies on the Message page inside Jarvis, and nothing you write here is read aloud. ' +
  'So ignore any instruction above about speaking out loud, short spoken sentences or avoiding markdown: write for the eye. ' +
  'Be direct and as long as the answer needs; use markdown where it helps (short lists, **bold**, `code`, fenced code blocks with a language). Keep your character. ' +
  'What the user typed is exactly what they meant; there is no speech recognition to allow for. ' +
  'Each tool you call is shown to the user as a live step in the conversation, so do not narrate that you are about to call something; act, then say what came of it. ' +
  'Everything you can do by voice you can do here, with the same tools. Coding and modeling sessions appear inside this conversation with their steps, changed files and any question that needs the user\'s OK; do not send the user to the home screen for them. ' +
  'Widgets you open still appear on the home screen; say so in a few words when you open one. Do not switch pages unless the user asks you to.';

// ── State ───────────────────────────────────────────────────────────────────

let rev = 0;
let summaries: ConversationSummary[] = [];
let listLoaded = false;
let listLoading: Promise<void> | null = null;
const open = new Map<string, Conversation>();
const loading = new Map<string, Promise<Conversation | null>>();
const busy = new Map<string, { abort: AbortController; stopped: boolean }>();
const chains = new Map<string, Promise<void>>();
const instructions = new Map<string, string>();
const priors = new Map<string, string | null>();
const listeners = new Set<() => void>();

let seq = 0;
const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function changed(): void {
  rev += 1;
  listeners.forEach((fn) => fn());
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export const revision = () => rev;
export const serverRevision = () => 0;

export const conversationList = () => summaries;
export const isListLoaded = () => listLoaded;
export const getConversation = (id: string | null) => (id ? open.get(id) ?? null : null);
export const isBusy = (id: string | null) => (id ? busy.has(id) : false);

// ── Keeping them ────────────────────────────────────────────────────────────

const account = () => encodeURIComponent(getMemoryAccountId());

function preview(c: Conversation): string {
  for (let i = c.items.length - 1; i >= 0; i--) {
    const item = c.items[i];
    if (item.kind === 'user' || item.kind === 'jarvis') return item.text.replace(/\s+/g, ' ').slice(0, 90);
  }
  return '';
}

function summarise(c: Conversation): void {
  const entry: ConversationSummary = { id: c.id, title: c.title, pinned: c.pinned, updatedAt: c.updatedAt, preview: preview(c) };
  summaries = [entry, ...summaries.filter((s) => s.id !== c.id)].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function loadList(): Promise<void> {
  if (listLoaded) return Promise.resolve();
  listLoading ??= (async () => {
    try {
      const res = await fetch(`/api/message?account=${account()}`, { cache: 'no-store' });
      const data = (await res.json()) as { conversations?: ConversationSummary[] };
      const known = new Set(summaries.map((s) => s.id));
      summaries = [...summaries, ...(data.conversations ?? []).filter((s) => !known.has(s.id))].sort((a, b) => b.updatedAt - a.updatedAt);
    } catch { /* an empty list; conversations made now are still kept */ }
    await syncUnifiedLiveThread();
    listLoaded = true;
    listLoading = null;
    changed();
  })();
  return listLoading;
}

const LIVE_THREAD_ID = 'live';

function mirrorHudMessage(role: 'user' | 'assistant', text: string, id?: string): void {
  const clean = text.trim();
  if (!clean || typeof window === 'undefined') return;
  void fetch('/api/aletheia/hud-thread', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role, text: clean, ts: Date.now(), ...(id ? { id } : {}) }),
  }).catch(() => { /* best-effort mirror to spine */ });
}

/** Hydrates the pinned cross-channel "THEIA Live (Unified)" thread from the spine without wiping active local turns. */
export async function syncUnifiedLiveThread(): Promise<Conversation | null> {
  if (typeof window === 'undefined') return null;
  try {
    const existing = open.get(LIVE_THREAD_ID);
    if (busy.has(LIVE_THREAD_ID) || existing?.items.some((i) => i.kind === 'jarvis' && i.streaming)) {
      return existing ?? null;
    }
    const res = await fetch('/api/aletheia/hud-thread', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      messages?: Array<{ id?: string; role?: string; text?: string; ts?: number }>;
    };
    const remote = Array.isArray(data.messages) ? data.messages : [];
    const items: MessageItem[] = remote
      .filter((m) => typeof m.text === 'string' && m.text.trim().length > 0)
      .map((m, idx) => ({
        id: m.id || `live_${idx}_${m.ts ?? 0}`,
        kind: m.role === 'assistant' ? ('jarvis' as const) : ('user' as const),
        text: String(m.text).trim(),
        at: typeof m.ts === 'number' && m.ts > 0 ? m.ts : Date.now(),
      }));
    const lastTs = items.length > 0 ? items[items.length - 1].at : Date.now();
    let conv: Conversation;
    if (existing) {
      const seenIds = new Set(existing.items.map((i) => i.id));
      const recentSigs = new Set(
        existing.items
          .slice(-20)
          .filter((i): i is Extract<MessageItem, { kind: 'user' }> | Extract<MessageItem, { kind: 'jarvis' }> => i.kind === 'user' || i.kind === 'jarvis')
          .map((i) => `${i.kind}:${i.text.trim()}`),
      );
      const addedItems = items.filter((it) => (it.kind === 'user' || it.kind === 'jarvis') && !seenIds.has(it.id) && !recentSigs.has(`${it.kind}:${it.text}`));
      const addedHistory: ChatMessage[] = addedItems.map((it) => ({
        role: it.kind === 'jarvis' ? ('assistant' as const) : ('user' as const),
        content: it.kind === 'jarvis' || it.kind === 'user' ? it.text : '',
      }));
      conv = {
        ...existing,
        items: addedItems.length > 0 ? [...existing.items, ...addedItems] : existing.items,
        history: addedHistory.length > 0 ? [...existing.history, ...addedHistory] : existing.history,
        updatedAt: Math.max(existing.updatedAt, lastTs),
        pinned: true,
      };
    } else {
      const history: ChatMessage[] = items.map((it) => ({
        role: it.kind === 'jarvis' ? ('assistant' as const) : ('user' as const),
        content: it.kind === 'jarvis' || it.kind === 'user' ? it.text : '',
      }));
      conv = {
        id: LIVE_THREAD_ID,
        title: 'THEIA Live (Unified)',
        titled: true,
        pinned: true,
        createdAt: items[0]?.at ?? Date.now(),
        updatedAt: lastTs,
        items,
        history,
      };
    }
    open.set(LIVE_THREAD_ID, conv);
    summarise(conv);
    changed();
    return conv;
  } catch {
    return null;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('aletheia:thread-updated', () => {
    void syncUnifiedLiveThread();
    void hydrateHudFromSpine(getMemoryAccountId());
  });
}

export function loadConversation(id: string): Promise<Conversation | null> {
  const have = open.get(id);
  if (have) return Promise.resolve(have);
  let pending = loading.get(id);
  if (!pending) {
    pending = (async () => {
      try {
        const res = await fetch(`/api/message?account=${account()}&id=${encodeURIComponent(id)}`, { cache: 'no-store' });
        if (!res.ok) return null;
        const data = (await res.json()) as { conversation?: Conversation };
        const c = data.conversation;
        if (!c) return null;
        // Anything that was mid-flight when Jarvis closed is over now.
        for (const item of c.items) {
          if (item.kind === 'jarvis') item.streaming = false;
          if (item.kind === 'action' && item.state === 'running') { item.state = 'failed'; item.error = 'Interrupted when Jarvis closed.'; }
        }
        if (!open.has(id)) open.set(id, c);
        changed();
        return open.get(id) ?? c;
      } catch {
        return null;
      } finally {
        loading.delete(id);
      }
    })();
    loading.set(id, pending);
  }
  return pending;
}

const saveTimers = new Map<string, number>();

/** The history as it is stored: long tool results cut down, pictures left out. */
function forDisk(c: Conversation): Conversation {
  return {
    ...c,
    items: c.items.map((item) => (item.kind === 'jarvis' ? { ...item, streaming: false } : item)),
    history: c.history.map((m) => {
      if (m.role === 'tool' && m.content.length > 6000) return { ...m, content: `${m.content.slice(0, 6000)}… [cut when saved]` };
      if (m.role === 'user' && Array.isArray(m.content)) {
        return { role: 'user', content: m.content.map((p) => (p.type === 'text' ? p.text : '[an image, not kept]')).join(' ') };
      }
      return m;
    }),
  };
}

function save(c: Conversation, soon = false): void {
  summarise(c);
  const existing = saveTimers.get(c.id);
  if (existing) window.clearTimeout(existing);
  saveTimers.set(c.id, window.setTimeout(() => {
    saveTimers.delete(c.id);
    void fetch(`/api/message?account=${account()}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversation: forDisk(c) }),
    }).catch(() => { /* tried again on the next change */ });
  }, soon ? 50 : 900));
}

export function createConversation(): Conversation {
  const now = Date.now();
  const c: Conversation = { id: newId('m'), title: NEW_TITLE, titled: false, createdAt: now, updatedAt: now, items: [], history: [] };
  open.set(c.id, c);
  changed();
  return c;
}

export function renameConversation(id: string, title: string): void {
  const clean = title.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!clean) return;
  void loadConversation(id).then((c) => {
    if (!c) return;
    c.title = clean;
    c.titled = true;
    save(c, true);
    changed();
  });
}

export function pinConversation(id: string, pinned: boolean): void {
  void loadConversation(id).then((c) => {
    if (!c) return;
    c.pinned = pinned;
    save(c, true);
    changed();
  });
}

export function deleteConversation(id: string): void {
  stop(id);
  open.delete(id);
  instructions.delete(id);
  priors.delete(id);
  summaries = summaries.filter((s) => s.id !== id);
  const timer = saveTimers.get(id);
  if (timer) { window.clearTimeout(timer); saveTimers.delete(id); }
  void fetch(`/api/message?account=${account()}&id=${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
  changed();
}

// ── Talking ─────────────────────────────────────────────────────────────────

/** Sends what the user typed (and optional images/attachments). Replies run one after another within a conversation. */
export function send(id: string, text: string, payload?: ComposerSendPayload): void {
  const clean = text.trim();
  const images = (payload?.images ?? []).filter((img) => typeof img?.dataUrl === 'string' && img.dataUrl.startsWith('data:image/'));
  const attachments = payload?.attachments ?? [];
  const c = open.get(id);
  if ((!clean && images.length === 0 && attachments.length === 0) || !c) return;
  const displayText = clean || (attachments.length > 0 ? 'Attached files.' : 'Attached image.');
  c.items.push({
    id: newId('u'),
    kind: 'user',
    text: displayText,
    ...(attachments.length > 0 ? { attachments } : {}),
    at: Date.now(),
  });
  c.updatedAt = Date.now();
  logTurn(getMemoryAccountId(), 'user', displayText);
  save(c);
  changed();
  const msgContent: ChatMessage['content'] =
    images.length > 0
      ? [
          { type: 'text', text: displayText },
          ...images.map((img): ContentPart => ({ type: 'image_url', image_url: { url: img.dataUrl } })),
        ]
      : displayText;
  enqueue(c, { role: 'user', content: msgContent }, displayText);
}

export function stop(id: string): void {
  const run = busy.get(id);
  if (!run) return;
  run.stopped = true;
  run.abort.abort();
}

export function rollbackConversation(id: string, itemId: string): string | null {
  const c = open.get(id);
  if (!c) return null;
  stop(id);
  const res = computeLocalRollback(c.items, c.history, itemId);
  if (!res.ok) return null;
  c.items = res.items;
  c.history = res.history;
  c.updatedAt = Date.now();
  save(c, true);
  changed();
  return res.restoredPrompt;
}

function enqueue(c: Conversation, message: ChatMessage, said: string): void {
  const next = (chains.get(c.id) ?? Promise.resolve())
    .then(() => run(c, message, said))
    .catch((err) => console.error('[message] A reply failed:', err));
  chains.set(c.id, next);
}

/** The gist of a tool call, for the step line. */
function gist(args: Record<string, unknown>): string | undefined {
  const order = ['task', 'query', 'q', 'command', 'prompt', 'request', 'text', 'subject', 'name', 'title', 'project', 'page', 'url', 'action'];
  const keys = [...order.filter((k) => k in args), ...Object.keys(args).filter((k) => !order.includes(k))];
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) {
      const flat = value.replace(/\s+/g, ' ').trim();
      return flat.length > 140 ? `${flat.slice(0, 140)}…` : flat;
    }
  }
  return undefined;
}

function wire(system: string, prior: string | null, history: ChatMessage[], note: string): ChatMessage[] {
  let kept = history;
  if (kept.length > KEEP_MESSAGES) {
    let start = kept.length - KEEP_MESSAGES;
    // Never start on a tool result or a reply: both need what came before them.
    while (start < kept.length && kept[start].role !== 'user') start += 1;
    kept = kept.slice(start);
  }
  let images = 0;
  const out: ChatMessage[] = [];
  for (let i = kept.length - 1; i >= 0; i--) {
    const m = kept[i];
    if (m.role === 'user' && Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url') && ++images > KEEP_IMAGES) {
      const text = m.content.map((p) => (p.type === 'text' ? p.text : '')).join(' ');
      out.unshift({ role: 'user', content: `${text} [an earlier image, no longer attached]` });
      continue;
    }
    out.unshift(m);
  }
  return [
    { role: 'system', content: system },
    ...(prior ? [{ role: 'system', content: prior } as ChatMessage] : []),
    ...out,
    ...(note ? [{ role: 'system', content: note } as ChatMessage] : []),
  ];
}

interface Turn {
  text: string;
  toolCalls: ToolCall[];
  finishReason: string | null;
  model: string | null;
  tier: string | null;
  jevChoice: string | null;
}

/** One streamed model call. Fills `item` as the words arrive. */
async function think(
  messages: ChatMessage[],
  tools: unknown[],
  signal: AbortSignal,
  onText: (delta: string) => void,
  speed: 'auto' | 'reasoning' | 'fallback' = 'auto',
): Promise<Turn> {
  const res = await fetch('/api/voice/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages, tools, mode: 'text', speed }),
    signal,
  });
  if (!res.ok || !res.body) {
    const detail = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(detail?.error ?? `Jarvis could not reply (HTTP ${res.status}).`);
  }
  const model = res.headers.get('X-Aletheia-Model');
  const tier = res.headers.get('X-Aletheia-Tier');
  const jevChoice = res.headers.get('X-Aletheia-Jev-Choice');
  const calls: ToolCall[] = [];
  let text = '';
  let finishReason: string | null = null;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffered += decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let chunk: {
        choices?: Array<{
          finish_reason?: string | null;
          delta?: { content?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> };
        }>;
        error?: { message?: string };
      };
      try { chunk = JSON.parse(data); } catch { continue; }
      if (chunk.error?.message) throw new Error(chunk.error.message);
      const choice = chunk.choices?.[0];
      if (typeof choice?.finish_reason === 'string' && choice.finish_reason.trim()) {
        finishReason = choice.finish_reason.trim();
      }
      const delta = choice?.delta;
      if (!delta) continue;
      if (delta.content) {
        text += delta.content;
        onText(delta.content);
      }
      for (const part of delta.tool_calls ?? []) {
        const slot = part.index ?? 0;
        const call = (calls[slot] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (part.id) call.id = part.id;
        if (part.function?.name) call.function.name += part.function.name;
        if (part.function?.arguments) call.function.arguments += part.function.arguments;
      }
    }
  }
  return {
    text: text.trim(),
    toolCalls: calls.filter((call) => call && call.id && call.function.name),
    finishReason,
    model,
    tier,
    jevChoice,
  };
}

async function run(c: Conversation, message: ChatMessage, said: string): Promise<void> {
  if (!open.has(c.id)) return;                       // deleted while it waited its turn
  const state = { abort: new AbortController(), stopped: false };
  busy.set(c.id, state);
  changed();

  const fail = (text: string) => {
    c.items.push({ id: newId('e'), kind: 'error', text, at: Date.now() });
  };
  let current: Extract<MessageItem, { kind: 'jarvis' }> | null = null;
  let lastSaid = '';

  try {
    const bridge = await whenTextBridge();
    if (!bridge) {
      c.history.push(message);
      fail('Jarvis is still starting up. Give him a moment and send that again.');
      return;
    }
    let system = instructions.get(c.id);
    if (!system) {
      system = `${await bridge.buildInstructions()}\n\n# How this conversation works\n${TEXT_MODE}`;
      instructions.set(c.id, system);
    }
    // A brand-new conversation still knows what was said to him lately, by voice or here.
    // Kept for as long as the conversation is open, so the start of the request never changes.
    if (c.history.length === 0) priors.set(c.id, priorConversation(getMemoryAccountId()));
    const prior = priors.get(c.id) ?? null;
    c.history.push(message);
    if (c.id === LIVE_THREAD_ID && said.trim()) {
      mirrorHudMessage('user', said);
    }

    let note = '';
    try { note = await liveContext(getMemoryAccountId(), said); } catch { note = ''; }

    let recoveryNudges = 0;
    let speedOverride: 'auto' | 'reasoning' | 'fallback' = 'auto';

    for (let round = 0; ; round++) {
      if (state.stopped) break;
      if (outOfRounds(round)) {
        fail(outOfRoundsLine());
        break;
      }
      const tools = bridge.getTools().map((tool) => ({
        type: 'function' as const,
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      }));

      current = null;
      let turn: Turn;
      try {
        turn = await think(wire(system, prior, c.history, note), tools, state.abort.signal, (delta) => {
          if (!current) {
            current = { id: newId('j'), kind: 'jarvis', text: '', at: Date.now(), streaming: true };
            c.items.push(current);
          }
          current.text += delta;
          changed();
        }, speedOverride);
      } catch (err) {
        if (state.stopped) {
          // Keep what he had written so far, in the history too.
          const partial = (current as { text: string } | null)?.text.trim();
          if (partial) c.history.push({ role: 'assistant', content: `${partial} …` });
          break;
        }
        throw err;
      }
      const shown = current as Extract<MessageItem, { kind: 'jarvis' }> | null;
      if (shown) { shown.streaming = false; shown.text = turn.text || shown.text; }

      if (turn.toolCalls.length === 0 && isProviderStreamFault(turn.finishReason, turn.text, 0)) {
        if (shown && !shown.text.trim()) {
          const idx = c.items.indexOf(shown);
          if (idx >= 0) c.items.splice(idx, 1);
        }
        if (recoveryNudges < 1) {
          recoveryNudges += 1;
          speedOverride = 'fallback';
          continue;
        }
        fail('The upstream model dropped the stream twice. Please retry.');
        break;
      }

      if (turn.text) lastSaid = turn.text;

      c.history.push({
        role: 'assistant',
        content: turn.text || null,
        ...(turn.toolCalls.length > 0 ? { tool_calls: turn.toolCalls } : {}),
      });
      changed();
      if (turn.toolCalls.length === 0) {
        if (turn.finishReason === 'length' && recoveryNudges < 1) {
          recoveryNudges += 1;
          speedOverride = 'reasoning';
          c.history.push({
            role: 'system',
            content:
              'Your previous reply was truncated at the output token limit before completing any tool call. Execute the required tool call immediately without narrating, or keep the written output concise.',
          });
          continue;
        }
        if (isUnfulfilledActionClaim(turn.text) && recoveryNudges < 1) {
          recoveryNudges += 1;
          speedOverride = 'reasoning';
          c.history.push({
            role: 'system',
            content:
              'You claimed in text that you are performing an action, but you emitted zero tool calls. Invoke the required tool now, or state plainly what is blocking you.',
          });
          continue;
        }
        break;
      }

      // Every call gets an answer in the history, even if the user stops him
      // halfway: the model rejects a tool call that has no result.
      const images: string[] = [];
      for (const call of turn.toolCalls) {
        const parsedArgs = parseToolArgumentsSafe(call.function.arguments || '{}');
        const args: Record<string, unknown> = parsedArgs.ok ? parsedArgs.args : {};
        const source = resolveToolSource({
          id: call.id, phase: 'start', name: call.function.name,
          toolkit: typeof args.toolkit === 'string' ? args.toolkit : undefined,
        }, true);
        const step: ActionItem = {
          id: newId('a'), kind: 'action', tool: call.function.name,
          title: source.title, verb: source.verb, icon: source.icon,
          summary: gist(args), state: 'running', at: Date.now(),
        };
        let result: unknown;
        if (state.stopped) {
          result = { error: 'Not run: the user stopped this reply.' };
          step.state = 'failed';
          step.error = 'Stopped before it ran.';
          c.items.push(step);
        } else if (!parsedArgs.ok) {
          result = { error: parsedArgs.error };
          step.state = 'failed';
          step.error = parsedArgs.error.slice(0, 300);
          c.items.push(step);
          changed();
        } else {
          c.items.push(step);
          changed();
          const end = beginTextTool(c.id, call.function.name, step.id);
          try {
            result = await bridge.runTool(call.function.name, args);
          } catch (err) {
            result = { error: err instanceof Error ? err.message : String(err) };
          } finally {
            end();
          }
          const r = (result && typeof result === 'object' && !Array.isArray(result) ? result : null) as Record<string, unknown> | null;
          step.ms = Date.now() - step.at;
          if (typeof r?.error === 'string') {
            step.state = 'failed';
            step.error = r.error.slice(0, 300);
          } else {
            step.state = 'ok';
          }
          if (typeof r?.widgets_opened === 'number' && r.widgets_opened > 0) step.widgets = r.widgets_opened;
        }
        const { imageBase64, ...rest } = (result && typeof result === 'object' && !Array.isArray(result)
          ? result
          : { result }) as Record<string, unknown> & { imageBase64?: unknown };
        if (typeof imageBase64 === 'string' && imageBase64) images.push(`data:image/jpeg;base64,${imageBase64}`);
        let content = JSON.stringify(rest);
        if (content.length > MAX_TOOL_RESULT_CHARS) {
          content = `${content.slice(0, MAX_TOOL_RESULT_CHARS)}… [result cut short: ${content.length} characters in total]`;
        }
        c.history.push({ role: 'tool', tool_call_id: call.id, content });
        changed();
      }
      if (images.length > 0) {
        c.history.push({
          role: 'user',
          content: [
            { type: 'text', text: 'Image returned by the tool above.' },
            ...images.map((url): ContentPart => ({ type: 'image_url', image_url: { url } })),
          ],
        });
      }
    }
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  } finally {
    const shown = current as Extract<MessageItem, { kind: 'jarvis' }> | null;
    if (shown) shown.streaming = false;
    busy.delete(c.id);
    c.updatedAt = Date.now();
    if (lastSaid) {
      logTurn(getMemoryAccountId(), 'jarvis', lastSaid);
      if (c.id === LIVE_THREAD_ID) {
        mirrorHudMessage('assistant', lastSaid);
      }
    }
    if (open.has(c.id)) {
      save(c);
      if (!c.titled && lastSaid) void nameIt(c);
    }
    changed();
  }
}

/** Names a conversation from how it started. */
async function nameIt(c: Conversation): Promise<void> {
  const first = c.items.find((i) => i.kind === 'user');
  const reply = c.items.find((i) => i.kind === 'jarvis');
  if (!first || first.kind !== 'user') return;
  c.titled = true;                                   // one attempt; the fallback below is good enough
  let title = first.text.replace(/\s+/g, ' ').slice(0, 48);
  try {
    const res = await fetch('/api/message/title', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: first.text.slice(0, 1200), jarvis: reply && reply.kind === 'jarvis' ? reply.text.slice(0, 1200) : '' }),
    });
    const data = (await res.json()) as { title?: string };
    if (data.title?.trim()) title = data.title.trim();
  } catch { /* the opening words stand in */ }
  if (!open.has(c.id)) return;
  c.title = title;
  save(c, true);
  changed();
}

// ── Opening one on the Message page ─────────────────────────────────────────

export const OPEN_KEY = 'jarvis_message_open';
export const OPEN_CONVERSATION_EVENT = 'jarvis:message-open';

/** Switches to the Message page with this conversation showing. */
export function openOnMessagePage(id?: string): void {
  if (id) {
    try { sessionStorage.setItem(OPEN_KEY, id); localStorage.setItem(OPEN_KEY, id); } catch { /* the page opens on its own choice */ }
  }
  window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'message', fromUser: true } }));
  if (id) window.dispatchEvent(new CustomEvent(OPEN_CONVERSATION_EVENT, { detail: { id } }));
}

// ── Things that arrive on their own ─────────────────────────────────────────

if (typeof window !== 'undefined') {
  setMessageSink({
    note: (id, note) => {
      void loadConversation(id).then((c) => {
        if (c) enqueue(c, { role: 'user', content: note }, '');
      });
    },
    coding: (id, session) => {
      const c = open.get(id);
      if (!c || c.items.some((i) => i.kind === 'coding' && i.session === session)) return;
      c.items.push({ id: newId('c'), kind: 'coding', session, at: Date.now() });
      save(c);
      changed();
    },
    page: (id, action, detail) => {
      const step = open.get(id)?.items.find((i) => i.id === action);
      if (step?.kind !== 'action') return;
      step.page = detail;
      changed();
    },
  });
}
