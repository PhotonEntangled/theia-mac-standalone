import fs from 'fs';
import path from 'path';
import { searchWeb } from '@/app/lib/server/webSearch';
import { runCommand, runPowerShell } from '@/app/lib/server/installedApps';
import { executeWithSkills } from '@/app/lib/server/skillsEngine/engine';
import { pageForModel, safeFetch } from '@/app/lib/server/webFetch';
import { isNetworkError, isRetryableFetchStatus, retryOnce } from '@/app/lib/server/retryOnce';
import { resolveUserPath, screenPath } from './policy';
import { appleScriptError } from './appleScriptHint';
import type { JarvisTool, Platform, ToolResult } from './types';

/**
 * The tools that let the agent work the way a person at a terminal would:
 * read and write files, look things up, script apps directly, and see what
 * is open. Each one is a faster and more reliable route than driving the
 * screen, which is why computer_use is described as the last resort.
 */

const ALL: Platform[] = ['darwin', 'win32', 'linux'];
const text = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const invalid = (error: string): ToolResult => ({ success: false, error_code: 'INVALID_ARGUMENTS', error, recoverable: true });

const READ_DEFAULT = 12_000;
const READ_MAX = 40_000;
const WRITE_MAX = 400_000;
const LIST_MAX = 200;

function blockedPath(reason: string): ToolResult {
  return { success: false, error_code: 'COMMAND_BLOCKED', error: `Not done because ${reason}. Reach the goal a different way.`, recoverable: true };
}

function fsError(err: unknown, target: string): ToolResult {
  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === 'ENOENT') {
    return {
      success: false,
      error_code: 'NOT_FOUND',
      error: `${target} does not exist. List the folder it should be in, or search for it by name.`,
      recoverable: true,
      suggested_next_tool: 'list_directory',
    };
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return { success: false, error_code: 'COMMAND_FAILED', error: `This computer does not allow access to ${target}.`, recoverable: true };
  }
  return { success: false, error_code: 'COMMAND_FAILED', error: err instanceof Error ? err.message : String(err), recoverable: true };
}

const readFile: JarvisTool = {
  name: 'read_file',
  description:
    'Read a text file on this computer. Paths may start with ~ (the home folder) or be relative to the shell session folder. Returns up to max_chars from offset, and says when there is more.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'The file to read, e.g. "~/Documents/notes.txt".' },
      offset: { type: 'number', description: 'Character to start from. Default 0.' },
      max_chars: { type: 'number', description: `How much to return. Default ${READ_DEFAULT}, at most ${READ_MAX}.` },
    },
    required: ['path'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute(args, ctx) {
    const raw = text(args.path, 1000);
    if (!raw) return invalid('path is required.');
    const file = resolveUserPath(raw, ctx.session.cwd);
    const verdict = screenPath(file, 'read');
    if (!verdict.ok) return blockedPath(verdict.reason);
    try {
      const stat = await fs.promises.stat(file);
      if (stat.isDirectory()) {
        return { ...invalid(`${file} is a folder.`), suggested_next_tool: 'list_directory' };
      }
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
      const max = Math.min(READ_MAX, Math.max(200, Math.floor(Number(args.max_chars) || READ_DEFAULT)));
      // Read a little more than asked for, in bytes, rather than a whole large file.
      const handle = await fs.promises.open(file, 'r');
      try {
        const buffer = Buffer.alloc(Math.min(stat.size, (offset + max) * 4 + 16));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const sample = buffer.subarray(0, bytesRead);
        if (sample.subarray(0, 8000).includes(0)) {
          return {
            success: false,
            error_code: 'COMMAND_FAILED',
            error: `${path.basename(file)} is not a text file (${stat.size} bytes). Open it in its own app, or inspect it with a shell command.`,
            recoverable: true,
          };
        }
        const all = sample.toString('utf-8');
        const content = all.slice(offset, offset + max);
        return {
          success: true,
          verified: true,
          data: {
            path: file,
            size_bytes: stat.size,
            offset,
            content,
            more: offset + content.length < all.length || bytesRead < stat.size,
          },
        };
      } finally {
        await handle.close();
      }
    } catch (err) {
      return fsError(err, file);
    }
  },
};

const listDirectory: JarvisTool = {
  name: 'list_directory',
  description:
    'List what is in a folder on this computer: names, whether each is a file or folder, sizes and modified dates, newest first. Read-only.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'The folder, e.g. "~/Downloads". Defaults to the shell session folder.' },
      show_hidden: { type: 'boolean', description: 'Include names that start with a dot. Default false.' },
    },
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute(args, ctx) {
    const dir = resolveUserPath(text(args.path, 1000) || '.', ctx.session.cwd);
    try {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      const visible = entries.filter((e) => args.show_hidden === true || !e.name.startsWith('.'));
      const rows = await Promise.all(
        visible.map(async (e) => {
          try {
            const stat = await fs.promises.stat(path.join(dir, e.name));
            return { name: e.name, kind: stat.isDirectory() ? 'folder' : 'file', size_bytes: stat.isDirectory() ? undefined : stat.size, modified: stat.mtime.toISOString().slice(0, 16), at: stat.mtimeMs };
          } catch {
            return { name: e.name, kind: e.isDirectory() ? 'folder' : 'file', at: 0 };
          }
        }),
      );
      rows.sort((a, b) => b.at - a.at);
      return {
        success: true,
        verified: true,
        data: {
          path: dir,
          total: rows.length,
          shown: Math.min(rows.length, LIST_MAX),
          entries: rows.slice(0, LIST_MAX).map((row) => ({ name: row.name, kind: row.kind, size_bytes: row.size_bytes, modified: row.modified })),
        },
      };
    } catch (err) {
      return fsError(err, dir);
    }
  },
};

const writeFile: JarvisTool = {
  name: 'write_file',
  description:
    'Create a text file, or add to the end of one, on this computer. Creating a new file and appending run straight away. Replacing a file that already exists asks the user first, so prefer a new name or append unless they asked for the replacement.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Where to write, e.g. "~/Desktop/summary.md".' },
      content: { type: 'string', description: 'The text to write.' },
      mode: { type: 'string', enum: ['create', 'append', 'replace'], description: 'create (default) fails if the file exists; append adds to the end; replace overwrites after the user approves.' },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'conditional',
  async execute(args, ctx) {
    const raw = text(args.path, 1000);
    if (!raw) return invalid('path is required.');
    if (typeof args.content !== 'string') return invalid('content is required.');
    if (args.content.length > WRITE_MAX) return invalid(`content is too long (${args.content.length} characters; the limit is ${WRITE_MAX}).`);
    const mode = args.mode === 'append' || args.mode === 'replace' ? args.mode : 'create';
    const file = resolveUserPath(raw, ctx.session.cwd);
    const verdict = screenPath(file, 'write');
    if (!verdict.ok) return blockedPath(verdict.reason);
    try {
      const exists = await fs.promises.stat(file).then((s) => (s.isDirectory() ? 'folder' : 'file'), () => null);
      if (exists === 'folder') return invalid(`${file} is a folder. Give a file name inside it.`);
      if (exists && mode === 'create') {
        return {
          success: false,
          error_code: 'COMMAND_FAILED',
          error: `${file} already exists. Use a different name, mode "append", or mode "replace" (which asks the user).`,
          recoverable: true,
        };
      }
      if (exists && mode === 'replace') {
        const approved = await ctx.requestApproval({
          tool: 'write_file',
          reason: 'it replaces a file that already exists',
          detail: `Replace ${file} (${args.content.length} characters of new content)`,
        });
        if (!approved) {
          return {
            success: false,
            error_code: 'APPROVAL_DENIED',
            error: 'The user did not approve replacing that file. Write to a new file name instead, or finish and tell them.',
            recoverable: true,
          };
        }
      }
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      if (mode === 'append') await fs.promises.appendFile(file, args.content, 'utf-8');
      else await fs.promises.writeFile(file, args.content, 'utf-8');
      const stat = await fs.promises.stat(file);
      return { success: true, verified: true, data: { path: file, mode, size_bytes: stat.size } };
    } catch (err) {
      return fsError(err, file);
    }
  },
};

const webSearch: JarvisTool = {
  name: 'web_search',
  description:
    'Search the web. Returns titles, URLs and snippets. Use it to find how to do something on this system, the right command or setting, a download page, or current facts. Follow up with fetch_url to read a result.',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: 'What to search for.' } },
    required: ['query'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute(args, ctx) {
    const query = text(args.query, 300);
    if (!query) return invalid('query is required.');
    try {
      const { results, tried } = await searchWeb(query, 8, ctx.signal);
      if (!results.length) {
        return { success: false, error_code: 'NOT_FOUND', error: `Every search source came back empty (${tried.join('; ')}). Try different words, or fetch_url a site you know has this.`, recoverable: true, suggested_next_tool: 'fetch_url' };
      }
      return { success: true, verified: true, data: { query, results: results.map((r) => ({ title: r.title, url: r.url, snippet: r.snippet.slice(0, 300) })) } };
    } catch (err) {
      return { success: false, error_code: 'INTERNAL', error: `The search could not be reached: ${err instanceof Error ? err.message : String(err)}`, recoverable: true };
    }
  },
};

const fetchUrl: JarvisTool = {
  name: 'fetch_url',
  description: 'Read a public web page or API as text (JSON as-is, HTML as readable text). Cannot reach addresses on the local network.',
  parameters: {
    type: 'object',
    properties: { url: { type: 'string', description: 'The https address.' } },
    required: ['url'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute(args, ctx) {
    const url = text(args.url, 2000);
    if (!/^https?:\/\//i.test(url)) return invalid('url must start with http:// or https://.');
    try {
      // G11: one more try, about a second later, for a busy server or a dropped connection.
      const page = await retryOnce(() => safeFetch(url), {
        shouldRetry: (first) => (first.ok ? isRetryableFetchStatus(first.value.status) : isNetworkError(first.error)),
        signal: ctx.signal,
      });
      const body = pageForModel(page, 7000);
      if (page.status >= 400) {
        return { success: false, error_code: 'COMMAND_FAILED', error: `The page answered HTTP ${page.status}. Try another source.`, recoverable: true, data: { url: page.url } };
      }
      return { success: true, verified: true, data: { url: page.url, status: page.status, content: body } };
    } catch (err) {
      return { success: false, error_code: 'COMMAND_FAILED', error: `Could not read that page: ${err instanceof Error ? err.message : String(err)}`, recoverable: true };
    }
  },
};

const runAppleScript: JarvisTool = {
  name: 'run_applescript',
  description:
    'Run AppleScript on this Mac to control an app directly: tell an app to open, close or change something, read what is in its windows, press its menu items through System Events, or show a notification. Much faster and more reliable than computer_use. Returns what the script returned.',
  parameters: {
    type: 'object',
    properties: {
      script: { type: 'string', description: 'The AppleScript source. Several lines are fine.' },
      timeout_seconds: { type: 'number', description: 'How long to allow. Default 30, at most 120.' },
    },
    required: ['script'],
    additionalProperties: false,
  },
  supportedPlatforms: ['darwin'],
  permissionLevel: 'conditional',
  async execute(args) {
    const script = typeof args.script === 'string' ? args.script.trim().slice(0, 6000) : '';
    if (!script) return invalid('script is required.');
    const timeout = Math.min(120, Math.max(5, Number(args.timeout_seconds) || 30)) * 1000;
    const lines = script.split('\n').flatMap((line) => ['-e', line]);
    const r = await runCommand('/usr/bin/osascript', lines, timeout);
    const data = { exit_code: r.exitCode, output: r.stdout.slice(0, 6000), stderr: r.stderr.slice(0, 1500) };
    if (r.exitCode === 0) return { success: true, verified: true, data };
    const needsAccess = /not allowed assistive access|-1719|-25211|not authorized to send Apple events|-1743/i.test(r.stderr);
    return {
      success: false,
      error_code: r.exitCode === 124 ? 'TIMEOUT' : 'COMMAND_FAILED',
      error: needsAccess
        ? 'macOS has not given Jarvis permission to control that app (System Settings → Privacy & Security → Accessibility / Automation). Try a shell command instead, or finish as blocked and tell the user which permission to turn on.'
        : appleScriptError(r.stderr, r.exitCode),
      recoverable: true,
      data,
    };
  },
};

interface WindowRow { app: string; title: string }

async function windowsOnMac(): Promise<{ rows: WindowRow[]; note?: string }> {
  const script = [
    'set out to ""',
    'tell application "System Events"',
    'repeat with p in (application processes whose background only is false)',
    'set pname to name of p',
    'try',
    'set wins to name of windows of p',
    'on error',
    'set wins to {}',
    'end try',
    'if (count of wins) is 0 then',
    'set out to out & pname & "\t" & linefeed',
    'else',
    'repeat with w in wins',
    'set out to out & pname & "\t" & (w as text) & linefeed',
    'end repeat',
    'end if',
    'end repeat',
    'end tell',
    'return out',
  ];
  const r = await runCommand('/usr/bin/osascript', script.flatMap((line) => ['-e', line]), 12_000);
  if (r.exitCode !== 0) {
    // Without Accessibility permission the window titles are off limits; app names still are not.
    const apps = await runCommand('/usr/bin/osascript', ['-e', 'tell application "System Events" to get name of (application processes whose background only is false)'], 8_000);
    const names = apps.stdout.split(',').map((n) => n.trim()).filter(Boolean);
    return { rows: names.map((app) => ({ app, title: '' })), note: 'Window titles need the Accessibility permission; only the open apps are listed.' };
  }
  const rows = r.stdout.split('\n').map((line) => {
    const [app, title = ''] = line.split('\t');
    return { app: app?.trim() ?? '', title: title.trim() };
  }).filter((row) => row.app);
  return { rows };
}

async function windowsOnWindows(): Promise<{ rows: WindowRow[]; note?: string }> {
  const r = await runPowerShell(
    "Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { '{0}|{1}' -f $_.ProcessName, $_.MainWindowTitle }",
    12_000,
  );
  const rows = r.stdout.split('\n').map((line) => {
    const i = line.indexOf('|');
    return i < 0 ? null : { app: line.slice(0, i).trim(), title: line.slice(i + 1).trim() };
  }).filter((row): row is WindowRow => !!row && !!row.app);
  return { rows };
}

async function windowsOnLinux(): Promise<{ rows: WindowRow[]; note?: string }> {
  const r = await runCommand('wmctrl', ['-lx'], 8_000);
  if (r.exitCode !== 0) return { rows: [], note: 'wmctrl is not installed, so open windows cannot be listed here.' };
  const rows = r.stdout.split('\n').map((line) => {
    const parts = line.trim().split(/\s+/);
    return parts.length >= 5 ? { app: parts[2].split('.').pop() ?? parts[2], title: parts.slice(4).join(' ') } : null;
  }).filter((row): row is WindowRow => !!row);
  return { rows };
}

const listWindows: JarvisTool = {
  name: 'list_windows',
  description:
    'List the apps that are open on this computer and the titles of their windows. Use it to check what is running or whether something opened, instead of looking at the screen. Read-only.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute(_args, ctx) {
    const { rows, note } = ctx.platform === 'darwin' ? await windowsOnMac() : ctx.platform === 'win32' ? await windowsOnWindows() : await windowsOnLinux();
    if (!rows.length && note) return { success: false, error_code: 'COMMAND_FAILED', error: note, recoverable: true };
    const byApp = new Map<string, string[]>();
    for (const row of rows) {
      const titles = byApp.get(row.app) ?? [];
      if (row.title) titles.push(row.title.slice(0, 120));
      byApp.set(row.app, titles);
    }
    return {
      success: true,
      verified: true,
      data: { apps: [...byApp.entries()].slice(0, 60).map(([app, windows]) => ({ app, windows: windows.slice(0, 12) })), ...(note ? { note } : {}) },
    };
  },
};

const DESKTOP_ACTIONS = ['close_app', 'focus_app', 'arrange_windows', 'switch_monitor', 'open_url', 'locate_file', 'set_volume'] as const;

const desktopAction: JarvisTool = {
  name: 'desktop_action',
  description:
    'Do a common desktop action with a procedure Jarvis has already proven on this computer, and check that it worked: close_app (app), focus_app (app; bring it to the front), arrange_windows (app on the left, second_app on the right), switch_monitor (app, display: "next", "primary" or a number), open_url (url, in the default browser), locate_file (query: part of a file name), set_volume (level 0-100). Prefer this to a shell command or computer_use for these.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...DESKTOP_ACTIONS] },
      app: { type: 'string' },
      second_app: { type: 'string' },
      url: { type: 'string' },
      query: { type: 'string' },
      level: { type: 'number' },
      display: { type: 'string' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute(args, ctx) {
    const action = String(args.action ?? '') as (typeof DESKTOP_ACTIONS)[number];
    if (!DESKTOP_ACTIONS.includes(action)) return invalid(`action must be one of: ${DESKTOP_ACTIONS.join(', ')}.`);
    const params: Record<string, unknown> = {};
    for (const key of ['app', 'second_app', 'url', 'query', 'display'] as const) {
      const value = text(args[key], 400);
      if (value) params[key] = value;
    }
    if (typeof args.level === 'number' || typeof args.level === 'string') params.level = args.level;
    const result = await executeWithSkills({ capability: action, params, signal: ctx.signal });
    const data = { action, app: result.appName, method: result.method, message: result.message, ...(result.noChange ? { no_change: result.noChange } : {}), ...(result.data ?? {}) };
    if (result.status === 'success') return { success: true, verified: true, data };
    if (result.status === 'unverified') return { success: true, verified: false, data: { ...data, note: 'It ran, but Jarvis could not confirm the result. Check it another way.' } };
    if (result.status === 'needs_user') {
      return { success: true, verified: false, data: { ...data, needs_user: true, note: 'The request went through but the app is waiting for the user. Do not force it closed or try another way; tell the user what it needs.' } };
    }
    return {
      success: false,
      error_code: result.errorCategory === 'not_found' ? 'NOT_FOUND' : 'COMMAND_FAILED',
      error: result.message,
      recoverable: true,
      suggested_next_tool: ctx.platform === 'darwin' ? 'run_applescript' : 'run_shell_command',
      data: { ...data, tried: result.tried.map((t) => `${t.method}: ${t.outcome}${t.detail ? ` (${t.detail.slice(0, 160)})` : ''}`) },
    };
  },
};

export const MORE_TOOLS: JarvisTool[] = [readFile, listDirectory, writeFile, webSearch, fetchUrl, runAppleScript, listWindows, desktopAction];
