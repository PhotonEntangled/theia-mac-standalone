import { execFile } from 'node:child_process';
import path from 'node:path';

export interface HarnessCard {
  id: string;
  task: string;
  checkout: string;
  changedPaths: string[];
  commitMessage?: string;
}

export interface HarnessResult {
  status: 'result';
  pass: boolean;
  diff: string;
  commitHash: string | null;
  testCommand: string;
  testOutput: string;
  error?: string;
}

export const SELF_MODIFICATION_GUARD_PATHS = [
  'app/lib/server/coder/harnessPull.ts',
  'app/lib/server/coder/harnessPreflight.ts',
  'app/lib/aiProxy.ts',
  'app/lib/server/coder/sessions.ts',
  'app/lib/server/coder/engine.ts',
  'instrumentation.ts',
];

function normalizePath(value: string, checkout?: string): string {
  let normalized = path.normalize(value.replace(/\\/g, '/')).replace(/\\/g, '/').replace(/^\.\//, '');
  if (checkout && path.isAbsolute(value)) normalized = path.relative(checkout, path.resolve(checkout, value)).replace(/\\/g, '/');
  if (!normalized || normalized.split('/').includes('..')) throw new Error('Changed path must stay inside the target checkout: ' + value);
  return normalized;
}

export function guardChangedPaths(changedPaths: string[], checkout?: string): string[] {
  if (!Array.isArray(changedPaths) || !changedPaths.length) throw new Error('A harness card must declare at least one changed path.');
  const normalized = changedPaths.map((value) => normalizePath(value, checkout));
  for (const file of SELF_MODIFICATION_GUARD_PATHS) {
    if (normalized.some((value) => value.toLowerCase() === file.toLowerCase())) {
      throw new Error('Self-modification rejected: changed path ' + file + ' is part of the harness executor or poller.');
    }
  }
  return normalized;
}

export interface HarnessCommand {
  name: 'test' | 'stage' | 'diff' | 'commit' | 'show' | 'hash';
  file: string;
  args: string[];
}

const TEST_COMMAND = process.execPath;
const TEST_ARGS = ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--test', 'tests/*.test.mjs'];

export function buildCardCommandPlan(card: HarnessCard): HarnessCommand[] {
  const paths = guardChangedPaths(card.changedPaths, card.checkout);
  return [
    { name: 'test', file: TEST_COMMAND, args: TEST_ARGS },
    { name: 'stage', file: 'git', args: ['add', '--', ...paths] },
    { name: 'diff', file: 'git', args: ['diff', '--cached', '--no-ext-diff', '--'] },
    { name: 'commit', file: 'git', args: ['commit', '--no-verify', '-m', card.commitMessage || 'harness: ' + card.id, '--', ...paths] },
    { name: 'show', file: 'git', args: ['show', '--format=', '--no-ext-diff', '--binary', 'HEAD'] },
    { name: 'hash', file: 'git', args: ['rev-parse', 'HEAD'] },
  ];
}

export function buildHarnessResult(input: {
  pass: boolean;
  diff: string;
  commitHash: string | null;
  testCommand: string;
  testOutput: string;
  error?: string;
}): HarnessResult {
  return {
    status: 'result',
    pass: input.pass,
    diff: input.diff,
    commitHash: input.commitHash,
    testCommand: input.testCommand,
    testOutput: input.testOutput,
    ...(input.error ? { error: input.error } : {}),
  };
}

export interface HarnessCommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type HarnessRunCommand = (command: HarnessCommand, checkout: string) => Promise<HarnessCommandResult>;

export interface HarnessServer {
  baseURL: string;
  apiKey: string;
}

export interface HarnessRuntime {
  resolveServer: () => Promise<HarnessServer>;
  preflight: (request: { checkout: string; serverBaseUrl: string }) => Promise<{ ok: boolean; message?: string }>;
  startCoder: (card: HarnessCard) => Promise<{ id: string }>;
  waitForCoder: (id: string) => Promise<{ status: string; error?: string }>;
  reportStatus: (server: HarnessServer, cardId: string, body: HarnessResult | Record<string, unknown>) => Promise<void>;
  runCommand?: HarnessRunCommand;
}

function assertCommandSafe(command: HarnessCommand): void {
  const words = [command.file, ...command.args].join(' ').toLowerCase();
  for (const forbidden of ['push', 'switch', 'stash', 'rebase']) {
    if (new RegExp('\\b' + forbidden + '\\b').test(words)) throw new Error('Harness command refused because it contains ' + forbidden + '.');
  }
}

export const defaultHarnessRunCommand: HarnessRunCommand = (command, checkout) => new Promise<HarnessCommandResult>((resolve, reject) => {
  assertCommandSafe(command);
  execFile(command.file, command.args, { cwd: checkout, windowsHide: true, timeout: 45 * 60_000, maxBuffer: 20_000_000 }, (error, stdout, stderr) => {
    if (error && error.code === undefined && error.killed) {
      reject(new Error('Harness command timed out: ' + command.name));
      return;
    }
    resolve({ code: typeof error?.code === 'number' ? error.code : error ? 1 : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
  });
});

async function report(runtime: HarnessRuntime, server: HarnessServer, cardId: string, body: HarnessResult | Record<string, unknown>): Promise<void> {
  try {
    await runtime.reportStatus(server, cardId, body);
  } catch {
    // A status report must not stop local execution; the result is retried by the next poll.
  }
}

async function changedPaths(runtime: HarnessRuntime, card: HarnessCard): Promise<string[]> {
  const run = runtime.runCommand || defaultHarnessRunCommand;
  const tracked = await run({ name: 'diff', file: 'git', args: ['diff', '--name-only', '--'] }, card.checkout);
  const untracked = await run({ name: 'diff', file: 'git', args: ['ls-files', '--others', '--exclude-standard', '--'] }, card.checkout);
  return (tracked.stdout + '\n' + untracked.stdout).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function failureResult(error: unknown, testCommand: string): HarnessResult {
  return buildHarnessResult({
    pass: false,
    diff: '',
    commitHash: null,
    testCommand,
    testOutput: '',
    error: error instanceof Error ? error.message : String(error),
  });
}

export async function executeHarnessCard(card: HarnessCard, runtime: HarnessRuntime): Promise<HarnessResult> {
  const testCommand = process.execPath + ' ' + TEST_ARGS.join(' ');
  const server = await runtime.resolveServer();
  await report(runtime, server, card.id, { status: 'claimed', client: 'jarvis-desktop', at: new Date().toISOString() });
  try {
    guardChangedPaths(card.changedPaths, card.checkout);
    const preflight = await runtime.preflight({ checkout: card.checkout, serverBaseUrl: server.baseURL });
    if (!preflight.ok) {
      const result = failureResult(new Error(preflight.message || 'Harness preflight failed.'), testCommand);
      await report(runtime, server, card.id, result);
      return result;
    }
    await report(runtime, server, card.id, { status: 'running', client: 'jarvis-desktop', at: new Date().toISOString() });
    const started = await runtime.startCoder(card);
    const finished = await runtime.waitForCoder(started.id);
    const paths = await changedPaths(runtime, card);
    guardChangedPaths(paths, card.checkout);
    const run = runtime.runCommand || defaultHarnessRunCommand;
    const plan = buildCardCommandPlan(card);
    let testOutput = '';
    let testPass = false;
    let diff = '';
    let commitHash: string | null = null;
    let commitPass = false;
    for (const command of plan) {
      assertCommandSafe(command);
      const result = await run(command, card.checkout);
      const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
      if (command.name === 'test') {
        testOutput = output;
        testPass = result.code === 0;
      } else if (command.name === 'diff' && !diff) {
        diff = result.stdout;
      } else if (command.name === 'commit') {
        commitPass = result.code === 0;
        if (!commitPass) testOutput = [testOutput, output].filter(Boolean).join('\n');
      } else if (command.name === 'show') {
        diff = result.stdout || diff;
      } else if (command.name === 'hash') {
        commitHash = result.code === 0 ? result.stdout.trim() : null;
      }
    }
    const errors: string[] = [];
    if (finished.status !== 'completed') errors.push(finished.error || 'The coder session did not complete.');
    if (!testPass) errors.push('The test suite failed.');
    if (!commitPass) errors.push('The local commit failed.');
    if (!commitHash) errors.push('No local commit hash was produced.');
    const result = buildHarnessResult({
      pass: finished.status === 'completed' && testPass && commitPass && Boolean(commitHash),
      diff,
      commitHash,
      testCommand,
      testOutput,
      ...(errors.length ? { error: errors.join(' ') } : {}),
    });
    await report(runtime, server, card.id, result);
    return result;
  } catch (error) {
    const result = failureResult(error, testCommand);
    await report(runtime, server, card.id, result);
    return result;
  }
}

function endpoint(baseURL: string, suffix: string): string {
  return baseURL.replace(/\/+$/, '') + suffix;
}

export async function pollHarnessOnce(runtime: HarnessRuntime, fetcher: typeof fetch = fetch): Promise<HarnessResult | null> {
  const server = await runtime.resolveServer();
  const response = await fetcher(endpoint(server.baseURL, '/harness/cards/claim'), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + server.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ client: 'jarvis-desktop', protocol: 1 }),
    cache: 'no-store',
  });
  if (response.status === 204) return null;
  if (!response.ok) throw new Error('Aletheia harness claim endpoint returned ' + response.status + '.');
  const body = await response.json().catch(() => null) as { card?: unknown } | null;
  const raw = body && typeof body === 'object' && body.card ? body.card : body;
  if (!raw || typeof raw !== 'object' || !('id' in raw)) return null;
  const card = raw as HarnessCard;
  return executeHarnessCard(card, runtime);
}

export interface HarnessLoopOptions {
  intervalMs?: number;
  maxBackoffMs?: number;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
  log?: (message: string) => void;
}

function envNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function startHarnessPullLoop(runtime: HarnessRuntime, options: HarnessLoopOptions = {}) {
  const intervalMs = options.intervalMs || envNumber('JARVIS_HARNESS_POLL_INTERVAL_MS', 30_000);
  const maxBackoffMs = options.maxBackoffMs || envNumber('JARVIS_HARNESS_POLL_MAX_BACKOFF_MS', 300_000);
  const fetcher = options.fetcher || fetch;
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<void>((resolve) => {
    const tick = async () => {
      if (stopped || options.signal?.aborted) {
        resolve();
        return;
      }
      try {
        await pollHarnessOnce(runtime, fetcher);
        failures = 0;
      } catch (error) {
        failures += 1;
        options.log?.('Harness poll failed: ' + (error instanceof Error ? error.message : String(error)));
      }
      const delay = failures ? Math.min(intervalMs * (2 ** failures), maxBackoffMs) : intervalMs;
      timer = setTimeout(tick, delay);
    };
    void tick();
  });
  return {
    done,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
