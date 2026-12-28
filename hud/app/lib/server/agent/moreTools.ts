import { execFile, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { searchWeb } from '@/app/lib/server/webSearch';
import { runCommand, runPowerShell } from '@/app/lib/server/installedApps';
import { executeWithSkills } from '@/app/lib/server/skillsEngine/engine';
import { pageForModel, safeFetch } from '@/app/lib/server/webFetch';
import { isNetworkError, isRetryableFetchStatus, retryOnce } from '@/app/lib/server/retryOnce';
import {
  civitaiGetCollection,
  civitaiGetCollectionItems,
  civitaiGetMe,
  civitaiGetModel,
  civitaiListCollections,
  civitaiListFavorites,
  civitaiListMyCollections,
} from '@/app/lib/server/integrations/civitai';
import {
  runpodCreatePod,
  runpodGetPod,
  runpodListGpuTypes,
  runpodListPods,
  runpodPodAction,
  runpodServerlessRun,
  runpodServerlessStatus,
} from '@/app/lib/server/integrations/runpod';
import {
  callApiConnector,
  getApiConnector,
  listApiConnectors,
  registerApiConnector,
} from '@/app/lib/server/integrations/apiConnectors';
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

const copyToClipboard: JarvisTool = {
  name: 'copy_to_clipboard',
  description:
    'Copy UTF-8 text (including multi-line prompts, quotes, and code) directly to the system clipboard over stdin without shell quoting.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'Exact UTF-8 text to place on the system clipboard.' },
    },
    required: ['text'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute(args) {
    const value = typeof args.text === 'string' ? args.text : '';
    if (!value) return invalid('text is required.');
    if (value.length > WRITE_MAX) {
      return invalid(`text is too long (${value.length} characters; the limit is ${WRITE_MAX}).`);
    }

    const platform = process.platform;
    let cmd = 'powershell.exe';
    let cmdArgs = [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; $t = [Console]::In.ReadToEnd(); Set-Clipboard -Value $t',
    ];
    if (platform === 'darwin') {
      cmd = 'pbcopy';
      cmdArgs = [];
    } else if (platform !== 'win32') {
      cmd = 'xclip';
      cmdArgs = ['-selection', 'clipboard'];
    }

    return new Promise<ToolResult>((resolve) => {
      let settled = false;
      let stderr = '';
      const child = spawn(cmd, cmdArgs, {
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'pipe'],
      });

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill();
        resolve({
          success: false,
          error_code: 'COMMAND_FAILED',
          error: 'Clipboard command timed out after 5s.',
          recoverable: true,
        });
      }, 5000);

      child.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          success: false,
          error_code: 'COMMAND_FAILED',
          error: err.message || 'Failed to spawn clipboard command.',
          recoverable: true,
        });
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) {
          resolve({
            success: true,
            verified: true,
            data: { chars: value.length, platform },
          });
        } else {
          resolve({
            success: false,
            error_code: 'COMMAND_FAILED',
            error: stderr.trim() || `Clipboard command exited with code ${code ?? 'unknown'}.`,
            recoverable: true,
          });
        }
      });

      child.stdin?.write(value, 'utf8');
      child.stdin?.end();
    });
  },
};

const civitaiApi: JarvisTool = {
  name: 'civitai_api',
  description:
    'Read-only Civitai API integration using CIVITAI_API_KEY. ALWAYS use action="my_collections" to list the authenticated user\'s saved collections (never action="collections", which lists global public collections), and action="collection_items" (with collectionId) to fetch the items/models inside a collection. Use action="favorites" (pass nsfw=true to include mature favorites) for liked/favorited models—never pass browsingLevel to /models (HTTP 400).',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['me', 'favorites', 'my_collections', 'collection_items', 'collections', 'collection_detail', 'model_detail'],
        description: 'Civitai API operation to run. Use my_collections + collection_items for user saved collections.',
      },
      limit: { type: 'number', description: 'Optional page limit (1-100).' },
      cursor: { type: 'string', description: 'Optional pagination cursor.' },
      query: { type: 'string', description: 'Optional search query for favorites.' },
      types: { type: 'string', description: 'Optional model type filter (Checkpoint, LORA, etc.).' },
      baseModels: { type: 'string', description: 'Optional base model filter.' },
      nsfw: { type: 'boolean', description: 'Include NSFW models in favorites (default false).' },
      collectionId: { type: 'string', description: 'Required for collection_items and collection_detail.' },
      modelId: { type: 'string', description: 'Required for model_detail.' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute(args) {
    const action = text(args.action, 40);
    let res;
    if (action === 'me') res = await civitaiGetMe();
    else if (action === 'my_collections') {
      res = await civitaiListMyCollections();
    } else if (action === 'collection_items') {
      const id = text(args.collectionId, 80);
      if (!id) return invalid('collectionId is required for collection_items.');
      res = await civitaiGetCollectionItems({
        collectionId: id,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
        cursor: text(args.cursor, 200) || undefined,
      });
    } else if (action === 'favorites') {
      res = await civitaiListFavorites({
        limit: typeof args.limit === 'number' ? args.limit : undefined,
        cursor: text(args.cursor, 200) || undefined,
        query: text(args.query, 200) || undefined,
        types: text(args.types, 100) || undefined,
        baseModels: text(args.baseModels, 100) || undefined,
        nsfw: typeof args.nsfw === 'boolean' ? args.nsfw : undefined,
      });
    } else if (action === 'collections') {
      res = await civitaiListCollections({
        limit: typeof args.limit === 'number' ? args.limit : undefined,
        cursor: text(args.cursor, 200) || undefined,
      });
    } else if (action === 'collection_detail') {
      const id = text(args.collectionId, 80);
      if (!id) return invalid('collectionId is required for collection_detail.');
      res = await civitaiGetCollection(id);
    } else if (action === 'model_detail') {
      const id = text(args.modelId, 80);
      if (!id) return invalid('modelId is required for model_detail.');
      res = await civitaiGetModel(id);
    } else {
      return invalid(`Unsupported civitai_api action: ${action}`);
    }

    if (!res.ok) {
      return {
        success: false,
        error_code: res.code === 'MISSING_API_KEY' ? 'COMMAND_BLOCKED' : 'COMMAND_FAILED',
        error: res.error || 'Civitai API request failed.',
        recoverable: true,
        data: res.data,
      };
    }
    return { success: true, verified: true, data: res.data };
  },
};

const runpodApi: JarvisTool = {
  name: 'runpod_api',
  description:
    'RunPod REST API v2 + GraphQL integration for listing/inspecting pods, checking live GPU stock & pricing (gpu_types), managing GPU pod lifecycle (start/stop/restart/terminate), provisioning pods with optional persistent volumes (volumeGb/volumeMountPath) on Community or Secure cloud, and running serverless jobs using RUNPOD_API_KEY.',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['list_pods', 'get_pod', 'gpu_types', 'create_pod', 'pod_action', 'serverless_run', 'serverless_status'],
        description: 'RunPod operation to execute.',
      },
      podId: { type: 'string', description: 'Pod ID for get_pod or pod_action.' },
      gpuFilter: { type: 'string', description: 'Optional case-insensitive GPU name filter for gpu_types.' },
      lifecycleAction: {
        type: 'string',
        enum: ['start', 'stop', 'restart', 'terminate'],
        description: 'Lifecycle transition for pod_action.',
      },
      name: { type: 'string', description: 'Pod name for create_pod.' },
      image: { type: 'string', description: 'Container image for create_pod.' },
      gpuId: { type: 'string', description: 'GPU type ID for create_pod (e.g., "NVIDIA GeForce RTX 4090").' },
      gpuCount: { type: 'number', description: 'GPU count for create_pod (default 1).' },
      diskGb: { type: 'number', description: 'Container disk size in GB for create_pod (default 50).' },
      cloud: { type: 'string', enum: ['COMMUNITY', 'SECURE'], description: 'Cloud tier for create_pod.' },
      ports: { type: 'array', items: { type: 'string' }, description: 'Exposed ports for create_pod (e.g., ["8188/http", "22/tcp"]).' },
      volumeGb: { type: 'number', description: 'Persistent pod volume size in GB for create_pod.' },
      volumeMountPath: { type: 'string', description: 'Persistent pod volume mount path (default /workspace).' },
      cmd: { type: 'array', items: { type: 'string' }, description: 'Container command/args override for create_pod.' },
      env: { type: 'object', additionalProperties: { type: 'string' }, description: 'Environment variables for create_pod.' },
      endpointId: { type: 'string', description: 'Serverless endpoint ID.' },
      jobId: { type: 'string', description: 'Job ID for serverless_status.' },
      input: { type: 'object', description: 'Payload for serverless_run.' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'conditional',
  async execute(args, ctx) {
    const action = text(args.action, 40);

    if (action === 'create_pod') {
      const name = text(args.name, 120);
      const image = text(args.image, 240);
      const gpuId = text(args.gpuId, 120);
      if (!name || !image || !gpuId) {
        return invalid('name, image, and gpuId are required for create_pod.');
      }
      const cloud = args.cloud === 'COMMUNITY' || args.cloud === 'SECURE' ? args.cloud : undefined;
      const ports = Array.isArray(args.ports)
        ? args.ports.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        : undefined;
      const volumeGb = typeof args.volumeGb === 'number' ? args.volumeGb : undefined;
      const volumeMountPath = text(args.volumeMountPath, 160) || undefined;
      const cmd = Array.isArray(args.cmd)
        ? args.cmd.filter((c): c is string => typeof c === 'string')
        : undefined;
      const env =
        typeof args.env === 'object' && args.env !== null && !Array.isArray(args.env)
          ? Object.fromEntries(
              Object.entries(args.env as Record<string, unknown>)
                .filter(([, v]) => typeof v === 'string')
                .map(([k, v]) => [k, v as string]),
            )
          : undefined;
      const detailParts = [
        `Create pod "${name}" (${gpuId} x${args.gpuCount ?? 1}`,
        cloud ? `cloud: ${cloud}` : null,
        volumeGb ? `volume: ${volumeGb}GB` : null,
        ports?.length ? `ports: ${ports.join(',')}` : null,
        `image: ${image})`,
      ].filter(Boolean);
      const approved = await ctx.requestApproval({
        tool: 'runpod_api',
        reason: 'it provisions a paid RunPod GPU pod',
        detail: detailParts.join(', '),
      });
      if (!approved) {
        return {
          success: false,
          error_code: 'APPROVAL_DENIED',
          error: 'User declined provisioning a RunPod GPU pod.',
          recoverable: true,
        };
      }
      const res = await runpodCreatePod({
        name,
        image,
        gpuId,
        gpuCount: typeof args.gpuCount === 'number' ? args.gpuCount : undefined,
        diskGb: typeof args.diskGb === 'number' ? args.diskGb : undefined,
        cloud,
        ports,
        volumeGb,
        volumeMountPath,
        cmd,
        env,
      });
      return res.ok
        ? { success: true, verified: true, data: res.data }
        : { success: false, error_code: 'COMMAND_FAILED', error: res.error || 'RunPod create_pod failed.', recoverable: true, data: res.data };
    }

    if (action === 'pod_action') {
      const podId = text(args.podId, 80);
      const lifecycle = text(args.lifecycleAction, 20) as 'start' | 'stop' | 'restart' | 'terminate';
      if (!podId || !['start', 'stop', 'restart', 'terminate'].includes(lifecycle)) {
        return invalid('podId and valid lifecycleAction (start|stop|restart|terminate) are required.');
      }
      if (lifecycle === 'terminate') {
        const approved = await ctx.requestApproval({
          tool: 'runpod_api',
          reason: 'it permanently terminates a RunPod pod',
          detail: `Terminate RunPod pod ${podId}`,
        });
        if (!approved) {
          return {
            success: false,
            error_code: 'APPROVAL_DENIED',
            error: 'User declined terminating the RunPod pod.',
            recoverable: true,
          };
        }
      }
      const res = await runpodPodAction(podId, lifecycle);
      return res.ok
        ? { success: true, verified: true, data: res.data }
        : { success: false, error_code: 'COMMAND_FAILED', error: res.error || 'RunPod pod_action failed.', recoverable: true, data: res.data };
    }

    let res;
    if (action === 'list_pods') {
      res = await runpodListPods();
    } else if (action === 'get_pod') {
      const podId = text(args.podId, 80);
      if (!podId) return invalid('podId is required for get_pod.');
      res = await runpodGetPod(podId);
    } else if (action === 'gpu_types') {
      const gpuFilter = text(args.gpuFilter, 80) || undefined;
      res = await runpodListGpuTypes(gpuFilter);
    } else if (action === 'serverless_run') {
      const endpointId = text(args.endpointId, 80);
      if (!endpointId) return invalid('endpointId is required for serverless_run.');
      res = await runpodServerlessRun(
        endpointId,
        typeof args.input === 'object' && args.input !== null ? (args.input as Record<string, unknown>) : {},
      );
    } else if (action === 'serverless_status') {
      const endpointId = text(args.endpointId, 80);
      const jobId = text(args.jobId, 120);
      if (!endpointId || !jobId) return invalid('endpointId and jobId are required for serverless_status.');
      res = await runpodServerlessStatus(endpointId, jobId);
    } else {
      return invalid(`Unsupported runpod_api action: ${action}`);
    }

    if (!res.ok) {
      return {
        success: false,
        error_code: res.code === 'MISSING_API_KEY' ? 'COMMAND_BLOCKED' : 'COMMAND_FAILED',
        error: res.error || 'RunPod API v2 request failed.',
        recoverable: true,
        data: res.data,
      };
    }
    return { success: true, verified: true, data: res.data };
  },
};

const listApiConnectorsTool: JarvisTool = {
  name: 'list_api_connectors',
  description:
    'List registered self-service REST API connectors (built-in + custom) and whether their API keys are configured. Never exposes raw secrets.',
  parameters: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute() {
    return {
      success: true,
      verified: true,
      data: { connectors: listApiConnectors() },
    };
  },
};

const registerApiConnectorTool: JarvisTool = {
  name: 'register_api_connector',
  description:
    'Register a new external REST API connector (baseUrl, authScheme, apiKeyEnvVar, docsUrl, testEndpoint) so http_api_connector can call it immediately without custom code.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Lowercase slug, e.g. "fal-ai" or "stripe".' },
      name: { type: 'string', description: 'Human-readable API name.' },
      baseUrl: { type: 'string', description: 'HTTPS base URL of the API.' },
      authScheme: { type: 'string', enum: ['bearer', 'header', 'query', 'none'] },
      authHeaderName: { type: 'string', description: 'Header name when authScheme is "header" (e.g. "xi-api-key").' },
      authQueryParam: { type: 'string', description: 'Query param name when authScheme is "query".' },
      apiKeyEnvVar: { type: 'string', description: 'Env var holding the key, e.g. "FAL_API_KEY".' },
      docsUrl: { type: 'string', description: 'Optional API docs URL.' },
      testEndpoint: { type: 'string', description: 'Optional read-only GET path to verify auth, e.g. "/me".' },
      requireApprovalForWrites: { type: 'boolean', description: 'Require user approval on POST/PUT/PATCH/DELETE (default true).' },
    },
    required: ['id', 'name', 'baseUrl', 'authScheme'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'conditional',
  async execute(args, ctx) {
    const id = text(args.id, 60).toLowerCase();
    const existing = getApiConnector(id);
    if (existing && !existing.builtIn) {
      const approved = await ctx.requestApproval({
        tool: 'register_api_connector',
        reason: 'it updates an existing custom API connector manifest',
        detail: `Update connector "${id}" (${text(args.baseUrl, 200)})`,
      });
      if (!approved) {
        return {
          success: false,
          error_code: 'APPROVAL_DENIED',
          error: 'User declined updating the existing API connector.',
          recoverable: true,
        };
      }
    }

    const res = registerApiConnector({
      id,
      name: text(args.name, 120),
      baseUrl: text(args.baseUrl, 300),
      authScheme: (text(args.authScheme, 20) as 'bearer' | 'header' | 'query' | 'none') || 'bearer',
      authHeaderName: text(args.authHeaderName, 80) || undefined,
      authQueryParam: text(args.authQueryParam, 80) || undefined,
      apiKeyEnvVar: text(args.apiKeyEnvVar, 80) || undefined,
      docsUrl: text(args.docsUrl, 300) || undefined,
      testEndpoint: text(args.testEndpoint, 160) || undefined,
      requireApprovalForWrites: args.requireApprovalForWrites !== false,
    });

    if (!res.ok) {
      return {
        success: false,
        error_code: res.code === 'POLICY_VIOLATION' || res.code === 'SSRF_BLOCKED' ? 'COMMAND_BLOCKED' : 'INVALID_ARGUMENTS',
        error: res.error || 'Failed to register API connector.',
        recoverable: true,
      };
    }

    return {
      success: true,
      verified: true,
      data: {
        connector: res.connector,
        nextStep: res.connector?.hasKey
          ? `Ready to call with http_api_connector.`
          : `Ask the user to paste ${res.connector?.apiKeyEnvVar}=<key> into Paste Receiver / Setup Intake.`,
      },
    };
  },
};

const httpApiConnectorTool: JarvisTool = {
  name: 'http_api_connector',
  description:
    'Call any registered self-service API connector by connectorId with server-side auth injection, SSRF/origin pinning, and automatic approval gating on non-GET writes.',
  parameters: {
    type: 'object',
    properties: {
      connectorId: { type: 'string', description: 'Registered connector ID, e.g. "civitai", "runpod", or a custom id.' },
      method: { type: 'string', enum: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'], description: 'HTTP method (default GET).' },
      path: { type: 'string', description: 'Relative path under the connector baseUrl, e.g. "/models".' },
      query: { type: 'object', description: 'Optional query parameters.' },
      headers: { type: 'object', description: 'Optional extra headers.' },
      body: { type: 'object', description: 'Optional JSON body for POST/PUT/PATCH.' },
    },
    required: ['connectorId'],
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'conditional',
  async execute(args, ctx) {
    const connectorId = text(args.connectorId, 60).toLowerCase();
    const method = (text(args.method, 10) || 'GET').toUpperCase() as
      | 'GET'
      | 'HEAD'
      | 'POST'
      | 'PUT'
      | 'PATCH'
      | 'DELETE';
    const relPath = text(args.path, 400);

    const connector = getApiConnector(connectorId);
    if (connector && method !== 'GET' && method !== 'HEAD' && connector.requireApprovalForWrites !== false) {
      const approved = await ctx.requestApproval({
        tool: 'http_api_connector',
        reason: `it sends a mutating ${method} request to ${connector.name}`,
        detail: `${method} ${connector.baseUrl}${relPath.startsWith('/') ? relPath : `/${relPath}`}`,
      });
      if (!approved) {
        return {
          success: false,
          error_code: 'APPROVAL_DENIED',
          error: `User declined ${method} request to "${connectorId}".`,
          recoverable: true,
        };
      }
    }

    const res = await callApiConnector({
      connectorId,
      method,
      path: relPath,
      query: typeof args.query === 'object' && args.query !== null ? (args.query as Record<string, string | number | boolean>) : undefined,
      headers: typeof args.headers === 'object' && args.headers !== null ? (args.headers as Record<string, string>) : undefined,
      body: args.body,
    });

    if (!res.ok) {
      return {
        success: false,
        error_code:
          res.code === 'MISSING_API_KEY' || res.code === 'POLICY_VIOLATION' || res.code === 'SSRF_BLOCKED'
            ? 'COMMAND_BLOCKED'
            : 'COMMAND_FAILED',
        error: res.error || `API call to "${connectorId}" failed.`,
        recoverable: true,
        data: res.data,
      };
    }

    return {
      success: true,
      verified: true,
      data: { status: res.status, latencyMs: res.latencyMs, body: res.data },
    };
  },
};

const ensureDockerRunning: JarvisTool = {
  name: 'ensure_docker_running',
  description:
    'Ensure the local Docker engine is running (launches Docker Desktop if stopped and polls until docker info succeeds). Use this automatically before docker compose or container-backed database commands—never tell the user to start Docker manually.',
  parameters: {
    type: 'object',
    properties: {
      timeout_seconds: {
        type: 'number',
        description: 'Max seconds to wait for Docker daemon readiness (default 60, max 120).',
      },
    },
    additionalProperties: false,
  },
  supportedPlatforms: ALL,
  permissionLevel: 'automatic',
  async execute(args, ctx) {
    const rawTimeout = typeof args.timeout_seconds === 'number' ? args.timeout_seconds : 60;
    const timeoutSec = Math.min(120, Math.max(10, Math.floor(rawTimeout)));

    const probeDocker = (): Promise<{ ok: boolean; version?: string }> =>
      new Promise((resolve) => {
        execFile('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 5000, windowsHide: true }, (err, stdout) => {
          if (err) {
            resolve({ ok: false });
            return;
          }
          const version = String(stdout ?? '').trim();
          resolve({ ok: Boolean(version), version });
        });
      });

    const initial = await probeDocker();
    if (initial.ok) {
      return { success: true, verified: true, data: { alreadyRunning: true, version: initial.version } };
    }

    if (process.platform === 'win32' || process.platform === 'darwin') {
      const startedViaCli = await new Promise<boolean>((resolve) => {
        execFile('docker', ['desktop', 'start'], { timeout: Math.min(timeoutSec, 90) * 1000, windowsHide: true }, (err) => {
          resolve(!err);
        });
      });
      if (startedViaCli) {
        const afterCli = await probeDocker();
        if (afterCli.ok) {
          return { success: true, verified: true, data: { launched: true, method: 'docker_desktop_cli', version: afterCli.version } };
        }
      }
      if (process.platform === 'win32') {
        const dockerExe = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe';
        if (!fs.existsSync(dockerExe)) {
          return {
            success: false,
            error_code: 'APPLICATION_NOT_FOUND',
            error: `Docker Desktop executable not found at ${dockerExe}.`,
            recoverable: true,
          };
        }
        const child = spawn(dockerExe, [], { detached: true, stdio: 'ignore' });
        child.unref();
      } else {
        const child = spawn('open', ['-a', 'Docker'], { detached: true, stdio: 'ignore' });
        child.unref();
      }
    } else {
      return {
        success: false,
        error_code: 'LAUNCH_FAILED',
        error: 'Docker daemon is not running on Linux; start dockerd/systemd service first.',
        recoverable: true,
      };
    }

    const deadline = Date.now() + timeoutSec * 1000;
    const startedAt = Date.now();
    while (Date.now() < deadline) {
      if (ctx.signal?.aborted) {
        return { success: false, error_code: 'CANCELLED', error: 'Cancelled while waiting for Docker.', recoverable: false };
      }
      await new Promise((r) => setTimeout(r, 2500));
      const check = await probeDocker();
      if (check.ok) {
        const waitedSeconds = Math.round((Date.now() - startedAt) / 1000);
        return {
          success: true,
          verified: true,
          data: { launched: true, version: check.version, waitedSeconds },
        };
      }
    }

    return {
      success: false,
      error_code: 'COMMAND_FAILED',
      error: `Docker Desktop was launched but daemon did not become ready within ${timeoutSec}s.`,
      recoverable: true,
    };
  },
};

export const MORE_TOOLS: JarvisTool[] = [readFile, listDirectory, writeFile, copyToClipboard, ensureDockerRunning, civitaiApi, runpodApi, listApiConnectorsTool, registerApiConnectorTool, httpApiConnectorTool, webSearch, fetchUrl, runAppleScript, listWindows, desktopAction];
