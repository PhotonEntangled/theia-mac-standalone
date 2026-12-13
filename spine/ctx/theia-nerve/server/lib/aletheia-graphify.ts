/**
 * Sandboxed External-Repo Graphify Bridge (AST Tree-Sitter + Leiden Knowledge Graph)
 *
 * Strictly scoped to `/srv/aletheia/external-repos` and `/srv/aletheia/worktrees`.
 * Never touches ALETHEIORAMA (handled by vault-graph.sqlite + QMD) or replaces
 * `code-graph.sqlite` (`impact_check` on `theia-nerve`). Uses AST-only `--code-only`
 * indexing ($0 LLM API cost) via `execFile` with zero shell interpolation.
 *
 * @module
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const GRAPHIFY_BIN =
  process.env.ALETHEIA_GRAPHIFY_BIN?.trim() || '/srv/aletheia/tools/graphify-venv/bin/graphify';
export const EXTERNAL_REPOS_ROOT =
  process.env.ALETHEIA_EXTERNAL_REPOS_DIR?.trim() || '/srv/aletheia/external-repos';
export const GRAPHIFY_ALLOWED_ROOTS = [
  EXTERNAL_REPOS_ROOT,
  '/srv/aletheia/worktrees',
] as const;

export const DEFAULT_GRAPHIFY_EXCLUDES: readonly string[] = [
  '*.min.js',
  '*.min.mjs',
  '*.bundle.js',
  '*.bundle.mjs',
  '*.worker.js',
  '*.worker.mjs',
  'public/*.mjs',
  'public/*.min.js',
  'vendor/**',
  'dist/**',
  'build/**',
];

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_REPO_NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;

const FORBIDDEN_GRAPHIFY_PATHS = [
  /\/srv\/aletheia\/vault\/ALETHEIORAMA/i,
  /\/srv\/aletheia\/stack\/theia-nerve/i,
  /\/srv\/aletheia\/config/i,
  /\/srv\/aletheia\/archive-secrets/i,
];

export class GraphifyJailError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphifyJailError';
  }
}

export function validateRepoSlug(slug: string): string {
  const trimmed = String(slug || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '');
  if (!REPO_SLUG_RE.test(trimmed) || trimmed.includes('..')) {
    throw new GraphifyJailError(`Invalid GitHub repo slug '${slug}': expected owner/repo.`);
  }
  return trimmed;
}

export function resolveGraphifyRepoPath(
  repoOrPath: string,
  allowedRoots: readonly string[] = GRAPHIFY_ALLOWED_ROOTS,
): string {
  const raw = String(repoOrPath || '').trim();
  if (!raw || raw.includes('\0') || raw.includes('..')) {
    throw new GraphifyJailError(`Unsafe repository path '${repoOrPath}'.`);
  }

  let candidate: string;
  if (path.isAbsolute(raw)) {
    candidate = path.resolve(raw);
  } else {
    const cleanName = raw.replace(/\/+$/, '');
    if (!SAFE_REPO_NAME_RE.test(cleanName)) {
      throw new GraphifyJailError(`Invalid repo name '${raw}': expected directory name under external-repos.`);
    }
    candidate = path.resolve(allowedRoots[0] || EXTERNAL_REPOS_ROOT, cleanName);
  }

  const normalizedCandidate = candidate.replace(/\\/g, '/');
  if (FORBIDDEN_GRAPHIFY_PATHS.some((re) => re.test(raw) || re.test(normalizedCandidate))) {
    throw new GraphifyJailError(`BLOCKED: Graphify is forbidden on '${candidate}' (vault/live nerve stay untouched).`);
  }

  const normalizedRoots = allowedRoots.map((r) => {
    const abs = path.resolve(r);
    try { return fs.existsSync(abs) ? fs.realpathSync(abs) : abs; } catch { return abs; }
  });
  const candidateInside = allowedRoots.some((r) => {
    const abs = path.resolve(r);
    return candidate === abs || candidate.startsWith(`${abs}${path.sep}`);
  });
  if (!candidateInside) {
    throw new GraphifyJailError(`BLOCKED: '${candidate}' escapes allowed external-repos/worktrees roots.`);
  }

  if (!fs.existsSync(candidate)) {
    throw new GraphifyJailError(`Repository directory not found: ${candidate}`);
  }
  const realDir = fs.realpathSync(candidate);
  if (FORBIDDEN_GRAPHIFY_PATHS.some((re) => re.test(realDir.replace(/\\/g, '/')))) {
    throw new GraphifyJailError(`BLOCKED: Resolved path '${realDir}' is forbidden for Graphify.`);
  }

  const inside = normalizedRoots.some((root) => realDir === root || realDir.startsWith(`${root}${path.sep}`));
  if (!inside) {
    throw new GraphifyJailError(`BLOCKED: '${realDir}' escapes allowed external-repos/worktrees roots.`);
  }
  if (!fs.statSync(realDir).isDirectory()) {
    throw new GraphifyJailError(`Not a directory: ${realDir}`);
  }
  return realDir;
}

function resolveGraphJsonPath(repoDir: string): string {
  const graphPath = path.join(repoDir, 'graphify-out', 'graph.json');
  if (!fs.existsSync(graphPath)) {
    throw new Error(`No graph.json found at ${graphPath}. Run action="index" first.`);
  }
  return graphPath;
}

export function listExternalRepos(externalRoot = EXTERNAL_REPOS_ROOT) {
  if (!fs.existsSync(externalRoot)) {
    return { ok: true, root: externalRoot, repos: [] as Array<Record<string, unknown>> };
  }
  const entries = fs.readdirSync(externalRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
  const repos = entries.map((d) => {
    const repoDir = path.join(externalRoot, d.name);
    const graphPath = path.join(repoDir, 'graphify-out', 'graph.json');
    const reportPath = path.join(repoDir, 'graphify-out', 'GRAPH_REPORT.md');
    let nodes = 0;
    let edges = 0;
    if (fs.existsSync(graphPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(graphPath, 'utf8')) as { nodes?: unknown[]; links?: unknown[]; edges?: unknown[] };
        nodes = Array.isArray(raw.nodes) ? raw.nodes.length : 0;
        edges = Array.isArray(raw.links) ? raw.links.length : (Array.isArray(raw.edges) ? raw.edges.length : 0);
      } catch {
        // ignore partial graph JSON
      }
    }
    return {
      name: d.name,
      path: repoDir,
      hasGraph: fs.existsSync(graphPath),
      hasReport: fs.existsSync(reportPath),
      nodes,
      edges,
    };
  });
  return { ok: true, root: externalRoot, repos };
}

export async function cloneExternalRepo(
  slug: string,
  externalRoot = EXTERNAL_REPOS_ROOT,
): Promise<{ ok: true; action: 'cloned' | 'pulled' | 'already_cloned'; slug: string; path: string }> {
  const validSlug = validateRepoSlug(slug);
  const repoName = validSlug.split('/')[1];
  if (!SAFE_REPO_NAME_RE.test(repoName)) {
    throw new GraphifyJailError(`Unsafe directory name derived from slug: ${repoName}`);
  }
  fs.mkdirSync(externalRoot, { recursive: true });
  const targetDir = path.resolve(externalRoot, repoName);
  if (fs.existsSync(path.join(targetDir, '.git'))) {
    try {
      await execFileAsync('git', ['-C', targetDir, 'pull', '--ff-only'], { timeout: 30_000 });
      return { ok: true, action: 'pulled', slug: validSlug, path: targetDir };
    } catch {
      return { ok: true, action: 'already_cloned', slug: validSlug, path: targetDir };
    }
  }
  await execFileAsync('gh', ['repo', 'clone', validSlug, targetDir, '--', '--depth', '1'], {
    timeout: 60_000,
  });
  return { ok: true, action: 'cloned', slug: validSlug, path: targetDir };
}

export async function graphifyIndexRepo(
  repoOrPath: string,
  allowedRoots: readonly string[] = GRAPHIFY_ALLOWED_ROOTS,
): Promise<{
  ok: true;
  repoDir: string;
  graphPath: string;
  nodes: number;
  edges: number;
  durationMs: number;
  godNodes: unknown[];
  reportExcerpt: string;
}> {
  const repoDir = resolveGraphifyRepoPath(repoOrPath, allowedRoots);
  if (!fs.existsSync(GRAPHIFY_BIN)) {
    throw new Error(`Graphify CLI missing at ${GRAPHIFY_BIN}`);
  }
  const started = Date.now();
  const outDir = path.join(repoDir, 'graphify-out');
  for (const staleName of [
    'graph.json',
    '.graphify_analysis.json',
    '.graphify_partition_cache.json',
    'manifest.json',
  ]) {
    const stalePath = path.join(outDir, staleName);
    if (fs.existsSync(stalePath)) {
      fs.rmSync(stalePath, { force: true });
    }
  }
  const extractArgs = [
    'extract',
    repoDir,
    '--code-only',
    '--no-viz',
    '--force',
    '--out',
    repoDir,
    ...DEFAULT_GRAPHIFY_EXCLUDES.flatMap((pat) => ['--exclude', pat]),
  ];
  await execFileAsync(GRAPHIFY_BIN, extractArgs, {
    cwd: repoDir,
    timeout: 120_000,
    maxBuffer: 4 * 1024 * 1024,
  });

  const graphPath = resolveGraphJsonPath(repoDir);
  const raw = JSON.parse(fs.readFileSync(graphPath, 'utf8')) as { nodes?: unknown[]; links?: unknown[]; edges?: unknown[] };
  const nodes = Array.isArray(raw.nodes) ? raw.nodes.length : 0;
  const edges = Array.isArray(raw.links) ? raw.links.length : (Array.isArray(raw.edges) ? raw.edges.length : 0);

  let godNodes: unknown[] = [];
  try {
    const gn = await execFileAsync(GRAPHIFY_BIN, ['god-nodes', '--top', '8', '--graph', graphPath, '--json'], {
      cwd: repoDir,
      timeout: 20_000,
    });
    godNodes = JSON.parse(gn.stdout || '[]') as unknown[];
  } catch {
    godNodes = [];
  }

  const reportPath = path.join(repoDir, 'graphify-out', 'GRAPH_REPORT.md');
  const reportExcerpt = fs.existsSync(reportPath)
    ? fs.readFileSync(reportPath, 'utf8').slice(0, 3500)
    : '';

  return {
    ok: true,
    repoDir,
    graphPath,
    nodes,
    edges,
    durationMs: Date.now() - started,
    godNodes,
    reportExcerpt,
  };
}

function buildGraphReportFromJson(repoDir: string, graphPath: string): string {
  const raw = JSON.parse(fs.readFileSync(graphPath, 'utf8')) as {
    nodes?: Array<{ id?: string; label?: string; source_file?: string; community?: number | string }>;
    links?: Array<{ source?: string; target?: string }>;
    edges?: Array<{ source?: string; target?: string }>;
  };
  const nodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  const edges = Array.isArray(raw.links) ? raw.links : (Array.isArray(raw.edges) ? raw.edges : []);
  const deg = new Map<string, number>();
  for (const e of edges) {
    const s = String(e.source || '');
    const t = String(e.target || '');
    if (s) deg.set(s, (deg.get(s) || 0) + 1);
    if (t) deg.set(t, (deg.get(t) || 0) + 1);
  }
  const byId = new Map<string, { label?: string; source_file?: string; community?: number | string }>();
  for (const n of nodes) {
    if (n.id) byId.set(String(n.id), n);
  }
  const topHubs = Array.from(deg.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([id, d], i) => {
      const meta = byId.get(id);
      const label = meta?.label || id;
      const srcFile = meta?.source_file ? ` (\`${meta.source_file}\`)` : '';
      return `${i + 1}. **${label}** — degree ${d}${srcFile}`;
    });
  return [
    `# Graphify AST Summary: ${path.basename(repoDir)}`,
    '',
    `- **Nodes:** ${nodes.length.toLocaleString()}`,
    `- **Edges:** ${edges.length.toLocaleString()}`,
    `- **Mode:** Deterministic AST extraction (--code-only, $0 LLM cost)`,
    '',
    '## Top Architectural Hubs (God Nodes)',
    ...(topHubs.length > 0 ? topHubs : ['- (no edges indexed)']),
  ].join('\n');
}

export function graphifyReportRepo(
  repoOrPath: string,
  allowedRoots: readonly string[] = GRAPHIFY_ALLOWED_ROOTS,
): { ok: true; repoDir: string; reportPath: string; report: string } {
  const repoDir = resolveGraphifyRepoPath(repoOrPath, allowedRoots);
  const reportPath = path.join(repoDir, 'graphify-out', 'GRAPH_REPORT.md');
  if (fs.existsSync(reportPath)) {
    return {
      ok: true,
      repoDir,
      reportPath,
      report: fs.readFileSync(reportPath, 'utf8').slice(0, 8000),
    };
  }
  const graphPath = resolveGraphJsonPath(repoDir);
  return {
    ok: true,
    repoDir,
    reportPath: graphPath,
    report: buildGraphReportFromJson(repoDir, graphPath).slice(0, 8000),
  };
}

export async function graphifyQueryRepo(
  repoOrPath: string,
  query: string,
  opts?: { budget?: number; depth?: number; dfs?: boolean; allowedRoots?: readonly string[] },
): Promise<{ ok: true; repoDir: string; query: string; output: string }> {
  const repoDir = resolveGraphifyRepoPath(repoOrPath, opts?.allowedRoots ?? GRAPHIFY_ALLOWED_ROOTS);
  const q = String(query || '').trim();
  if (!q) throw new Error('query is required');
  const graphPath = resolveGraphJsonPath(repoDir);
  const budget = Math.max(200, Math.min(8000, Number(opts?.budget) || 2000));
  const depth = Math.max(1, Math.min(6, Number(opts?.depth) || 2));
  const args = ['query', q, '--graph', graphPath, '--budget', String(budget), '--depth', String(depth)];
  if (opts?.dfs) args.push('--dfs');

  const res = await execFileAsync(GRAPHIFY_BIN, args, {
    cwd: repoDir,
    timeout: 30_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return {
    ok: true,
    repoDir,
    query: q,
    output: (res.stdout || res.stderr || '').trim().slice(0, 6500),
  };
}

export async function graphifyPathRepo(
  repoOrPath: string,
  fromNode: string,
  toNode: string,
  allowedRoots: readonly string[] = GRAPHIFY_ALLOWED_ROOTS,
): Promise<{ ok: true; repoDir: string; fromNode: string; toNode: string; output: string }> {
  const repoDir = resolveGraphifyRepoPath(repoOrPath, allowedRoots);
  const from = String(fromNode || '').trim();
  const to = String(toNode || '').trim();
  if (!from || !to) throw new Error('fromNode and toNode are required');
  const graphPath = resolveGraphJsonPath(repoDir);

  const res = await execFileAsync(GRAPHIFY_BIN, ['path', from, to, '--graph', graphPath], {
    cwd: repoDir,
    timeout: 30_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return {
    ok: true,
    repoDir,
    fromNode: from,
    toNode: to,
    output: (res.stdout || res.stderr || '').trim().slice(0, 5000),
  };
}
