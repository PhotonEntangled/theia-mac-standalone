import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  L4_OUTPUT_CAP_BYTES,
  L5_READ_OUTPUT_CAP_BYTES,
  capOutputBytes,
  filterToolsForSecurityLevel,
  getSecurityLevel,
  isShellEnabled,
  resetSecurityModeCacheForTests,
  setSecurityLevel,
  validateL4PinnedCommand,
} from './aletheia-security.js';
import {
  THEIA_OPENROUTER_TOOLS,
  executeTheiaTool,
  getAdvertisedTheiaTools,
  type ToolExecutionContext,
} from './aletheia-tools.js';
import {
  MAX_CONCURRENT_WRITE_ENABLED_CHILDREN,
  WriterLeaseConflictError,
  acquireWriterLease,
  isWriteEnabledTaskType,
  listWriterLeases,
  releaseWriterLease,
} from './aletheia-writer-lease.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeToolCtx(overrides?: Partial<ToolExecutionContext>): ToolExecutionContext {
  return {
    sessionKey: 'agent:main:test',
    runId: 'run-sec-test',
    dispatchWorker: async () => ({
      taskId: 'task-1',
      childSessionKey: 'agent:main:subagent:test',
      runId: 'run-1',
      model: 'deepseek/deepseek-v4.1-flash',
    }),
    ...overrides,
  };
}

describe('aletheia-security (SEC-01 L3_DEV / L4_PINNED / L5_NO_BASH)', () => {
  let tmpDir: string;
  const origModePath = process.env.ALETHEIA_SECURITY_MODE_PATH;
  const origDevLogPath = process.env.THEIA_DEV_LOG_PATH;
  const origSecEnv = process.env.ALETHEIA_SECURITY_LEVEL;

  beforeEach(() => {
    tmpDir = makeTempDir('aletheia-sec-');
    process.env.ALETHEIA_SECURITY_MODE_PATH = path.join(tmpDir, 'security-mode.json');
    process.env.THEIA_DEV_LOG_PATH = path.join(tmpDir, 'theia-dev.jsonl');
    delete process.env.ALETHEIA_SECURITY_LEVEL;
    resetSecurityModeCacheForTests();
  });

  afterEach(() => {
    if (origModePath === undefined) delete process.env.ALETHEIA_SECURITY_MODE_PATH;
    else process.env.ALETHEIA_SECURITY_MODE_PATH = origModePath;
    if (origDevLogPath === undefined) delete process.env.THEIA_DEV_LOG_PATH;
    else process.env.THEIA_DEV_LOG_PATH = origDevLogPath;
    if (origSecEnv === undefined) delete process.env.ALETHEIA_SECURITY_LEVEL;
    else process.env.ALETHEIA_SECURITY_LEVEL = origSecEnv;
    resetSecurityModeCacheForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('defaults to L3_DEV and honors ALETHEIA_SECURITY_LEVEL env var when unpersisted', () => {
    expect(getSecurityLevel()).toBe('L3_DEV');
    expect(isShellEnabled()).toBe(true);

    process.env.ALETHEIA_SECURITY_LEVEL = 'L4_PINNED';
    resetSecurityModeCacheForTests();
    expect(getSecurityLevel()).toBe('L4_PINNED');
    expect(isShellEnabled()).toBe(true);

    process.env.ALETHEIA_SECURITY_LEVEL = 'L5_NO_BASH';
    resetSecurityModeCacheForTests();
    expect(getSecurityLevel()).toBe('L5_NO_BASH');
    expect(isShellEnabled()).toBe(false);
  });

  it('persists runtime security mode toggles and logs security_mode_changed to theia-dev.jsonl', () => {
    const res = setSecurityLevel('L5_NO_BASH', { actor: 'founder-test', reason: 'lockdown' });
    expect(res.previousLevel).toBe('L3_DEV');
    expect(res.securityLevel).toBe('L5_NO_BASH');
    expect(res.shellEnabled).toBe(false);

    // Persisted file exists and survives cache reset
    resetSecurityModeCacheForTests();
    expect(getSecurityLevel()).toBe('L5_NO_BASH');

    const logLines = fs
      .readFileSync(process.env.THEIA_DEV_LOG_PATH!, 'utf-8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(logLines).toHaveLength(1);
    expect(logLines[0].event).toBe('security_mode_changed');
    expect(logLines[0].previousLevel).toBe('L3_DEV');
    expect(logLines[0].securityLevel).toBe('L5_NO_BASH');
    expect(logLines[0].shellEnabled).toBe(false);
  });

  it('L4_PINNED blocks all shell metacharacters and interpreters', () => {
    const metacharCases = [
      'git status && ls',
      'git status; whoami',
      'git log | head -n 5',
      'git status > /tmp/out.txt',
      'git log < /tmp/in.txt',
      'git status `whoami`',
      'git status $(whoami)',
      'git status ${HOME}',
      'git status &',
    ];
    for (const cmd of metacharCases) {
      const res = validateL4PinnedCommand(cmd);
      expect(res.ok, `Expected metachar command blocked: ${cmd}`).toBe(false);
      if (!res.ok) expect(res.code).toBe('L4_METACHAR_BLOCKED');
    }

    const interpreterCases = [
      'python -c "print(1)"',
      'python3 script.py',
      'python3.12 -m http.server',
      '/usr/bin/python3 foo.py',
      'node -e "console.log(1)"',
      'bash -lc "ls"',
      'sh -c "ls"',
      'uv run script.py',
      'npx vitest',
    ];
    for (const cmd of interpreterCases) {
      const res = validateL4PinnedCommand(cmd);
      expect(res.ok, `Expected interpreter blocked: ${cmd}`).toBe(false);
      if (!res.ok) expect(res.code).toBe('L4_INTERPRETER_BLOCKED');
    }

    // Disallowed subcommands / non-allowlisted commands
    for (const cmd of ['git push origin main', 'git -c core.sshCommand=sh status', 'systemctl restart aletheia-nerve', 'curl https://example.com']) {
      const res = validateL4PinnedCommand(cmd);
      expect(res.ok, `Expected non-allowlisted command blocked: ${cmd}`).toBe(false);
      if (!res.ok) expect(res.code).toBe('L4_NOT_ALLOWLISTED');
    }
  });

  it('L4_PINNED allows pinned immutable scripts and read-only inspection commands', () => {
    const allowedCases = [
      { cmd: '/srv/aletheia/ingest/aletheia-ingest --url https://example.com --dry-run', bin: '/srv/aletheia/ingest/aletheia-ingest' },
      { cmd: 'git status -sb', bin: 'git' },
      { cmd: 'git log -n 5 --oneline', bin: 'git' },
      { cmd: 'systemctl status aletheia-nerve.service --no-pager', bin: 'systemctl' },
      { cmd: 'pwd', bin: 'pwd' },
    ];
    for (const { cmd, bin } of allowedCases) {
      const res = validateL4PinnedCommand(cmd);
      expect(res.ok, `Expected allowed command: ${cmd}`).toBe(true);
      if (res.ok) {
        expect(res.binary).toBe(bin);
      }
    }
  });

  it('L5_NO_BASH strips run_server_cmd from advertised tools and rejects direct execution with HTTP 403 / TOOL_DISABLED_L5', async () => {
    // L3 & L4 include run_server_cmd
    expect(filterToolsForSecurityLevel(THEIA_OPENROUTER_TOOLS, 'L3_DEV').some((t) => t.function.name === 'run_server_cmd')).toBe(true);
    expect(filterToolsForSecurityLevel(THEIA_OPENROUTER_TOOLS, 'L4_PINNED').some((t) => t.function.name === 'run_server_cmd')).toBe(true);
    expect(filterToolsForSecurityLevel(THEIA_OPENROUTER_TOOLS, 'L3_DEV').some((t) => t.function.name === 'remote_exec')).toBe(true);
    expect(filterToolsForSecurityLevel(THEIA_OPENROUTER_TOOLS, 'L4_PINNED').some((t) => t.function.name === 'remote_exec')).toBe(true);

    // Flip to L5_NO_BASH
    setSecurityLevel('L5_NO_BASH');
    const advertised = getAdvertisedTheiaTools();
    const names = advertised.map((t) => t.function.name);
    expect(names).not.toContain('run_server_cmd');
    expect(names).not.toContain('remote_exec');
    for (const expected of [
      'fetch_url',
      'web_search',
      'ingest_media',
      'consult_researcher',
      'ask_jev_file',
      'emit_stop_briefing',
      'dispatch_worker',
      'self_compact',
    ]) {
      expect(names).toContain(expected);
    }

    // Direct call to run_server_cmd is rejected with 403 / TOOL_DISABLED_L5
    const outcome = await executeTheiaTool(
      'run_server_cmd',
      JSON.stringify({ command: 'pwd' }),
      makeToolCtx(),
    );
    expect(outcome.ok).toBe(false);
    const parsed = JSON.parse(outcome.output) as Record<string, unknown>;
    expect(parsed.statusCode).toBe(403);
    expect(parsed.code).toBe('TOOL_DISABLED_L5');
  });

  it('enforces 2 KB byte cap on L4/L5 outputs', async () => {
    const big = 'A'.repeat(6000);
    const capped = capOutputBytes(big, L4_OUTPUT_CAP_BYTES);
    expect(Buffer.byteLength(capped, 'utf-8')).toBeLessThanOrEqual(L4_OUTPUT_CAP_BYTES);
    expect(capped).toContain('capped at 2048B');

    setSecurityLevel('L5_NO_BASH');
    const outcome = await executeTheiaTool(
      'consult_researcher',
      JSON.stringify({ tier: 'value', question: 'test' }),
      makeToolCtx({
        consultResearcher: async () => ({
          tier: 'value',
          model: 'z-ai/glm-5.3-flash',
          answer: 'B'.repeat(5000),
          latencyMs: 10,
          costUsd: 0.0001,
        }),
      }),
    );
    expect(outcome.ok).toBe(true);
    expect(Buffer.byteLength(outcome.output, 'utf-8')).toBeLessThanOrEqual(L5_READ_OUTPUT_CAP_BYTES);
  });
});

describe('aletheia-writer-lease (O-06 Atomic Single-Writer CWD Lease)', () => {
  let leaseDir: string;

  beforeEach(() => {
    leaseDir = makeTempDir('aletheia-leases-');
  });

  afterEach(() => {
    fs.rmSync(leaseDir, { recursive: true, force: true });
  });

  it('classifies write-enabled vs read-only task types accurately', () => {
    expect(MAX_CONCURRENT_WRITE_ENABLED_CHILDREN).toBe(1);
    expect(isWriteEnabledTaskType('coding_factory')).toBe(true);
    expect(isWriteEnabledTaskType('media_ingest')).toBe(true);
    expect(isWriteEnabledTaskType('deep_research')).toBe(false);
    expect(isWriteEnabledTaskType('audit')).toBe(false);
    expect(isWriteEnabledTaskType('fast_extraction')).toBe(false);
  });

  it('acquires atomically, rejects concurrent different owner with 409, supports re-entrant same owner, and releases cleanly', () => {
    const cwd = '/srv/aletheia/worktrees/repo-a';
    const t0 = 1_700_000_000_000;

    const first = acquireWriterLease({
      cwd,
      ownerId: 'worker-alpha',
      taskTitle: 'Refactor parser',
      ttlMs: 60_000,
      leaseDir,
      nowMs: t0,
    });
    expect(first.acquired).toBe(true);

    // Different owner on same CWD -> 409 conflict
    const conflict = acquireWriterLease({
      cwd,
      ownerId: 'worker-beta',
      taskTitle: 'Concurrent edit',
      ttlMs: 60_000,
      leaseDir,
      nowMs: t0 + 5_000,
    });
    expect(conflict.acquired).toBe(false);
    if (!conflict.acquired) {
      expect(conflict.statusCode).toBe(409);
      expect(conflict.code).toBe('WRITER_LEASE_CONFLICT');
      expect(conflict.conflict.ownerId).toBe('worker-alpha');
      expect(conflict.conflict.taskTitle).toBe('Refactor parser');
      const err = new WriterLeaseConflictError(conflict.conflict);
      expect(err.statusCode).toBe(409);
      expect(err.code).toBe('WRITER_LEASE_CONFLICT');
    }

    // Different CWD succeeds concurrently
    const otherCwd = acquireWriterLease({
      cwd: '/srv/aletheia/worktrees/repo-b',
      ownerId: 'worker-beta',
      taskTitle: 'Edit repo B',
      ttlMs: 60_000,
      leaseDir,
      nowMs: t0 + 5_000,
    });
    expect(otherCwd.acquired).toBe(true);

    // Re-entrant acquisition by same owner succeeds
    const reentrant = acquireWriterLease({
      cwd,
      ownerId: 'worker-alpha',
      taskTitle: 'Refactor parser (phase 2)',
      ttlMs: 120_000,
      leaseDir,
      nowMs: t0 + 10_000,
    });
    expect(reentrant.acquired).toBe(true);
    if (reentrant.acquired) {
      expect(reentrant.reentrant).toBe(true);
      expect(reentrant.lease.expiresAt).toBe(t0 + 130_000);
    }

    // Non-owner cannot release active lease
    const badRelease = releaseWriterLease({ cwd, ownerId: 'worker-beta', leaseDir, nowMs: t0 + 15_000 });
    expect(badRelease.released).toBe(false);
    expect(badRelease.reason).toBe('owner_mismatch');

    // Owner releases lease, then worker-beta can acquire
    const goodRelease = releaseWriterLease({ cwd, ownerId: 'worker-alpha', leaseDir, nowMs: t0 + 20_000 });
    expect(goodRelease.released).toBe(true);

    const betaRetry = acquireWriterLease({
      cwd,
      ownerId: 'worker-beta',
      taskTitle: 'Concurrent edit retry',
      ttlMs: 60_000,
      leaseDir,
      nowMs: t0 + 21_000,
    });
    expect(betaRetry.acquired).toBe(true);
  });

  it('auto-prunes expired leases in listWriterLeases and allows acquisition after TTL expiry', () => {
    const cwd = '/srv/aletheia/worktrees/repo-ttl';
    const t0 = 1_700_000_000_000;

    const acq = acquireWriterLease({
      cwd,
      ownerId: 'worker-stale',
      taskTitle: 'Stale job',
      ttlMs: 10_000,
      leaseDir,
      nowMs: t0,
    });
    expect(acq.acquired).toBe(true);

    // Active before expiry
    const activeList = listWriterLeases({ leaseDir, nowMs: t0 + 5_000 });
    expect(activeList.activeCount).toBe(1);
    expect(activeList.prunedCount).toBe(0);

    // Expired -> pruned automatically
    const afterExpiry = listWriterLeases({ leaseDir, nowMs: t0 + 15_000 });
    expect(afterExpiry.activeCount).toBe(0);
    expect(afterExpiry.prunedCount).toBe(1);

    // Re-acquire directly over an expired lease without calling listWriterLeases first
    acquireWriterLease({
      cwd,
      ownerId: 'worker-stale-2',
      taskTitle: 'Stale job 2',
      ttlMs: 5_000,
      leaseDir,
      nowMs: t0 + 20_000,
    });
    const takeover = acquireWriterLease({
      cwd,
      ownerId: 'worker-fresh',
      taskTitle: 'Fresh job',
      ttlMs: 30_000,
      leaseDir,
      nowMs: t0 + 30_000,
    });
    expect(takeover.acquired).toBe(true);
    if (takeover.acquired) {
      expect(takeover.lease.ownerId).toBe('worker-fresh');
    }
  });
});
