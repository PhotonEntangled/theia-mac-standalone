/**
 * DeepSeek / GLM Defensive Tool Adapter & 3-Strike Storm-Breaker (Slice 1).
 *
 * Implements:
 * - Plain-text tool-call fallback parser: recovers structured JSON tool calls emitted inside
 *   `content` when OpenRouter / DeepSeek returns `finish_reason: "stop"` with empty `tool_calls`.
 * - Pre-validation argument alias repair: normalizes common open-weight model argument aliases
 *   (`file_path`/`filepath` -> `path`, `cmd`/`shell` -> `command`, `query_text` -> `query`, etc.)
 *   before tool execution.
 * - 3-Strike Storm-Breaker: tracks `(toolName, normalizedArgsHash)` errors within a turn;
 *   rewrites cryptic errors into concise actionable diagnostics on strikes 1–2, and aborts the
 *   repeated doom loop on strike 3 with `STORM_BREAKER_TRIPPED` logged to `theia-dev.jsonl`.
 *
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { THEIA_DEV_LOG_PATH } from './aletheia-harness.js';

export interface RecoveredToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface PlainTextToolCallRecovery {
  recoveredCalls: RecoveredToolCall[];
  cleanedContent: string;
}

export interface AliasRepairResult {
  ok: boolean;
  normalizedArgs: Record<string, unknown>;
  normalizedJson: string;
  aliasesApplied: Array<{ from: string; to: string }>;
  parseError?: string;
}

export interface StormBreakerStrikeResult {
  tripped: boolean;
  strikeCount: number;
  maxStrikes: number;
  argsHash: string;
  code?: 'STORM_BREAKER_TRIPPED';
  diagnosticMessage: string;
  toolOutputJson: string;
}

// ── 1. Plain-Text Tool-Call Fallback Parser ──────────────────────────

function tryParseJsonCandidate(raw: string): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function normalizeCandidateToCalls(
  parsed: unknown,
  allowedToolNames?: ReadonlySet<string>,
  idPrefix = 'fallback_call',
  startIndex = 0,
): RecoveredToolCall[] {
  const items: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).tool_calls)
      ? ((parsed as Record<string, unknown>).tool_calls as unknown[])
      : [parsed];

  const out: RecoveredToolCall[] = [];
  let seq = startIndex;

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;

    let rawName = '';
    let rawArgs: unknown = undefined;

    if (obj.function && typeof obj.function === 'object') {
      const fn = obj.function as Record<string, unknown>;
      if (typeof fn.name === 'string') rawName = fn.name.trim();
      rawArgs = fn.arguments ?? fn.args ?? fn.parameters;
    } else {
      if (typeof obj.name === 'string') rawName = obj.name.trim();
      else if (typeof obj.tool === 'string') rawName = obj.tool.trim();
      else if (typeof obj.tool_name === 'string') rawName = obj.tool_name.trim();
      rawArgs = obj.arguments ?? obj.args ?? obj.parameters ?? obj.input;
    }

    if (!rawName) continue;
    if (allowedToolNames && allowedToolNames.size > 0 && !allowedToolNames.has(rawName)) {
      continue;
    }

    let argsJson = '{}';
    if (typeof rawArgs === 'string') {
      const inner = tryParseJsonCandidate(rawArgs);
      argsJson = inner && typeof inner === 'object' ? JSON.stringify(inner) : rawArgs.trim() || '{}';
    } else if (rawArgs && typeof rawArgs === 'object') {
      argsJson = JSON.stringify(rawArgs);
    }

    out.push({
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `${idPrefix}_${seq}`,
      name: rawName,
      arguments: argsJson,
    });
    seq += 1;
  }

  return out;
}

function coerceXmlParamValue(raw: string): unknown {
  // Trim a single leading/trailing newline that models often emit around parameter values
  const trimmedNewlines = raw.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
  const trimmed = trimmedNewlines.trim();
  if (!trimmed) return '';
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmedNewlines;
    }
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return trimmedNewlines;
}

function parseXmlFunctionCalls(
  block: string,
  allowedToolNames?: ReadonlySet<string>,
  idPrefix = 'fallback_call',
  startIndex = 0,
): RecoveredToolCall[] {
  const out: RecoveredToolCall[] = [];
  let seq = startIndex;
  const fnRegex = /<function\s*=\s*["']?([a-zA-Z0-9_.-]+)["']?\s*>([\s\S]*?)<\/function>/gi;
  let fnMatch: RegExpExecArray | null;
  while ((fnMatch = fnRegex.exec(block)) !== null) {
    const rawName = (fnMatch[1] || '').trim();
    if (!rawName) continue;
    if (allowedToolNames && allowedToolNames.size > 0 && !allowedToolNames.has(rawName)) {
      continue;
    }
    const body = fnMatch[2] || '';
    const args: Record<string, unknown> = {};
    const paramRegex = /<parameter\s*=\s*["']?([a-zA-Z0-9_.-]+)["']?\s*>([\s\S]*?)<\/parameter>/gi;
    let paramMatch: RegExpExecArray | null;
    while ((paramMatch = paramRegex.exec(body)) !== null) {
      const key = (paramMatch[1] || '').trim();
      if (!key) continue;
      args[key] = coerceXmlParamValue(paramMatch[2] ?? '');
    }
    out.push({
      id: `${idPrefix}_${seq}`,
      name: rawName,
      arguments: JSON.stringify(args),
    });
    seq += 1;
  }
  return out;
}

/**
 * Defense-in-depth sanitizer: strips any leaked raw <tool_call> or <function=...> XML markup
 * before rendering or persisting assistant text.
 */
export function stripLeakedToolCallMarkup(
  content: string,
  opts: { isStreaming?: boolean } = {},
): string {
  if (!content) return '';
  let out = content
    .replace(/<(?:tool_call|\|tool_call_begin\|)>[\s\S]*?<\/(?:tool_call|\|tool_call_end\|)>/gi, '')
    .replace(/<function\s*=\s*["']?[a-zA-Z0-9_.-]+["']?\s*>[\s\S]*?<\/function>/gi, '');
  if (opts.isStreaming) {
    out = out
      .replace(/<(?:tool_call|\|tool_call_begin\|)[\s\S]*$/i, '')
      .replace(/<function\s*=\s*["']?[a-zA-Z0-9_.-]*[\s\S]*$/i, '');
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Extracts embedded structured JSON or MiMo XML tool calls from plain-text `content` when an open-weight
 * model (DeepSeek/GLM) returns `finish_reason: "stop"` with empty `tool_calls`.
 */
export function extractPlainTextToolCalls(
  content: string,
  allowedToolNames?: ReadonlySet<string>,
  turnIndex = 0,
): PlainTextToolCallRecovery {
  if (!content || !content.trim()) {
    return { recoveredCalls: [], cleanedContent: content || '' };
  }

  const recovered: RecoveredToolCall[] = [];
  const spansToStrip: Array<{ start: number; end: number }> = [];
  const idPrefix = `fallback_${turnIndex}`;

  // Pattern A: DeepSeek / MiMo / Qwen XML tool call wrappers
  // Supports both JSON inside <tool_call>...</tool_call> and MiMo XML:
  // <tool_call><function=NAME><parameter=KEY>VALUE</parameter></function></tool_call>
  const xmlRegex = /<(?:tool_call|\|tool_call_begin\|)>([\s\S]*?)<\/(?:tool_call|\|tool_call_end\|)>/gi;
  let match: RegExpExecArray | null;
  while ((match = xmlRegex.exec(content)) !== null) {
    const inner = match[1].trim();
    const xmlCalls = parseXmlFunctionCalls(inner, allowedToolNames, idPrefix, recovered.length);
    if (xmlCalls.length > 0) {
      recovered.push(...xmlCalls);
      spansToStrip.push({ start: match.index, end: match.index + match[0].length });
      continue;
    }
    const jsonMatch = inner.match(/[\[{][\s\S]*[\]}]/);
    const parsed = jsonMatch ? tryParseJsonCandidate(jsonMatch[0]) : null;
    if (parsed) {
      const calls = normalizeCandidateToCalls(parsed, allowedToolNames, idPrefix, recovered.length);
      if (calls.length > 0) {
        recovered.push(...calls);
        spansToStrip.push({ start: match.index, end: match.index + match[0].length });
      }
    }
  }

  // Pattern A2: Standalone <function=NAME><parameter=KEY>VALUE</parameter></function> without outer <tool_call>
  if (recovered.length === 0) {
    const bareFnRegex = /<function\s*=\s*["']?([a-zA-Z0-9_.-]+)["']?\s*>[\s\S]*?<\/function>/gi;
    while ((match = bareFnRegex.exec(content)) !== null) {
      const xmlCalls = parseXmlFunctionCalls(match[0], allowedToolNames, idPrefix, recovered.length);
      if (xmlCalls.length > 0) {
        recovered.push(...xmlCalls);
        spansToStrip.push({ start: match.index, end: match.index + match[0].length });
      }
    }
  }

  // Pattern B: Fenced code blocks (```json ... ``` or ```tool_call ... ``` or bare ``` ... ```)
  if (recovered.length === 0) {
    const fenceRegex = /```(?:json|tool_call|tool|javascript)?\s*\n?([\s\S]*?)```/gi;
    while ((match = fenceRegex.exec(content)) !== null) {
      const parsed = tryParseJsonCandidate(match[1]);
      if (!parsed) continue;
      const calls = normalizeCandidateToCalls(parsed, allowedToolNames, idPrefix, recovered.length);
      if (calls.length > 0) {
        recovered.push(...calls);
        spansToStrip.push({ start: match.index, end: match.index + match[0].length });
      }
    }
  }

  // Pattern C: Bare JSON object/array embedded directly in content
  if (recovered.length === 0) {
    const trimmed = content.trim();
    const directParsed = tryParseJsonCandidate(trimmed);
    if (directParsed) {
      const calls = normalizeCandidateToCalls(directParsed, allowedToolNames, idPrefix, 0);
      if (calls.length > 0) {
        return { recoveredCalls: calls, cleanedContent: '' };
      }
    }

    // Scan for balanced JSON object substrings containing "name" or "tool" or "tool_calls"
    for (let i = 0; i < content.length; i += 1) {
      if (content[i] !== '{') continue;
      let depth = 0;
      let inStr = false;
      let escape = false;
      let endIdx = -1;
      for (let j = i; j < content.length; j += 1) {
        const ch = content[j];
        if (escape) {
          escape = false;
          continue;
        }
        if (ch === '\\' && inStr) {
          escape = true;
          continue;
        }
        if (ch === '"') {
          inStr = !inStr;
          continue;
        }
        if (inStr) continue;
        if (ch === '{') depth += 1;
        else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            endIdx = j;
            break;
          }
        }
      }
      if (endIdx > i) {
        const candidate = content.slice(i, endIdx + 1);
        if (/"(?:name|tool|tool_name|tool_calls|function)"\s*:/.test(candidate)) {
          const parsed = tryParseJsonCandidate(candidate);
          if (parsed) {
            const calls = normalizeCandidateToCalls(parsed, allowedToolNames, idPrefix, recovered.length);
            if (calls.length > 0) {
              recovered.push(...calls);
              spansToStrip.push({ start: i, end: endIdx + 1 });
              i = endIdx;
            }
          }
        }
      }
    }
  }

  if (recovered.length === 0) {
    return { recoveredCalls: [], cleanedContent: content };
  }

  // Strip matched tool-call spans from user-visible content cleanly
  let cleaned = content;
  const sortedSpans = [...spansToStrip].sort((a, b) => b.start - a.start);
  for (const span of sortedSpans) {
    cleaned = cleaned.slice(0, span.start) + cleaned.slice(span.end);
  }
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();

  return {
    recoveredCalls: recovered,
    cleanedContent: cleaned,
  };
}

// ── 2. Pre-Validation Argument Alias Repair ──────────────────────────

const GLOBAL_ARG_ALIASES: ReadonlyArray<[string, string]> = [
  ['file_path', 'path'],
  ['filepath', 'path'],
  ['target_path', 'path'],
  ['file', 'path'],
  ['cmd', 'command'],
  ['shell', 'command'],
  ['shell_command', 'command'],
  ['bash', 'command'],
  ['query_text', 'query'],
  ['search_query', 'query'],
  ['q', 'query'],
  ['uri', 'url'],
  ['link', 'url'],
  ['href', 'url'],
  ['working_dir', 'cwd'],
  ['workdir', 'cwd'],
  ['working_directory', 'cwd'],
  ['max_results', 'limit'],
  ['top_k', 'limit'],
  ['old_str', 'old_string'],
  ['new_str', 'new_string'],
];

const TOOL_SPECIFIC_ALIASES: Readonly<Record<string, ReadonlyArray<[string, string]>>> = {
  self_compact: [
    ['noteToSelf', 'note_to_self'],
    ['note', 'note_to_self'],
    ['handoff', 'note_to_self'],
  ],
  consult_researcher: [
    ['prompt', 'question'],
    ['query', 'question'],
    ['vaultContext', 'vault_context'],
  ],
  ask_jev_file: [
    ['prompt', 'question'],
    ['query', 'question'],
  ],
  read_vault_note: [
    ['path', 'vault_path'],
    ['file', 'vault_path'],
    ['vaultPath', 'vault_path'],
    ['heading', 'section'],
    ['maxChars', 'max_chars'],
  ],
  dispatch_worker: [
    ['task', 'prompt'],
    ['brief', 'prompt'],
    ['instructions', 'prompt'],
    ['name', 'title'],
  ],
  ingest_media: [
    ['dryRun', 'dry_run'],
  ],
  todo_list: [
    ['include_completed', 'includeCompleted'],
    ['show_completed', 'includeCompleted'],
  ],
  todo_add: [
    ['task', 'title'],
    ['item', 'title'],
    ['text', 'title'],
    ['due_date', 'dueDate'],
    ['due', 'dueDate'],
  ],
  todo_complete: [
    ['todo_id', 'id'],
    ['task_id', 'id'],
    ['item', 'title'],
    ['task', 'title'],
    ['done', 'completed'],
  ],
  journal_log: [
    ['raw_text', 'rawText'],
    ['transcript', 'rawText'],
    ['dictation', 'rawText'],
    ['entry', 'rawText'],
    ['text', 'rawText'],
    ['body', 'content'],
    ['action_items', 'actionItems'],
  ],
  journal_recent: [
    ['count', 'limit'],
    ['date_key', 'date'],
  ],
  morning_brief: [
    ['force_refresh', 'refresh'],
    ['regenerate', 'refresh'],
    ['date_key', 'date'],
  ],
  notify_phone: [
    ['body', 'message'],
    ['text', 'message'],
    ['msg', 'message'],
    ['content', 'message'],
    ['subject', 'title'],
    ['heading', 'title'],
    ['click_url', 'clickUrl'],
    ['click', 'clickUrl'],
    ['url', 'clickUrl'],
    ['link', 'clickUrl'],
  ],
};

/**
 * Normalizes open-weight model argument aliases before tool schema validation & execution.
 * Never overwrites a canonical key that is already present and non-empty.
 */
export function normalizeToolArguments(
  toolName: string,
  rawArguments: string | Record<string, unknown>,
): AliasRepairResult {
  let parsed: Record<string, unknown>;
  if (typeof rawArguments === 'string') {
    const trimmed = rawArguments.trim();
    if (!trimmed) {
      return {
        ok: true,
        normalizedArgs: {},
        normalizedJson: '{}',
        aliasesApplied: [],
      };
    }
    try {
      const obj = JSON.parse(trimmed) as unknown;
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return {
          ok: false,
          normalizedArgs: {},
          normalizedJson: trimmed,
          aliasesApplied: [],
          parseError: 'Tool arguments must be a JSON object.',
        };
      }
      parsed = { ...(obj as Record<string, unknown>) };
    } catch (err) {
      return {
        ok: false,
        normalizedArgs: {},
        normalizedJson: trimmed,
        aliasesApplied: [],
        parseError: err instanceof Error ? err.message : 'Malformed tool arguments JSON.',
      };
    }
  } else if (rawArguments && typeof rawArguments === 'object' && !Array.isArray(rawArguments)) {
    parsed = { ...rawArguments };
  } else {
    return {
      ok: true,
      normalizedArgs: {},
      normalizedJson: '{}',
      aliasesApplied: [],
    };
  }

  const aliasesApplied: Array<{ from: string; to: string }> = [];
  const rules: Array<[string, string]> = [
    ...GLOBAL_ARG_ALIASES,
    ...(TOOL_SPECIFIC_ALIASES[toolName] ?? []),
  ];

  for (const [fromKey, toKey] of rules) {
    if (!(fromKey in parsed)) continue;
    const existingCanonical = parsed[toKey];
    const hasCanonical =
      existingCanonical !== undefined &&
      existingCanonical !== null &&
      !(typeof existingCanonical === 'string' && existingCanonical.trim() === '');
    if (!hasCanonical) {
      parsed[toKey] = parsed[fromKey];
      aliasesApplied.push({ from: fromKey, to: toKey });
    }
    delete parsed[fromKey];
  }

  return {
    ok: true,
    normalizedArgs: parsed,
    normalizedJson: JSON.stringify(parsed),
    aliasesApplied,
  };
}

// ── 3. 3-Strike Storm-Breaker & Actionable Diagnostics ───────────────

function canonicalizeArgsForHash(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(canonicalizeArgsForHash);
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(obj).sort()) {
      sorted[k] = canonicalizeArgsForHash(obj[k]);
    }
    return sorted;
  }
  return val;
}

export function hashToolCallSignature(
  toolName: string,
  normalizedArgs: Record<string, unknown> | string,
): string {
  const canonical =
    typeof normalizedArgs === 'string'
      ? normalizedArgs.trim()
      : JSON.stringify(canonicalizeArgsForHash(normalizedArgs));
  return crypto
    .createHash('sha256')
    .update(`${toolName}::${canonical}`)
    .digest('hex')
    .slice(0, 16);
}

/**
 * Rewrites cryptic tool / OS / JSON errors into concise, actionable diagnostics
 * so open-weight models can self-correct on strikes 1–2 instead of blindly retrying.
 */
export function rewriteToolErrorDiagnostic(
  toolName: string,
  rawError: string,
  strikeCount: number,
  maxStrikes = 3,
): string {
  const err = String(rawError || 'Unknown tool error').trim();
  const compactErr = err.replace(/\s+/g, ' ').slice(0, 240);

  let hint = 'Change your arguments or pick an alternative tool/approach before retrying.';
  if (/ENOENT|no such file|not found/i.test(err)) {
    hint = 'Verify the exact path exists first (check spelling and directory) before retrying.';
  } else if (/EACCES|EPERM|permission denied|blocked|not allowed|disabled in L5|L4/i.test(err)) {
    hint = 'This path or command is blocked by security policy; do not retry the same call — use an allowed read-only path or explain the constraint.';
  } else if (/malformed|JSON|unexpected token|required/i.test(err)) {
    hint = 'Supply valid JSON with all required canonical parameters (e.g., path, command, query, url, question).';
  } else if (/timeout|ETIMEDOUT|aborted/i.test(err)) {
    hint = 'The call timed out; narrow the scope, reduce payload size, or answer from local context.';
  } else if (/HTTP 4\d\d|HTTP 5\d\d|status 4\d\d|status 5\d\d/i.test(err)) {
    hint = 'The remote endpoint rejected or failed the request; verify the URL or switch to another source.';
  }

  return `[Tool Error · strike ${strikeCount}/${maxStrikes}] ${toolName}: ${compactErr}. Hint: ${hint}`;
}

export function logStormBreakerEvent(params: {
  sessionKey?: string;
  runId?: string;
  toolName: string;
  argsHash: string;
  strikeCount: number;
  lastError: string;
}): void {
  try {
    const dir = path.dirname(THEIA_DEV_LOG_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const line =
      JSON.stringify({
        event: 'STORM_BREAKER_TRIPPED',
        timestamp: new Date().toISOString(),
        sessionKey: params.sessionKey || 'unknown',
        runId: params.runId || 'unknown',
        toolName: params.toolName,
        argsHash: params.argsHash,
        strikeCount: params.strikeCount,
        lastError: params.lastError.slice(0, 300),
      }) + '\n';
    void fsp.appendFile(THEIA_DEV_LOG_PATH, line, 'utf8').catch(() => {});
  } catch {
    // non-fatal telemetry
  }
}

/**
 * Extracts an error message if a tool outcome represents a failure (either `ok === false`
 * or a JSON output containing `{ ok: false, error: "..." }`).
 */
export function extractToolFailureMessage(outcome: { ok: boolean; output: string }): string | null {
  if (!outcome.ok) {
    try {
      const parsed = JSON.parse(outcome.output) as { error?: string; message?: string };
      return parsed.error || parsed.message || outcome.output.slice(0, 240);
    } catch {
      return outcome.output.slice(0, 240) || 'Tool execution failed';
    }
  }
  const trimmed = (outcome.output || '').trim();
  if (trimmed.startsWith('{') && trimmed.includes('"ok"')) {
    try {
      const parsed = JSON.parse(trimmed) as { ok?: unknown; error?: unknown };
      if (parsed.ok === false) {
        return typeof parsed.error === 'string' && parsed.error.trim()
          ? parsed.error.trim()
          : 'Tool returned ok=false';
      }
    } catch {
      // not JSON
    }
  }
  return null;
}

export class StormBreaker {
  private readonly maxStrikes: number;
  private readonly sessionKey?: string;
  private readonly runId?: string;
  private readonly writeLog: boolean;
  private readonly strikes = new Map<string, number>();
  private trippedCount = 0;

  constructor(opts?: {
    maxStrikes?: number;
    sessionKey?: string;
    runId?: string;
    writeLog?: boolean;
  }) {
    this.maxStrikes = Math.max(1, opts?.maxStrikes ?? 3);
    this.sessionKey = opts?.sessionKey;
    this.runId = opts?.runId;
    this.writeLog = opts?.writeLog !== false;
  }

  recordSuccess(toolName: string, normalizedArgs: Record<string, unknown> | string): void {
    const hash = hashToolCallSignature(toolName, normalizedArgs);
    this.strikes.delete(hash);
  }

  recordError(
    toolName: string,
    normalizedArgs: Record<string, unknown> | string,
    rawError: string,
  ): StormBreakerStrikeResult {
    const argsHash = hashToolCallSignature(toolName, normalizedArgs);
    const nextStrike = (this.strikes.get(argsHash) ?? 0) + 1;
    this.strikes.set(argsHash, nextStrike);

    if (nextStrike >= this.maxStrikes) {
      this.trippedCount += 1;
      const diagnosticMessage = `STORM_BREAKER_TRIPPED: Halted repeated failing call to "${toolName}" (hash=${argsHash}) after ${nextStrike} identical failures. Last error: ${rawError.slice(0, 200)}`;
      if (this.writeLog) {
        logStormBreakerEvent({
          sessionKey: this.sessionKey,
          runId: this.runId,
          toolName,
          argsHash,
          strikeCount: nextStrike,
          lastError: rawError,
        });
      }
      return {
        tripped: true,
        strikeCount: nextStrike,
        maxStrikes: this.maxStrikes,
        argsHash,
        code: 'STORM_BREAKER_TRIPPED',
        diagnosticMessage,
        toolOutputJson: JSON.stringify({
          ok: false,
          code: 'STORM_BREAKER_TRIPPED',
          tool: toolName,
          argsHash,
          strikes: nextStrike,
          error: diagnosticMessage,
        }),
      };
    }

    const diagnosticMessage = rewriteToolErrorDiagnostic(toolName, rawError, nextStrike, this.maxStrikes);
    return {
      tripped: false,
      strikeCount: nextStrike,
      maxStrikes: this.maxStrikes,
      argsHash,
      diagnosticMessage,
      toolOutputJson: JSON.stringify({
        ok: false,
        tool: toolName,
        strike: nextStrike,
        maxStrikes: this.maxStrikes,
        error: diagnosticMessage,
      }),
    };
  }

  hasTripped(): boolean {
    return this.trippedCount > 0;
  }
}
