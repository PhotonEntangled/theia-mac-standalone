/**
 * Worker jail: seed a writable clone into the task worktree, and run commands
 * inside a bubblewrap mount namespace that keeps the host network.
 *
 * The nerve contract tree is mounted read-only. Secret files such as `.env` are
 * covered by an empty file. The command runs as the invoking user, not root.
 * bwrap creates `/run` as mode 0700, which hides the stub resolver from that
 * user. The entry script opens `/run`, and `/etc/resolv.conf` is a mode 0644
 * copy of the host resolver, so git and npm DNS work.
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildTaskWorkspaceDirs, NERVE_CONTRACT_ROOT, VAULT_READ_ONLY_ROOT } from './aletheia-worker-fs.js';

const DEFAULT_WORKTREES_ROOT = process.env.ALETHEIA_WORKTREES_DIR || '/srv/aletheia/worktrees';
const GITHUB_REPO_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/;
const LOCAL_STACK_RE = /\/srv\/aletheia\/stack\/[A-Za-z0-9_.-]+/g;
const LOCAL_EXTERNAL_RE = /\/srv\/aletheia\/external-repos\/[A-Za-z0-9_.-]+/g;
const GITHUB_URL_RE = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/;
const GITHUB_SLUG_RE = /(?:^|[\s(`'"])([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?=$|[\s)`'",.:;])/g;

function getExternalReposRoot(): string {
  return process.env.ALETHEIA_EXTERNAL_REPOS_DIR?.trim() || '/srv/aletheia/external-repos';
}

export interface CloneSpec {
  repo: string;
  branch?: string;
  kind: 'remote' | 'local';
}

export interface PreparedWorktree {
  worktreeDir: string;
  artifactDir: string;
  cloned: boolean;
  repo?: string;
  branch?: string;
  gitDirPresent: boolean;
}

export interface JailExecResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  cwd: string;
  output: string;
  error?: string;
}

export interface PrepareWorktreeOptions {
  taskId: string;
  podId?: string;
  title?: string;
  description?: string;
  repoPath?: string;
  repoBranch?: string;
  /** Used when the task text names no repository. Tests pass a fixture. Production leaves this unset and clones the server checkout. */
  fallbackRepo?: string;
  fallbackBranch?: string;
  worktreesRoot?: string;
  artifactsRoot?: string;
}

export interface JailExecOptions {
  command: string;
  cwd: string;
  timeoutMs?: number;
  contractRoot?: string;
  writableRoots?: readonly string[];
}


function invokerIds(): { uid: number; gid: number } {
  return {
    uid: typeof process.getuid === 'function' ? process.getuid() : 1000,
    gid: typeof process.getgid === 'function' ? process.getgid() : 1000,
  };
}

/** Future cards own their worktree as the invoking user. The jail runs as that same uid. */
function ensureTreeOwnedByInvoker(dir: string): { uid: number; gid: number } {
  const ids = invokerIds();
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === 'win32') return ids;
  const st = fs.statSync(dir);
  if (st.uid === ids.uid && st.gid === ids.gid) return ids;
  const result = spawnSync('sudo', ['-n', 'chown', '-R', `${ids.uid}:${ids.gid}`, dir], { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`Could not give ${dir} to uid ${ids.uid}: ${(result.stderr || result.stdout || '').slice(0, 300)}`);
  }
  return ids;
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function jailEntrySource(uid: number, gid: number, cwd: string, extraPaths: string[] = []): string {
  const loopBases = [cwd, ...extraPaths].map((x) => shellSingleQuote(x)).join(' ');
  return `#!/bin/bash
set -euo pipefail
cwd=${shellSingleQuote(cwd)}
is_mount() {
  local target="$1" line mp
  while IFS= read -r line; do
    mp=$(printf '%s\n' "$line" | cut -d' ' -f5)
    if [ "$mp" = "$target" ]; then return 0; fi
  done < /proc/self/mountinfo
  return 1
}
for base in ${loopBases}; do
  p=$(dirname "$base")
  while [ "$p" != "/" ]; do
    if ! is_mount "$p"; then
      chmod 755 "$p" 2>/dev/null || true
    fi
    p=$(dirname "$p")
  done
done
p=$(dirname "$cwd")
while [ "$p" != "/" ]; do
  if ! is_mount "$p"; then
    chmod 755 "$p" 2>/dev/null || true
  fi
  p=$(dirname "$p")
done
if [ -d /etc ] && ! is_mount /etc; then chmod 755 /etc 2>/dev/null || true; fi
if [ -d /run ] && ! is_mount /run; then chmod 755 /run 2>/dev/null || true; fi
if [ -d /run/systemd ] && ! is_mount /run/systemd; then chmod 755 /run/systemd 2>/dev/null || true; fi
if [ -d /tmp ]; then chmod 1777 /tmp 2>/dev/null || true; mkdir -p /tmp/vite-cache 2>/dev/null || true; chmod 1777 /tmp/vite-cache 2>/dev/null || true; fi
if [ -d /jail-tmp ]; then chmod 1777 /jail-tmp 2>/dev/null || true; fi
for vdir in "$cwd/node_modules/.vite-temp" "$cwd/node_modules/.vite" "$cwd/node_modules/.cache"; do if [ -d "$vdir" ]; then chmod 1777 "$vdir" 2>/dev/null || true; fi; done
exec /usr/bin/setpriv --reuid=${uid} --regid=${gid} --clear-groups --inh-caps=-all -- /bin/bash -lc "$1"
`;
}

function stageReadableResolv(): string | null {
  const sources = ['/run/systemd/resolve/stub-resolv.conf', '/etc/resolv.conf'];
  for (const source of sources) {
    try {
      const text = fs.readFileSync(source, 'utf8');
      if (!text.includes('nameserver')) continue;
      const dest = path.join(os.tmpdir(), `aletheia-jail-resolv-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
      fs.writeFileSync(dest, text, { mode: 0o644 });
      return dest;
    } catch {
      continue;
    }
  }
  return null;
}

interface StagedGitAuth {
  gitconfig: string;
  credentials: string;
}

/** The host gh token. Used for the host-side clone and, staged, for in-jail pushes. */
function readGithubToken(): string | null {
  for (const name of ['ALETHEIA_GITHUB_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN']) {
    const value = process.env[name];
    if (value && value.trim()) return value.trim();
  }
  const candidates = [
    path.join(os.homedir(), '.config', 'gh', 'hosts.yml'),
    '/home/theserver/.config/gh/hosts.yml',
  ];
  for (const file of candidates) {
    try {
      const token = fs.readFileSync(file, 'utf8').match(/^\s*oauth_token:\s*(\S+)\s*$/m)?.[1];
      if (token) return token;
    } catch {
      continue;
    }
  }
  return null;
}

function stageGitAuth(): StagedGitAuth | null {
  const token = readGithubToken();
  if (!token) return null;
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const credentials = path.join(os.tmpdir(), `aletheia-jail-credentials-${suffix}`);
  const gitconfig = path.join(os.tmpdir(), `aletheia-jail-gitconfig-${suffix}`);
  try {
    fs.writeFileSync(credentials, `https://x-access-token:${token}@github.com\n`, { mode: 0o600 });
    fs.writeFileSync(gitconfig, '[credential]\n\thelper = store\n', { mode: 0o600 });
  } catch {
    return null;
  }
  return { gitconfig, credentials };
}

function cleanupGitAuth(auth: StagedGitAuth | null): void {
  if (!auth) return;
  for (const file of [auth.gitconfig, auth.credentials]) {
    try { fs.unlinkSync(file); } catch { /* staged auth is disposable */ }
  }
}

function gitEnv(auth?: StagedGitAuth | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || os.homedir(),
    LANG: process.env.LANG || 'C.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
  };
  if (auth) {
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'credential.helper';
    env.GIT_CONFIG_VALUE_0 = `store --file=${auth.credentials}`;
  }
  return env;
}

function runGit(args: string[], auth?: StagedGitAuth | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { env: gitEnv(auth), stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error(`git ${args[0] ?? 'command'} timed out`));
    }, 180_000);
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8');
    });
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (code === 0) finish();
      else finish(new Error(`git ${args[0] ?? 'command'} failed (${code}): ${err.slice(0, 600)}`));
    });
  });
}

/** Task text wins. Otherwise the server checkout is the writable clone. */
export function selectCloneSpec(text: string, useServerFallback: boolean): CloneSpec | null {
  const inferred = inferCloneSpec(text);
  if (inferred) return inferred;
  if (!useServerFallback) return null;
  return { kind: 'local', repo: NERVE_CONTRACT_ROOT, branch: 'phase2-obsidian-memory' };
}

export function inferCloneSpec(text: string): CloneSpec | null {
  const branch = text.match(/\bbranch\s+[`'"]?([A-Za-z0-9._/-]+)/i)?.[1]?.replace(/[`'".]+$/g, '');
  const extRoot = getExternalReposRoot();

  const extLocals = text.match(LOCAL_EXTERNAL_RE) ?? [];
  for (const loc of extLocals) {
    const repoName = path.posix.basename(loc);
    const localCandidate = fs.existsSync(path.join(loc, '.git'))
      ? loc
      : path.join(extRoot, repoName);
    if (fs.existsSync(path.join(localCandidate, '.git'))) {
      return { kind: 'local', repo: localCandidate, branch };
    }
  }

  const github = text.match(GITHUB_URL_RE);
  if (github) {
    const url = github[0].replace(/\.git$/, '');
    const repoName = url.split('/').pop() || '';
    const localCached = repoName ? path.join(extRoot, repoName) : '';
    if (localCached && fs.existsSync(path.join(localCached, '.git'))) {
      return { kind: 'local', repo: localCached, branch };
    }
    return { kind: 'remote', repo: `${url}.git`, branch };
  }

  for (const match of text.matchAll(GITHUB_SLUG_RE)) {
    const repoName = match[2];
    if (!repoName) continue;
    const localCached = path.join(extRoot, repoName);
    if (fs.existsSync(path.join(localCached, '.git'))) {
      return { kind: 'local', repo: localCached, branch };
    }
  }

  const locals = text.match(LOCAL_STACK_RE) ?? [];
  for (const loc of locals) {
    if (fs.existsSync(path.join(loc, '.git'))) {
      const localBranch = branch
        || (loc.endsWith('theia-nerve') ? 'phase2-obsidian-memory' : undefined);
      return { kind: 'local', repo: loc, branch: localBranch };
    }
  }

  // Fallback for project codenames (e.g. "Sozo") or cached repo directory names without URL/slug.
  if (/\b(?:sozo|acc[-_ ]?remittance(?:\s*tracker)?)\b/i.test(text)) {
    const sozoCached = path.join(extRoot, 'ACC-RemittanceTracker');
    if (fs.existsSync(path.join(sozoCached, '.git'))) {
      return { kind: 'local', repo: sozoCached, branch };
    }
  }
  if (extRoot && fs.existsSync(extRoot)) {
    try {
      const lowerText = text.toLowerCase();
      for (const entry of fs.readdirSync(extRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.length < 4) continue;
        if (!lowerText.includes(entry.name.toLowerCase())) continue;
        const candidate = path.join(extRoot, entry.name);
        if (fs.existsSync(path.join(candidate, '.git'))) {
          return { kind: 'local', repo: candidate, branch };
        }
      }
    } catch {
      // ignore unreadable external-repos root
    }
  }
  return null;
}

function assertCloneSource(spec: CloneSpec, explicitRoot: boolean): void {
  if (explicitRoot) {
    if (spec.kind === 'local' && !fs.existsSync(path.join(spec.repo, '.git'))) {
      throw new Error(`Local repository has no .git: ${spec.repo}`);
    }
    return;
  }
  if (spec.kind === 'remote') {
    if (!GITHUB_REPO_RE.test(spec.repo)) {
      throw new Error('Refusing to clone a repository that is not GitHub HTTPS.');
    }
    return;
  }
  const resolved = path.resolve(spec.repo);
  const extPrefix = path.resolve(getExternalReposRoot());
  const inStack = resolved.startsWith('/srv/aletheia/stack/') || resolved.startsWith(`${path.resolve('/srv/aletheia/stack')}${path.sep}`);
  const inExt = resolved.startsWith(`${extPrefix}${path.sep}`);
  if (!inStack && !inExt) {
    throw new Error('Refusing to clone a local repository outside /srv/aletheia/stack or external-repos.');
  }
}

function worktreeIsReusable(dir: string): boolean {
  return fs.existsSync(path.join(dir, '.git'));
}

function worktreeIsDisposable(dir: string): boolean {
  if (!fs.existsSync(dir)) return true;
  if (worktreeIsReusable(dir)) return false;
  const names = fs.readdirSync(dir).filter((name) => name !== '.' && name !== '..');
  if (names.some((name) => name === 'package.json' || name === 'src' || name === 'server')) return false;
  return names.every((name) => name.startsWith('writability-') || name.endsWith('.txt') || name === 'deliverable.json');
}

async function cloneInto(spec: CloneSpec, dest: string, auth?: StagedGitAuth | null): Promise<string | undefined> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
  const attempts: string[][] = [];
  const source = spec.kind === 'local' ? 'file://' + path.resolve(spec.repo) : spec.repo;
  const base = ['clone', '--single-branch', '--no-hardlinks'];
  if (spec.kind === 'remote') base.push('--depth', '1');
  if (spec.branch) attempts.push([...base, '--branch', spec.branch, source, dest]);
  attempts.push([...base, source, dest]);
  let lastError: Error | undefined;
  for (const args of attempts) {
    try {
      await runGit(args, auth);
      return spec.branch && args.includes('--branch') ? spec.branch : undefined;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
    }
  }
  throw lastError ?? new Error(`git clone failed for ${spec.repo}`);
}

export async function prepareTaskWorktree(options: PrepareWorktreeOptions): Promise<PreparedWorktree> {
  const worktreesRoot = options.worktreesRoot || DEFAULT_WORKTREES_ROOT;
  const artifactsRoot = options.artifactsRoot || '/srv/aletheia/data/kanban-artifacts';
  const dirs = buildTaskWorkspaceDirs(options.taskId, options.podId, [worktreesRoot, artifactsRoot]);
  fs.mkdirSync(dirs.artifactDir, { recursive: true });

  const explicitRoot = Boolean(options.worktreesRoot);
  const taskText = `${options.title ?? ''}\n${options.description ?? ''}`;
  const spec = options.repoPath
    ? { kind: 'local' as const, repo: options.repoPath, branch: options.repoBranch }
    : options.fallbackRepo
      ? {
          kind: 'local' as const,
          repo: options.fallbackRepo,
          branch: options.fallbackBranch || options.repoBranch || 'phase2-obsidian-memory',
        }
      : selectCloneSpec(taskText, !explicitRoot);

  if (!spec) {
    fs.mkdirSync(dirs.worktreeDir, { recursive: true });
    ensureTreeOwnedByInvoker(dirs.worktreeDir);
    return { ...dirs, cloned: false, gitDirPresent: worktreeIsReusable(dirs.worktreeDir) };
  }
  assertCloneSource(spec, explicitRoot || Boolean(options.repoPath));

  if (worktreeIsReusable(dirs.worktreeDir)) {
    const wtNm = path.join(dirs.worktreeDir, 'node_modules');
    if (fs.existsSync(wtNm) && !fs.existsSync(path.join(wtNm, '.bin', 'vitest'))) {
      fs.rmSync(wtNm, { recursive: true, force: true });
    }
    ensureWorktreeNodeModulesLink(dirs.worktreeDir);
    return { ...dirs, cloned: false, repo: spec.repo, branch: spec.branch, gitDirPresent: true };
  }
  if (!worktreeIsDisposable(dirs.worktreeDir)) {
    throw new Error(
      `Worktree ${dirs.worktreeDir} exists with unrecognized content and no .git; refusing to continue without a repository.`,
    );
  }

  const auth = stageGitAuth();
  let branch: string | undefined;
  try {
    branch = await cloneInto(spec, dirs.worktreeDir, auth);
  } finally {
    cleanupGitAuth(auth);
  }
  ensureTreeOwnedByInvoker(dirs.worktreeDir);
  ensureWorktreeNodeModulesLink(dirs.worktreeDir);
  return {
    ...dirs,
    cloned: true,
    repo: spec.repo,
    branch,
    gitDirPresent: worktreeIsReusable(dirs.worktreeDir),
  };
}

function real(target: string): string {
  return fs.existsSync(target) ? fs.realpathSync(target) : path.resolve(target);
}

function resolveWritableMount(cwd: string, roots: readonly string[]): { mount: string; canonicalCwd: string } {
  const canonicalCwd = real(cwd);
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const canonicalRoot = real(root);
    if (canonicalCwd === canonicalRoot) {
      throw new Error(`exec cwd must be a directory inside ${canonicalRoot}, not the root itself.`);
    }
    const prefix = canonicalRoot.endsWith(path.sep) ? canonicalRoot : `${canonicalRoot}${path.sep}`;
    if (!canonicalCwd.startsWith(prefix)) continue;
    const top = path.relative(canonicalRoot, canonicalCwd).split(path.sep)[0];
    if (!top || top === '..') throw new Error(`exec cwd escapes ${canonicalRoot}.`);
    return { mount: path.join(canonicalRoot, top), canonicalCwd };
  }
  throw new Error(`exec cwd is outside writable jail roots (${roots.join(', ')}).`);
}

function bindIfExists(args: string[], source: string, dest: string, readOnly = true): void {
  if (!fs.existsSync(source)) return;
  args.push(readOnly ? '--ro-bind' : '--bind', source, dest);
}

function hideSecrets(args: string[], contractRoot: string, blankFile: string): void {
  if (!fs.existsSync(contractRoot)) return;
  let names: string[] = [];
  try {
    names = fs.readdirSync(contractRoot);
  } catch {
    return;
  }
  for (const name of names) {
    if (name === '.env' || name.startsWith('.env.') || name.endsWith('.env') || name === 'dpi-backend.env') {
      args.push('--ro-bind', blankFile, path.join(contractRoot, name));
    }
  }
}

export function findMatchingNodeModulesDonor(
  cwdMount: string,
  contractRoot: string,
  externalReposRoot = getExternalReposRoot(),
): string | null {
  let targetName = '';
  try {
    const left = JSON.parse(fs.readFileSync(path.join(cwdMount, 'package.json'), 'utf8')) as { name?: string };
    targetName = String(left.name || '').trim();
  } catch {
    return null;
  }
  if (!targetName) return null;

  const donors: string[] = [contractRoot];
  if (externalReposRoot && fs.existsSync(externalReposRoot)) {
    try {
      for (const entry of fs.readdirSync(externalReposRoot, { withFileTypes: true })) {
        if (entry.isDirectory()) donors.push(path.join(externalReposRoot, entry.name));
      }
    } catch {
      // ignore unreadable external-repos root
    }
  }

  for (const donor of donors) {
    const nmDir = path.join(donor, 'node_modules');
    if (!fs.existsSync(path.join(nmDir, '.bin'))) continue;
    try {
      const right = JSON.parse(fs.readFileSync(path.join(donor, 'package.json'), 'utf8')) as { name?: string };
      if (String(right.name || '').trim() === targetName) {
        return nmDir;
      }
    } catch {
      // skip donor without valid package.json
    }
  }
  return null;
}

/** Link matching donor `node_modules` into a cloned worktree so direct worker shells also find local tools like `vitest`. */
export function ensureWorktreeNodeModulesLink(
  worktreeDir: string,
  contractRoot = NERVE_CONTRACT_ROOT,
): boolean {
  const destNm = path.join(worktreeDir, 'node_modules');
  try {
    const st = fs.lstatSync(destNm);
    if (st.isSymbolicLink() || st.isDirectory()) {
      if (fs.existsSync(path.join(destNm, '.bin', 'vitest'))) return true;
      if (st.isSymbolicLink()) fs.unlinkSync(destNm);
      else return false;
    }
  } catch {
    // destNm does not exist yet
  }
  const donorNm = findMatchingNodeModulesDonor(worktreeDir, contractRoot);
  if (!donorNm) return false;
  try {
    fs.symlinkSync(donorNm, destNm, process.platform === 'win32' ? 'junction' : 'dir');
    return fs.existsSync(path.join(destNm, '.bin', 'vitest'));
  } catch {
    return false;
  }
}

function bindViteCacheTmpfs(args: string[], hostNmDir: string, mountNmDir: string): void {
  for (const dirName of ['.vite-temp', '.vite', '.cache']) {
    try { fs.mkdirSync(path.join(hostNmDir, dirName), { recursive: true }); } catch {}
    if (fs.existsSync(path.join(hostNmDir, dirName))) {
      args.push('--tmpfs', path.join(mountNmDir, dirName));
    }
  }
}

function maybeBindNodeModules(args: string[], cwdMount: string, contractRoot: string): string | null {
  const destNm = path.join(cwdMount, 'node_modules');
  try {
    if (fs.lstatSync(destNm).isSymbolicLink() && !fs.existsSync(path.join(destNm, '.bin', 'vitest'))) {
      fs.unlinkSync(destNm);
    }
  } catch {
    // ignore missing destNm
  }
  if (fs.existsSync(destNm)) {
    const hasVitest = fs.existsSync(path.join(destNm, '.bin', 'vitest'));
    if (hasVitest) {
      try {
        const resolvedNm = fs.realpathSync(destNm);
        if (resolvedNm !== destNm && !resolvedNm.startsWith(`${cwdMount}${path.sep}`)) {
          if (!resolvedNm.startsWith(`${contractRoot}${path.sep}`)) {
            args.push('--ro-bind', resolvedNm, resolvedNm);
          }
          bindViteCacheTmpfs(args, resolvedNm, resolvedNm);
          return resolvedNm;
        }
      } catch {
        // ignore dangling symlink
      }
      return null;
    }
    try {
      const entries = fs.readdirSync(destNm);
      if (entries.length === 0) fs.rmSync(destNm, { recursive: true, force: true });
    } catch {
      // overlay via --ro-bind below
    }
  }
  const srcNm = findMatchingNodeModulesDonor(cwdMount, contractRoot);
  if (!srcNm) return null;
  try {
    args.push('--ro-bind', srcNm, destNm);
    bindViteCacheTmpfs(args, srcNm, destNm);
  } catch {
    // package.json is optional; exec still runs without a node_modules bind
  }
  return null;
}

function pushOverlay(args: string[], source: string, dest: string): void {
  if (fs.existsSync(source) && fs.existsSync(dest)) args.push('--ro-bind', source, dest);
}

export async function runWorkerJailCommand(options: JailExecOptions): Promise<JailExecResult> {
  const command = options.command;
  if (typeof command !== 'string' || !command.trim()) {
    return { ok: false, exitCode: null, timedOut: false, cwd: options.cwd, output: '', error: 'exec command must be a non-empty string.' };
  }
  if (command.includes('\0') || command.length > 20_000) {
    return { ok: false, exitCode: null, timedOut: false, cwd: options.cwd, output: '', error: 'exec command is empty, binary, or too long.' };
  }
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 180_000, 1_000), 900_000);
  const contractRoot = options.contractRoot || NERVE_CONTRACT_ROOT;
  const writableRoots = options.writableRoots ?? [DEFAULT_WORKTREES_ROOT, '/srv/aletheia/data/kanban-artifacts'];

  let mount: string;
  let canonicalCwd: string;
  let owner: { uid: number; gid: number };
  try {
    ({ mount, canonicalCwd } = resolveWritableMount(options.cwd, writableRoots));
    owner = ensureTreeOwnedByInvoker(mount);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, exitCode: null, timedOut: false, cwd: options.cwd, output: '', error: message };
  }

  const blank = path.join(os.tmpdir(), `aletheia-jail-blank-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.writeFileSync(blank, '', { mode: 0o444 });
  const gitAuth = stageGitAuth();
  const entryHost = path.join(os.tmpdir(), `aletheia-jail-entry-${process.pid}-${Date.now()}`);
  const vaultRoot = process.env.ALETHEIA_VAULT_DIR?.trim() || VAULT_READ_ONLY_ROOT;
  const extraJailPaths = [real(contractRoot)];
  if (fs.existsSync(vaultRoot)) extraJailPaths.push(real(vaultRoot));
  const args = [
    '-n',
    'bwrap',
    '--die-with-parent',
    '--unshare-pid',
    '--new-session',
  ];
  bindIfExists(args, '/usr', '/usr');
  bindIfExists(args, '/bin', '/bin');
  bindIfExists(args, '/lib', '/lib');
  bindIfExists(args, '/lib64', '/lib64');
  bindIfExists(args, '/etc/ssl', '/etc/ssl');
  bindIfExists(args, '/etc/ca-certificates', '/etc/ca-certificates');
  bindIfExists(args, '/etc/passwd', '/etc/passwd');
  bindIfExists(args, '/etc/group', '/etc/group');
  bindIfExists(args, '/etc/nsswitch.conf', '/etc/nsswitch.conf');
  bindIfExists(args, '/etc/hosts', '/etc/hosts');
  bindIfExists(args, '/run/systemd/resolve', '/run/systemd/resolve');
  const resolvCopy = stageReadableResolv();
  if (resolvCopy) {
    args.push('--ro-bind', resolvCopy, '/etc/resolv.conf');
  } else if (fs.existsSync('/run/systemd/resolve/stub-resolv.conf')) {
    args.push('--symlink', '../run/systemd/resolve/stub-resolv.conf', '/etc/resolv.conf');
  }
  args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--tmpfs', '/jail-tmp');
  // Git credentials: HOME is /jail-tmp, so git picks these up for fetch and push.
  if (gitAuth) {
    args.push('--ro-bind', gitAuth.gitconfig, '/jail-tmp/.gitconfig');
    args.push('--ro-bind', gitAuth.credentials, '/jail-tmp/.git-credentials');
  }
  pushOverlay(args, '/bin/false', '/usr/bin/sudo');
  pushOverlay(args, '/bin/false', '/usr/bin/su');
  pushOverlay(args, '/bin/false', '/usr/bin/pkexec');
  pushOverlay(args, '/bin/false', '/usr/bin/mount');
  pushOverlay(args, '/bin/false', '/usr/bin/umount');
  if (fs.existsSync(contractRoot)) {
    args.push('--ro-bind', real(contractRoot), real(contractRoot));
    hideSecrets(args, real(contractRoot), blank);
  }
  // Prompts (SOUL.md, persona, specialists) are readable but never writable inside the jail.
  const promptsRoot = process.env.ALETHEIA_PROMPTS_DIR || '/srv/aletheia/prompts';
  if (fs.existsSync(promptsRoot)) {
    args.push('--ro-bind', real(promptsRoot), real(promptsRoot));
  }
  if (fs.existsSync(vaultRoot)) {
    args.push('--ro-bind', real(vaultRoot), real(vaultRoot));
  }

  args.push('--bind', mount, mount);
  const boundExternalNm = maybeBindNodeModules(args, mount, real(contractRoot));
  if (boundExternalNm) extraJailPaths.push(boundExternalNm);
  fs.writeFileSync(entryHost, jailEntrySource(owner.uid, owner.gid, canonicalCwd, extraJailPaths), { mode: 0o755 });
  args.push('--ro-bind', entryHost, '/jail-entry.sh');
  args.push(
    '--chdir',
    canonicalCwd,
    '--clearenv',
    '--setenv',
    'PATH',
    `${canonicalCwd}/node_modules/.bin:${real(contractRoot)}/node_modules/.bin:/usr/local/bin:/usr/bin:/bin`,
    '--setenv',
    'HOME',
    '/jail-tmp',
    '--setenv',
    'TMPDIR',
    '/tmp',
    '--setenv',
    'VITE_CACHE_DIR',
    '/tmp/vite-cache',
    '--setenv',
    'LANG',
    'C.UTF-8',
    '--setenv',
    'GIT_TERMINAL_PROMPT',
    '0',
    '--setenv',
    'GIT_AUTHOR_NAME',
    'Aletheia Worker',
    '--setenv',
    'GIT_AUTHOR_EMAIL',
    'worker@aletheia.local',
    '--setenv',
    'GIT_COMMITTER_NAME',
    'Aletheia Worker',
    '--setenv',
    'GIT_COMMITTER_EMAIL',
    'worker@aletheia.local',
    '--',
    '/bin/bash',
    '/jail-entry.sh',
    command,
  );

  return await new Promise((resolve) => {
    const child = spawn('sudo', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    let settled = false;
    const cap = 200_000;
    const finish = (result: JailExecResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { fs.unlinkSync(entryHost); } catch { /* entry script is disposable */ }
      try { fs.unlinkSync(blank); } catch { /* blank file is disposable */ }
      cleanupGitAuth(gitAuth);
      if (resolvCopy) {
        try { fs.unlinkSync(resolvCopy); } catch { /* resolv copy is disposable */ }
      }
      resolve(result);
    };
    const take = (chunk: Buffer) => {
      if (output.length >= cap) return;
      output += chunk.toString('utf8');
      if (output.length > cap) output = `${output.slice(0, cap)}\n[truncated]`;
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('error', (err) => {
      finish({
        ok: false,
        exitCode: null,
        timedOut: false,
        cwd: canonicalCwd,
        output,
        error: err.message,
      });
    });
    child.on('close', (code) => {
      finish({
        ok: !timedOut && code === 0,
        exitCode: timedOut ? null : code,
        timedOut,
        cwd: canonicalCwd,
        output,
        ...(timedOut ? { error: `Command timed out after ${timeoutMs}ms.` } : {}),
      });
    });
  });
}
