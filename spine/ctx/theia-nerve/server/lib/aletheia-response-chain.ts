/**
 * In-memory Responses API chain.
 *
 * OpenRouter rejects previous_response_id, so this proxy remembers each
 * response id with the input that was sent and the output that came back.
 * A later request replays that pair. Entries live for 30 minutes.
 * A missing or expired id is a hard miss: the caller must not invent context.
 */

import crypto from 'node:crypto';

export const RESPONSE_CHAIN_TTL_MS = 30 * 60 * 1000;

export interface ResponseChainRecord {
  id: string;
  input: unknown;
  output: unknown;
  expiresAt: number;
}

export type ResponseChainLookup =
  | { ok: true; record: ResponseChainRecord }
  | { ok: false; id: string; reason: 'unknown' | 'expired' };

const store = new Map<string, ResponseChainRecord>();

export function clearResponseChain(): void {
  store.clear();
}

function purgeExpired(now: number): void {
  for (const [id, row] of store) {
    if (row.expiresAt <= now) store.delete(id);
  }
}

export function rememberResponseChain(params: {
  id: string;
  input: unknown;
  output: unknown;
  now?: number;
  ttlMs?: number;
}): void {
  const id = params.id.trim();
  if (!id) return;
  const now = params.now ?? Date.now();
  purgeExpired(now);
  store.set(id, {
    id,
    input: params.input,
    output: params.output,
    expiresAt: now + (params.ttlMs ?? RESPONSE_CHAIN_TTL_MS),
  });
}

export function recallResponseChain(id: string, now = Date.now()): ResponseChainLookup {
  const key = id.trim();
  const row = store.get(key);
  if (!row) return { ok: false, id: key, reason: 'unknown' };
  if (row.expiresAt <= now) {
    store.delete(key);
    return { ok: false, id: key, reason: 'expired' };
  }
  return { ok: true, record: row };
}

/** Non-empty previous_response_id, or null when the field is absent or blank. */
export function previousResponseIdOf(body: Record<string, unknown>): string | null {
  if (!Object.prototype.hasOwnProperty.call(body, 'previous_response_id')) return null;
  const value = body.previous_response_id;
  if (typeof value !== 'string') {
    if (value == null) return null;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function unknownPreviousResponseMessage(id: string): string {
  return `Unknown or expired previous_response_id: ${id}`;
}

function partText(part: unknown): string {
  if (typeof part === 'string') return part;
  if (!part || typeof part !== 'object') return '';
  const row = part as Record<string, unknown>;
  if (typeof row.text === 'string') return row.text;
  if (typeof row.content === 'string') return row.content;
  return '';
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(partText).filter(Boolean).join('');
  return '';
}

function itemText(item: unknown): string {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return '';
  const row = item as Record<string, unknown>;
  const fromContent = contentText(row.content);
  if (fromContent) return fromContent;
  if (typeof row.text === 'string') return row.text;
  return '';
}

function messageItem(role: 'user' | 'assistant', content: string): { role: 'user' | 'assistant'; content: string } {
  return { role, content };
}

function inputMessages(input: unknown): Array<{ role: 'user' | 'assistant'; content: string }> {
  if (Array.isArray(input)) {
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const item of input) {
      if (!item || typeof item !== 'object') {
        const text = itemText(item);
        if (text) messages.push(messageItem('user', text));
        continue;
      }
      const row = item as Record<string, unknown>;
      const role = row.role === 'assistant' ? 'assistant' : 'user';
      const text = itemText(item);
      if (text) messages.push(messageItem(role, text));
    }
    return messages;
  }
  return [messageItem('user', itemText(input) || (input == null ? '' : String(input)))];
}

function outputMessages(output: unknown): Array<{ role: 'assistant'; content: string }> {
  const one = (text: string): { role: 'assistant'; content: string } => ({ role: 'assistant', content: text });
  if (typeof output === 'string') return output ? [one(output)] : [];
  if (!Array.isArray(output)) {
    const text = itemText(output);
    return text ? [one(text)] : [];
  }
  const messages: Array<{ role: 'assistant'; content: string }> = [];
  for (const item of output) {
    const text = itemText(item);
    if (text) messages.push(one(text));
  }
  return messages;
}

/** Prior input, prior output, then the current input, in that order. */
export function mergeChainedInput(storedInput: unknown, storedOutput: unknown, currentInput: unknown): unknown[] {
  return [
    ...inputMessages(storedInput),
    ...outputMessages(storedOutput),
    ...inputMessages(currentInput),
  ];
}

export function responseOutputOf(payload: Record<string, unknown>): unknown {
  if ('output' in payload) return payload.output;
  if (typeof payload.output_text === 'string') return payload.output_text;
  return '';
}

export function ensureResponseId(payload: Record<string, unknown>): string {
  if (typeof payload.id === 'string' && payload.id.trim()) return payload.id.trim();
  const id = `resp_${crypto.randomUUID().replace(/-/g, '')}`;
  payload.id = id;
  return id;
}

export interface ResponseStreamCapture {
  id?: string;
  output?: unknown;
  text: string;
}

export function createResponseStreamCapture(): ResponseStreamCapture {
  return { text: '' };
}

export function absorbResponseStreamEvent(state: ResponseStreamCapture, event: unknown): void {
  if (!event || typeof event !== 'object') return;
  const row = event as Record<string, unknown>;
  const response = row.response && typeof row.response === 'object'
    ? row.response as Record<string, unknown>
    : undefined;
  if (response) {
    if (typeof response.id === 'string' && response.id.trim()) state.id = response.id.trim();
    if ('output' in response) state.output = response.output;
  }
  const type = typeof row.type === 'string' ? row.type : '';
  if (
    !state.id
    && typeof row.id === 'string'
    && row.id.trim()
    && (row.object === 'response' || type.startsWith('response.'))
  ) {
    state.id = row.id.trim();
  }
  if (type === 'response.output_text.delta' && typeof row.delta === 'string') state.text += row.delta;
  if (type === 'response.output_text.done' && typeof row.text === 'string') state.text = row.text;
}
