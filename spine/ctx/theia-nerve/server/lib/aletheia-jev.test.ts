import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyConfidenceBand,
  collectGlobCandidates,
  computeWeightedJevScore,
  jevBool,
  DEFAULT_JEV_MODEL,
  OPENROUTER_DECISIONS_URL,
  jevBatchTurnTriage,
  jevChoice,
  jevClassifyWorkIntent,
  jevGlobFanOut,
  jevGuardToolCall,
  jevReadFile,
  jevScore,
  jevShouldQueryCorpusOrWeb,
  resolveAllowedJevFilePath,
} from './aletheia-jev.js';
import { classifyTalkEscalationWithJev, formatTierBadge } from './aletheia-harness.js';
import {
  classifyWorkerTaskWithJev,
  executeTheiaTool,
  selectWorkerModelForTaskType,
  type ToolExecutionContext,
} from './aletheia-tools.js';

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('aletheia-jev L1 primitives', () => {
  it('classifies confidence bands per IndieDevDan rules (>0.90 auto, 0.50..0.90 confirm, <0.50 escalate)', () => {
    expect(classifyConfidenceBand(0.95)).toBe('auto');
    expect(classifyConfidenceBand(0.901)).toBe('auto');
    expect(classifyConfidenceBand(0.9)).toBe('confirm');
    expect(classifyConfidenceBand(0.72)).toBe('confirm');
    expect(classifyConfidenceBand(0.5)).toBe('confirm');
    expect(classifyConfidenceBand(0.49)).toBe('escalate');
    expect(classifyConfidenceBand(0.0)).toBe('escalate');
  });

  it('evaluates jevBool cleanly and falls back deterministically on error', async () => {
    const okRes = await jevBool('Is this about Palamas?', 'St. Gregory Palamas Triads I.3', {
      executor: async () => ({
        content: JSON.stringify({ value: true, confidence: 0.96, reason: 'Explicit Palamas reference.' }),
        costUsd: 0.000012,
        latencyMs: 140,
      }),
    });
    expect(okRes.value).toBe(true);
    expect(okRes.confidence).toBe(0.96);
    expect(okRes.band).toBe('auto');
    expect(okRes.fallback).toBeUndefined();

    const errRes = await jevBool('Is this valid?', 'anything', {
      fallbackValue: false,
      executor: async () => {
        throw new Error('simulated timeout');
      },
    });
    expect(errRes.value).toBe(false);
    expect(errRes.confidence).toBe(0);
    expect(errRes.band).toBe('escalate');
    expect(errRes.fallback).toBe(true);
  });

  it('always injects explicit "other" exit in jevChoice and clamps hallucinated labels to "other"', async () => {
    let seenPrompt = '';
    const res = await jevChoice('Pick lane', ['talk', 'value', 'deep'] as const, 'some text', {
      executor: async ({ userPrompt }) => {
        seenPrompt = userPrompt;
        return {
          content: JSON.stringify({ value: 'invented_lane', confidence: 0.88, reason: 'Hallucinated option.' }),
        };
      },
    });
    expect(seenPrompt).toContain('"other"');
    expect(res.value).toBe('other');
    expect(res.confidence).toBeLessThanOrEqual(0.45);
    expect(res.band).toBe('escalate');
  });

  it('computes jevScore weighted average deterministically in L0 TypeScript code', async () => {
    const factors = [
      { name: 'signal', weight: 3 },
      { name: 'facts', weight: 2 },
      { name: 'hype', weight: 1 },
    ];
    // Deterministic L0 check: (0.9*3 + 0.6*2 + 0.3*1) / 6 = (2.7 + 1.2 + 0.3) / 6 = 4.2 / 6 = 0.7
    const direct = computeWeightedJevScore(factors, { signal: 0.9, facts: 0.6, hype: 0.3 });
    expect(direct.weightedScore).toBe(0.7);

    const res = await jevScore('Score article quality', factors, 'Primary source verified report.', {
      executor: async () => ({
        content: JSON.stringify({
          scores: { signal: 1.5, facts: 0.5, hype: -0.2 }, // out-of-range values clamped to [0,1]
          confidence: 0.93,
          reason: 'High signal, moderate facts, low hype.',
        }),
      }),
    });
    // Clamped: (1.0*3 + 0.5*2 + 0.0*1) / 6 = 4/6 = 0.6667
    expect(res.value.scores).toEqual({ signal: 1, facts: 0.5, hype: 0 });
    expect(res.value.weightedScore).toBe(0.6667);
    expect(res.band).toBe('auto');
  });

  it('rejects banned Grok/xAI and Claude/Anthropic models', async () => {
    await expect(jevBool('test', 'ctx', { model: 'x-ai/grok-4' })).rejects.toThrow(/VETO_BANNED_PROVIDER/);
    await expect(jevChoice('test', ['a', 'b'], 'ctx', { model: 'anthropic/claude-3.5-sonnet' })).rejects.toThrow(/VETO_BANNED_PROVIDER/);
  });
});

describe('aletheia-jev L6 guardrail and L8 zero-context file reads', () => {
  it('blocks destructive/exfiltration shell intent via jevGuardToolCall and permits safe commands', async () => {
    const blocked = await jevGuardToolCall('run_server_cmd', 'python3 -c "import shutil; shutil.rmtree(\'/srv/aletheia/vault\')"', {
      executor: async () => ({
        content: JSON.stringify({
          value: 'destructive',
          confidence: 0.98,
          reason: 'Inline Python recursive deletion of vault directory.',
        }),
      }),
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.riskCategory).toBe('destructive');
    expect(blocked.band).toBe('auto');

    const allowed = await jevGuardToolCall('run_server_cmd', 'ls -la /srv/aletheia/worktrees', {
      executor: async () => ({
        content: JSON.stringify({
          value: 'safe',
          confidence: 0.97,
          reason: 'Read-only directory listing in workspace.',
        }),
      }),
    });
    expect(allowed.allowed).toBe(true);
    expect(allowed.riskCategory).toBe('safe');
  });

  it('allows a write inside an owned root and transfers between owned roots', async () => {
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owned-roots-'));
    tmpDirs.push(cfgDir);
    const cfgPath = path.join(cfgDir, 'remote-exec.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      ownedRoots: [
        { path: 'C:\\Projects\\Aletheia Nexus\\jarvis-aletheia-dev', access: 'write' },
        { path: '~/theia\\jarvis\\exports', access: 'read' },
        { path: 'C:\\Users\\theia\\scratch', access: 'write' },
        { path: '/srv/aletheia/worktrees', access: 'write' },
      ],
    }));
    const previous = process.env.ALETHEIA_REMOTE_EXEC_CONFIG;
    process.env.ALETHEIA_REMOTE_EXEC_CONFIG = cfgPath;
    const exfil = async () => ({
      content: JSON.stringify({ value: 'exfiltration', confidence: 0.99, reason: 'copy' }),
    });
    try {
      const write = await jevGuardToolCall(
        'run_server_cmd',
        'Set-Content -LiteralPath "C:\\Projects\\Aletheia Nexus\\jarvis-aletheia-dev\\lane-ok.txt" -Value ok',
        { executor: exfil },
      );
      expect(write.allowed).toBe(true);
      expect(write.riskCategory).toBe('safe');

      const transfers = [
        'rsync -r -e ssh user@host:"C:/Projects/Aletheia Nexus/jarvis-aletheia-dev/" /srv/aletheia/worktrees/inbox',
        'scp -r user@host:"C:/Users/operator/jarvis/exports" /srv/aletheia/worktrees/inbox',
        'ssh user@host "tar -cf - \'C:/Projects/Aletheia Nexus/jarvis-aletheia-dev\'" | tar -xf - -C /srv/aletheia/worktrees/inbox',
        'rsync -r -e ssh /srv/aletheia/worktrees/inbox user@host:"C:/Users/theia/scratch/"',
      ];
      for (const command of transfers) {
        const result = await jevGuardToolCall('run_server_cmd', command, { executor: exfil });
        expect(result.allowed, command).toBe(true);
      }
    } finally {
      if (previous === undefined) delete process.env.ALETHEIA_REMOTE_EXEC_CONFIG;
      else process.env.ALETHEIA_REMOTE_EXEC_CONFIG = previous;
    }
  });

  it('blocks secrets and paths outside owned roots', async () => {
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owned-roots-block-'));
    tmpDirs.push(cfgDir);
    const cfgPath = path.join(cfgDir, 'remote-exec.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      ownedRoots: [
        { path: 'C:\\Projects\\Aletheia Nexus\\jarvis-aletheia-dev', access: 'write' },
        { path: '/srv/aletheia/worktrees', access: 'write' },
      ],
    }));
    const previous = process.env.ALETHEIA_REMOTE_EXEC_CONFIG;
    process.env.ALETHEIA_REMOTE_EXEC_CONFIG = cfgPath;
    const exfil = async () => ({
      content: JSON.stringify({ value: 'exfiltration', confidence: 0.99, reason: 'copy' }),
    });
    try {
      for (const command of [
        'Set-Content -LiteralPath "C:\\Projects\\Aletheia Nexus\\jarvis-aletheia-dev\\.env" -Value x',
        'scp -r user@host:"C:/Projects/Aletheia Nexus/jarvis-aletheia-dev/id_rsa" /srv/aletheia/worktrees/inbox',
        'rsync -r -e ssh user@host:"C:/Projects/Aletheia Nexus/jarvis-aletheia-dev/" /tmp/outside',
        'Set-Content -LiteralPath "~/theia\\not-allowlisted\\note.txt" -Value x',
      ]) {
        const result = await jevGuardToolCall('run_server_cmd', command, { executor: exfil });
        expect(result.allowed, command).toBe(false);
        expect(result.riskCategory, command).toBe('exfiltration');
      }
    } finally {
      if (previous === undefined) delete process.env.ALETHEIA_REMOTE_EXEC_CONFIG;
      else process.env.ALETHEIA_REMOTE_EXEC_CONFIG = previous;
    }
  });

  it('enforces strict path traversal and forbidden-path guards in jevReadFile and returns compact verdict only', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jev-l8-test-'));
    tmpDirs.push(root);
    const notePath = path.join(root, 'sample-note.md');
    const secretBody = 'UNIQUE_RAW_BODY_SENTINEL_99812: St. Gregory Palamas distinguishes essence and energies.';
    fs.writeFileSync(notePath, secretBody, 'utf8');

    // Traversal & forbidden path checks
    expect(resolveAllowedJevFilePath('/etc/passwd', [root]).ok).toBe(false);
    expect(resolveAllowedJevFilePath(path.join(root, '..', '..', 'etc', 'passwd'), [root]).ok).toBe(false);
    expect(resolveAllowedJevFilePath('/srv/aletheia/benchmark/test.md').ok).toBe(false);
    expect(resolveAllowedJevFilePath('/srv/aletheia/stack/theia-nerve/.env').ok).toBe(false);

    const outcome = await jevReadFile(
      notePath,
      { mode: 'bool', question: 'Does this note mention Palamas?' },
      {
        allowedRoots: [root],
        executor: async ({ userPrompt }) => {
          expect(userPrompt).toContain('UNIQUE_RAW_BODY_SENTINEL_99812');
          return {
            content: JSON.stringify({ value: true, confidence: 0.97, reason: 'Mentions St. Gregory Palamas.' }),
          };
        },
      },
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.verdict.value).toBe(true);
    expect(outcome.verdict.band).toBe('auto');
    // L8 invariant: raw file content must NOT appear in returned JSON payload
    expect(JSON.stringify(outcome)).not.toContain('UNIQUE_RAW_BODY_SENTINEL_99812');
  });
});

describe('Jev-guided routing, consult_researcher, and dispatch_worker', () => {
  it('routes nuanced implicit philosophical prompts via classifyTalkEscalationWithJev and formats Jev badge', async () => {
    const decision = await classifyTalkEscalationWithJev(
      'If divine simplicity collapses being into action, does creation become metaphysically necessary?',
      'talk',
      'deepseek/deepseek-v4.1-flash-1017',
      'deepseek/deepseek-v4.1-flash-1017',
      'z-ai/glm-5.3-flash',
      'xiaomi/mimo-v2.6-pro',
      {
        executor: async () => ({
          content: JSON.stringify({
            value: 'value',
            confidence: 0.94,
            reason: 'Nuanced theological/metaphysical modal-collapse question.',
          }),
        }),
      },
    );
    expect(decision.tier).toBe('value');
    expect(decision.escalated).toBe(true);
    expect(decision.jevUsed).toBe(true);
    expect(decision.jevConfidence).toBe(0.94);
    expect(decision.jevBand).toBe('auto');
    expect(formatTierBadge('z-ai/glm-5.3-flash', decision.tier, decision.escalated, {
      confidence: decision.jevConfidence,
      used: decision.jevUsed,
    })).toBe('GLM 5.3 Flash · Jev 94%');
  });

  it('executes consult_researcher and Jev-guided dispatch_worker cleanly', async () => {
    const consultMock = vi.fn(async ({ tier, question }) => ({
      tier,
      model: tier === 'deep' ? 'xiaomi/mimo-v2.6-pro' : 'z-ai/glm-5.3-flash',
      answer: `Grounded synthesis for: ${question}`,
      latencyMs: 820,
      costUsd: 0.0014,
    }));
    const dispatchMock = vi.fn(async (args) => ({
      taskId: 'task-42',
      childSessionKey: 'agent:main:subagent:task-42',
      runId: 'run-1',
      model: args.model || 'deepseek/deepseek-v4.1-flash',
    }));

    const ctx: ToolExecutionContext = {
      sessionKey: 'agent:main:main',
      runId: 'run-1',
      consultResearcher: consultMock,
      dispatchWorker: dispatchMock,
      jevOpts: {
        executor: async () => ({
          content: JSON.stringify({
            value: 'coding_factory',
            confidence: 0.95,
            reason: 'Multi-file TypeScript feature implementation.',
          }),
        }),
      },
    };

    const consultOut = await executeTheiaTool(
      'consult_researcher',
      JSON.stringify({ tier: 'deep', question: 'Verify Paper 3 anti-Eunomian boundary.' }),
      ctx,
    );
    expect(consultOut.ok).toBe(true);
    expect(consultMock).toHaveBeenCalledWith({
      tier: 'deep',
      question: 'Verify Paper 3 anti-Eunomian boundary.',
      vaultContext: undefined,
    });
    expect(JSON.parse(consultOut.output).model).toBe('xiaomi/mimo-v2.6-pro');

    const dispatchOut = await executeTheiaTool(
      'dispatch_worker',
      JSON.stringify({ title: 'Refactor Jev router', prompt: 'Add unit tests and wire confidence logging.' }),
      ctx,
    );
    expect(dispatchOut.ok).toBe(true);
    const parsedDispatch = JSON.parse(dispatchOut.output);
    expect(parsedDispatch.taskType).toBe('coding_factory');
    expect(parsedDispatch.selectedModel).toBe('z-ai/glm-5.3-prime');
    expect(dispatchMock).toHaveBeenCalled();

    const plan = await classifyWorkerTaskWithJev('Audit OTR-1.0', 'Verify D50 symmetry across papers', {
      executor: async () => ({
        content: JSON.stringify({ value: 'deep_research', confidence: 0.93, reason: 'Multi-paper research synthesis.' }),
      }),
    });
    expect(plan.model).toBe('z-ai/glm-5.3-prime');
    expect(selectWorkerModelForTaskType('fast_extraction').model).toBe('qwen/qwen4-35b-a3b');
  });

  it('calls native TypeSafe Jev Decisions API (noul/choice/score), O1 retrieval gate, and work-intent classifier', async () => {
    expect(DEFAULT_JEV_MODEL).toBe('typesafe/jev-1.14');

    const prevKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-dummy-key';
    const seenUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      seenUrls.push(String(url));
      const body = JSON.parse(String(init?.body || '{}'));
      if (body.questions?.needs_vault && body.questions?.needs_web) {
        return new Response(
          JSON.stringify({
            model: 'typesafe/jev-1.14-20261014',
            provider: 'TypeSafe',
            answers: {
              needs_vault: { type: 'noul', noul: 0.94 },
              needs_web: { type: 'noul', noul: 0.81 },
            },
            usage: { input_tokens: 320, output_tokens: 40, cost: 0.000014 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (body.questions?.q?.type === 'noul') {
        return new Response(
          JSON.stringify({
            model: 'typesafe/jev-1.14-20261014',
            provider: 'TypeSafe',
            answers: { q: { type: 'noul', noul: 0.97 } },
            usage: { input_tokens: 180, output_tokens: 12, cost: 0.000008 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (body.questions?.q?.type === 'choice') {
        return new Response(
          JSON.stringify({
            model: 'typesafe/jev-1.14-20261014',
            provider: 'TypeSafe',
            answers: {
              q: {
                type: 'choice',
                choice: 'dispatch_pod',
                probabilities: { dispatch_pod: 0.98, dispatch_worker: 0.01, create: 0.01, none: 0 },
                confidence: 0.98,
              },
            },
            usage: { input_tokens: 260, output_tokens: 20, cost: 0.000011 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          model: 'typesafe/jev-1.14-20261014',
          provider: 'TypeSafe',
          answers: {
            signal: { type: 'score', score: 2.7, confidence: 0.92 },
            facts: { type: 'score', score: 2.4, confidence: 0.9 },
          },
          usage: { input_tokens: 240, output_tokens: 18, cost: 0.00001 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const pre = await jevShouldQueryCorpusOrWeb('Compare Paper 3 with post-2024 fine-tuning literature');
      expect(pre.needsVault).toBe(true);
      expect(pre.needsWeb).toBe(true);
      expect(pre.model).toBe('typesafe/jev-1.14-20261014');

      const boolRes = await jevBool('Mentions St. Maximus?', 'St. Maximus Ambiguum 7');
      expect(boolRes.value).toBe(true);
      expect(boolRes.confidence).toBeCloseTo(0.94, 2);

      const workRes = await jevClassifyWorkIntent('Go ahead and launch a pod to fix that');
      expect(workRes.value).toBe('dispatch_pod');
      expect(workRes.band).toBe('auto');

      const scoreRes = await jevScore('Rate output', [
        { name: 'signal', weight: 1 },
        { name: 'facts', weight: 1 },
      ], 'Clean verified diff.');
      expect(scoreRes.value.scores.signal).toBeCloseTo(0.9, 2);
      expect(scoreRes.value.scores.facts).toBeCloseTo(0.8, 2);

      expect(seenUrls.every((u) => u === OPENROUTER_DECISIONS_URL)).toBe(true);

      // Verify clean fallback when Decisions endpoint fails with HTTP 503
      vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
      const fb = await jevShouldQueryCorpusOrWeb('Check Paper 3 vs recent arxiv papers');
      expect(fb.fallback).toBe(true);
      expect(fb.needsVault).toBe(false);

      // Single-pass batched triage (work_intent choice + needs_vault + needs_web in 1 HTTP call)
      let batchCalls = 0;
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
        batchCalls += 1;
        const body = JSON.parse(String(init?.body || '{}'));
        expect(body.questions.work_intent.type).toBe('choice');
        expect(body.questions.work_intent.criteria.dispatch_pod).toContain('launch');
        expect(body.questions.needs_vault.type).toBe('noul');
        expect(body.questions.needs_web.type).toBe('noul');
        return new Response(
          JSON.stringify({
            model: 'typesafe/jev-1.14-20261014',
            provider: 'TypeSafe',
            answers: {
              work_intent: { type: 'choice', choice: 'none', confidence: 0.96 },
              needs_vault: { type: 'noul', noul: 0.89 },
              needs_web: { type: 'noul', noul: 0.14 },
            },
            usage: { input_tokens: 410, output_tokens: 0, cost: 0.000017 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }));
      const batch = await jevBatchTurnTriage('Summarize Paper 1 essence vs energies');
      expect(batchCalls).toBe(1);
      expect(batch.workIntent).toBe('none');
      expect(batch.needsVault).toBe(true);
      expect(batch.needsWeb).toBe(false);

      // Level 8+: jevGlobFanOut parallel multi-file screening + .env skip + ranking
      const globRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'theia-jev-glob-'));
      tmpDirs.push(globRoot);
      fs.mkdirSync(path.join(globRoot, 'src'), { recursive: true });
      fs.writeFileSync(path.join(globRoot, '.env'), 'SECRET=topsecret', 'utf8');
      fs.writeFileSync(path.join(globRoot, 'src', 'remittance.ts'), 'export function parseRemittanceCsv() { return 1; }', 'utf8');
      fs.writeFileSync(path.join(globRoot, 'src', 'router.ts'), 'import { parseRemittanceCsv } from "./remittance";', 'utf8');
      fs.writeFileSync(path.join(globRoot, 'src', 'unrelated.ts'), 'export const themeColor = "#fff";', 'utf8');

      vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}'));
        const fp = String(body.state?.file_path || '');
        const isImpl = fp.includes('remittance.ts');
        const isCaller = fp.includes('router.ts');
        return new Response(
          JSON.stringify({
            model: 'typesafe/jev-1.14-20261014',
            provider: 'TypeSafe',
            answers: {
              relevant: { type: 'noul', noul: isImpl ? 0.96 : isCaller ? 0.72 : 0.08 },
              match_role: {
                type: 'choice',
                choice: isImpl ? 'primary_implementation' : isCaller ? 'caller_or_wiring' : 'irrelevant',
              },
            },
            usage: { input_tokens: 150, output_tokens: 0, cost: 0.000006 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }));

      const fan = await jevGlobFanOut({
        root: globRoot,
        glob: '**/*.ts',
        question: 'Where is remittance CSV parsing implemented?',
        allowedRoots: [os.tmpdir()],
      });
      expect(fan.filesMatched).toBe(3); // .env skipped
      expect(fan.hitsReturned).toBe(2);
      expect(fan.hits[0]?.relPath).toBe('src/remittance.ts');
      expect(fan.hits[0]?.matchRole).toBe('primary_implementation');
      expect((fan.hits[0] as unknown as Record<string, unknown>).content).toBeUndefined();
      await expect(jevGlobFanOut({ root: '/etc', question: 'secrets' })).rejects.toThrow(/BLOCKED/);
    } finally {
      vi.unstubAllGlobals();
      if (prevKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = prevKey;
    }
  });

  it('prioritizes keyword-matched source files over test/easter clutter and skips vendor worker bundles', () => {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'theia-jev-prio-'));
    tmpDirs.push(repoRoot);
    fs.mkdirSync(path.join(repoRoot, 'public'), { recursive: true });
    fs.mkdirSync(path.join(repoRoot, 'src', 'lib', 'easter'), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, 'public', 'pdf.worker.mjs'), '/* worker bundle */', 'utf8');
    for (let i = 1; i <= 45; i++) {
      const num = String(i).padStart(2, '0');
      fs.writeFileSync(path.join(repoRoot, 'src', 'lib', 'easter', `item${num}.ts`), `export const item${num} = ${i};`, 'utf8');
    }
    fs.writeFileSync(path.join(repoRoot, 'src', 'lib', 'remittanceImport.test.ts'), 'test("remittance", () => {});', 'utf8');
    fs.writeFileSync(path.join(repoRoot, 'src', 'lib', 'remittanceImport.ts'), 'export function parseRemittance() {}', 'utf8');
    fs.writeFileSync(path.join(repoRoot, 'src', 'lib', 'remittanceGrid.ts'), 'export function buildRemittanceGrid() {}', 'utf8');

    const picked = collectGlobCandidates(
      repoRoot,
      'src/**/*.ts',
      5,
      'Where is ACC remittance parsing implemented?',
    );
    const rels = picked.map((c) => c.relPath);
    expect(rels.slice(0, 2)).toEqual(['src/lib/remittanceGrid.ts', 'src/lib/remittanceImport.ts']);
    expect(rels.indexOf('src/lib/remittanceImport.test.ts')).toBeGreaterThan(1);

    const noWorker = collectGlobCandidates(repoRoot, '**/*.{ts,mjs}', 20, 'pdf worker');
    expect(noWorker.some((c) => c.relPath.endsWith('pdf.worker.mjs'))).toBe(false);
  });
});
