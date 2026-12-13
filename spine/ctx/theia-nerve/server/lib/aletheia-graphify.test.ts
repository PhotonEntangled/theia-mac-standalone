import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_GRAPHIFY_EXCLUDES,
  graphifyReportRepo,
  listExternalRepos,
  resolveGraphifyRepoPath,
  validateRepoSlug,
} from './aletheia-graphify.js';

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('aletheia-graphify sandboxed external repo bridge', () => {
  it('blocks ALETHEIORAMA, live theia-nerve, and path traversal escapes', () => {
    expect(() => resolveGraphifyRepoPath('/srv/aletheia/vault/ALETHEIORAMA')).toThrow(/BLOCKED/);
    expect(() => resolveGraphifyRepoPath('/srv/aletheia/stack/theia-nerve')).toThrow(/BLOCKED/);
    expect(() => resolveGraphifyRepoPath('../escape')).toThrow(/Unsafe/);
    expect(() => resolveGraphifyRepoPath('/etc')).toThrow(/escapes/);
  });

  it('validates GitHub owner/repo slugs strictly', () => {
    expect(validateRepoSlug('kitty99source/ACC-RemittanceTracker')).toBe('kitty99source/ACC-RemittanceTracker');
    expect(validateRepoSlug('https://github.com/PhotonEntangled/Debby.git')).toBe('PhotonEntangled/Debby');
    expect(() => validateRepoSlug('bad;rm -rf /')).toThrow(/Invalid/);
    expect(() => validateRepoSlug('../bad/repo')).toThrow(/Invalid/);
  });

  it('lists repos inside external-repos root and detects graph artifacts', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'theia-ext-repos-'));
    tmpDirs.push(root);
    const repoDir = path.join(root, 'demo-repo');
    fs.mkdirSync(path.join(repoDir, 'graphify-out'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'graphify-out', 'graph.json'), JSON.stringify({ nodes: [{ id: 1 }], links: [] }));
    fs.writeFileSync(path.join(repoDir, 'graphify-out', 'GRAPH_REPORT.md'), '# Report');

    const resolved = resolveGraphifyRepoPath('demo-repo', [root]);
    expect(resolved).toBe(fs.realpathSync(repoDir));

    const listed = listExternalRepos(root);
    expect(listed.repos).toHaveLength(1);
    expect(listed.repos[0]).toMatchObject({
      name: 'demo-repo',
      hasGraph: true,
      hasReport: true,
      nodes: 1,
      edges: 0,
    });
  });

  it('synthesizes markdown report from graph.json when GRAPH_REPORT.md is absent', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'theia-ext-report-'));
    tmpDirs.push(root);
    const repoDir = path.join(root, 'code-only-repo');
    fs.mkdirSync(path.join(repoDir, 'graphify-out'), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, 'graphify-out', 'graph.json'),
      JSON.stringify({
        nodes: [
          { id: 'n_store', label: 'useStore', source_file: 'src/store.ts' },
          { id: 'n_parse', label: 'parseCsv', source_file: 'src/parse.ts' },
        ],
        links: [{ source: 'n_store', target: 'n_parse' }],
      }),
    );

    const rep = graphifyReportRepo('code-only-repo', [root]);
    expect(rep.ok).toBe(true);
    expect(rep.reportPath).toContain('graph.json');
    expect(rep.report).toContain('Top Architectural Hubs');
    expect(rep.report).toContain('useStore');
  });

  it('ships default vendor and worker bundle exclusions', () => {
    expect(DEFAULT_GRAPHIFY_EXCLUDES).toContain('*.worker.mjs');
    expect(DEFAULT_GRAPHIFY_EXCLUDES).toContain('*.min.js');
  });
});
