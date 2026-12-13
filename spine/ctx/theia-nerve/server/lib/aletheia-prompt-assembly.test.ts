import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CODING_STANDARDS_CONTRACT,
  extractCanonicalBannedPhrasesSection,
  MetaPromptCompilationError,
  assembleDeepSystemPrompt,
  assembleNzTradiesSystemPrompt,
  assembleTalkSystemPrompt,
  assembleWorkerPrompt,
  buildPodDagCompilePrompt,
  buildSingleWorkerCompilePrompt,
  freezeVerificationRubric,
  isCodingDispatch,
  parseCompiledMetaPrompt,
  renderAdvertisedToolInventory,
  renderFrozenVerificationRubricBlock,
  validateSkillsRegistryAndFrontmatter,
} from './aletheia-prompt-assembly.js';
import { getAdvertisedTheiaTools } from './aletheia-tools.js';

const PROMPTS_DIR = process.env.ALETHEIA_PROMPTS_DIR || '/srv/aletheia/prompts';

function readPromptFixture(name: string): string {
  const full = path.join(PROMPTS_DIR, name);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
}

describe('aletheia-prompt-assembly: unified deterministic lane contracts', () => {
  const soulMd = readPromptFixture('SOUL.md');
  const talkPersonaMd = readPromptFixture('talk-persona.md');
  const coordinatorPersonaMd = readPromptFixture('coordinator-persona.md');
  const metaPromptCompilerMd = readPromptFixture('meta-prompt-compiler.md');
  const policyMd = readPromptFixture('POLICY.md');

  it('assembles Talk lane with dynamic tool parity, SOUL banned phrases, runtime policy, and zero POLICY.md bleed', () => {
    const advertised = getAdvertisedTheiaTools({ securityLevel: 'L3_DEV' });
    const prompt = assembleTalkSystemPrompt({
      talkPersonaMd,
      soulMd,
      tools: advertised,
      activeModel: 'deepseek/deepseek-v4.1-flash-1017',
    });

    expect(prompt).toContain('=== RUNTIME POLICY & GOVERNANCE (AUTHORITATIVE) ===');
    expect(prompt).toContain('HTTP 403 VETO_BANNED_PROVIDER');
    expect(prompt).toContain('AI_PROPOSED');
    expect(prompt).toContain('## Canonical Banned Phrases (from SOUL.md)');
    expect(prompt).toContain('=== ACTIVE ADVERTISED TOOLS ===');
    for (const tool of advertised) {
      expect(prompt).toContain(`\`${tool.function.name}\``);
    }
    // POLICY.md must stay strictly isolated to nz-tradies
    expect(prompt).not.toContain('aletheia-project-policy@1');
    expect(prompt).not.toContain('NZ Tradies');
    // Static handwritten tool section must be replaced by dynamic inventory
    expect(prompt).not.toContain('## Live Agent Tools Available');

    // Verify L5_NO_BASH dynamically removes run_server_cmd from advertised inventory
    const l5Tools = getAdvertisedTheiaTools({ securityLevel: 'L5_NO_BASH' });
    const l5Prompt = assembleTalkSystemPrompt({
      talkPersonaMd,
      soulMd,
      tools: l5Tools,
    });
    expect(l5Tools.map((t) => t.function.name)).not.toContain('run_server_cmd');
    expect(l5Prompt).not.toContain('`run_server_cmd`');
  });

  it('assembles Deep lane with zero 1,800-char truncation, dynamic tool parity, and zero legacy JSON voice contract bleed', () => {
    // Construct >2,400 char coordinator and compiler docs with unique tail markers past char 1,800
    const tailMarkerCoord = 'TAIL_MARKER_COORDINATOR_BEYOND_1800_CHARS';
    const tailMarkerCompiler = 'TAIL_MARKER_COMPILER_BEYOND_1800_CHARS';
    const paddedCoord = `${coordinatorPersonaMd.replace(/## Required Output Format[\s\S]*$/i, '')}\n${'A'.repeat(1900)}\n${tailMarkerCoord}\n\n## Required Output Format\nReturn ONLY valid JSON: {"spoken_reply":"..."}`;
    const paddedCompiler = `${metaPromptCompilerMd.replace(/## Strict Output Schema[\s\S]*$/i, '')}\n${'B'.repeat(1900)}\n${tailMarkerCompiler}\n\n## Strict Output Schema (Return ONLY valid JSON)\n{"stages":[]}`;

    const advertised = getAdvertisedTheiaTools({ securityLevel: 'L3_DEV' });
    const prompt = assembleDeepSystemPrompt({
      soulMd,
      coordinatorPersonaMd: paddedCoord,
      metaPromptCompilerMd: paddedCompiler,
      teamSummaries: '- software-feature-pod: Software Feature Pod',
      boardSummary: '- [todo] (high) Fix compiler contract (id=t-1)',
      tools: advertised,
      activeModel: 'xiaomi/mimo-v2.6-pro',
    });

    // Zero 1,800-char clipping!
    expect(prompt).toContain(tailMarkerCoord);
    expect(prompt).toContain(tailMarkerCompiler);
    // Legacy JSON/voice wrapper stripped cleanly
    expect(prompt).not.toContain('spoken_reply');
    expect(prompt).not.toContain('## Strict Output Schema');
    // Dynamic tool parity
    for (const tool of advertised) {
      expect(prompt).toContain(`\`${tool.function.name}\``);
    }
    // Single runtime policy block rendered once
    expect(prompt.match(/=== RUNTIME POLICY & GOVERNANCE \(AUTHORITATIVE\) ===/g)?.length).toBe(1);
    // POLICY.md strictly absent
    expect(prompt).not.toContain('aletheia-project-policy@1');
    expect(prompt).not.toContain('NZ Tradies');
  });

  it('keeps POLICY.md strictly scoped to NZ Tradies lane with zero callable tools', () => {
    const extractorPrompt = assembleNzTradiesSystemPrompt({
      policyMd,
      stage: 'extractor',
    });
    const checkerPrompt = assembleNzTradiesSystemPrompt({
      policyMd,
      stage: 'checker',
    });

    expect(extractorPrompt).toContain('=== NZ TRADIES SCOPED POLICY (POLICY.md) ===');
    expect(extractorPrompt).toContain('aletheia-project-policy@1');
    expect(extractorPrompt).toContain('No callable tools are enabled in nz-tradies mode');
    expect(extractorPrompt).toContain('{"bail_out":true}');

    expect(checkerPrompt).toContain('explicit task override: nz-tradies independent checker uses value tier');
    expect(checkerPrompt).toContain('z-ai/glm-5.3-flash');
  });

  it('injects CODING_STANDARDS_CONTRACT and frozen immutable rubric across Coding Factory and Manual Coding paths', () => {
    const frozenRubric = freezeVerificationRubric([
      'npx tsc --noEmit passes with 0 errors',
      'Unit regression test reproduces and verifies the fix',
    ]);
    expect(Object.isFrozen(frozenRubric)).toBe(true);

    const codingFactoryPrompt = assembleWorkerPrompt({
      lane: 'coding_factory',
      role: 'Coding Factory Builder',
      compiledSystemPrompt: 'Build the requested TypeScript module cleanly.',
      compiledTaskPrompt: 'Implement strict schema validation for compiler outputs.',
      frozenRubric,
      activeModel: 'z-ai/glm-5.3-flash',
      overrideReason: 'coding_factory Jev lane override over default worker model',
    });

    const manualCodingPrompt = assembleWorkerPrompt({
      lane: 'manual_coding',
      compiledSystemPrompt: 'Implement the Kanban task safely inside the worktree.',
      compiledTaskPrompt: 'Refactor route handler and add Vitest coverage.',
      frozenRubric,
      activeModel: 'deepseek/deepseek-v4.1-flash-1017',
    });

    for (const prompt of [codingFactoryPrompt, manualCodingPrompt]) {
      expect(prompt).toContain(CODING_STANDARDS_CONTRACT);
      expect(prompt).toContain('Unavailable Primary Source — BAD:');
      expect(prompt).toContain('Honest Coding Receipt — BAD:');
      expect(prompt).toContain('Library/API Freshness — BAD:');
      expect(prompt).toContain('Impossible Constraint / `bail_out` — BAD:');
      expect(prompt).toContain('"status":"bail_out"');
      expect(prompt).toContain('=== FROZEN VERIFICATION RUBRIC (IMMUTABLE) ===');
      expect(prompt).toContain('1. npx tsc --noEmit passes with 0 errors');
      expect(prompt).toContain('2. Unit regression test reproduces and verifies the fix');
      expect(prompt).not.toContain('aletheia-project-policy@1');
    }

    // Non-coding specialist worker omits CODING_STANDARDS_CONTRACT
    const researchWorkerPrompt = assembleWorkerPrompt({
      lane: 'specialist_worker',
      role: 'Deep Research Analyst',
      compiledSystemPrompt: 'Analyze primary sources with strict citation hygiene.',
      compiledTaskPrompt: 'Summarize the attached historical text.',
      frozenRubric,
      isCoding: false,
    });
    expect(researchWorkerPrompt).not.toContain('=== CODING STANDARDS CONTRACT ===');
    expect(researchWorkerPrompt).toContain('=== FROZEN VERIFICATION RUBRIC (IMMUTABLE) ===');
  });

  it('detects coding dispatches accurately across labels, taskType, and brief text', () => {
    expect(isCodingDispatch({ taskType: 'coding_factory' })).toBe(true);
    expect(isCodingDispatch({ teamId: 'software-feature-pod' })).toBe(true);
    expect(isCodingDispatch({ labels: ['typescript', 'backend'] })).toBe(true);
    expect(isCodingDispatch({ title: 'Fix API route schema validation bug' })).toBe(true);
    expect(isCodingDispatch({ title: 'Summarize Cappadocian primary source', labels: ['research'] })).toBe(false);
  });

  it('enforces strict single_worker vs pod_dag compiler schemas with zero silent fallback', () => {
    const singlePrompt = buildSingleWorkerCompilePrompt({
      title: 'Add Dream overview counters',
      description: 'Read dream-usage.jsonl and expose last_successful_run_at and runs_24h.',
      labels: ['backend'],
      priority: 'high',
    });
    expect(singlePrompt.systemPrompt).toContain('mode: single_worker');
    expect(singlePrompt.systemPrompt).not.toContain('Preserve the Team Pod DAG topology');
    expect(singlePrompt.userPrompt).toContain('Coding Lane: YES');

    const validSingle = parseCompiledMetaPrompt(
      JSON.stringify({
        mode: 'single_worker',
        compiled_system_prompt: 'You are a focused backend specialist operating under Gate A AI_PROPOSED boundaries.',
        compiled_task_prompt: 'Read dream-usage.jsonl, compute runs_24h and last_successful_run_at, and verify with Vitest.',
        critic_rubric: ['npx tsc --noEmit passes', 'Dream overview test passes'],
      }),
      'single_worker',
    );
    expect(validSingle.critic_rubric).toHaveLength(2);

    // Cross-mode mismatch: pod_dag payload sent to single_worker parser MUST throw MetaPromptCompilationError
    const podDagPayload = JSON.stringify({
      mission_title: 'Dream Overview Upgrade',
      plain_summary: 'Upgrade Dream Mode counters and UI labels.',
      context_contract: {
        objective: 'Separate runs_24h from pending_count',
        constraints: ['Never touch SOUL.md'],
        forbidden_patterns: ['Silent fallback'],
      },
      stages: [
        {
          stage_id: 'stage_1',
          agent_name: 'Backend Builder',
          role: 'Implement API counters',
          model_tier: 'worker',
          compiled_system_prompt: 'You are the Backend Builder operating under strict Gate A boundaries.',
          compiled_task_prompt: 'Implement computeDreamOverviewSummary and expose fields in overview API.',
          input_from: [],
          expected_artifact: 'Verified TypeScript diff + Vitest receipt',
        },
      ],
      critic_rubric: {
        scale: '1-10',
        pass_threshold: 8,
        criteria: ['All unit tests pass', 'Live endpoint verified'],
      },
    });

    expect(() => parseCompiledMetaPrompt(podDagPayload, 'single_worker')).toThrowError(
      MetaPromptCompilationError,
    );
    try {
      parseCompiledMetaPrompt(podDagPayload, 'single_worker');
    } catch (err) {
      expect(err).toBeInstanceOf(MetaPromptCompilationError);
      expect((err as MetaPromptCompilationError).code).toBe('COMPILER_SCHEMA_ERROR');
      expect((err as MetaPromptCompilationError).mode).toBe('single_worker');
    }

    // Valid pod_dag parses cleanly in pod_dag mode
    const validPod = parseCompiledMetaPrompt(podDagPayload, 'pod_dag');
    expect(validPod.stages).toHaveLength(1);
    expect(validPod.critic_rubric.pass_threshold).toBe(8);

    // Malformed / non-JSON output MUST throw COMPILER_PARSE_ERROR (never silent fallback)
    expect(() => parseCompiledMetaPrompt('Here is a generic markdown plan without JSON.', 'single_worker')).toThrowError(
      MetaPromptCompilationError,
    );
    try {
      parseCompiledMetaPrompt('not json at all', 'single_worker');
    } catch (err) {
      expect((err as MetaPromptCompilationError).code).toBe('COMPILER_PARSE_ERROR');
    }

    // Verify pod_dag prompt builder strips legacy output schema duplication cleanly
    const podPrompt = buildPodDagCompilePrompt({
      compilerRulesMd: metaPromptCompilerMd,
      missionGoal: 'Ship accurate Dream counters',
      teamBlueprintJson: '{"id":"software-feature-pod"}',
    });
    expect(podPrompt.systemPrompt).toContain('mode: pod_dag');
    expect(podPrompt.userPrompt).toContain('Ship accurate Dream counters');
  });

  it('renders empty tool inventory and empty rubric safely', () => {
    const emptyTools = renderAdvertisedToolInventory([]);
    expect(emptyTools).toContain('No callable server tools are enabled');
    expect(renderFrozenVerificationRubricBlock([])).toBe('');
  });
});

describe('live prompt assets & skills registry regression suite', () => {
  const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

  it('keeps live prompt assets lean, zero-duplication, and contract-aligned', () => {
    const talkMd = readPromptFixture('talk-persona.md');
    const coordMd = readPromptFixture('coordinator-persona.md');
    const compilerMd = readPromptFixture('meta-prompt-compiler.md');
    const inboxMd = readPromptFixture('inbox-synthesizer.md');
    const compactionMd = readPromptFixture('compaction-prompt.md');
    const memoryMd = readPromptFixture('MEMORY.md');
    const policyMd = readPromptFixture('POLICY.md');

    // Talk persona: no hand-maintained tool list, conclusion-first, 403 counterexample, <external_data>
    expect(wordCount(talkMd)).toBeLessThanOrEqual(600);
    expect(talkMd).not.toContain('## Live Agent Tools Available');
    expect(talkMd).toContain('Conclusion first');
    expect(talkMd).toContain('HTTP 403');
    expect(talkMd).toContain('<external_data>');
    expect(talkMd).not.toContain('Zero Grok/xAI');

    // Coordinator persona: no orphaned JSON/voice wrapper, explicit pod-sizing gate + small-task negative example
    expect(wordCount(coordMd)).toBeLessThanOrEqual(300);
    expect(coordMd).not.toContain('spoken_reply');
    expect(coordMd).not.toContain('Return ONLY valid JSON');
    expect(coordMd).toContain('Pod-Sizing Gate');
    expect(coordMd).toContain('trivial');
    expect(coordMd).toContain('Pre-Flight Impact Gate');
    expect(coordMd).toContain('SYSTEM_MANIFEST.md');
    expect(coordMd).toContain('impact_check');
    expect(coordMd).toContain('BAD:');

    // Meta-prompt compiler: dual-mode alignment, independent verification, typed bail_out
    expect(wordCount(compilerMd)).toBeLessThanOrEqual(450);
    expect(compilerMd).toContain('single_worker');
    expect(compilerMd).toContain('pod_dag');
    expect(compilerMd).toContain('independent verifier');
    expect(compilerMd).toContain('"status":"bail_out"');

    // Inbox synthesizer: no 8.5 anchor default, absent critic + partial/bail_out handling
    expect(wordCount(inboxMd)).toBeLessThanOrEqual(350);
    expect(inboxMd).not.toContain('8.5');
    expect(inboxMd).toContain('critic_status');
    expect(inboxMd).toContain('could_not_verify');
    expect(inboxMd).toContain('what_would_unblock_me');

    // Compaction prompt: <350w contract, preserves failed errors & before/after example
    expect(wordCount(compactionMd)).toBeLessThanOrEqual(350);
    expect(compactionMd).toMatch(/under 350 words/i);
    expect(compactionMd).toContain('Example (Before → After)');
    expect(compactionMd).toContain('Open F/D/O/R/Q/A Codes');

    // MEMORY.md: stripped of duplicate model/provider/Gate A prose, clean structured header
    expect(wordCount(memoryMd)).toBeLessThanOrEqual(250);
    expect(memoryMd).not.toContain('Locked 3-Tier Open-Weight Stack');
    expect(memoryMd).not.toContain('deepseek/deepseek-v4.1-flash-1017');
    expect(memoryMd).not.toContain('VETO_BANNED_PROVIDER');
    expect(memoryMd).toContain('## Active Decisions');
    expect(memoryMd).toContain('## Verified Environment Facts');

    // POLICY.md: strictly scoped to NZ Tradies
    expect(policyMd).toContain('aletheia-project-policy@1');
    expect(policyMd).toContain('NZ Tradies');
  });

  it('verifies live SOUL.md v2 matches exact founder-approved byte length, SHA-256, and invariants', () => {
    const soulPath = path.join(PROMPTS_DIR, 'SOUL.md');
    const raw = fs.readFileSync(soulPath);
    const text = raw.toString('utf8');
    const sha = crypto.createHash('sha256').update(raw).digest('hex');
    expect(raw.byteLength).toBe(2540);
    expect(sha).toBe('8157df701f7bdf2b38cdbe192693b0df08475af05c420530d922f8fbe4dc3963');
    expect(wordCount(text)).toBeLessThanOrEqual(400);
    expect(text).toContain('Dark Factory software building');
    expect(text).toContain('philosophical/theological R&D');
    expect(text).toContain('earned enthusiasm');
    expect(text).toContain('bail_out');
    expect(extractCanonicalBannedPhrasesSection(text)).toContain('Happy to help!');
    expect(CODING_STANDARDS_CONTRACT).toContain('Pre-Flight Impact Gate');
    expect(CODING_STANDARDS_CONTRACT).toContain('SYSTEM_MANIFEST.md');
    expect(CODING_STANDARDS_CONTRACT).toContain('impact_check');
  });

  it('validates live skills/registry.json schema and SKILL.md frontmatter parity', () => {
    const result = validateSkillsRegistryAndFrontmatter(PROMPTS_DIR);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.skillCount).toBeGreaterThanOrEqual(4);
  });

  it('fails validation immediately on trigger drift or missing skill file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-skills-test-'));
    try {
      const skillsDir = path.join(tmpDir, 'skills');
      const skillFolder = path.join(skillsDir, 'demo-skill');
      fs.mkdirSync(skillFolder, { recursive: true });
      const skillPath = path.join(skillFolder, 'SKILL.md');
      fs.writeFileSync(
        skillPath,
        [
          '---',
          'id: demo-skill',
          'name: Demo Skill',
          'category: ops',
          'version: 1.0.0',
          'status: active',
          'triggers:',
          '  - demo one',
          '---',
          '# Demo Skill',
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(
        path.join(skillsDir, 'registry.json'),
        JSON.stringify({
          version: 1,
          updatedAt: '2026-12-06T12:00:00+13:00',
          skills: [
            {
              id: 'demo-skill',
              name: 'Demo Skill',
              description: 'A demo skill used to test trigger parity drift detection.',
              triggers: ['demo one', 'drifted-trigger'],
              category: 'ops',
              path: skillPath,
              version: '1.0.0',
              createdAt: '2026-12-06T12:00:00+13:00',
              updatedAt: '2026-12-06T12:00:00+13:00',
              status: 'active',
            },
          ],
        }),
        'utf8',
      );

      const drift = validateSkillsRegistryAndFrontmatter(tmpDir);
      expect(drift.ok).toBe(false);
      expect(drift.errors.some((e) => e.includes('trigger drift') && e.includes('drifted-trigger'))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
