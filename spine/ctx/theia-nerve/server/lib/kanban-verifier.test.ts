import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendVerificationReceipt, runIndependentWorkerVerification } from './kanban-verifier.js';

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('kanban-verifier (H-BUG-3)', () => {
  it('runs independent git/typecheck/test checks and appends PASSED receipt', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-verifier-'));
    tmpDirs.push(dir);
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'sample', scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' } }),
      'utf8',
    );

    const ran: string[] = [];
    const receipt = await runIndependentWorkerVerification({
      taskId: 'sample-card',
      title: 'Fix TypeScript bug',
      labels: ['coding'],
      worktreeOverride: dir,
      runner: async (opts) => {
        ran.push(opts.command);
        return { ok: true, exitCode: 0, timedOut: false, cwd: opts.cwd, output: 'abc1234 initial commit\n' };
      },
    });

    expect(receipt.status).toBe('PASSED');
    expect(receipt.verified).toBe(true);
    expect(ran).toEqual([
      'git log -1 --oneline && git status --porcelain && git diff --stat',
      'npm run typecheck',
      'npm test',
    ]);
    const combined = appendVerificationReceipt('Worker done.', receipt)!;
    expect(combined).toContain('## Independent Verification Receipt (Harness)');
    expect(combined).toContain('`PASSED`');
    expect(combined).toContain('Path Resolution: explicit card worktree');
  });

  it('flags FAILED receipt when independent test runner fails', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-verifier-fail-'));
    tmpDirs.push(dir);
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'sample', scripts: { test: 'vitest run' } }),
      'utf8',
    );

    const receipt = await runIndependentWorkerVerification({
      taskId: 'sample-card-fail',
      title: 'Implement module',
      labels: ['coding'],
      worktreeOverride: dir,
      runner: async (opts) => {
        if (opts.command === 'npm test') {
          return { ok: false, exitCode: 1, timedOut: false, cwd: opts.cwd, output: '1 test failed' };
        }
        return { ok: true, exitCode: 0, timedOut: false, cwd: opts.cwd, output: 'abc1234 commit' };
      },
    });

    expect(receipt.status).toBe('FAILED');
    expect(receipt.verified).toBe(false);
    expect(receipt.receiptMarkdown).toContain('INDEPENDENT_VERIFICATION_FAILED');
    expect(receipt.couldNotVerify).toContain('npm_typecheck (no scripts.typecheck in package.json)');
  });

  it('never treats a failed git diff/status command as clean ([GIT_DIFF_FAILED])', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-verifier-gitfail-'));
    tmpDirs.push(dir);
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'sample', scripts: {} }), 'utf8');

    const receipt = await runIndependentWorkerVerification({
      taskId: 'sample-card-gitfail',
      title: 'Fix module',
      labels: ['coding'],
      worktreeOverride: dir,
      runner: async () => ({
        ok: false,
        exitCode: 128,
        timedOut: false,
        cwd: dir,
        output: 'fatal: not a git repository',
      }),
    });

    expect(receipt.status).toBe('FAILED');
    expect(receipt.verified).toBe(false);
    expect(receipt.receiptMarkdown).toContain('[GIT_DIFF_FAILED]');
  });

  it('skips code test suites for non-coding research cards with clean git trees', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-verifier-research-'));
    tmpDirs.push(dir);
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'openclaw-nerve', scripts: { test: 'vitest' } }),
      'utf8',
    );

    const ran: string[] = [];
    const receipt = await runIndependentWorkerVerification({
      taskId: 'debby-stage-1-primary-research',
      title: '[Debby Stage 1] Primary Research: P12 Fine-Tuning Paper',
      labels: ['debby', 'debby-researcher', 'stage_1'],
      worktreeOverride: dir,
      runner: async (opts) => {
        ran.push(opts.command);
        return { ok: true, exitCode: 0, timedOut: false, cwd: dir, output: '8b50179 research baseline\n' };
      },
    });

    expect(receipt.status).toBe('PASSED');
    expect(receipt.verified).toBe(true);
    expect(ran).toEqual(['git log -1 --oneline && git status --porcelain && git diff --stat']);
    expect(receipt.couldNotVerify).toContain('npm_test (skipped — non-coding research card with no code changes)');
  });

  it('targets stem-matched Vitest files with --maxWorkers=2 for >80-test external repos like Sozo', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-verifier-sozo-'));
    tmpDirs.push(dir);
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src', 'lib'), { recursive: true });
    for (let i = 0; i < 85; i++) {
      fs.writeFileSync(path.join(dir, 'src', 'lib', `mod${i}.test.ts`), 'test("ok", () => {});');
    }
    fs.writeFileSync(path.join(dir, 'src', 'lib', 'remittanceImport.ts'), 'export function parseRemittanceCsv() {}');
    fs.writeFileSync(path.join(dir, 'src', 'lib', 'remittanceImport.test.ts'), 'test("import", () => {});');
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'acc-remittance-tracker',
        scripts: { test: 'npm run test:all', 'test:lib': 'vitest run --project lib' },
      }),
      'utf8',
    );

    const ran: string[] = [];
    const receipt = await runIndependentWorkerVerification({
      taskId: 'sozo-mission-1',
      title: 'Consolidate duplicate parseRemittanceCsv',
      description: 'Update remittanceImport.ts in kitty99source/ACC-RemittanceTracker',
      labels: ['coding'],
      worktreeOverride: dir,
      runner: async (opts) => {
        ran.push(opts.command);
        if (opts.command.startsWith('git ')) {
          return {
            ok: true,
            exitCode: 0,
            timedOut: false,
            cwd: dir,
            output: 'abc1234 feat: consolidate csv parser\n M src/lib/remittanceImport.ts\n',
          };
        }
        return { ok: true, exitCode: 0, timedOut: false, cwd: dir, output: '1 passed' };
      },
    });

    expect(receipt.status).toBe('PASSED');
    expect(receipt.verified).toBe(true);
    expect(ran[1]).toContain('npx vitest run --maxWorkers=2');
    expect(ran[1]).toContain('src/lib/remittanceImport.test.ts');
    expect(ran[1]).not.toBe('npm test');
  });

  it('uses jail-safe Vitest subset with --maxWorkers=2 for openclaw-nerve coding cards', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-verifier-nerve-'));
    tmpDirs.push(dir);
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'server', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'server', 'lib', 'aletheia-jev.test.ts'), 'test("jev", () => {});');
    fs.writeFileSync(path.join(dir, 'server', 'lib', 'aletheia-worker-jail.test.ts'), 'test("jail", () => {});');
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'openclaw-nerve', scripts: { test: 'vitest' } }),
      'utf8',
    );

    const ran: string[] = [];
    const receipt = await runIndependentWorkerVerification({
      taskId: 'nerve-coding-1',
      title: 'Fix harness routing bug',
      labels: ['coding'],
      worktreeOverride: dir,
      runner: async (opts) => {
        ran.push(opts.command);
        return { ok: true, exitCode: 0, timedOut: false, cwd: dir, output: 'abc1234 fix\n M server/lib/aletheia-jev.ts\n' };
      },
    });

    expect(receipt.status).toBe('PASSED');
    expect(ran[1]).toContain('npx vitest run --maxWorkers=2');
    expect(ran[1]).toContain('server/lib/aletheia-jev.test.ts');
    expect(ran[1]).not.toContain('aletheia-worker-jail.test.ts');
  });
});
