import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { InstalledApp } from '../appMatch';
import { POWERSHELL_ARGS, POWERSHELL_PRELUDE, psQuote, resolvePowerShell } from './windowsShell';

/**
 * The apps a user can actually launch, by the names their OS shows them under,
 * and a launcher that opens one exactly — so Jarvis never has to guess
 * spellings or shell syntax.
 */

export type CommandRun = {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  /** Exit code says nothing about success; check whether the app appeared. */
  unverified?: boolean;
};

const CACHE_MS = 60_000;
let cache: { at: number; apps: InstalledApp[] } | null = null;

function run(file: string, args: string[], timeoutMs = 15_000): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const failure = err as (Error & { code?: number | string; killed?: boolean }) | null;
      const exitCode = !failure ? 0 : failure.killed ? 124 : typeof failure.code === 'number' ? failure.code : 1;
      const errText = String(stderr).trim() || (failure?.killed ? `Timed out after ${timeoutMs / 1000}s` : failure?.message ?? '');
      resolve({ stdout: String(stdout).trim(), stderr: errText, exitCode });
    });
  });
}

function powershell(script: string, timeoutMs?: number) {
  return run(resolvePowerShell().path, [...POWERSHELL_ARGS, POWERSHELL_PRELUDE + script], timeoutMs);
}

// ── Windows ──────────────────────────────────────────────────────────────────

/** Start-menu and desktop shortcuts, for when Get-StartApps is unavailable or misses one. */
function windowsShortcuts(): InstalledApp[] {
  const roots = [
    path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(os.homedir(), 'Desktop'),
    path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop'),
  ];
  const found: InstalledApp[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 3) walk(full, depth + 1);
      else if (/\.(lnk|url)$/i.test(entry.name)) {
        found.push({ name: entry.name.replace(/\.(lnk|url)$/i, ''), target: full, kind: 'shortcut' });
      }
    }
  };
  for (const root of roots) walk(root, 0);
  return found;
}

async function listWindowsApps(): Promise<InstalledApp[]> {
  const apps: InstalledApp[] = [];
  const result = await powershell('Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress');
  if (result.exitCode === 0 && result.stdout) {
    try {
      const parsed = JSON.parse(result.stdout) as { Name: string; AppID: string } | { Name: string; AppID: string }[];
      for (const a of Array.isArray(parsed) ? parsed : [parsed]) {
        if (a?.Name && a?.AppID) apps.push({ name: a.Name, target: a.AppID, kind: 'appx' });
      }
    } catch {
      // Fall back to shortcuts below.
    }
  }
  const known = new Set(apps.map((a) => a.name.toLowerCase()));
  for (const s of windowsShortcuts()) {
    if (!known.has(s.name.toLowerCase())) {
      known.add(s.name.toLowerCase());
      apps.push(s);
    }
  }
  return apps;
}

function windowsLaunchScript(app: InstalledApp): string {
  // shell:AppsFolder\<AppID> opens Store and desktop apps alike, exactly as the Start menu does.
  return app.kind === 'appx'
    ? `Start-Process ${psQuote(`shell:AppsFolder\\${app.target}`)}`
    : `Start-Process -FilePath ${psQuote(app.target)}`;
}

// ── macOS ────────────────────────────────────────────────────────────────────

function macBundles(): InstalledApp[] {
  const roots = [
    '/Applications',
    '/Applications/Utilities',
    '/System/Applications',
    '/System/Applications/Utilities',
    '/System/Library/CoreServices/Applications',
    path.join(os.homedir(), 'Applications'),
  ];
  const found = new Map<string, InstalledApp>();
  const add = (full: string) => {
    const name = path.basename(full, '.app');
    if (!found.has(name.toLowerCase())) found.set(name.toLowerCase(), { name, target: full, kind: 'bundle' });
  };
  for (const root of roots) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(root, entry.name);
      if (entry.name.endsWith('.app')) add(full);
      else if (entry.isDirectory()) {
        // Vendor folders such as /Applications/Adobe Photoshop 2025/
        try {
          for (const inner of fs.readdirSync(full)) if (inner.endsWith('.app')) add(path.join(full, inner));
        } catch {
          // Unreadable folder; skip.
        }
      }
    }
  }
  if (fs.existsSync('/System/Library/CoreServices/Finder.app')) add('/System/Library/CoreServices/Finder.app');
  return [...found.values()];
}

async function listMacApps(): Promise<InstalledApp[]> {
  const apps = macBundles();
  const known = new Set(apps.map((a) => a.name.toLowerCase()));
  // Spotlight finds apps living anywhere else (Steam games, ~/Downloads, ...).
  const spotlight = await run('/usr/bin/mdfind', ['kMDItemContentType == "com.apple.application-bundle"'], 5_000);
  for (const line of spotlight.stdout.split('\n')) {
    const full = line.trim();
    if (!full.endsWith('.app') || full.slice(0, -4).includes('.app/') || full.includes('/Library/')) continue;
    const name = path.basename(full, '.app');
    if (!known.has(name.toLowerCase())) {
      known.add(name.toLowerCase());
      apps.push({ name, target: full, kind: 'bundle' });
    }
  }
  return apps;
}

// ── Linux ────────────────────────────────────────────────────────────────────

function listLinuxApps(): InstalledApp[] {
  const dirs = [
    '/usr/share/applications',
    '/usr/local/share/applications',
    '/var/lib/flatpak/exports/share/applications',
    path.join(os.homedir(), '.local/share/applications'),
    path.join(os.homedir(), '.local/share/flatpak/exports/share/applications'),
  ];
  const apps: InstalledApp[] = [];
  for (const dir of dirs) {
    let files: string[];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.desktop'));
    } catch {
      continue;
    }
    for (const file of files) {
      try {
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        if (/^NoDisplay=true/m.test(text) || /^Hidden=true/m.test(text)) continue;
        const name = text.match(/^Name=(.+)$/m)?.[1]?.trim();
        if (name) apps.push({ name, target: path.join(dir, file), kind: 'desktop' });
      } catch {
        // Unreadable entry; skip.
      }
    }
  }
  return apps;
}

// ── Public API ───────────────────────────────────────────────────────────────

let refreshing: Promise<InstalledApp[]> | null = null;

function refresh(): Promise<InstalledApp[]> {
  refreshing ??= (async () => {
    try {
      const apps =
        process.platform === 'win32'
          ? await listWindowsApps()
          : process.platform === 'darwin'
            ? await listMacApps()
            : listLinuxApps();
      cache = { at: Date.now(), apps };
      return apps;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/**
 * A stale list is returned at once and refreshed in the background, because
 * listing takes seconds on Windows and a voice request cannot wait that long.
 * `fresh` forces a wait for the current list (used when nothing matched).
 */
export async function listInstalledApps(fresh = false): Promise<InstalledApp[]> {
  if (fresh || !cache) return refresh();
  if (Date.now() - cache.at >= CACHE_MS) void refresh().catch(() => {});
  return cache.apps;
}

/**
 * Opens the app the way the OS's own launcher would, trying a second route if
 * the first is refused. Returns every command tried, in order.
 */
export async function launchApp(app: InstalledApp): Promise<CommandRun[]> {
  if (process.platform === 'win32') {
    const script = windowsLaunchScript(app);
    const first = { command: script, ...(await powershell(script, 20_000)) };
    if (first.exitCode === 0 || app.kind !== 'appx') return [first];
    const viaExplorer = `explorer.exe ${psQuote(`shell:AppsFolder\\${app.target}`)}; exit 0`;
    // explorer.exe reports exit code 1 even when it worked, so the result is
    // judged by whether the app shows up afterwards, not by this code.
    return [first, { command: viaExplorer, ...(await powershell(viaExplorer, 20_000)), unverified: true }];
  }
  if (process.platform === 'darwin') {
    return [{ command: `open -a "${app.target}"`, ...(await run('/usr/bin/open', ['-a', app.target], 20_000)) }];
  }
  const id = path.basename(app.target, '.desktop');
  const viaGtk = { command: `gtk-launch ${id}`, ...(await run('gtk-launch', [id], 20_000)) };
  if (viaGtk.exitCode === 0) return [viaGtk];
  return [viaGtk, { command: `xdg-open "${app.target}"`, ...(await run('xdg-open', [app.target], 20_000)) }];
}

export { run as runCommand, powershell as runPowerShell, windowsLaunchScript };

/**
 * Running processes that look like this app, for confirming a launch. Windows
 * reports visible windows ("process | title"); macOS reports processes inside
 * the app bundle. Empty means nothing was found, not necessarily a failure —
 * launchers often hand off to a differently named process.
 */
export async function findRunning(app: InstalledApp): Promise<string[]> {
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const needle = squash(app.name).slice(0, 6);
  if (process.platform === 'darwin') {
    const r = await run('/bin/ps', ['-axo', 'comm='], 5_000);
    return [...new Set(r.stdout.split('\n').map((l) => l.trim()).filter((l) => l.startsWith(`${app.target}/`)))]
      .map((l) => path.basename(l));
  }
  if (needle.length < 3) return [];
  if (process.platform === 'win32') {
    const r = await powershell(
      "Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.ProcessName + ' | ' + $_.MainWindowTitle }",
      10_000,
    );
    return r.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => squash(l).includes(needle));
  }
  const r = await run('ps', ['-eo', 'comm='], 5_000);
  return r.stdout.split('\n').map((l) => l.trim()).filter((l) => squash(l).includes(needle));
}
