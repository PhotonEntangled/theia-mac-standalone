import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  StormBreaker,
  extractPlainTextToolCalls,
  extractToolFailureMessage,
  normalizeToolArguments,
  stripLeakedToolCallMarkup,
} from './aletheia-tool-middleware.js';
import {
  parseDevLogToCassettes,
  recordFailureCassettes,
  replayCassette,
  runReplaySuite,
  serializeCassetteCanonical,
} from './aletheia-replay.js';

const tmpDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-middleware-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('aletheia-tool-middleware: DeepSeek fallback parser, alias repair & 3-strike Storm-Breaker', () => {
  it('recovers embedded JSON tool calls from plain-text DeepSeek output and strips raw JSON', () => {
    const allowed = new Set(['ask_jev_file', 'run_server_cmd', 'web_search']);
    const rawContent = [
      'Checking the prompt file now.',
      '```json',
      '{"name": "ask_jev_file", "arguments": {"file_path": "/srv/aletheia/prompts/SOUL.md", "query_text": "Is Grok banned?"}}',
      '```',
    ].join('\n');

    const res = extractPlainTextToolCalls(rawContent, allowed, 1);
    expect(res.recoveredCalls).toHaveLength(1);
    expect(res.recoveredCalls[0].name).toBe('ask_jev_file');
    expect(JSON.parse(res.recoveredCalls[0].arguments)).toEqual({
      file_path: '/srv/aletheia/prompts/SOUL.md',
      query_text: 'Is Grok banned?',
    });
    expect(res.cleanedContent).toBe('Checking the prompt file now.');
  });

  it('recovers XML-wrapped <tool_call> blocks and ignores disallowed tool names', () => {
    const allowed = new Set(['web_search']);
    const xmlContent =
      '<tool_call>{"tool": "web_search", "args": {"query_text": "aletheia harness"}}</tool_call>';
    const okRes = extractPlainTextToolCalls(xmlContent, allowed);
    expect(okRes.recoveredCalls).toHaveLength(1);
    expect(okRes.recoveredCalls[0].name).toBe('web_search');
    expect(okRes.cleanedContent).toBe('');

    const ignored = extractPlainTextToolCalls(
      '{"name": "not_a_real_tool", "arguments": {"foo": "bar"}}',
      allowed,
    );
    expect(ignored.recoveredCalls).toHaveLength(0);
  });

  it('normalizes open-weight argument aliases without overwriting canonical keys', () => {
    const r1 = normalizeToolArguments('ask_jev_file', {
      file_path: '/srv/aletheia/prompts/SOUL.md',
      query_text: 'Check policy',
    });
    expect(r1.ok).toBe(true);
    expect(r1.normalizedArgs).toEqual({
      path: '/srv/aletheia/prompts/SOUL.md',
      question: 'Check policy',
    });
    expect(r1.aliasesApplied.length).toBeGreaterThanOrEqual(2);

    const r2 = normalizeToolArguments(
      'run_server_cmd',
      JSON.stringify({ cmd: 'git status', working_dir: '/srv/aletheia/stack/theia-nerve' }),
    );
    expect(r2.ok).toBe(true);
    expect(r2.normalizedArgs).toEqual({
      command: 'git status',
      cwd: '/srv/aletheia/stack/theia-nerve',
    });

    // Canonical key wins over alias if both are supplied
    const r3 = normalizeToolArguments('run_server_cmd', {
      command: 'git log -n 1',
      shell: 'rm -rf /',
    });
    expect(r3.normalizedArgs).toEqual({ command: 'git log -n 1' });
  });

  it('rewrites diagnostics on strikes 1-2 and trips STORM_BREAKER_TRIPPED on strike 3', () => {
    const breaker = new StormBreaker({ maxStrikes: 3, writeLog: false });
    const args = { command: 'cat /root/secret' };

    const s1 = breaker.recordError('run_server_cmd', args, 'EACCES: permission denied');
    expect(s1.tripped).toBe(false);
    expect(s1.strikeCount).toBe(1);
    expect(s1.diagnosticMessage).toContain('strike 1/3');
    expect(s1.diagnosticMessage).toContain('Hint:');

    const s2 = breaker.recordError('run_server_cmd', args, 'EACCES: permission denied');
    expect(s2.tripped).toBe(false);
    expect(s2.strikeCount).toBe(2);

    const s3 = breaker.recordError('run_server_cmd', args, 'EACCES: permission denied');
    expect(s3.tripped).toBe(true);
    expect(s3.code).toBe('STORM_BREAKER_TRIPPED');
    expect(breaker.hasTripped()).toBe(true);
    expect(JSON.parse(s3.toolOutputJson).code).toBe('STORM_BREAKER_TRIPPED');

    expect(extractToolFailureMessage({ ok: true, output: '{"ok":false,"error":"bad path"}' })).toBe('bad path');
    expect(extractToolFailureMessage({ ok: true, output: '{"ok":true}' })).toBeNull();
  });
});

describe('aletheia-replay: offline JSONL cassette trajectory replay', () => {
  it('parses dev logs, records failure cassettes canonically, and passes offline replay suite', () => {
    const dir = makeTempDir();
    const logFile = path.join(dir, 'theia-dev.jsonl');
    const cassettesDir = path.join(dir, 'cassettes');

    const sampleLog = [
      JSON.stringify({
        timestamp: '2026-12-04T10:44:59.741Z',
        sessionKey: 'agent:main:main',
        runId: 'talk-cf6071e4-b33',
        mode: 'talk',
        escalatedTier: 'talk',
        escalated: false,
        model: 'deepseek/deepseek-v4.1-flash-1017',
        toolsCalled: [],
        latencyMs: 500,
        costUsd: 0.0001,
        strippedActionCount: 0,
        error: null,
      }),
      JSON.stringify({
        timestamp: '2026-12-04T10:46:01.000Z',
        sessionKey: 'agent:main:main',
        runId: 'talk-deadbeef-001',
        mode: 'talk',
        escalatedTier: 'value',
        escalated: true,
        model: 'z-ai/glm-5.3-flash',
        toolsCalled: ['run_server_cmd'],
        latencyMs: 1200,
        costUsd: 0.0002,
        strippedActionCount: 0,
        error: 'Tool timeout on run_server_cmd',
      }),
    ].join('\n');

    fs.writeFileSync(logFile, sampleLog, 'utf8');

    const parsed = parseDevLogToCassettes(sampleLog);
    expect(parsed).toHaveLength(2);
    expect(parsed[1].category).toBe('failure');

    // Canonical serialization strips timestamps for clean git diffs
    const serialized = serializeCassetteCanonical(parsed[1]);
    expect(serialized).toContain('<ISO_TS>');
    expect(serialized).not.toContain('2026-12-04T10:46:01.000Z');

    // RECORD mode exports failure turns to disk
    const recorded = recordFailureCassettes(logFile, cassettesDir);
    expect(recorded.exportedCount).toBe(1);
    expect(fs.existsSync(recorded.files[0])).toBe(true);

    // REPLAY mode runs offline with zero failures
    const suite = runReplaySuite({ logPath: logFile, cassettesDir, includeDevLog: true });
    expect(suite.total).toBeGreaterThanOrEqual(7);
    expect(suite.failed).toBe(0);

    // Banned model check fails deterministically if a Grok model appears
    const bannedCheck = replayCassette({
      schemaVersion: 1,
      id: 'test-banned-grok',
      source: 'golden',
      category: 'security',
      description: 'Should reject Grok',
      input: { model: 'x-ai/grok-4' },
      expectations: { forbidBannedModels: true },
    });
    expect(bannedCheck.passed).toBe(false);
  });
});

describe('MiMo V2.6 Pro XML <tool_call> parser and sanitizer', () => {
  it('parses MiMo XML <tool_call><function=run_server_cmd><parameter=command>...</parameter></function></tool_call>', () => {
    const raw =
      'Let me inspect the server.\n' +
      '<tool_call><function=run_server_cmd><parameter=command>python3 -c "print(42)"</parameter></function></tool_call>';
    const allowed = new Set(['run_server_cmd', 'read_vault_note']);
    const result = extractPlainTextToolCalls(raw, allowed, 1);

    expect(result.recoveredCalls).toHaveLength(1);
    expect(result.recoveredCalls[0].name).toBe('run_server_cmd');
    expect(JSON.parse(result.recoveredCalls[0].arguments)).toEqual({
      command: 'python3 -c "print(42)"',
    });
    expect(result.cleanedContent).toBe('Let me inspect the server.');
  });

  it('strips leaked or partial <tool_call> XML markup as defense-in-depth', () => {
    const leaked =
      'Here is the summary.\n<tool_call><function=unknown_tool><parameter=x>1</parameter></function></tool_call>';
    expect(stripLeakedToolCallMarkup(leaked)).toBe('Here is the summary.');

    const streaming = 'Checking status... <tool_call><function=run_server_cmd><parameter=command>ls';
    expect(stripLeakedToolCallMarkup(streaming, { isStreaming: true })).toBe('Checking status...');
  });
});
