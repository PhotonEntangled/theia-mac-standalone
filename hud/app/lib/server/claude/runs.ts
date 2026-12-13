import { execFile, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
// Loaded for its effect: it tells the gate what the user chose not to be asked about.
import '../approvals';
import { attachProcess, finishRun, requestApproval } from '../computerGate';
import { claudeStatus, launchClaude, NOT_INSTALLED, NOT_SIGNED_IN } from './cli';
import { exitReason, isSpawnFailure } from './recovery';

/**
 * Jarvis's Development Agent: coding work handed to the Claude Code on this
 * computer, in one folder at a time.
 *
 * Each run is one `claude -p` in a project folder. Claude Code keeps the
 * conversation itself (its session id is stored here), so "continue" picks up
 * exactly where the last run left off, with the files it read and the plan it
 * made. Jarvis watches the stream to say what is happening, keeps a list of
 * the files that were changed, and leaves those changes uncommitted for the
 * user to look over.
 *
 * Nothing starts until the user taps Authorize on screen, and Stop on the same
 * prompt ends it at once.
 */

export type RunStatus = 'waiting' | 'running' | 'completed' | 'failed' | 'stopped' | 'declined';

export interface RunStep {
  tool: string;
  label: string;
  at: string;
}

export interface ClaudeRun {
  id: string;
  task: string;
  /** The Jarvis project it belongs to, when there is one. */
  project?: string;
  folder: string;
  /** Claude Code's own id for the conversation; what "continue" resumes. */
  sessionId?: string;
  /** The run this one continued. */
  continues?: string;
  status: RunStatus;
  /** What is happening right now, for the HUD and for Jarvis to say. */
  activity: string;
  steps: RunStep[];
  /** Claude's own report at the end. */
  summary?: string;
  error?: string;
  /** Files Claude wrote or edited, relative to the folder where possible. */
  changedFiles: string[];
  /** `git diff --stat` for those files, when the folder is a git repository. */
  changeStat?: string;
  /** Things Claude wanted to do and was not allowed to. */
  denied: string[];
  turns?: number;
  costUsd?: number;
  startedAt: string;
  endedAt?: string;
}

export class ClaudeError extends Error {
  /** `unavailable` says why Claude cannot be used at all, so the caller can do the work another way. */
  constructor(message: string, readonly status = 400, readonly unavailable?: 'not_installed' | 'not_signed_in') {
    super(message);
  }
}

// ── What Claude may do without anyone watching ──────────────────────────────

/** Edits inside the folder are accepted; these tools run without a prompt nobody could answer. */
const ALLOWED_TOOLS = ['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'Bash', 'WebSearch', 'WebFetch', 'TodoWrite', 'Task'];
/** Never, whatever the task says: publishing, privilege, and wiping things out. */
const DENIED_TOOLS = [
  'Bash(git push:*)', 'Bash(sudo:*)', 'Bash(rm -rf /:*)', 'Bash(rm -rf ~:*)', 'Bash(git reset --hard:*)', 'Bash(git clean:*)',
  'Bash(npm publish:*)', 'Bash(shutdown:*)', 'Bash(reboot:*)', 'Bash(diskutil:*)', 'Bash(mkfs:*)',
];
const HOUSE_RULES =
  'You are working for Jarvis, a desktop assistant, on behalf of its user, who is not watching this session and cannot answer questions. ' +
  'Work inside the current folder. Find the cause before changing code, make the smallest change that fixes it, then build or run the tests if the project has a way to, and say plainly whether that passed. ' +
  'Do not commit, push, publish or delete work unless the task explicitly asks; leave your changes in the working tree for the user to review. ' +
  'If something needs the user (a decision, a credential, a device plugged in), stop and say exactly what you need. ' +
  'Finish with a short plain-language report: what was wrong, what you changed and in which files, and how you checked it. It will be read aloud, so no markdown tables or long code.';

const TIME_LIMIT_MS = 30 * 60_000;
const MAX_STEPS = 80;
const MAX_KEPT = 40;
const SUMMARY_MAX = 8_000;

// ── Store ───────────────────────────────────────────────────────────────────

interface Live { run: ClaudeRun; done: Promise<void>; controller: AbortController }
interface Store { runs: Map<string, ClaudeRun>; live: Map<string, Live>; loaded: boolean }

const KEY = Symbol.for('jarvis.claude.runs');
const dataDir = () => process.env.JARVIS_DATA_DIR || process.cwd();
const storeFile = () => path.join(dataDir(), 'jarvis-claude-sessions.json');

function store(): Store {
  const g = globalThis as unknown as Record<symbol, Store | undefined>;
  const s = (g[KEY] ??= { runs: new Map(), live: new Map(), loaded: false });
  if (!s.loaded) {
    s.loaded = true;
    try {
      const saved = JSON.parse(fs.readFileSync(storeFile(), 'utf8')) as ClaudeRun[];
      for (const run of saved) {
        if (!run || typeof run.id !== 'string') continue;
        // Jarvis was closed while it ran; the session itself can still be continued.
        if (run.status === 'running' || run.status === 'waiting') {
          run.status = 'stopped';
          run.error = 'Jarvis was closed before this finished.';
          run.endedAt ??= new Date().toISOString();
        }
        s.runs.set(run.id, run);
      }
    } catch { /* first run, or an unreadable file: start clean */ }
  }
  return s;
}

function save(): void {
  const s = store();
  const all = [...s.runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  for (const old of all.slice(MAX_KEPT)) if (!s.live.has(old.id)) s.runs.delete(old.id);
  try {
    const file = storeFile();
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(all.slice(0, MAX_KEPT), null, 2));
    fs.renameSync(`${file}.tmp`, file);
  } catch (err) {
    console.warn('[claude] could not save sessions', err);
  }
}

export function listRuns(): ClaudeRun[] {
  return [...store().runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function getRun(id: string): ClaudeRun | null {
  return store().runs.get(id) ?? null;
}

/** The run to continue: the one named, else the latest that has a conversation to resume (in that folder, if given). */
export function findResumable(id?: string, folder?: string): ClaudeRun | null {
  if (id) return getRun(id);
  return listRuns().find((r) => r.sessionId && (!folder || r.folder === folder)) ?? null;
}

export async function waitForRun(id: string, ms: number): Promise<void> {
  const live = store().live.get(id);
  if (!live || ms <= 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([live.done, new Promise<void>((r) => (timer = setTimeout(r, ms)))]);
  clearTimeout(timer);
}

export function stopRun(id: string): boolean {
  const live = store().live.get(id);
  if (!live) return false;
  live.controller.abort();
  return true;
}

// ── Reading Claude's stream ─────────────────────────────────────────────────

const short = (v: unknown, max: number) => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

function describe(tool: string, input: Record<string, unknown>): string {
  const file = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : '';
  const name = file ? path.basename(file) : '';
  switch (tool) {
    case 'Bash': return `Running ${short(input.command, 90)}`;
    case 'Read': return `Reading ${name || 'a file'}`;
    case 'Write': return `Writing ${name || 'a file'}`;
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return `Editing ${name || 'a file'}`;
    case 'Grep': return `Searching the code for ${short(input.pattern, 50)}`;
    case 'Glob': return `Looking for files matching ${short(input.pattern, 50)}`;
    case 'WebSearch': return `Searching the web for ${short(input.query, 60)}`;
    case 'WebFetch': return 'Reading a web page';
    case 'Task': case 'Agent': return `Delegating: ${short(input.description, 60)}`;
    case 'TodoWrite': return 'Updating its plan';
    default: return `Using ${tool}`;
  }
}

function relative(folder: string, file: string): string {
  const rel = path.relative(folder, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : file;
}

/** One line of `--output-format stream-json`. Unknown shapes are ignored, so a newer Claude Code cannot break this. */
export function applyEvent(run: ClaudeRun, event: unknown): void {
  if (!event || typeof event !== 'object') return;
  const e = event as Record<string, unknown>;
  if (typeof e.session_id === 'string' && e.session_id) run.sessionId = e.session_id;

  if (e.type === 'assistant') {
    const content = (e.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) return;
    for (const block of content as Array<Record<string, unknown>>) {
      if (block?.type !== 'tool_use' || typeof block.name !== 'string') continue;
      const input = block.input && typeof block.input === 'object' ? (block.input as Record<string, unknown>) : {};
      const label = describe(block.name, input);
      run.activity = label;
      if (block.name !== 'TodoWrite') {
        run.steps.push({ tool: block.name, label, at: new Date().toISOString() });
        if (run.steps.length > MAX_STEPS) run.steps.splice(0, run.steps.length - MAX_STEPS);
      }
      if (EDIT_TOOLS.has(block.name)) {
        const file = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : '';
        if (file) {
          const rel = relative(run.folder, file);
          if (!run.changedFiles.includes(rel)) run.changedFiles.push(rel);
        }
      }
    }
    return;
  }

  if (e.type === 'result') {
    const text = typeof e.result === 'string' ? e.result.trim() : '';
    if (typeof e.num_turns === 'number') run.turns = e.num_turns;
    if (typeof e.total_cost_usd === 'number') run.costUsd = Math.round(e.total_cost_usd * 10_000) / 10_000;
    if (Array.isArray(e.permission_denials)) {
      for (const d of e.permission_denials as Array<Record<string, unknown>>) {
        const input = d?.tool_input && typeof d.tool_input === 'object' ? (d.tool_input as Record<string, unknown>) : {};
        const what = `${String(d?.tool_name ?? 'a tool')}${input.command ? `: ${short(input.command, 100)}` : input.file_path ? `: ${short(input.file_path, 100)}` : ''}`;
        if (!run.denied.includes(what)) run.denied.push(what);
      }
    }
    if (e.is_error === true || (typeof e.subtype === 'string' && e.subtype !== 'success')) {
      run.status = 'failed';
      run.error = text || (e.subtype === 'error_max_turns' ? 'It ran out of turns before finishing.' : 'Claude stopped with an error.');
    } else {
      run.status = 'completed';
      run.summary = text.slice(0, SUMMARY_MAX);
    }
  }
}

const SIGN_IN_TROUBLE = /please run \/login|not logged in|invalid api key|authentication_error|oauth token has expired/i;

// ── Git, for "what changed" ─────────────────────────────────────────────────

function git(folder: string, args: string[], maxBuffer = 2_000_000): Promise<string> {
  return new Promise((resolve) => {
    execFile('git', ['-C', folder, ...args], { timeout: 15_000, maxBuffer, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

async function changeStat(run: ClaudeRun): Promise<string | undefined> {
  if (!run.changedFiles.length) return undefined;
  const stat = (await git(run.folder, ['diff', '--stat', '--', ...run.changedFiles])).trim();
  return stat || undefined;
}

export interface RunChanges { files: string[]; stat?: string; diff?: string; note?: string }

/** What the run changed, with the actual diff when the folder is under git. */
export async function runChanges(id: string, maxDiff = 12_000): Promise<RunChanges | null> {
  const run = getRun(id);
  if (!run) return null;
  if (!run.changedFiles.length) return { files: [], note: 'This session did not change any files.' };
  const diff = await git(run.folder, ['diff', '--', ...run.changedFiles], 8_000_000);
  const untracked = (await git(run.folder, ['ls-files', '--others', '--exclude-standard', '--', ...run.changedFiles])).split('\n').filter(Boolean);
  return {
    files: run.changedFiles,
    stat: (await changeStat(run)) ?? run.changeStat,
    diff: diff ? (diff.length > maxDiff ? `${diff.slice(0, maxDiff)}\n… [${diff.length - maxDiff} more characters of diff cut]` : diff) : undefined,
    note: !diff
      ? 'There is no diff to show: the folder is not a git repository, or these are all new files.'
      : untracked.length ? `New files (not in the diff): ${untracked.join(', ')}` : undefined,
  };
}

// ── Starting a run ──────────────────────────────────────────────────────────

export interface StartRequest {
  task: string;
  folder: string;
  project?: string;
  /** Continue this earlier run's conversation. */
  resume?: ClaudeRun;
}

const newId = () => `cl_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export async function startRun(req: StartRequest): Promise<ClaudeRun> {
  const task = req.task.trim().slice(0, 6_000);
  if (!task) throw new ClaudeError('Say what Claude should do.');
  const folder = path.resolve(req.folder);
  let isDir = false;
  try { isDir = fs.statSync(folder).isDirectory(); } catch { /* handled below */ }
  if (!isDir) throw new ClaudeError(`The folder ${folder} does not exist.`, 404);
  if (req.resume && !req.resume.sessionId) throw new ClaudeError('That session never got far enough to be continued. Start it again instead.', 409);

  let status = await claudeStatus();
  // One slow or stale lookup must not turn the task away; look again before saying it is missing.
  if (!status.installed || !status.path) status = await claudeStatus(true);
  if (!status.installed || !status.path) throw new ClaudeError(NOT_INSTALLED, 409, 'not_installed');
  if (status.signedIn === false) {
    // They may have just signed in; look again before turning them away.
    const again = await claudeStatus(true);
    if (again.signedIn === false) throw new ClaudeError(NOT_SIGNED_IN, 409, 'not_signed_in');
  }
  const bin = status.path;

  const run: ClaudeRun = {
    id: newId(),
    task,
    project: req.project,
    folder,
    sessionId: req.resume?.sessionId,
    continues: req.resume?.id,
    status: 'waiting',
    activity: 'Waiting for your OK on screen',
    steps: [],
    changedFiles: [],
    denied: [],
    startedAt: new Date().toISOString(),
  };
  const s = store();
  const controller = new AbortController();
  s.runs.set(run.id, run);

  const end = (status: RunStatus, error?: string) => {
    // A result Claude already reported stands, unless the user stopped it.
    if (status === 'stopped' || (run.status !== 'completed' && run.status !== 'failed')) run.status = status;
    if (error && run.status !== 'completed') run.error = error;
    run.activity = '';
    run.endedAt = new Date().toISOString();
  };

  const work = async () => {
    const where = req.project ? `the ${req.project} project` : path.basename(folder);
    const gate = await requestApproval(`Claude, in ${where}: ${task.slice(0, 200)}`, {
      kind: 'claude',
      signal: controller.signal,
      onStop: () => controller.abort(),
    });
    if (gate.outcome !== 'approved') {
      end(gate.outcome === 'busy' ? 'failed' : 'declined', {
        declined: 'You said no, so Claude was not started.',
        timeout: 'Nobody approved it on screen, so Claude was not started.',
        aborted: 'Cancelled before it started.',
        busy: 'Jarvis is already working on the computer. Stop that first, or wait for it to finish.',
      }[gate.outcome]);
      return;
    }
    try {
      run.status = 'running';
      run.activity = req.resume ? 'Picking up where it left off' : 'Reading the project';
      save();
      const neverStarted = await drive(run, bin, gate.id, controller.signal);
      if (neverStarted && !controller.signal.aborted) {
        // The program never started (a stale path, say). Look again, fresh, and launch exactly once more.
        const again = await claudeStatus(true);
        if (again.installed && again.path) {
          if (run.error?.startsWith('Claude Code could not be started')) run.error = undefined;
          await drive(run, again.path, gate.id, controller.signal);
        }
      }
      if (controller.signal.aborted) end('stopped', run.error ?? 'Stopped.');
      else if (run.status === 'running') end('failed', run.error ?? 'Claude ended without reporting a result.');
      else end(run.status);
      run.changeStat = await changeStat(run);
    } finally {
      finishRun(gate.id);
    }
  };

  const done = work()
    .catch((err) => end('failed', err instanceof Error ? err.message : String(err)))
    .finally(() => {
      s.live.delete(run.id);
      save();
    });
  s.live.set(run.id, { run, done, controller });
  return run;
}

/** Runs claude to the end, feeding its stream into the run. Resolves true when the process never started, so the caller may try once more. */
function drive(run: ClaudeRun, bin: string, gateId: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-mode', 'acceptEdits',
      '--allowedTools', ALLOWED_TOOLS.join(','),
      '--disallowedTools', DENIED_TOOLS.join(','),
      '--append-system-prompt', HOUSE_RULES,
      ...(run.sessionId ? ['--resume', run.sessionId] : []),
    ];
    let proc: ChildProcess;
    try {
      proc = launchClaude(bin, args, run.folder);
    } catch (err) {
      run.error = `Claude Code could not be started: ${err instanceof Error ? err.message : String(err)}`;
      resolve(isSpawnFailure(err));
      return;
    }
    // Stop on the HUD prompt ends the whole process tree.
    attachProcess(gateId, proc);

    let buffer = '';
    let stderr = '';
    let plain = '';
    let lastSave = Date.now();
    const kill = () => {
      if (proc.exitCode !== null) return;
      if (process.platform === 'win32' && proc.pid !== undefined) {
        execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => {});
      } else {
        proc.kill('SIGTERM');
        setTimeout(() => { if (proc.exitCode === null) proc.kill('SIGKILL'); }, 2_000);
      }
    };
    let timedOut = false;
    let started = false;
    let finished = false;
    proc.once('spawn', () => { started = true; });
    const onAbort = () => kill();
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      run.error = exitReason(null, null, true, '', !!run.sessionId).message;
      kill();
    }, TIME_LIMIT_MS);

    const line = (raw: string) => {
      const text = raw.trim();
      if (!text) return;
      if (text[0] !== '{') { plain = `${plain}\n${text}`.slice(-2_000); return; }
      try {
        applyEvent(run, JSON.parse(text));
      } catch { /* a partial or foreign line */ }
      if (Date.now() - lastSave > 5_000) { lastSave = Date.now(); save(); }
    };

    proc.stdout?.setEncoding('utf8');
    proc.stdout?.on('data', (chunk: string) => {
      started = true;
      buffer += chunk;
      let at: number;
      while ((at = buffer.indexOf('\n')) >= 0) {
        line(buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
      }
    });
    proc.stderr?.on('data', (d) => { stderr = `${stderr}${String(d)}`.slice(-4_000); });
    // The task goes in on stdin, so nothing the user said is ever parsed as a command-line flag.
    proc.stdin?.on('error', () => {});
    proc.stdin?.end(run.task);

    const finish = (problem?: string, spawnFailed = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (buffer) line(buffer);
      const noise = `${stderr}\n${plain}\n${run.error ?? ''}`;
      if (timedOut && run.status === 'running') run.status = exitReason(null, null, true).status as RunStatus;
      if (run.status !== 'completed' && SIGN_IN_TROUBLE.test(noise)) run.error = NOT_SIGNED_IN;
      else if (run.status === 'running' && !run.error) run.error = problem || short(stderr || plain, 600) || undefined;
      resolve(spawnFailed);
    };
    proc.on('error', (err) => finish(`Claude Code could not be started: ${err.message}`, !started && isSpawnFailure(err)));
    proc.on('close', (code, sig) => finish(!signal.aborted && (code || sig) ? exitReason(code, sig, timedOut, short(stderr || plain, 500), !!run.sessionId).message : undefined));
  });
}

/** Where work goes when no project or folder was named. */
export function scratchFolder(): string {
  const dir = path.join(dataDir(), 'jarvis-claude-workspace');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(1)) : p;
}
