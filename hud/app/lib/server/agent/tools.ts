import os from 'os';
import path from 'path';
import { CONFIDENT_MATCH, rankApps } from '@/app/lib/appMatch';
import { listInstalledApps, runCommand, runPowerShell } from '@/app/lib/server/installedApps';
import fs from 'fs';
import { executeWithSkills } from '@/app/lib/server/skillsEngine/engine';
import { rewriteAndChains } from '@/app/lib/server/windowsShell';
import { MORE_TOOLS } from './moreTools';
import { computerUseResult } from './loopEdges';
import { timeoutAdvice } from './slowCommand';
import type { JarvisTool, Platform, ToolContext, ToolResult } from './types';

/**
 * The agent's tools. Each one runs an implementation Jarvis already has (the
 * Skills Engine, the installed-app index, the shell and computer-use runners)
 * and reports what it observed, not what it hoped happened.
 */

const ALL: Platform[] = ['darwin', 'win32', 'linux'];
const loopback = () => `http://127.0.0.1:${process.env.PORT || 3000}`;
const SHELL_OUTPUT_FOR_MODEL = 6000;

/** Calls one of this server's own routes, so the tool runs exactly the code the voice path runs. */
async function local(route: string, body: unknown, signal: AbortSignal): Promise<Record<string, unknown>> {
  const res = await fetch(`${loopback()}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
    signal,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok && typeof data.error !== 'string') data.error = `HTTP ${res.status}`;
  return data;
}

const text = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\n… [${s.length - max} more characters cut]` : s);

function cancelled(ctx: ToolContext): ToolResult | null {
  return ctx.signal.aborted ? { success: false, error_code: 'CANCELLED', error: 'The task was cancelled.', recoverable: false } : null;
}

const findApplications: JarvisTool = {
  name: 'find_applications',
  description:
    'Search the applications installed on this computer by name, fuzzy-matched. Returns the exact installed names, best first. Use it when a launch fails or you are unsure of an app\'s real name.',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: 'What the user called the app, e.g. "bamboo studio".' } },
    required: ['query'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute(args) {
    const query = text(args.query, 120);
    if (!query) return { success: false, error_code: 'INVALID_ARGUMENTS', error: 'query is required.', recoverable: true };
    let apps = await listInstalledApps();
    let matches = rankApps(query, apps, 8);
    if ((matches[0]?.score ?? 0) < CONFIDENT_MATCH) {
      apps = await listInstalledApps(true);
      matches = rankApps(query, apps, 8);
    }
    return {
      success: true,
      verified: true,
      data: {
        query,
        searched: apps.length,
        matches: matches.map((m) => ({ name: m.name, score: Math.round(m.score * 100) / 100 })),
        confident: (matches[0]?.score ?? 0) >= CONFIDENT_MATCH,
      },
    };
  },
};

const openApplication: JarvisTool = {
  name: 'open_application',
  description:
    'Open an installed application and confirm it is running. Pass the exact installed name when you have it from find_applications.',
  parameters: {
    type: 'object',
    properties: { name: { type: 'string', description: 'The application to open.' } },
    required: ['name'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute(args, ctx) {
    const name = text(args.name, 120);
    if (!name) return { success: false, error_code: 'INVALID_ARGUMENTS', error: 'name is required.', recoverable: true };
    const result = await executeWithSkills({ capability: 'launch_app', params: { app: name }, signal: ctx.signal });
    const data = { requested: name, app: result.appName, method: result.method, message: result.message };
    if (result.status === 'success') return { success: true, verified: true, data };
    if (result.status === 'unverified') {
      return { success: true, verified: false, data: { ...data, note: 'The launch ran, but Jarvis could not confirm the app is running.' } };
    }
    if (result.errorCategory === 'not_found' || result.errorCategory === 'invalid_input') {
      return {
        success: false,
        error_code: 'APPLICATION_NOT_FOUND',
        error: result.message,
        recoverable: true,
        suggested_next_tool: 'find_applications',
        data,
      };
    }
    if (result.errorCategory === 'cancelled') return { success: false, error_code: 'CANCELLED', error: result.message, recoverable: false };
    return {
      success: false,
      error_code: 'LAUNCH_FAILED',
      error: result.message,
      recoverable: true,
      // A launch that failed is usually a name or path problem a command can
      // sort out; clicking through the screen is the slowest way to find that.
      suggested_next_tool: 'run_shell_command',
      data: { ...data, tried: result.tried.map((t) => `${t.method}: ${t.outcome}${t.detail ? ` (${t.detail.slice(0, 160)})` : ''}`) },
    };
  },
};

const CWD_MARK = '__JARVIS_CWD__';
const SHELL_DEFAULT_SECS = 60;
const SHELL_MAX_SECS = 300;

/**
 * Wraps a command so it starts in the task's folder and reports the folder it
 * ended in. That is what makes `cd` stick from one call to the next, without
 * keeping a shell process alive between them.
 */
function inSession(command: string, cwd: string, platform: Platform): string {
  if (platform === 'win32') {
    const dir = cwd.replace(/'/g, "''");
    return [
      `Set-Location -LiteralPath '${dir}' -ErrorAction SilentlyContinue`,
      // Rewritten here so the lines added below never end up inside an `if`.
      rewriteAndChains(command),
      '$__jo = $?; $__jc = $LASTEXITCODE',
      `Write-Output ("\`n${CWD_MARK}" + (Get-Location).Path)`,
      'if ($__jc) { exit $__jc }; if (-not $__jo) { exit 1 }',
    ].join('\n');
  }
  const dir = cwd.replace(/'/g, `'\\''`);
  return [
    `cd -- '${dir}' 2>/dev/null`,
    command,
    '__jarvis_status=$?',
    `printf '\\n${CWD_MARK}%s\\n' "$PWD"`,
    'exit $__jarvis_status',
  ].join('\n');
}

/** Takes the folder report back out of the output and remembers the folder. */
function leaveSession(stdout: string, ctx: ToolContext): string {
  const at = stdout.lastIndexOf(CWD_MARK);
  if (at < 0) return stdout;
  const reported = stdout.slice(at + CWD_MARK.length).split('\n')[0].trim();
  if (reported && fs.existsSync(reported)) ctx.session.cwd = reported;
  return stdout.slice(0, at).trimEnd();
}

const runShellCommand: JarvisTool = {
  name: 'run_shell_command',
  description:
    'Run a shell command on this computer (zsh on macOS, PowerShell on Windows, bash on Linux) and get its output. This is the main way to get things done: files, apps, settings, scripts, installed tools, system state. ' +
    'Commands share one session: the folder you cd into stays for the next call. Chain steps with && or several lines. ' +
    'Allow more time with timeout_seconds for slow work; start anything that keeps running in the background (nohup … & on macOS/Linux, Start-Process on Windows). ' +
    'Commands that delete, force-quit, install or change system settings pause for the user to approve on screen. Administrator rights and saved credentials are never available.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'The command, or several lines of them.' },
      timeout_seconds: { type: 'number', description: `How long to allow. Default ${SHELL_DEFAULT_SECS}, at most ${SHELL_MAX_SECS}.` },
    },
    required: ['command'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'conditional',
  async execute(args, ctx) {
    const command = typeof args.command === 'string' ? args.command.trim().slice(0, 6000) : '';
    if (!command) return { success: false, error_code: 'INVALID_ARGUMENTS', error: 'command is required.', recoverable: true };
    const seconds = Math.min(SHELL_MAX_SECS, Math.max(5, Number(args.timeout_seconds) || SHELL_DEFAULT_SECS));
    const r = await local(
      '/api/shell',
      { command: inSession(command, ctx.session.cwd, ctx.platform), shellPathOverride: ctx.toolkit.shellPathOverride ?? null, timeoutMs: seconds * 1000 },
      ctx.signal,
    );
    if (typeof r.error === 'string') return { success: false, error_code: 'INTERNAL', error: r.error, recoverable: true };
    const exitCode = typeof r.exitCode === 'number' ? r.exitCode : 1;
    const data = {
      exit_code: exitCode,
      stdout: clip(leaveSession(String(r.stdout ?? ''), ctx), SHELL_OUTPUT_FOR_MODEL),
      stderr: clip(String(r.stderr ?? ''), 2000),
      shell: r.shell,
      folder: ctx.session.cwd,
    };
    if (exitCode === 0) return { success: true, verified: true, data };
    if (exitCode === 124) {
      return {
        success: false,
        error_code: 'TIMEOUT',
        error: timeoutAdvice(command, seconds, SHELL_MAX_SECS, ctx.platform),
        recoverable: true,
        data,
      };
    }
    return {
      success: false,
      error_code: 'COMMAND_FAILED',
      error: data.stderr || `Exited with code ${exitCode}.`,
      recoverable: true,
      data,
    };
  },
};

const computerUse: JarvisTool = {
  name: 'computer_use',
  description:
    'LAST RESORT. Operate the screen with the mouse and keyboard, for something that genuinely has no command, script or file behind it (e.g. a button inside an app that offers no scripting). ' +
    'It is slow (often a minute or more), costly, and cannot confirm its own result. Before calling it you must have tried run_shell_command' +
    ', run_applescript or desktop_action for this step. Describe the goal and how to recognise success, then verify the result with another tool.',
  parameters: {
    type: 'object',
    properties: { task: { type: 'string', description: 'What to accomplish on screen, and what the screen looks like when it is done.' } },
    required: ['task'],
    additionalProperties: false,
  },
  supportedPlatforms: ['darwin', 'win32'],
  permissionLevel: 'conditional',
  async execute(args, ctx) {
    const task = text(args.task, 1500);
    if (!task) return { success: false, error_code: 'INVALID_ARGUMENTS', error: 'task is required.', recoverable: true };
    const r = await local('/api/computer-use', { task, pythonPathOverride: ctx.toolkit.pythonPathOverride ?? null, gateId: ctx.gateId }, ctx.signal);
    // A helper error points the model at a script instead of ending the task,
    // and stopping at the turn limit is not reported as success.
    return computerUseResult(r, ctx.platform);
  },
};

interface ProcessRow { name: string; pid: number; cpu: number; memMB: number }

function appName(command: string): string {
  const bundle = command.match(/([^/]+)\.app\//);
  return bundle ? bundle[1] : path.basename(command);
}

async function topProcesses(platform: Platform): Promise<ProcessRow[]> {
  if (platform === 'win32') {
    const r = await runPowerShell(
      "Get-Process | ForEach-Object { '{0}|{1}|{2}|{3}' -f $_.ProcessName, $_.Id, [math]::Round($_.CPU), $_.WorkingSet64 }",
      15_000,
    );
    return r.stdout.split('\n').map((line) => {
      const [name, pid, cpu, ws] = line.trim().split('|');
      return { name, pid: Number(pid), cpu: Number(cpu) || 0, memMB: Math.round(Number(ws) / 1048576) };
    }).filter((p) => p.name);
  }
  const r = await runCommand('/bin/ps', ['-axo', 'pid=,pcpu=,rss=,comm='], 8_000);
  return r.stdout.split('\n').map((line) => {
    const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/);
    return m ? { pid: Number(m[1]), cpu: Number(m[2]), memMB: Math.round(Number(m[3]) / 1024), name: appName(m[4]) } : null;
  }).filter((p): p is ProcessRow => !!p);
}

async function memoryFreePercent(platform: Platform): Promise<number> {
  // os.freemem() on macOS leaves out reclaimable cache, so it reads as nearly full.
  if (platform === 'darwin') {
    const r = await runCommand('/usr/bin/memory_pressure', ['-Q'], 8_000);
    const m = r.stdout.match(/free percentage:\s*(\d+)%/i);
    if (m) return Number(m[1]);
  }
  return Math.round((os.freemem() / os.totalmem()) * 100);
}

const inspectSystem: JarvisTool = {
  name: 'inspect_system',
  description:
    'Read this computer\'s current performance: memory in use, CPU load, uptime, and the apps using the most memory and CPU (grouped by app). Read-only.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute(_args, ctx) {
    const [rows, freePct] = await Promise.all([topProcesses(ctx.platform), memoryFreePercent(ctx.platform)]);
    const byApp = new Map<string, { memMB: number; cpu: number; processes: number }>();
    for (const p of rows) {
      const entry = byApp.get(p.name) ?? { memMB: 0, cpu: 0, processes: 0 };
      entry.memMB += p.memMB;
      entry.cpu += p.cpu;
      entry.processes += 1;
      byApp.set(p.name, entry);
    }
    const apps = [...byApp.entries()].map(([name, v]) => ({ name, mem_mb: v.memMB, cpu: Math.round(v.cpu * 10) / 10, processes: v.processes }));
    const totalGB = Math.round((os.totalmem() / 1073741824) * 10) / 10;
    return {
      success: true,
      verified: true,
      data: {
        memory: { total_gb: totalGB, free_percent: freePct, used_percent: 100 - freePct },
        cpu: {
          cores: os.cpus().length,
          ...(ctx.platform === 'win32' ? {} : { load_average_1m: Math.round(os.loadavg()[0] * 100) / 100 }),
          cpu_unit: ctx.platform === 'win32' ? 'total CPU seconds since start' : 'percent of one core',
        },
        uptime_hours: Math.round(os.uptime() / 360) / 10,
        top_by_memory: [...apps].sort((a, b) => b.mem_mb - a.mem_mb).slice(0, 8),
        top_by_cpu: [...apps].sort((a, b) => b.cpu - a.cpu).slice(0, 5),
      },
    };
  },
};

/** In the order the agent should reach for them. computer_use is last on purpose. */
export const AGENT_TOOLS: JarvisTool[] = [
  runShellCommand,
  ...MORE_TOOLS,
  findApplications,
  openApplication,
  inspectSystem,
  computerUse,
];

export function toolsFor(platform: Platform): JarvisTool[] {
  return AGENT_TOOLS.filter((t) => t.supportedPlatforms.includes(platform));
}

export async function runTool(tool: JarvisTool, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const stop = cancelled(ctx);
  if (stop) return stop;
  try {
    return await tool.execute(args, ctx);
  } catch (err) {
    if (ctx.signal.aborted) return cancelled(ctx)!;
    return { success: false, error_code: 'INTERNAL', error: err instanceof Error ? err.message : String(err), recoverable: true };
  }
}
