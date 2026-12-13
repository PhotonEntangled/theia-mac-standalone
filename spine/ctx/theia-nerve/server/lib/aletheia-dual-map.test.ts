import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import {
  estimateTokens,
  getVaultNeighbors,
  openVaultGraphDb,
  rebuildVaultIndex,
  searchVaultFts,
} from './aletheia-vault-index.js';
import {
  impactCheck,
  rebuildCodeGraph,
  renderRepoMap,
} from './aletheia-code-graph.js';
import {
  buildScopedContextMap,
  evaluateModePins,
  runImpactCheckTool,
  upsertModePin,
} from './aletheia-context-map.js';
import { executeTheiaTool } from './aletheia-tools.js';

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-map-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Dual-Map Indexing: Vault TOC, Code Graph & Context Map (Part B)', () => {
  it('refuses to create vault-graph.sqlite inside the Syncthing vault directory', () => {
    const root = makeTmpDir();
    const vaultDir = path.join(root, 'ALETHEIORAMA');
    fs.mkdirSync(vaultDir, { recursive: true });

    expect(() =>
      openVaultGraphDb(path.join(vaultDir, 'vault-graph.sqlite'), vaultDir),
    ).toThrow(/Refused to place SQLite database inside Syncthing vault/);
  });

  it('builds vault-graph.sqlite with FTS5, wikilink/backlink provenance (EXTRACTED/INFERRED/AMBIGUOUS), <=450-tok _INDEX.md, and zero mutation of founder notes', () => {
    const root = makeTmpDir();
    const vaultDir = path.join(root, 'ALETHEIORAMA');
    const dbPath = path.join(root, 'data', 'vault-graph.sqlite');
    fs.mkdirSync(path.join(vaultDir, 'Papers'), { recursive: true });
    fs.mkdirSync(path.join(vaultDir, 'Debby Research', 'Packets'), { recursive: true });

    const p4Path = path.join(vaultDir, 'Papers', 'paper-4-logic.md');
    const p4Content = '---\ntitle: Paper 4 Grounding Logic\ntags: [debby, logic]\n---\n# Paper 4\nPalamite-Maximian grounding of logic and mathematics. Links to [[packet-a]] and [[Missing Note]].\n';
    fs.writeFileSync(p4Path, p4Content, 'utf8');
    const p4ShaBefore = crypto.createHash('sha256').update(fs.readFileSync(p4Path)).digest('hex');

    const pktPath = path.join(vaultDir, 'Debby Research', 'Packets', 'packet-a.md');
    fs.writeFileSync(
      pktPath,
      '---\ntitle: Packet A\ndoNotProject: true\n---\n# Packet A\nWorking analysis referencing Paper 4 directly.\n',
      'utf8',
    );

    const stats = rebuildVaultIndex({
      vaultDir,
      dbPath,
      writeIndexMd: true,
      tmpRoot: path.join(root, 'data', '.tmp'),
    });

    expect(stats.noteCount).toBe(2);
    expect(stats.extractedLinks).toBeGreaterThanOrEqual(1); // [[packet-a]]
    expect(stats.inferredLinks).toBeGreaterThanOrEqual(1); // Paper 4 ref
    expect(stats.ambiguousLinks).toBeGreaterThanOrEqual(1); // [[Missing Note]]
    expect(stats.doNotProjectCount).toBe(1);
    expect(stats.indexMdTokens).toBeLessThanOrEqual(450);

    // Founder note byte-for-byte unchanged
    const p4ShaAfter = crypto.createHash('sha256').update(fs.readFileSync(p4Path)).digest('hex');
    expect(p4ShaAfter).toBe(p4ShaBefore);

    // FTS5 search respects publicOnly
    const allHits = searchVaultFts('Working analysis', { dbPath, vaultDir, publicOnly: false });
    expect(allHits.length).toBe(1);
    expect(allHits[0]!.doNotProject).toBe(true);

    const publicHits = searchVaultFts('Working analysis', { dbPath, vaultDir, publicOnly: true });
    expect(publicHits.length).toBe(0);

    // 1-hop backlinks
    const neighbors = getVaultNeighbors('Papers/paper-4-logic.md', { dbPath, vaultDir, publicOnly: false });
    expect(neighbors.some((n) => n.note.path === 'Debby Research/Packets/packet-a.md')).toBe(true);
  });

  it('builds code-graph.sqlite with FTS5, # WHY: rationale nodes, 90d git co-change, PageRank repo map, and impact_check blind-spot warnings', () => {
    const repoRoot = makeTmpDir();
    const dbPath = path.join(makeTmpDir(), 'code-graph.sqlite');
    fs.mkdirSync(path.join(repoRoot, 'src'), { recursive: true });

    fs.writeFileSync(
      path.join(repoRoot, 'src', 'core.ts'),
      [
        '// INVARIANT: Never allow banned providers past routing gate.',
        'export function computeScore(x: number): number {',
        '  // WHY: Clamp to [0,1] for deterministic JEV confidence bands.',
        '  return Math.max(0, Math.min(1, x));',
        '}',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(repoRoot, 'src', 'consumer.ts'),
      [
        "import { computeScore } from './core.js';",
        'export function runConsumer(): number { return computeScore(0.5); }',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(repoRoot, 'src', 'ns-consumer.ts'),
      [
        "import * as Core from './core.js';",
        'export function runNs(): number { return Core.computeScore(0.8); }',
      ].join('\n'),
      'utf8',
    );

    // Create real git repo with co-change commit
    execFileSync('git', ['init'], { cwd: repoRoot, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@aletheia.local'], { cwd: repoRoot, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoRoot, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: repoRoot, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init cochange'], { cwd: repoRoot, stdio: 'ignore' });

    const stats = rebuildCodeGraph({ repoRoot, dbPath, cochangeDays: 90 });
    expect(stats.fileCount).toBe(3);
    expect(stats.symbolCount).toBeGreaterThanOrEqual(3);
    expect(stats.rationaleCount).toBe(2);
    expect(stats.cochangePairs).toBeGreaterThanOrEqual(3);

    const repoMap = renderRepoMap({ dbPath, scopeRoots: ['src'], maxTokens: 600 });
    expect(repoMap).toContain('src/core.ts');
    expect(repoMap).toContain('computeScore');
    expect(estimateTokens(repoMap)).toBeLessThanOrEqual(600);

    const impact = impactCheck({ file: 'src/core.ts', symbol: 'computeScore', repoRoot, dbPath });
    expect(impact.ok).toBe(true);
    expect(impact.directImporters.some((i) => i.file === 'src/consumer.ts' && i.provenance === 'EXTRACTED')).toBe(true);
    expect(impact.directImporters.some((i) => i.file === 'src/ns-consumer.ts' && i.kind === 'namespace_import')).toBe(true);
    expect(impact.cochangeNeighbors.some((c) => c.file === 'src/consumer.ts')).toBe(true);
    expect(impact.rationaleNodes.some((r) => r.tag === 'INVARIANT')).toBe(true);
    expect(impact.rationaleNodes.some((r) => r.tag === 'WHY')).toBe(true);
    expect(impact.blindSpots.some((b) => b.includes('Namespace import'))).toBe(true);
  });

  it('enforces Mode x Specialist scoping (nz-tradies=0 tok, kurzgesagt public-only), mode_pins staleness, and impact_check tool dispatch', async () => {
    const root = makeTmpDir();
    const vaultDir = path.join(root, 'ALETHEIORAMA');
    const vaultDbPath = path.join(root, 'data', 'vault-graph.sqlite');
    const pinsPath = path.join(root, 'data', 'mode-pins.json');
    fs.mkdirSync(path.join(vaultDir, 'Papers'), { recursive: true });
    const pubFile = path.join(vaultDir, 'Papers', 'paper-1-public.md');
    const privFile = path.join(vaultDir, 'Papers', 'secret-working.md');
    fs.writeFileSync(pubFile, '---\ntitle: Public Paper 1\ndoNotProject: false\n---\n# Public\n', 'utf8');
    fs.writeFileSync(privFile, '---\ntitle: Secret Working Note\ndoNotProject: true\n---\n# Secret\n', 'utf8');
    rebuildVaultIndex({ vaultDir, dbPath: vaultDbPath, writeIndexMd: false });

    // nz-tradies strictly 0 tokens
    const tradiesMap = buildScopedContextMap({ modeId: 'nz-tradies', vaultDir, vaultDbPath, pinsPath });
    expect(tradiesMap.tokens).toBe(0);
    expect(tradiesMap.content).toBe('');

    // kurzgesagt excludes doNotProject: true
    const kurzMap = buildScopedContextMap({ modeId: 'kurzgesagt', vaultDir, vaultDbPath, pinsPath });
    expect(kurzMap.tokens).toBeLessThanOrEqual(350);
    expect(kurzMap.content).not.toContain('secret-working');
    expect(kurzMap.content).toContain('paper-1-public');

    // mode_pins SHA-256 staleness detection
    upsertModePin({ modeId: 'debby', refPath: pubFile, note: 'Anchor Paper 1', pinsPath });
    let evaluated = evaluateModePins('debby', pinsPath);
    expect(evaluated.length).toBe(1);
    expect(evaluated[0]!.stale).toBe(false);

    fs.appendFileSync(pubFile, '\nEdited line.\n', 'utf8');
    evaluated = evaluateModePins('debby', pinsPath);
    expect(evaluated[0]!.stale).toBe(true);

    // runImpactCheckTool validation + executeTheiaTool wiring
    const missingFile = runImpactCheckTool({ file: '' });
    expect(missingFile.ok).toBe(false);

    const toolRes = await executeTheiaTool(
      'impact_check',
      JSON.stringify({ file: 'server/lib/aletheia-project-modes.ts' }),
      {
        sessionKey: 'talk:test',
        runId: 'run-impact',
        dispatchWorker: async () => ({ taskId: 't1', childSessionKey: 'c1', runId: 'r1', model: 'm1' }),
      },
    );
    expect(toolRes.ok).toBe(true);
    const parsed = JSON.parse(toolRes.output);
    expect(parsed.ok).toBe(true);
    expect(parsed.targetFile).toBe('server/lib/aletheia-project-modes.ts');
  });
});