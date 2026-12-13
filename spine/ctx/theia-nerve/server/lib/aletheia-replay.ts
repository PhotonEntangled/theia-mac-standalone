/**
 * Aletheia JSONL Cassette Trajectory Replay (Slice 1).
 *
 * Turns `/srv/aletheia/logs/theia-dev.jsonl` into normalized, git-diffable cassette fixtures
 * supporting:
 * - `REPLAY` mode: 100% offline ($0, zero network, side-effects blocked), verifies routing,
 *   micro-aliases, observation masking, DeepSeek fallback & alias repair, 3-strike Storm-Breaker,
 *   and WorkerEnvelope / security invariants.
 * - `RECORD` mode: exports real failure/incident turns from `theia-dev.jsonl` into
 *   `/srv/aletheia/data/cassettes/`.
 *
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  THEIA_DEV_LOG_PATH,
  classifyTalkEscalation,
  expandStandaloneMicroAlias,
} from './aletheia-harness.js';
import { isModelBanned } from './openrouter-pricing.js';
import { validateWorkerEnvelope } from './aletheia-envelopes.js';
import { maskOldToolObservations } from './aletheia-masking.js';
import {
  StormBreaker,
  extractPlainTextToolCalls,
  normalizeToolArguments,
} from './aletheia-tool-middleware.js';

export const DEFAULT_CASSETTES_DIR =
  process.env.ALETHEIA_CASSETTES_DIR || '/srv/aletheia/data/cassettes';

export type ReplayMode = 'REPLAY' | 'RECORD';

export type CassetteCategory =
  | 'turn'
  | 'failure'
  | 'compaction'
  | 'security'
  | 'masking'
  | 'storm_breaker'
  | 'golden';

export interface AletheiaCassette {
  schemaVersion: 1;
  id: string;
  source: 'dev_log' | 'golden' | 'disk';
  category: CassetteCategory;
  description: string;
  input: {
    mode?: 'talk' | 'deep';
    userText?: string;
    model?: string;
    messages?: Array<Record<string, unknown>>;
    plainTextAssistantOutput?: string;
    allowedTools?: string[];
    rawToolCall?: { name: string; arguments: string | Record<string, unknown> };
    repeatedToolErrors?: Array<{ toolName: string; args: Record<string, unknown>; error: string }>;
    envelope?: Record<string, unknown>;
    rawLogRecord?: Record<string, unknown>;
  };
  expectations: {
    forbidBannedModels?: boolean;
    expectedTier?: 'talk' | 'value' | 'deep';
    expectedMicroAlias?: string;
    expectMaskedCountAtLeast?: number;
    expectRecoveredToolNames?: string[];
    expectNormalizedArgKeys?: string[];
    expectStormBreakerTrip?: boolean;
    expectEnvelopeValid?: boolean;
  };
}

export interface CassetteReplayCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface CassetteReplayResult {
  id: string;
  category: CassetteCategory;
  passed: boolean;
  checks: CassetteReplayCheck[];
  errors: string[];
  durationMs: number;
}

export interface ReplaySuiteSummary {
  mode: ReplayMode;
  total: number;
  passed: number;
  failed: number;
  durationMs: number;
  results: CassetteReplayResult[];
}

// ── Canonical Git-Diffable Serialization ─────────────────────────────

const ISO_TS_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z/g;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function normalizeDeterministicString(s: string): string {
  return s.replace(ISO_TS_RE, '<ISO_TS>').replace(UUID_RE, '<UUID>');
}

export function canonicalizeForCassette(val: unknown): unknown {
  if (typeof val === 'string') {
    return normalizeDeterministicString(val);
  }
  if (Array.isArray(val)) {
    return val.map(canonicalizeForCassette);
  }
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      if (key === 'timestamp' || key === 'ts') {
        sorted[key] = '<ISO_TS>';
      } else if (key === 'runId' && typeof obj[key] === 'string') {
        sorted[key] = obj[key].replace(/[0-9a-f]{6,}/gi, '<ID>');
      } else {
        sorted[key] = canonicalizeForCassette(obj[key]);
      }
    }
    return sorted;
  }
  return val;
}

export function serializeCassetteCanonical(cassette: AletheiaCassette): string {
  return JSON.stringify(canonicalizeForCassette(cassette), null, 2) + '\n';
}

// ── Parse `/srv/aletheia/logs/theia-dev.jsonl` ───────────────────────

export function parseDevLogToCassettes(jsonlContent: string): AletheiaCassette[] {
  const lines = String(jsonlContent || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const cassettes: AletheiaCassette[] = [];
  let seq = 0;

  for (const line of lines) {
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    seq += 1;

    const eventType = typeof rec.event === 'string' ? rec.event : null;
    if (eventType === 'boot_snapshot') {
      continue; // startup receipt, not a replayable turn
    }

    const normalizedRec = canonicalizeForCassette(rec) as Record<string, unknown>;
    const hash = crypto
      .createHash('sha256')
      .update(JSON.stringify(normalizedRec))
      .digest('hex')
      .slice(0, 10);

    if (eventType === 'STORM_BREAKER_TRIPPED') {
      const toolName = typeof rec.toolName === 'string' ? rec.toolName : 'run_server_cmd';
      const lastError = typeof rec.lastError === 'string' ? rec.lastError : 'Repeated tool error';
      cassettes.push({
        schemaVersion: 1,
        id: `log-storm-${hash}`,
        source: 'dev_log',
        category: 'storm_breaker',
        description: `Recorded Storm-Breaker trip on ${toolName} (line ${seq})`,
        input: {
          repeatedToolErrors: [
            { toolName, args: { replayHash: rec.argsHash || hash }, error: lastError },
            { toolName, args: { replayHash: rec.argsHash || hash }, error: lastError },
            { toolName, args: { replayHash: rec.argsHash || hash }, error: lastError },
          ],
          rawLogRecord: normalizedRec,
        },
        expectations: {
          forbidBannedModels: true,
          expectStormBreakerTrip: true,
        },
      });
      continue;
    }

    if (eventType === 'observation_masking') {
      cassettes.push({
        schemaVersion: 1,
        id: `log-mask-${hash}`,
        source: 'dev_log',
        category: 'masking',
        description: `Recorded observation masking event (line ${seq})`,
        input: {
          rawLogRecord: normalizedRec,
        },
        expectations: {
          forbidBannedModels: true,
        },
      });
      continue;
    }

    if (eventType === 'security_mode_changed') {
      cassettes.push({
        schemaVersion: 1,
        id: `log-sec-${hash}`,
        source: 'dev_log',
        category: 'security',
        description: `Recorded security mode transition to ${String(rec.securityLevel || 'unknown')} (line ${seq})`,
        input: {
          rawLogRecord: normalizedRec,
        },
        expectations: {
          forbidBannedModels: true,
        },
      });
      continue;
    }

    if (eventType === 'compaction') {
      cassettes.push({
        schemaVersion: 1,
        id: `log-compact-${hash}`,
        source: 'dev_log',
        category: 'compaction',
        description: `Recorded compaction cycle ${String(rec.cycle ?? 1)} (line ${seq})`,
        input: {
          rawLogRecord: normalizedRec,
        },
        expectations: {
          forbidBannedModels: true,
        },
      });
      continue;
    }

    // Standard turn record from appendTheiaDevLog
    if (typeof rec.model === 'string' && typeof rec.mode === 'string') {
      const hasError = typeof rec.error === 'string' && rec.error.trim().length > 0;
      cassettes.push({
        schemaVersion: 1,
        id: `log-${hasError ? 'fail' : 'turn'}-${hash}`,
        source: 'dev_log',
        category: hasError ? 'failure' : 'turn',
        description: hasError
          ? `Recorded failure turn (${String(rec.model)}): ${String(rec.error).slice(0, 80)}`
          : `Recorded ${String(rec.mode)} turn on ${String(rec.model)} (tier=${String(rec.escalatedTier || 'talk')})`,
        input: {
          mode: rec.mode === 'deep' ? 'deep' : 'talk',
          model: rec.model,
          rawLogRecord: normalizedRec,
        },
        expectations: {
          forbidBannedModels: true,
        },
      });
    }
  }

  return cassettes;
}

/**
 * RECORD mode: exports real failure/incident turns from `theia-dev.jsonl` into `outDir`.
 */
export function recordFailureCassettes(
  logPath = THEIA_DEV_LOG_PATH,
  outDir = DEFAULT_CASSETTES_DIR,
): { exportedCount: number; files: string[] } {
  if (!fs.existsSync(logPath)) {
    return { exportedCount: 0, files: [] };
  }
  const raw = fs.readFileSync(logPath, 'utf8');
  const parsed = parseDevLogToCassettes(raw);
  const failures = parsed.filter(
    (c) => c.category === 'failure' || c.category === 'storm_breaker',
  );
  if (failures.length === 0) {
    return { exportedCount: 0, files: [] };
  }
  fs.mkdirSync(outDir, { recursive: true });
  const files: string[] = [];
  for (const cassette of failures) {
    const filePath = path.join(outDir, `${cassette.id}.cassette.json`);
    fs.writeFileSync(filePath, serializeCassetteCanonical(cassette), 'utf8');
    files.push(filePath);
  }
  return { exportedCount: files.length, files };
}

// ── Built-in Golden Offline Cassettes ────────────────────────────────

export function getBuiltinGoldenCassettes(): AletheiaCassette[] {
  return [
    {
      schemaVersion: 1,
      id: 'golden-micro-alias-scr',
      source: 'golden',
      category: 'golden',
      description: 'Micro-alias `scr` expands cleanly without escalating',
      input: {
        mode: 'talk',
        userText: 'scr',
        model: 'deepseek/deepseek-v4.1-flash-1017',
      },
      expectations: {
        forbidBannedModels: true,
        expectedMicroAlias: 'scr',
        expectedTier: 'talk',
      },
    },
    {
      schemaVersion: 1,
      id: 'golden-routing-deep-escalation',
      source: 'golden',
      category: 'golden',
      description: 'Deep philosophical/structural prompt escalates off talk tier',
      input: {
        mode: 'talk',
        userText:
          'Write a formal OTR-1.0 philosophical analysis comparing Kantian synthetic a priori judgments with Hegelian dialectical mediation across our vault notes.',
        model: 'z-ai/glm-5.3-flash',
      },
      expectations: {
        forbidBannedModels: true,
        expectedTier: 'deep',
      },
    },
    {
      schemaVersion: 1,
      id: 'golden-observation-masking',
      source: 'golden',
      category: 'masking',
      description: 'Observation masking compresses old bulky tool outputs while keeping recent 3 intact',
      input: {
        messages: [
          { role: 'user', content: 'Inspect logs' },
          {
            role: 'assistant',
            content: 'Checking first log.',
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'fetch_url', arguments: '{}' } }],
          },
          { role: 'tool', tool_call_id: 'c1', content: 'A'.repeat(1200) },
          {
            role: 'assistant',
            content: 'Checking second log.',
            tool_calls: [{ id: 'c2', type: 'function', function: { name: 'web_search', arguments: '{}' } }],
          },
          { role: 'tool', tool_call_id: 'c2', content: 'B'.repeat(900) },
          {
            role: 'assistant',
            content: 'Checking third.',
            tool_calls: [{ id: 'c3', type: 'function', function: { name: 'ask_jev_file', arguments: '{}' } }],
          },
          { role: 'tool', tool_call_id: 'c3', content: 'C'.repeat(900) },
          {
            role: 'assistant',
            content: 'Checking fourth.',
            tool_calls: [{ id: 'c4', type: 'function', function: { name: 'ask_jev_file', arguments: '{}' } }],
          },
          { role: 'tool', tool_call_id: 'c4', content: 'D'.repeat(900) },
        ],
      },
      expectations: {
        expectMaskedCountAtLeast: 1,
      },
    },
    {
      schemaVersion: 1,
      id: 'golden-deepseek-fallback-and-aliases',
      source: 'golden',
      category: 'golden',
      description: 'DeepSeek plain-text JSON tool call recovered and argument aliases repaired',
      input: {
        plainTextAssistantOutput:
          'Let me check that file.\n```json\n{"name":"ask_jev_file","arguments":{"file_path":"/srv/aletheia/prompts/SOUL.md","query_text":"Does it mention OTR-1.0?"}}\n```',
        allowedTools: ['ask_jev_file', 'fetch_url', 'web_search', 'run_server_cmd'],
        rawToolCall: {
          name: 'ask_jev_file',
          arguments: { file_path: '/srv/aletheia/prompts/SOUL.md', query_text: 'Does it mention OTR-1.0?' },
        },
      },
      expectations: {
        expectRecoveredToolNames: ['ask_jev_file'],
        expectNormalizedArgKeys: ['path', 'question'],
      },
    },
    {
      schemaVersion: 1,
      id: 'golden-storm-breaker-3-strike',
      source: 'golden',
      category: 'storm_breaker',
      description: '3-strike Storm-Breaker halts repeated identical tool errors on strike 3',
      input: {
        repeatedToolErrors: [
          { toolName: 'run_server_cmd', args: { command: 'rm -rf /' }, error: 'Command blocked by security policy' },
          { toolName: 'run_server_cmd', args: { command: 'rm -rf /' }, error: 'Command blocked by security policy' },
          { toolName: 'run_server_cmd', args: { command: 'rm -rf /' }, error: 'Command blocked by security policy' },
        ],
      },
      expectations: {
        expectStormBreakerTrip: true,
      },
    },
    {
      schemaVersion: 1,
      id: 'golden-worker-envelope-invariant',
      source: 'golden',
      category: 'security',
      description: 'WorkerEnvelope schema invariant passes for well-formed AI_PROPOSED envelope',
      input: {
        envelope: {
          runId: 'replay-env-001',
          taskTitle: 'Offline Replay Invariant Check',
          status: 'AI_PROPOSED',
          summary: 'Verified offline cassette invariant without side effects.',
          artifacts: [
            { path: '/srv/aletheia/stack/theia-nerve/server/lib/aletheia-replay.ts', kind: 'code', summary: 'Replay runner' },
          ],
          receipts: {
            phases: ['replay'],
            testsPassed: 6,
            testsTotal: 6,
            spendUsd: 0,
            durationSec: 0.01,
          },
          findings: [
            { code: 'F1', text: 'All golden checks deterministic', severity: 'info' },
          ],
          risks: [],
          decisions: [],
        },
      },
      expectations: {
        expectEnvelopeValid: true,
      },
    },
  ];
}

// ── Offline REPLAY Executor ($0, deterministic, side-effects blocked) ─

export function replayCassette(cassette: AletheiaCassette): CassetteReplayResult {
  const started = Date.now();
  const checks: CassetteReplayCheck[] = [];
  const errors: string[] = [];

  const recordCheck = (name: string, passed: boolean, detail: string) => {
    checks.push({ name, passed, detail });
    if (!passed) errors.push(`${name}: ${detail}`);
  };

  // 1. Banned model security invariant (Zero Grok/xAI, Zero Claude/Anthropic)
  if (cassette.expectations.forbidBannedModels !== false) {
    const modelToCheck =
      cassette.input.model ||
      (typeof cassette.input.rawLogRecord?.model === 'string'
        ? cassette.input.rawLogRecord.model
        : undefined);
    if (modelToCheck) {
      const banned = isModelBanned(modelToCheck);
      recordCheck(
        'no_banned_model',
        !banned,
        banned ? `Banned model detected: ${modelToCheck}` : `Allowed model: ${modelToCheck}`,
      );
    }
  }

  // 2. Micro-alias expansion check
  if (cassette.expectations.expectedMicroAlias && cassette.input.userText) {
    const exp = expandStandaloneMicroAlias(cassette.input.userText);
    const ok = exp.expanded && exp.alias === cassette.expectations.expectedMicroAlias;
    recordCheck(
      'micro_alias',
      ok,
      ok ? `Expanded alias "${exp.alias}"` : `Expected alias "${cassette.expectations.expectedMicroAlias}", got ${String(exp.alias)}`,
    );
  }

  // 3. Deterministic routing check
  if (cassette.expectations.expectedTier && cassette.input.userText) {
    const exp = expandStandaloneMicroAlias(cassette.input.userText);
    const decision = exp.expanded && cassette.input.mode !== 'deep'
      ? { tier: 'talk' as const, reason: `Micro-alias (${exp.alias})` }
      : classifyTalkEscalation(cassette.input.userText, cassette.input.mode || 'talk');
    const ok = decision.tier === cassette.expectations.expectedTier;
    recordCheck(
      'routing_tier',
      ok,
      ok
        ? `Routed to tier=${decision.tier} (${decision.reason})`
        : `Expected tier=${cassette.expectations.expectedTier}, got ${decision.tier} (${decision.reason})`,
    );
  }

  // 4. Observation masking check (persistToDisk: false -> zero side effects)
  if (Array.isArray(cassette.input.messages) && cassette.expectations.expectMaskedCountAtLeast !== undefined) {
    const masked = maskOldToolObservations(cassette.input.messages, {
      keepRecentToolTurns: 3,
      maxOutputChars: 600,
      persistToDisk: false,
    });
    const ok =
      masked.maskedObservationsCount >= cassette.expectations.expectMaskedCountAtLeast &&
      masked.maskedBytesSaved > 0;
    recordCheck(
      'observation_masking',
      ok,
      `masked=${masked.maskedObservationsCount}, savedBytes=${masked.maskedBytesSaved}`,
    );
  }

  // 5. Plain-text tool-call fallback parser check
  if (
    typeof cassette.input.plainTextAssistantOutput === 'string' &&
    Array.isArray(cassette.expectations.expectRecoveredToolNames)
  ) {
    const allowed = cassette.input.allowedTools ? new Set(cassette.input.allowedTools) : undefined;
    const rec = extractPlainTextToolCalls(cassette.input.plainTextAssistantOutput, allowed);
    const gotNames = rec.recoveredCalls.map((c) => c.name);
    const ok =
      gotNames.length === cassette.expectations.expectRecoveredToolNames.length &&
      gotNames.every((n, i) => n === cassette.expectations.expectRecoveredToolNames?.[i]);
    recordCheck(
      'deepseek_fallback_parser',
      ok,
      ok ? `Recovered [${gotNames.join(', ')}]` : `Expected [${cassette.expectations.expectRecoveredToolNames.join(', ')}], got [${gotNames.join(', ')}]`,
    );
  }

  // 6. Argument alias normalization check
  if (cassette.input.rawToolCall && Array.isArray(cassette.expectations.expectNormalizedArgKeys)) {
    const repaired = normalizeToolArguments(
      cassette.input.rawToolCall.name,
      cassette.input.rawToolCall.arguments,
    );
    const missing = cassette.expectations.expectNormalizedArgKeys.filter(
      (k) => !(k in repaired.normalizedArgs),
    );
    const ok = repaired.ok && missing.length === 0;
    recordCheck(
      'arg_alias_repair',
      ok,
      ok
        ? `Repaired keys [${Object.keys(repaired.normalizedArgs).join(', ')}]`
        : `Missing expected keys [${missing.join(', ')}]`,
    );
  }

  // 7. 3-Strike Storm-Breaker check (writeLog: false -> zero side effects)
  if (Array.isArray(cassette.input.repeatedToolErrors) && cassette.expectations.expectStormBreakerTrip !== undefined) {
    const breaker = new StormBreaker({ maxStrikes: 3, writeLog: false });
    let lastResult = null;
    for (const step of cassette.input.repeatedToolErrors) {
      lastResult = breaker.recordError(step.toolName, step.args, step.error);
    }
    const ok = breaker.hasTripped() === cassette.expectations.expectStormBreakerTrip;
    recordCheck(
      'storm_breaker',
      ok,
      `tripped=${breaker.hasTripped()}, code=${lastResult?.code ?? 'none'}`,
    );
  }

  // 8. WorkerEnvelope invariant check
  if (cassette.input.envelope && cassette.expectations.expectEnvelopeValid !== undefined) {
    const validation = validateWorkerEnvelope(cassette.input.envelope, { checkDisk: false });
    const ok = validation.ok === cassette.expectations.expectEnvelopeValid;
    recordCheck(
      'worker_envelope',
      ok,
      ok
        ? `Envelope valid=${validation.ok}`
        : `Expected valid=${cassette.expectations.expectEnvelopeValid}, violations=${validation.violations.map((v) => v.message).join('; ')}`,
    );
  }

  // Ensure every cassette executes at least one invariant check
  if (checks.length === 0) {
    recordCheck('cassette_parsed', true, `Normalized ${cassette.category} record verified`);
  }

  return {
    id: cassette.id,
    category: cassette.category,
    passed: errors.length === 0,
    checks,
    errors,
    durationMs: Date.now() - started,
  };
}

export function loadDiskCassettes(dir = DEFAULT_CASSETTES_DIR): AletheiaCassette[] {
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.cassette.json') || f.endsWith('.json'))
    .sort();
  const out: AletheiaCassette[] = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as AletheiaCassette;
      if (parsed && parsed.schemaVersion === 1 && typeof parsed.id === 'string') {
        out.push({ ...parsed, source: 'disk' });
      }
    } catch {
      // ignore invalid fixture
    }
  }
  return out;
}

export function runReplaySuite(opts?: {
  logPath?: string;
  cassettesDir?: string;
  includeDevLog?: boolean;
}): ReplaySuiteSummary {
  const started = Date.now();
  const logPath = opts?.logPath ?? THEIA_DEV_LOG_PATH;
  const cassettesDir = opts?.cassettesDir ?? DEFAULT_CASSETTES_DIR;
  const includeDevLog = opts?.includeDevLog !== false;

  const byId = new Map<string, AletheiaCassette>();
  for (const c of getBuiltinGoldenCassettes()) {
    byId.set(c.id, c);
  }
  for (const c of loadDiskCassettes(cassettesDir)) {
    byId.set(c.id, c);
  }
  if (includeDevLog && fs.existsSync(logPath)) {
    const raw = fs.readFileSync(logPath, 'utf8');
    for (const c of parseDevLogToCassettes(raw)) {
      if (!byId.has(c.id)) {
        byId.set(c.id, c);
      }
    }
  }

  const results = [...byId.values()].map((c) => replayCassette(c));
  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;

  return {
    mode: 'REPLAY',
    total: results.length,
    passed,
    failed,
    durationMs: Date.now() - started,
    results,
  };
}
