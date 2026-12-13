import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  NOTE_TO_SELF_MAX_CHARS,
  computeContextGauge,
  consumeCompactionStagePrompt,
  executeSessionCompaction,
  generateBootSnapshotReceipt,
  isToolAllowedInStage,
  resetCompactionNoticeState,
  validateNoteToSelf,
} from './aletheia-compaction.js';
import { MICRO_ALIAS_EXPANSIONS, expandStandaloneMicroAlias } from './aletheia-harness.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  resetCompactionNoticeState();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('aletheia-compaction & C-01/C-02/C-05 harness', () => {
  it('transitions gauge stages across normal -> notice -> warning -> forced thresholds', () => {
    const thresholds = { maxTokens: 120_000, softPct: 0.60, warningPct: 0.75, forcedPct: 0.85 };

    const normal = computeContextGauge({ usedTokens: 71_999, cycle: 0, thresholds });
    expect(normal.stage).toBe('normal');
    expect(normal.pct).toBe(60);

    const notice = computeContextGauge({ usedTokens: 72_000, cycle: 0, thresholds });
    expect(notice.stage).toBe('notice');
    expect(notice.pct).toBe(60);

    const warning = computeContextGauge({ usedTokens: 90_000, cycle: 0, thresholds });
    expect(warning.stage).toBe('warning');
    expect(warning.pct).toBe(75);

    const forced = computeContextGauge({ usedTokens: 102_000, cycle: 0, thresholds });
    expect(forced.stage).toBe('forced');
    expect(forced.pct).toBe(85);
  });

  it('injects notice hint once per cycle, warning every turn, and forced directive in forced stage', () => {
    const thresholds = { maxTokens: 100_000, softPct: 0.60, warningPct: 0.75, forcedPct: 0.85 };
    const sessionKey = 'agent:test:stage-prompts';

    const normal = computeContextGauge({ usedTokens: 10_000, cycle: 0, thresholds });
    expect(consumeCompactionStagePrompt(sessionKey, normal)).toBeNull();

    const notice = computeContextGauge({ usedTokens: 65_000, cycle: 0, thresholds });
    const firstNotice = consumeCompactionStagePrompt(sessionKey, notice);
    expect(firstNotice).toContain('CONTEXT GAUGE NOTICE');
    // Second call in same cycle must be suppressed (1x transient hint)
    expect(consumeCompactionStagePrompt(sessionKey, notice)).toBeNull();

    // New cycle allows 1x notice again
    const noticeCycle1 = computeContextGauge({ usedTokens: 65_000, cycle: 1, thresholds });
    expect(consumeCompactionStagePrompt(sessionKey, noticeCycle1)).toContain('CONTEXT GAUGE NOTICE');

    const warning = computeContextGauge({ usedTokens: 78_000, cycle: 1, thresholds });
    expect(consumeCompactionStagePrompt(sessionKey, warning)).toContain('CONTEXT GAUGE WARNING');
    expect(consumeCompactionStagePrompt(sessionKey, warning)).toContain('self_compact');

    const forced = computeContextGauge({ usedTokens: 90_000, cycle: 1, thresholds });
    expect(consumeCompactionStagePrompt(sessionKey, forced)).toContain('FORCED COMPACTION');
  });

  it('blocks all tools except self_compact in forced stage, and allows all tools otherwise', () => {
    expect(isToolAllowedInStage('fetch_url', 'normal')).toBe(true);
    expect(isToolAllowedInStage('run_server_cmd', 'notice')).toBe(true);
    expect(isToolAllowedInStage('web_search', 'warning')).toBe(true);

    expect(isToolAllowedInStage('fetch_url', 'forced')).toBe(false);
    expect(isToolAllowedInStage('web_search', 'forced')).toBe(false);
    expect(isToolAllowedInStage('run_server_cmd', 'forced')).toBe(false);
    expect(isToolAllowedInStage('dispatch_worker', 'forced')).toBe(false);
    expect(isToolAllowedInStage('consult_researcher', 'forced')).toBe(false);
    expect(isToolAllowedInStage('ask_jev_file', 'forced')).toBe(false);
    expect(isToolAllowedInStage('self_compact', 'forced')).toBe(true);
  });

  it('validates note_to_self bounds (1..12000 chars) and preserves exact bytes on compaction', async () => {
    expect(validateNoteToSelf('').ok).toBe(false);
    expect(validateNoteToSelf('   ').ok).toBe(false);
    expect(validateNoteToSelf('x'.repeat(NOTE_TO_SELF_MAX_CHARS + 1)).ok).toBe(false);
    expect(validateNoteToSelf('x'.repeat(NOTE_TO_SELF_MAX_CHARS)).ok).toBe(true);

    const dir = makeTempDir('aletheia-compact-');
    const logPath = path.join(dir, 'theia-dev.jsonl');
    const promptPath = path.join(dir, 'compaction-prompt.md');
    fs.writeFileSync(promptPath, '# Compaction Prompt\nPreserve exact goal and F/D/O/R/Q/A codes.\n', 'utf-8');

    const verbatimNote =
      '  KEEP EXACT SPACING\nGoal: Verify D1 & R2 on /srv/aletheia/stack/theia-nerve\nUnicode: ℰ ≺ □ ¬∃p₄ — exact-bytes-42!  ';

    const result = await executeSessionCompaction({
      sessionKey: 'agent:test:verbatim',
      currentCycle: 0,
      noteToSelf: verbatimNote,
      trigger: 'tool',
      compactionPromptPath: promptPath,
      logPath,
      messages: [
        { id: 'u1', role: 'user', content: 'Audit D1 and R2 in /srv/aletheia/stack/theia-nerve/server/index.ts', timestamp: 1000 },
        { id: 'a1', role: 'assistant', content: 'Checked D1 and R2. Ready to compact.', timestamp: 2000 },
      ],
    });

    expect(result.cycle).toBe(1);
    expect(result.trimmedMessages).toBe(2);
    expect(result.noteToSelf).toBe(verbatimNote);
    expect(result.handoffContent.includes(verbatimNote)).toBe(true);
    expect(result.compactedMessages).toHaveLength(1);
    expect(result.compactedMessages[0].content.endsWith(verbatimNote)).toBe(true);
    expect(result.gauge.cycle).toBe(1);
    expect(result.gauge.stage).toBe('normal');

    const logLines = fs.readFileSync(logPath, 'utf-8').trim().split('\n');
    expect(logLines).toHaveLength(1);
    const parsedLog = JSON.parse(logLines[0]);
    expect(parsedLog.event).toBe('compaction');
    expect(parsedLog.sessionKey).toBe('agent:test:verbatim');
    expect(parsedLog.cycle).toBe(1);
    expect(parsedLog.trimmedMessages).toBe(2);
  });

  it('expands standalone micro-aliases (scr/eli/foc/ref) case-insensitively and ignores non-exact text', () => {
    for (const key of ['scr', 'eli', 'foc', 'ref'] as const) {
      const lower = expandStandaloneMicroAlias(key);
      expect(lower.expanded).toBe(true);
      expect(lower.alias).toBe(key);
      expect(lower.text).toBe(MICRO_ALIAS_EXPANSIONS[key]);

      const upperPadded = expandStandaloneMicroAlias(`  ${key.toUpperCase()}  `);
      expect(upperPadded.expanded).toBe(true);
      expect(upperPadded.alias).toBe(key);
      expect(upperPadded.text).toBe(MICRO_ALIAS_EXPANSIONS[key]);
    }

    const nonMatches = [
      'script',
      'elite',
      'focus',
      'refactor',
      'scr please',
      'please scr',
      'ref.',
      'eli5',
      'write a script about focus and ref',
      '',
    ];
    for (const sample of nonMatches) {
      const res = expandStandaloneMicroAlias(sample);
      expect(res.expanded).toBe(false);
      expect(res.alias).toBeUndefined();
      expect(res.text).toBe(sample);
    }
  });

  it('generates deterministic boot SHA-256 receipts with zero secret leakage', () => {
    const dir = makeTempDir('aletheia-boot-');
    const promptsDir = path.join(dir, 'prompts');
    fs.mkdirSync(promptsDir, { recursive: true });
    fs.writeFileSync(path.join(promptsDir, 'talk-persona.md'), '# Talk Persona\n', 'utf-8');
    fs.writeFileSync(path.join(promptsDir, 'compaction-prompt.md'), '# Compaction\n', 'utf-8');
    const logPath = path.join(dir, 'theia-dev.jsonl');

    const secretSentinel = 'sk-or-v1-SUPER_SECRET_SENTINEL_999999';
    const receipt = generateBootSnapshotReceipt({
      promptsDir,
      logPath,
      harnessConfig: {
        talkModel: 'deepseek/deepseek-v4.1-flash-1017',
        grokProhibited: true,
        OPENROUTER_API_KEY: secretSentinel,
        nested: {
          authToken: secretSentinel,
          safeFlag: true,
        },
      },
    });

    expect(receipt.fileCount).toBe(2);
    expect(receipt.combinedSha256).toHaveLength(64);
    expect(receipt.combinedSha256Prefix).toBe(receipt.combinedSha256.slice(0, 16));
    expect(receipt.files.every((f) => f.sha256.length === 64 && f.bytes > 0)).toBe(true);

    const receiptJson = JSON.stringify(receipt);
    const logContent = fs.readFileSync(logPath, 'utf-8');
    expect(receiptJson).not.toContain(secretSentinel);
    expect(logContent).not.toContain(secretSentinel);
    expect(logContent).not.toContain('OPENROUTER_API_KEY');

    const parsedLog = JSON.parse(logContent.trim());
    expect(parsedLog.event).toBe('boot_snapshot');
    expect(parsedLog.fileCount).toBe(2);
    expect(parsedLog.combinedSha256Prefix).toBe(receipt.combinedSha256Prefix);
  });
});
