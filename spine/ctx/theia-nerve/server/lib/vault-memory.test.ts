import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compileWorkingMemoryMd,
  distillFounderMemoryCandidates,
  queryQmdHttp,
  recallVaultContext,
  saveFounderMemory,
  searchVaultWithQmd,
  stageMemoryCandidatesFromTurn,
} from './vault-memory.js';
import { estimateTokens, rebuildVaultIndex } from './aletheia-vault-index.js';
import {
  assembleDeepSystemPrompt,
  assembleNzTradiesSystemPrompt,
  assembleTalkSystemPrompt,
  renderWorkingMemoryBlock,
} from './aletheia-prompt-assembly.js';
import { executeTheiaTool, getAdvertisedTheiaTools } from './aletheia-tools.js';

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-mem-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Dual-Speed Obsidian Memory (Part A)', () => {
  it('saves canonical YAML-frontmatter Markdown notes for profile, preference, project, and episode with deterministic receipts and <=350-tok MEMORY.md', async () => {
    const root = makeTmpDir();
    const vaultDir = path.join(root, 'ALETHEIORAMA');
    const dataDir = path.join(root, 'data');
    const promptsDir = path.join(root, 'prompts');
    fs.mkdirSync(vaultDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(promptsDir, { recursive: true });

    const r1 = await saveFounderMemory({
      kind: 'profile',
      fact: 'Founder lives in Pacific/Auckland (NZDT) and runs altheia-server over Tailscale.',
      source_session: 'talk:test-1',
      vaultDir,
      dataDir,
      promptsDir,
    });
    expect(r1.ok).toBe(true);
    expect(r1.id).toMatch(/^mem-\d{8}-[a-f0-9]{6}$/);
    expect(r1.vaultRelativePath).toBe('_theia-memory/Memory/Profile.md');
    expect(r1.doNotProject).toBe(true);
    expect(r1.editorial_state).toBe('CONFIRMED');
    expect(r1.memoryMdUpdated).toBe(true);

    const profileRaw = fs.readFileSync(r1.fullPath, 'utf8');
    expect(profileRaw).toContain('kind: profile');
    expect(profileRaw).toContain('doNotProject: true');
    expect(profileRaw).toContain('editorial_state: CONFIRMED');
    expect(profileRaw).toContain(r1.id);

    const r2 = await saveFounderMemory({
      kind: 'preference',
      fact: 'Prefer compact Markdown tables over prose walls and zero sycophancy.',
      source_session: 'talk:test-1',
      vaultDir,
      dataDir,
      promptsDir,
    });
    expect(r2.vaultRelativePath).toBe('_theia-memory/Memory/Preferences.md');

    const r3 = await saveFounderMemory({
      kind: 'project',
      project_slug: 'Aletheia Core!',
      fact: 'Keep SQLite indices under /srv/aletheia/data/ and never inside Syncthing vault.',
      source_session: 'talk:test-1',
      vaultDir,
      dataDir,
      promptsDir,
    });
    expect(r3.vaultRelativePath).toBe('_theia-memory/Memory/Projects/aletheia-core.md');
    expect(r3.doNotProject).toBe(false);

    const r4 = await saveFounderMemory({
      kind: 'episode',
      fact: 'Completed Phase 2 dual-speed Obsidian memory rollout.',
      source_session: 'talk:test-1',
      vaultDir,
      dataDir,
      promptsDir,
    });
    expect(r4.vaultRelativePath).toMatch(/^_theia-memory\/Memory\/Episodes\/\d{4}-\d{2}\.md$/);
    const episodeRaw = fs.readFileSync(r4.fullPath, 'utf8');
    expect(episodeRaw).toContain(`### [${r4.id}]`);

    // Superseding a prior preference marks the old ID
    const r5 = await saveFounderMemory({
      kind: 'preference',
      fact: 'Prefer 3-bullet summaries before tables.',
      supersedes: r2.id,
      source_session: 'talk:test-2',
      vaultDir,
      dataDir,
      promptsDir,
    });
    const prefRaw = fs.readFileSync(r2.fullPath, 'utf8');
    expect(prefRaw).toContain(`[${r2.id}] [superseded by ${r5.id}]`);

    const memoryMd = fs.readFileSync(path.join(dataDir, 'working-memory.md'), 'utf8');
    expect(estimateTokens(memoryMd)).toBeLessThanOrEqual(350);
    expect(memoryMd).toContain(r1.id);
    expect(memoryMd).toContain(r5.id);
    expect(memoryMd).not.toContain(r2.id); // superseded fact excluded from working memory
  });

  it('stages implicit JEV memory candidates asynchronously with confidence gating (<0.70 dropped, 0.70..0.89 normal, >=0.90 high)', async () => {
    const root = makeTmpDir();
    const candidatesPath = path.join(root, 'memory-candidates.jsonl');

    const res = await stageMemoryCandidatesFromTurn({
      userMessage: 'From now on I always want deployment receipts to include exact commit SHA and health check HTTP status.',
      assistantReply: 'Understood, I will include commit SHA and health status.',
      sessionKey: 'talk:sess-99',
      candidatesPath,
      jevOpts: {
        executor: async () => ({
          content: JSON.stringify({
            has_candidate: true,
            candidates: [
              { kind: 'preference', fact: 'Include commit SHA and HTTP health status in deployment receipts.', confidence: 0.94, reason: 'explicit preference' },
              { kind: 'episode', fact: 'Discussed deployment format.', confidence: 0.78, reason: 'moderate durability' },
              { kind: 'episode', fact: 'User said hello.', confidence: 0.42, reason: 'ephemeral noise' },
            ],
          }),
        }),
      },
    });

    expect(res.stagedCount).toBe(2);
    expect(res.droppedCount).toBe(1);
    expect(res.staged[0]!.priority).toBe('high');
    expect(res.staged[1]!.priority).toBe('normal');

    const lines = fs.readFileSync(candidatesPath, 'utf8').trim().split('\n');
    expect(lines.length).toBe(2);
    const parsed0 = JSON.parse(lines[0]!);
    expect(parsed0.status).toBe('STAGED');
    expect(parsed0.source_session).toBe('talk:sess-99');
  });

  it('routes QMD search through :8181 HTTP MCP SSE endpoint with rerank:false and falls back cleanly to vault-graph.sqlite FTS5 when unreachable', async () => {
    const root = makeTmpDir();
    const vaultDir = path.join(root, 'ALETHEIORAMA');
    const dbPath = path.join(root, 'vault-graph.sqlite');
    fs.mkdirSync(path.join(vaultDir, 'Papers'), { recursive: true });
    fs.writeFileSync(
      path.join(vaultDir, 'Papers', 'paper-4-logic.md'),
      '---\ntitle: Paper 4 Logic\ndoNotProject: false\n---\n# Paper 4\nPalamite grounding of logic and mathematics.\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(vaultDir, 'Papers', 'private-scratch.md'),
      '---\ntitle: Private Working Note\ndoNotProject: true\n---\n# Private\nUnpublished Palamite draft.\n',
      'utf8',
    );
    rebuildVaultIndex({ vaultDir, dbPath, writeIndexMd: false });

    let capturedBody = '';
    const mockFetch: typeof fetch = async (_url, init) => {
      capturedBody = String(init?.body || '');
      const ssePayload = `event: message\ndata: ${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: {
          structuredContent: {
            results: [
              { docid: '#111', file: 'aletheiorama/Papers/paper-4-logic.md', title: 'Paper 4 Logic', score: 0.91, snippet: 'Palamite grounding of logic' },
              { docid: '#222', file: 'aletheiorama/Papers/private-scratch.md', title: 'Private Working Note', score: 0.85, snippet: 'Unpublished Palamite draft' },
            ],
          },
        },
      })}\n\n`;
      return new Response(ssePayload, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };

    const httpHits = await queryQmdHttp('Palamite logic', {
      baseUrl: 'http://127.0.0.1:8181',
      fetchImpl: mockFetch,
      publicOnly: true,
      vaultDir,
    });
    expect(capturedBody).toContain('"rerank":false');
    expect(httpHits).not.toBeNull();
    expect(httpHits!.length).toBe(1);
    expect(httpHits![0]!.file).toBe('Papers/paper-4-logic.md');
    expect(httpHits![0]!.source).toBe('qmd_http');

    // Fallback to vault-graph.sqlite FTS5 when :8181 is unreachable
    const failingFetch: typeof fetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    const fallbackHits = await searchVaultWithQmd('Palamite grounding', 5, {
      baseUrl: 'http://127.0.0.1:8181',
      fetchImpl: failingFetch,
      vaultDir,
      vaultGraphDbPath: dbPath,
      publicOnly: true,
    });
    expect(fallbackHits.length).toBe(1);
    expect(fallbackHits[0]!.file).toBe('Papers/paper-4-logic.md');
    expect(fallbackHits[0]!.source).toBe('vault_fts');
  });

  it('removes the legacy 480-char _INDEX.md truncation clip in recallVaultContext', async () => {
    const root = makeTmpDir();
    const indexPath = path.join(root, '_INDEX.md');
    const tailMarker = 'TAIL_MARKER_PAST_480_CHARS_PRESERVED';
    const longIndex = `---\ntitle: Index\n---\n# ALETHEIORAMA Vault Map\n${'A'.repeat(550)}\n${tailMarker}\n`;
    fs.writeFileSync(indexPath, longIndex, 'utf8');

    const recall = await recallVaultContext('nonexistent-term-xyz', 'talk', {
      indexPath,
      qmdOpts: {
        fetchImpl: async () => new Response('{"result":{"structuredContent":{"results":[]}}}', { status: 200 }),
      },
    });
    expect(recall.contextBlock).toContain(tailMarker);

    const trivialRecall = await recallVaultContext('Reply with OK only.', 'talk', {
      indexPath,
      qmdOpts: {
        fetchImpl: async () => {
          throw new Error('Should not query QMD on trivial ack');
        },
      },
    });
    expect(trivialRecall.contextBlock).toBe('');
    expect(trivialRecall.hits).toEqual([]);
  });

  it('distills Dream Mode founder memory candidates: deduplicates, stages contradictions with supersedes, promotes high-confidence facts, and compiles <=350-tok MEMORY.md', async () => {
    const root = makeTmpDir();
    const vaultDir = path.join(root, 'ALETHEIORAMA');
    const dataDir = path.join(root, 'data');
    const promptsDir = path.join(root, 'prompts');
    fs.mkdirSync(vaultDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(promptsDir, { recursive: true });

    const confirmed = await saveFounderMemory({
      kind: 'preference',
      fact: 'Always use concise tables for architecture summaries.',
      vaultDir,
      dataDir,
      promptsDir,
    });

    const candidatesPath = path.join(dataDir, 'memory-candidates.jsonl');
    const candidates = [
      // Duplicate
      { id: 'cand-dup', kind: 'preference', fact: 'Always use concise tables for architecture summaries.', confidence: 0.9, priority: 'high', status: 'STAGED', reason: 'dup', source_session: 'talk:2', created_at: '2026-12-06T12:00:00+13:00' },
      // Contradiction (negation flips polarity on same topic)
      { id: 'cand-con', kind: 'preference', fact: 'Never use concise tables for architecture summaries.', confidence: 0.92, priority: 'high', status: 'STAGED', reason: 'conflict', source_session: 'talk:3', created_at: '2026-12-06T12:05:00+13:00' },
      // Net-new high confidence fact
      { id: 'cand-new', kind: 'project', project_slug: 'debby', fact: 'Paper 5 anchors the Nyssa diastema critique.', confidence: 0.88, priority: 'normal', status: 'STAGED', reason: 'new', source_session: 'talk:4', created_at: '2026-12-06T12:10:00+13:00' },
    ];
    fs.writeFileSync(candidatesPath, candidates.map((c) => JSON.stringify(c)).join('\n') + '\n', 'utf8');

    const consolidationsPath = path.join(dataDir, 'dream-consolidations.json');
    const summary = await distillFounderMemoryCandidates({
      vaultDir,
      dataDir,
      promptsDir,
      candidatesPath,
      consolidationsPath,
    });

    expect(summary.processed).toBe(3);
    expect(summary.duplicates).toBe(1);
    expect(summary.conflictsStaged).toBe(1);
    expect(summary.promoted).toBe(1);
    expect(summary.memoryMdTokens).toBeLessThanOrEqual(350);

    const consDoc = JSON.parse(fs.readFileSync(consolidationsPath, 'utf8'));
    const conflict = consDoc.proposals.find((p: { kind?: string }) => p.kind === 'memory_conflict');
    expect(conflict).toBeDefined();
    expect(conflict.status).toBe('AI_PROPOSED');
    expect(conflict.gate_a_approved).toBe(false);
    expect(conflict.title).toContain(confirmed.id);
    expect(conflict.evidence.some((e: string) => e.includes(`supersedes:${confirmed.id}`))).toBe(true);

    // Promoted project note exists
    const debbyPath = path.join(vaultDir, '_theia-memory', 'Memory', 'Projects', 'debby.md');
    expect(fs.existsSync(debbyPath)).toBe(true);
    expect(fs.readFileSync(debbyPath, 'utf8')).toContain('Nyssa diastema');
  });

  it('injects <=350-tok MEMORY.md into Talk & Deep prompt assembly while keeping NZ Tradies strictly isolated, and advertises memory_save', () => {
    const advertised = getAdvertisedTheiaTools({ securityLevel: 'L3_DEV' });
    const toolNames = advertised.map((t) => t.function.name);
    expect(toolNames).toContain('memory_save');
    expect(toolNames).toContain('impact_check');

    const oversizedMemory = '# Working Memory\n' + Array.from({ length: 40 }, (_, i) => `- [mem-20261206-0000${i}] Fact number ${i} about founder architecture preferences and workflow invariants.`).join('\n');
    const renderedBlock = renderWorkingMemoryBlock(oversizedMemory, 350);
    expect(estimateTokens(renderedBlock)).toBeLessThanOrEqual(370);

    const talkPrompt = assembleTalkSystemPrompt({
      talkPersonaMd: 'Talk persona.',
      soulMd: 'SOUL.',
      memoryMd: '# Working Memory\n- [mem-20261206-abc123] Prefer Auckland NZDT timestamps.',
      tools: advertised,
    });
    expect(talkPrompt).toContain('=== ACTIVE WORKING MEMORY (MEMORY.md) ===');
    expect(talkPrompt).toContain('Prefer Auckland NZDT timestamps.');

    const deepPrompt = assembleDeepSystemPrompt({
      soulMd: 'SOUL.',
      memoryMd: '# Working Memory\n- [mem-20261206-abc123] Prefer Auckland NZDT timestamps.',
      coordinatorPersonaMd: 'Coord.',
      metaPromptCompilerMd: 'Compiler.',
      teamSummaries: '- pod',
      boardSummary: '- empty',
      tools: advertised,
    });
    expect(deepPrompt).toContain('=== ACTIVE WORKING MEMORY (MEMORY.md) ===');
    expect(deepPrompt).toContain('Prefer Auckland NZDT timestamps.');

    const tradiesPrompt = assembleNzTradiesSystemPrompt({
      policyMd: 'Policy.',
      stage: 'extractor',
    });
    expect(tradiesPrompt).not.toContain('ACTIVE WORKING MEMORY');
    expect(tradiesPrompt).not.toContain('memory_save');
  });

  it('executes memory_save cleanly via executeTheiaTool', async () => {
    const root = makeTmpDir();
    const compiled = compileWorkingMemoryMd({
      vaultDir: path.join(root, 'v'),
      memoryMdPath: path.join(root, 'MEMORY.md'),
      dataDir: root,
    });
    expect(compiled.tokens).toBeLessThanOrEqual(350);

    const outcome = await executeTheiaTool(
      'memory_save',
      JSON.stringify({ kind: 'invalid_kind', fact: 'Should fail validation' }),
      {
        sessionKey: 'talk:unit',
        runId: 'run-1',
        dispatchWorker: async () => ({ taskId: 't1', childSessionKey: 'c1', runId: 'r1', model: 'm1' }),
      },
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain('memory_save requires kind');
  });

  it('adds Papers/README.md-first route tip on paper queries when Papers/README.md exists', async () => {
    const root = makeTmpDir();
    const vaultDir = path.join(root, 'ALETHEIORAMA');
    fs.mkdirSync(path.join(vaultDir, 'Papers'), { recursive: true });
    fs.writeFileSync(path.join(vaultDir, 'Papers', 'README.md'), '# Debby Papers 1-11\n', 'utf8');
    fs.writeFileSync(path.join(vaultDir, '_INDEX.md'), '# Index\n', 'utf8');
    const recalled = await recallVaultContext('Summarize Debby Papers 1-5 status', 'talk', {
      indexPath: path.join(vaultDir, '_INDEX.md'),
      qmdOpts: { vaultDir, qmdUrl: 'http://127.0.0.1:9/unused', vaultGraphDbPath: path.join(root, 'missing.sqlite') },
    });
    expect(recalled.contextBlock).toContain('Papers/README.md');
  });
});