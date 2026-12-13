import { execFile } from 'node:child_process';
import { promises as dns } from 'node:dns';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export interface PreflightCommand {
  file: string;
  args: string[];
  display: string;
  expectedOutput: string;
}

export interface PreflightProbeResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type PreflightExec = (
  command: PreflightCommand,
  checkout: string,
) => Promise<PreflightProbeResult>;

export type PreflightLookup = (host: string) => Promise<Array<{ address: string; family: number }>>;

export interface PreflightRequest {
  checkout: string;
  serverBaseUrl: string;
  lookup?: PreflightLookup;
  exec?: PreflightExec;
}

export type PreflightResult =
  | { ok: true; checkout: string; host: string; command: string; addresses: string[] }
  | { ok: false; checkout: string; host: string; command: string; message: string };

export const PREFLIGHT_COMMAND: PreflightCommand = process.platform === 'win32'
  ? {
      file: 'cmd.exe',
      args: ['/d', '/s', '/c', 'echo jarvis-harness-preflight'],
      display: 'cmd.exe /d /s /c echo jarvis-harness-preflight',
      expectedOutput: 'jarvis-harness-preflight',
    }
  : {
      file: '/bin/sh',
      args: ['-c', 'printf jarvis-harness-preflight'],
      display: '/bin/sh -c printf jarvis-harness-preflight',
      expectedOutput: 'jarvis-harness-preflight',
    };

function resolvedHost(serverBaseUrl: string): string {
  try {
    return new URL(serverBaseUrl).hostname;
  } catch {
    return '<invalid>';
  }
}

function commandFailure(command: PreflightCommand, checkout: string, detail: string): string {
  return 'shell probe failed for resolved command ' + command.display + ' in resolved checkout ' + checkout + ': ' + detail;
}

async function writeProbe(checkout: string): Promise<void> {
  const resolved = path.resolve(checkout);
  let probePath = '';
  try {
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory()) throw new Error('the resolved target is not a directory');
    probePath = path.join(resolved, '.jarvis-harness-preflight-' + process.pid + '-' + randomUUID());
    await fs.writeFile(probePath, 'jarvis-harness-preflight', 'utf8');
    await fs.readFile(probePath, 'utf8');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const namedPath = probePath || resolved;
    throw new Error('write probe failed for resolved checkout ' + resolved + ' at ' + namedPath + ': ' + detail);
  } finally {
    if (probePath) await fs.rm(probePath, { force: true }).catch(() => {});
  }
}

async function hostProbe(serverBaseUrl: string, lookup: PreflightLookup) {
  const host = resolvedHost(serverBaseUrl);
  try {
    const addresses = await lookup(host);
    if (!addresses.length) throw new Error('the resolver returned no addresses');
    return addresses;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error('host probe failed for aletheia-server host ' + host + ' resolved from ' + serverBaseUrl + ': ' + detail);
  }
}

async function shellProbe(checkout: string, exec: PreflightExec): Promise<void> {
  const resolved = path.resolve(checkout);
  let result: PreflightProbeResult;
  try {
    result = await exec(PREFLIGHT_COMMAND, resolved);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(commandFailure(PREFLIGHT_COMMAND, resolved, detail));
  }
  if (result.code !== 0 || !result.stdout.includes(PREFLIGHT_COMMAND.expectedOutput)) {
    const detail = [result.stderr, result.stdout].filter(Boolean).join(' ').trim() || 'exit code ' + result.code;
    throw new Error(commandFailure(PREFLIGHT_COMMAND, resolved, detail));
  }
}

export async function preflightHarness(request: PreflightRequest): Promise<PreflightResult> {
  const checkout = path.resolve(request.checkout);
  const host = resolvedHost(request.serverBaseUrl);
  const lookup = request.lookup || ((name: string) => dns.lookup(name, { all: true }));
  const exec = request.exec || (async (command, cwd) => new Promise<PreflightProbeResult>((resolve, reject) => {
    execFile(command.file, command.args, { cwd, windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
      if (error && error.code === undefined && error.killed) {
        reject(new Error('the shell probe timed out'));
        return;
      }
      resolve({ code: typeof error?.code === 'number' ? error.code : error ? 1 : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  }));
  const failures: string[] = [];
  let addresses: Array<{ address: string; family: number }> = [];
  await Promise.all([
    writeProbe(checkout).catch((error) => failures.push(error instanceof Error ? error.message : String(error))),
    hostProbe(request.serverBaseUrl, lookup).then((resolved) => { addresses = resolved; }).catch((error) => failures.push(error instanceof Error ? error.message : String(error))),
    shellProbe(checkout, exec).catch((error) => failures.push(error instanceof Error ? error.message : String(error))),
  ]);
  if (failures.length) return { ok: false, checkout, host, command: PREFLIGHT_COMMAND.display, message: failures.join('\n') };
  return { ok: true, checkout, host, command: PREFLIGHT_COMMAND.display, addresses: addresses.map((address) => address.address) };
}
