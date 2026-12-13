import os from 'os';
import path from 'path';
import { CONFIDENT_MATCH, rankApps, type InstalledApp } from '@/app/lib/appMatch';
import {
  findRunning,
  listInstalledApps,
  runCommand,
  runPowerShell,
  windowsLaunchScript,
} from '@/app/lib/server/installedApps';
import { psQuote } from '@/app/lib/server/windowsShell';
import {
  NOTHING_FOUND_DETAIL,
  findCompleted,
  macFindArgs,
  searchCompleted,
  searchFailedDetail,
  twoSearches,
  type SearchRun,
} from './fileSearch';
import { SETTLE_FIRST_POLLS_MS, STATE_SETTLE_WAIT_MS } from './persistence';
import type {
  ErrorCategory,
  RunOutcome,
  SkillParams,
  SkillStep,
  SkillVerification,
  StepVia,
} from '@/app/lib/skillsEngine/types';
import { MAC_APP_WINDOWS, MAC_QUIT_BY_EVENT, openUrlAlternate, setVolumeAlternate, type AltPlatform } from './alternates';
import { APP_CLOSE_WAIT_MS, APP_START_WAIT_MS, QUICK_FIRST_POLLS_MS, arrangeLaunchFailedDetail, closeVerdict, notStartedDetail, launchVerdict, pollUntil, type NoChange } from './appWaits';

/**
 * The only things a skill can make Jarvis do, and the only ways it can check
 * the result. Values come from validated parameters and are passed as
 * arguments (or psQuote'd), never spliced into a script unescaped.
 */

export class StepError extends Error {
  constructor(
    readonly category: ErrorCategory,
    message: string,
  ) {
    super(message);
  }
}

export interface ExecContext {
  params: SkillParams;
  apps: Map<string, InstalledApp>;
  signal: AbortSignal;
  data: Record<string, unknown>;
}

const PLATFORM = process.platform;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const needleFor = (app: InstalledApp) => squash(app.name).slice(0, 6);

function checkAbort(signal: AbortSignal) {
  if (signal.aborted) throw new StepError('cancelled', 'Cancelled.');
}

function categorize(text: string, fallback: ErrorCategory): ErrorCategory {
  if (/assistive|not allowed|not authori[sz]ed|-1719|-1743|-25211|access is denied/i.test(text)) return 'permission';
  if (/timed out/i.test(text)) return 'timeout';
  return fallback;
}

function failOn(result: { exitCode: number; stderr: string; stdout: string }, category: ErrorCategory, what: string) {
  if (result.exitCode === 0) return;
  const text = (result.stderr || result.stdout || `exit ${result.exitCode}`).slice(0, 300);
  throw new StepError(categorize(text, category), `${what}: ${text}`);
}

/** A skill asked for a second route this system does not have (A61). */
function noSecondWay(what: string) {
  return new StepError('unsupported', `There is no second way of ${what} on this system.`);
}

function appParam(ctx: ExecContext, name: string): InstalledApp {
  const app = ctx.apps.get(name);
  if (!app) throw new StepError('internal', `The skill used "${name}" before resolving it.`);
  return app;
}

// ── macOS helpers ────────────────────────────────────────────────────────────

const bundleIds = new Map<string, string | null>();

async function macBundleId(app: InstalledApp): Promise<string | null> {
  if (bundleIds.has(app.target)) return bundleIds.get(app.target)!;
  const r = await runCommand('/usr/bin/mdls', ['-name', 'kMDItemCFBundleIdentifier', '-raw', app.target], 5_000);
  const id = r.exitCode === 0 && r.stdout && r.stdout !== '(null)' ? r.stdout.trim() : null;
  bundleIds.set(app.target, id);
  return id;
}

async function requireBundleId(app: InstalledApp): Promise<string> {
  const id = await macBundleId(app);
  if (!id) throw new StepError('unsupported', `${app.name} has no bundle identifier.`);
  return id;
}

function jxa(script: string, args: string[], timeoutMs = 10_000) {
  return runCommand('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, ...args], timeoutMs);
}

/** NSRunningApplication needs no Apple Events, so no Automation prompt. */
const MAC_RUNNING_APP = `
function run(argv) {
  ObjC.import('AppKit');
  const [mode, id] = argv;
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id);
  if (apps.count === 0) return 'not_running';
  for (let i = 0; i < apps.count; i++) {
    const a = apps.objectAtIndex(i);
    if (mode === 'activate') a.activateWithOptions($.NSApplicationActivateAllWindows | $.NSApplicationActivateIgnoringOtherApps);
    else if (mode === 'quit') a.terminate;
  }
  return 'ok';
}`;

/**
 * Window geometry through System Events, which needs Accessibility (the same
 * permission computer use already asks for). Coordinates are converted to the
 * top-left origin System Events uses.
 */
const MAC_WINDOWS = `
function run(argv) {
  ObjC.import('AppKit');
  const mode = argv[0];
  const se = Application('System Events');
  const all = $.NSScreen.screens;
  const mainH = all.objectAtIndex(0).frame.size.height;
  const screens = [];
  for (let i = 0; i < all.count; i++) {
    const v = all.objectAtIndex(i).visibleFrame;
    screens.push({ x: v.origin.x, y: mainH - (v.origin.y + v.size.height), w: v.size.width, h: v.size.height });
  }
  const win = (id) => {
    const ps = se.processes.whose({ bundleIdentifier: id })();
    if (!ps.length) throw new Error('not running: ' + id);
    const ws = ps[0].windows();
    if (!ws.length) throw new Error('no window: ' + id);
    return ws[0];
  };
  const box = (w) => { const p = w.position(); const s = w.size(); return { x: p[0], y: p[1], w: s[0], h: s[1] }; };
  const screenOf = (b) => {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const i = screens.findIndex((s) => cx >= s.x && cx < s.x + s.w && cy >= s.y && cy < s.y + s.h);
    return i < 0 ? 0 : i;
  };
  if (mode === 'tile') {
    const s = screens[0];
    const half = Math.floor(s.w / 2);
    [argv[1], argv[2]].forEach((id, i) => {
      const w = win(id);
      w.position = [s.x + i * half, s.y];
      w.size = [half, s.h];
    });
  } else if (mode === 'move') {
    const w = win(argv[1]);
    const b = box(w);
    const from = screenOf(b);
    const target = argv[2] === 'primary' ? 0 : argv[2] === 'next' ? (from + 1) % screens.length : Number(argv[2]) - 1;
    if (!(target >= 0 && target < screens.length)) throw new Error('no display ' + argv[2]);
    const s = screens[target];
    const width = Math.min(b.w, s.w), height = Math.min(b.h, s.h);
    w.position = [s.x + Math.floor((s.w - width) / 2), s.y + Math.floor((s.h - height) / 2)];
    w.size = [width, height];
  }
  const ids = mode === 'bounds' ? argv.slice(1) : mode === 'tile' ? [argv[1], argv[2]] : [argv[1]];
  const windows = ids.map((id) => { const b = box(win(id)); return Object.assign(b, { id, screen: screenOf(b) }); });
  return JSON.stringify({ screens, windows });
}`;

interface WindowReport {
  screens: { x: number; y: number; w: number; h: number }[];
  windows: { id: string; x: number; y: number; w: number; h: number; screen: number }[];
}

function parseReport(stdout: string): WindowReport {
  try {
    return JSON.parse(stdout.split('\n').pop() || '') as WindowReport;
  } catch {
    throw new StepError('internal', `Unreadable window report: ${stdout.slice(0, 200)}`);
  }
}

// ── Windows helpers ──────────────────────────────────────────────────────────

const WIN_USER32 = `
if (-not ('JarvisWin' -as [type])) {
Add-Type @"
using System; using System.Runtime.InteropServices;
public class JarvisWin {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
}
[void][JarvisWin]::SetProcessDPIAware()
Add-Type -AssemblyName System.Windows.Forms
function Find-JarvisWindow([string]$needle) {
  Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and (($_.ProcessName + $_.MainWindowTitle).ToLower() -replace '[^a-z0-9]','').Contains($needle) } | Select-Object -First 1
}
function Get-JarvisBox([IntPtr]$h) {
  $r = New-Object JarvisWin+RECT; [void][JarvisWin]::GetWindowRect($h, [ref]$r)
  $screens = [System.Windows.Forms.Screen]::AllScreens
  $cx = ($r.Left + $r.Right) / 2; $cy = ($r.Top + $r.Bottom) / 2; $idx = 0
  for ($i = 0; $i -lt $screens.Length; $i++) { $b = $screens[$i].Bounds; if ($cx -ge $b.Left -and $cx -lt $b.Right -and $cy -ge $b.Top -and $cy -lt $b.Bottom) { $idx = $i } }
  @{ x = $r.Left; y = $r.Top; w = $r.Right - $r.Left; h = $r.Bottom - $r.Top; screen = $idx }
}
function Get-JarvisScreens { [System.Windows.Forms.Screen]::AllScreens | ForEach-Object { $a = $_.WorkingArea; @{ x = $a.X; y = $a.Y; w = $a.Width; h = $a.Height; primary = $_.Primary } } }
`;

async function winForeground(): Promise<string> {
  const r = await runPowerShell(
    `${WIN_USER32}
$h = [JarvisWin]::GetForegroundWindow(); $procId = 0; [void][JarvisWin]::GetWindowThreadProcessId($h, [ref]$procId)
$p = Get-Process -Id $procId -ErrorAction SilentlyContinue
if ($p) { $p.ProcessName + ' | ' + $p.MainWindowTitle }`,
    10_000,
  );
  return r.stdout.trim();
}

const WIN_AUDIO = `
if (-not ('JarvisAudio' -as [type])) {
Add-Type @"
using System; using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
  int GetMute(out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int clsCtx, int activationParams, out IAudioEndpointVolume aev); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }
public class JarvisAudio {
  static IAudioEndpointVolume Vol() {
    var e = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator; IMMDevice dev = null;
    Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out dev));
    IAudioEndpointVolume v = null; var id = typeof(IAudioEndpointVolume).GUID;
    Marshal.ThrowExceptionForHR(dev.Activate(ref id, 23, 0, out v)); return v;
  }
  public static float Get() { float v = -1; Marshal.ThrowExceptionForHR(Vol().GetMasterVolumeLevelScalar(out v)); return v; }
  public static void Set(float v) { var a = Vol(); Marshal.ThrowExceptionForHR(a.SetMute(false, Guid.Empty)); Marshal.ThrowExceptionForHR(a.SetMasterVolumeLevelScalar(v, Guid.Empty)); }
}
"@
}
`;

// ── Shared reads ─────────────────────────────────────────────────────────────

async function frontmostLabel(): Promise<{ id?: string; label: string } | null> {
  if (PLATFORM === 'darwin') {
    const asn = (await runCommand('/usr/bin/lsappinfo', ['front'], 3_000)).stdout.trim();
    if (!asn) return null;
    const info = await runCommand('/usr/bin/lsappinfo', ['info', '-only', 'bundleid', '-only', 'name', asn], 3_000);
    const id = info.stdout.match(/"CFBundleIdentifier"="([^"]+)"/)?.[1];
    const name = info.stdout.match(/"LSDisplayName"="([^"]+)"/)?.[1] ?? '';
    return { id, label: name };
  }
  if (PLATFORM === 'win32') {
    const label = await winForeground();
    return label ? { label } : null;
  }
  return null;
}

async function readVolume(): Promise<number | null> {
  if (PLATFORM === 'darwin') {
    const r = await runCommand('/usr/bin/osascript', ['-e', 'output volume of (get volume settings)'], 5_000);
    const n = Number(r.stdout.trim());
    return r.exitCode === 0 && Number.isFinite(n) ? n : null;
  }
  if (PLATFORM === 'win32') {
    const r = await runPowerShell(`${WIN_AUDIO}[math]::Round([JarvisAudio]::Get() * 100)`, 15_000);
    const n = Number(r.stdout.trim().split('\n').pop());
    return r.exitCode === 0 && Number.isFinite(n) ? n : null;
  }
  const r = await runCommand('pactl', ['get-sink-volume', '@DEFAULT_SINK@'], 5_000);
  const m = r.stdout.match(/(\d+)%/);
  return m ? Number(m[1]) : null;
}

async function windowReport(ids: InstalledApp[]): Promise<WindowReport> {
  if (PLATFORM === 'darwin') {
    const bundle = await Promise.all(ids.map(requireBundleId));
    const r = await jxa(MAC_WINDOWS, ['bounds', ...bundle]);
    failOn(r, 'verify_failed', 'Reading window positions failed');
    return parseReport(r.stdout);
  }
  if (PLATFORM === 'win32') {
    const lookups = ids
      .map((app, i) => `$p${i} = Find-JarvisWindow ${psQuote(needleFor(app))}; if (-not $p${i}) { throw 'no window: ${i}' }; $w += ,((Get-JarvisBox $p${i}.MainWindowHandle) + @{ id = '${i}' })`)
      .join('\n');
    const r = await runPowerShell(
      `${WIN_USER32}\n$w = @()\n${lookups}\n@{ screens = @(Get-JarvisScreens); windows = $w } | ConvertTo-Json -Compress -Depth 4`,
      20_000,
    );
    failOn(r, 'verify_failed', 'Reading window positions failed');
    return parseReport(r.stdout);
  }
  throw new StepError('unsupported', 'Window positions are not available on this platform.');
}

// ── Steps ────────────────────────────────────────────────────────────────────

async function resolveApp(ctx: ExecContext, param: string) {
  const spoken = String(ctx.params[param as keyof SkillParams] ?? '');
  let apps = await listInstalledApps();
  let top = rankApps(spoken, apps, 1)[0];
  if (!top || top.score < CONFIDENT_MATCH) {
    apps = await listInstalledApps(true);
    top = rankApps(spoken, apps, 1)[0];
  }
  if (!top || top.score < CONFIDENT_MATCH) {
    throw new StepError('not_found', `No installed app is a confident match for "${spoken}".`);
  }
  ctx.apps.set(param, top);
}

async function launch(app: InstalledApp, via: 'default' | 'alternate') {
  if (PLATFORM === 'darwin') {
    if (via === 'default') {
      failOn(await runCommand('/usr/bin/open', ['-a', app.target], 20_000), 'launch_failed', 'open -a failed');
    } else {
      const id = await requireBundleId(app);
      failOn(await runCommand('/usr/bin/open', ['-b', id], 20_000), 'launch_failed', 'open -b failed');
    }
    return;
  }
  if (PLATFORM === 'win32') {
    if (via === 'default') {
      failOn(await runPowerShell(windowsLaunchScript(app), 20_000), 'launch_failed', 'Start-Process failed');
    } else {
      // explorer.exe exits 1 even when it worked; the verification decides.
      const target = app.kind === 'appx' ? `shell:AppsFolder\\${app.target}` : app.target;
      await runPowerShell(`explorer.exe ${psQuote(target)}; exit 0`, 20_000);
    }
    return;
  }
  if (via === 'default') {
    const id = path.basename(app.target, '.desktop');
    failOn(await runCommand('gtk-launch', [id], 20_000), 'launch_failed', 'gtk-launch failed');
  } else {
    failOn(await runCommand('xdg-open', [app.target], 20_000), 'launch_failed', 'xdg-open failed');
  }
}

async function activate(app: InstalledApp) {
  if (PLATFORM === 'darwin') {
    const r = await jxa(MAC_RUNNING_APP, ['activate', await requireBundleId(app)]);
    failOn(r, 'launch_failed', 'Activating failed');
    if (r.stdout.trim() === 'not_running') throw new StepError('not_found', `${app.name} is not running.`);
    return;
  }
  if (PLATFORM === 'win32') {
    const r = await runPowerShell(
      `${WIN_USER32}
$p = Find-JarvisWindow ${psQuote(needleFor(app))}
if (-not $p) { 'not_running'; exit 0 }
$h = $p.MainWindowHandle
if ([JarvisWin]::IsIconic($h)) { [void][JarvisWin]::ShowWindow($h, 9) }
# Windows only hands focus to a process that just saw input; a released Alt counts.
[JarvisWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [JarvisWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
[void][JarvisWin]::SetForegroundWindow($h)
'ok'`,
      15_000,
    );
    failOn(r, 'launch_failed', 'Activating failed');
    if (r.stdout.trim().endsWith('not_running')) throw new StepError('not_found', `${app.name} has no open window.`);
    return;
  }
  failOn(await runCommand('wmctrl', ['-a', app.name], 5_000), 'unsupported', 'wmctrl failed');
}

/** Asks the app to quit. Answers 'not_running' when there was nothing to ask (A86). */
async function quit(app: InstalledApp, via: StepVia = 'default'): Promise<'asked' | 'not_running'> {
  if (via === 'alternate') {
    if (PLATFORM !== 'darwin') throw noSecondWay('closing an app');
    const r = await runCommand('/usr/bin/osascript', ['-e', MAC_QUIT_BY_EVENT, await requireBundleId(app)], 10_000);
    failOn(r, 'launch_failed', 'Quitting by Apple Event failed');
    return r.stdout.trim() === 'not_running' ? 'not_running' : 'asked';
  }
  if (PLATFORM === 'darwin') {
    const r = await jxa(MAC_RUNNING_APP, ['quit', await requireBundleId(app)]);
    failOn(r, 'launch_failed', 'Quitting failed');
    return r.stdout.trim() === 'not_running' ? 'not_running' : 'asked';
  }
  if (PLATFORM === 'win32') {
    const r = await runPowerShell(
      `$ps = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and (($_.ProcessName + $_.MainWindowTitle).ToLower() -replace '[^a-z0-9]','').Contains(${psQuote(needleFor(app))}) })
if ($ps.Count -eq 0) { 'not_running'; exit 0 }
$ps | ForEach-Object { [void]$_.CloseMainWindow() }
'ok'`,
      15_000,
    );
    failOn(r, 'launch_failed', 'Closing failed');
    return r.stdout.trim().endsWith('not_running') ? 'not_running' : 'asked';
  }
  const r = await runCommand('wmctrl', ['-c', app.name], 5_000);
  // wmctrl fails when no window matches; that is "not open" only if the app is not there at all.
  if (r.exitCode !== 0 && (await findRunning(app)).length === 0) return 'not_running';
  failOn(r, 'unsupported', 'wmctrl failed');
  return 'asked';
}

async function tile(left: InstalledApp, right: InstalledApp, via: StepVia = 'default') {
  if (via === 'alternate') {
    if (PLATFORM !== 'darwin') throw noSecondWay('arranging windows');
    const r = await jxa(MAC_APP_WINDOWS, ['tile', await requireBundleId(left), await requireBundleId(right)]);
    failOn(r, 'launch_failed', "Arranging windows through the apps' own scripting failed");
    return;
  }
  if (PLATFORM === 'darwin') {
    const r = await jxa(MAC_WINDOWS, ['tile', await requireBundleId(left), await requireBundleId(right)]);
    failOn(r, 'launch_failed', 'Arranging windows failed');
    return;
  }
  if (PLATFORM === 'win32') {
    const r = await runPowerShell(
      `${WIN_USER32}
$s = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; $half = [math]::Floor($s.Width / 2)
$i = 0
foreach ($n in @(${psQuote(needleFor(left))}, ${psQuote(needleFor(right))})) {
  $p = Find-JarvisWindow $n; if (-not $p) { throw "no window: $n" }
  [void][JarvisWin]::ShowWindow($p.MainWindowHandle, 9)
  [void][JarvisWin]::MoveWindow($p.MainWindowHandle, $s.X + $i * $half, $s.Y, $half, $s.Height, $true)
  $i++
}`,
      20_000,
    );
    failOn(r, 'launch_failed', 'Arranging windows failed');
    return;
  }
  throw new StepError('unsupported', 'Arranging windows is not available on this platform.');
}

/**
 * Starts the app if it is not running and waits for it to appear (A41).
 * Answers whether it had to be started. A failed start names the app.
 */
async function ensureRunning(ctx: ExecContext, app: InstalledApp): Promise<boolean> {
  if ((await findRunning(app)).length > 0) return false;
  checkAbort(ctx.signal);
  try {
    await launch(app, 'default');
  } catch (e) {
    if (e instanceof StepError) throw new StepError(e.category, arrangeLaunchFailedDetail(app.name, e.message));
    throw e;
  }
  const up = await poll(ctx.signal, APP_START_WAIT_MS, async () => (await findRunning(app)).length > 0, QUICK_FIRST_POLLS_MS);
  if (!up) throw new StepError('launch_failed', arrangeLaunchFailedDetail(app.name, notStartedDetail(app.name)));
  return true;
}

async function moveToDisplay(app: InstalledApp, display: string, via: StepVia = 'default') {
  if (via === 'alternate') {
    if (PLATFORM !== 'darwin') throw noSecondWay('moving a window to another display');
    const r = await jxa(MAC_APP_WINDOWS, ['move', await requireBundleId(app), display]);
    failOn(r, 'launch_failed', "Moving the window through the app's own scripting failed");
    return;
  }
  if (PLATFORM === 'darwin') {
    const r = await jxa(MAC_WINDOWS, ['move', await requireBundleId(app), display]);
    failOn(r, 'launch_failed', 'Moving the window failed');
    return;
  }
  if (PLATFORM === 'win32') {
    const r = await runPowerShell(
      `${WIN_USER32}
$p = Find-JarvisWindow ${psQuote(needleFor(app))}; if (-not $p) { throw 'no window' }
$h = $p.MainWindowHandle; [void][JarvisWin]::ShowWindow($h, 9)
$b = Get-JarvisBox $h; $screens = @(Get-JarvisScreens); $want = ${psQuote(display)}
$t = if ($want -eq 'next') { ($b.screen + 1) % $screens.Length } elseif ($want -eq 'primary') { [array]::FindIndex([object[]]$screens, [Predicate[object]]{ $args[0].primary }) } else { [int]$want - 1 }
if ($t -lt 0 -or $t -ge $screens.Length) { throw "no display $want" }
$s = $screens[$t]; $w = [math]::Min($b.w, $s.w); $hh = [math]::Min($b.h, $s.h)
[void][JarvisWin]::MoveWindow($h, $s.x + [math]::Floor(($s.w - $w) / 2), $s.y + [math]::Floor(($s.h - $hh) / 2), $w, $hh, $true)`,
      20_000,
    );
    failOn(r, 'launch_failed', 'Moving the window failed');
    return;
  }
  throw new StepError('unsupported', 'Moving windows between displays is not available on this platform.');
}

async function openUrl(url: string, via: StepVia = 'default') {
  if (via === 'alternate') {
    const cmd = openUrlAlternate(PLATFORM as AltPlatform, url);
    if (!cmd) throw noSecondWay('opening that address');
    failOn(await runCommand(cmd.file, cmd.args, 15_000), 'launch_failed', 'Opening the address another way failed');
    return;
  }
  const r =
    PLATFORM === 'darwin'
      ? await runCommand('/usr/bin/open', [url], 15_000)
      : PLATFORM === 'win32'
        ? await runPowerShell(`Start-Process ${psQuote(url)}`, 15_000)
        : await runCommand('xdg-open', [url], 15_000);
  failOn(r, 'launch_failed', 'Opening the address failed');
}

async function searchFiles(query: string, limit: number): Promise<string[]> {
  const home = os.homedir();
  let lines: string[] = [];
  const clean = (stdout: string) =>
    stdout
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/[\\/](Library|AppData|node_modules)[\\/]/.test(l));
  // A search that could not run must not be reported as "nothing found" (A40).
  const ran = (r: SearchRun) => {
    if (!searchCompleted(r, PLATFORM)) throw new StepError(categorize(r.stderr, 'internal'), searchFailedDetail(r));
  };
  if (PLATFORM === 'darwin') {
    const spotlight = await runCommand('/usr/bin/mdfind', ['-onlyin', home, '-name', query], 10_000);
    const first = { ran: searchCompleted(spotlight, PLATFORM), lines: clean(spotlight.stdout) };
    if (first.lines.length) return first.lines.slice(0, limit);
    // Spotlight may be off, cut short or not have indexed the file yet, so the
    // folders are walked by name before anything is called "not found" (A60).
    const walk = await runCommand('/usr/bin/find', macFindArgs(home, query), 15_000);
    const both = twoSearches(first, { ran: findCompleted(walk), lines: clean(walk.stdout) });
    if (!both.ran) ran(spotlight);
    return both.lines.slice(0, limit);
  } else if (PLATFORM === 'win32') {
    const r = await runPowerShell(
      `$roots = @('Desktop','Documents','Downloads','Pictures','Videos','Music','OneDrive') | ForEach-Object { Join-Path $HOME $_ } | Where-Object { Test-Path $_ }
Get-ChildItem -Path $roots -Recurse -Depth 6 -Filter ${psQuote(`*${query}*`)} -ErrorAction SilentlyContinue | Select-Object -First ${limit * 3} -ExpandProperty FullName`,
      20_000,
    );
    ran(r);
    lines = r.stdout.split('\n');
  } else {
    const r = await runCommand('find', [home, '-maxdepth', '6', '-not', '-path', '*/.*', '-iname', `*${query}*`], 15_000);
    ran(r);
    lines = r.stdout.split('\n');
  }
  return clean(lines.join('\n')).slice(0, limit);
}

async function setVolume(level: number, via: StepVia = 'default') {
  if (via === 'alternate') {
    const cmd = setVolumeAlternate(PLATFORM as AltPlatform, level);
    if (!cmd) throw noSecondWay('setting the volume');
    failOn(await runCommand(cmd.file, cmd.args, 5_000), 'launch_failed', 'Setting the volume another way failed');
    return;
  }
  if (PLATFORM === 'darwin') {
    failOn(
      await runCommand('/usr/bin/osascript', ['-e', `set volume output volume ${level} without output muted`], 5_000),
      'launch_failed',
      'Setting the volume failed',
    );
    return;
  }
  if (PLATFORM === 'win32') {
    failOn(await runPowerShell(`${WIN_AUDIO}[JarvisAudio]::Set(${level / 100})`, 15_000), 'launch_failed', 'Setting the volume failed');
    return;
  }
  failOn(await runCommand('pactl', ['set-sink-volume', '@DEFAULT_SINK@', `${level}%`], 5_000), 'unsupported', 'pactl failed');
}

export async function runStep(step: SkillStep, ctx: ExecContext): Promise<void> {
  checkAbort(ctx.signal);
  switch (step.tool) {
    case 'resolve_app':
      return resolveApp(ctx, step.param);
    case 'launch_app': {
      const app = appParam(ctx, step.param);
      // Looked at once per task, before the first launch, so "already open" is
      // what was true before Jarvis did anything (A86).
      const key = `wasOpen:${step.param}`;
      if (ctx.data[key] === undefined) {
        ctx.data[key] = (await findRunning(app)).length > 0;
        checkAbort(ctx.signal);
      }
      return launch(app, step.via);
    }
    case 'activate_app':
      return activate(appParam(ctx, step.param));
    case 'quit_app':
      ctx.data[`wasNotOpen:${step.param}`] = (await quit(appParam(ctx, step.param), step.via)) === 'not_running';
      return;
    case 'tile_windows': {
      const left = appParam(ctx, step.left);
      const right = appParam(ctx, step.right);
      const startedLeft = await ensureRunning(ctx, left);
      const startedRight = await ensureRunning(ctx, right);
      if (!startedLeft && !startedRight) return tile(left, right, step.via);
      // A freshly started app can take a moment to open its window.
      let last: unknown;
      const done = await poll(ctx.signal, STATE_SETTLE_WAIT_MS, async () => {
        try {
          await tile(left, right, step.via);
          return true;
        } catch (e) {
          last = e;
          return false;
        }
      }, SETTLE_FIRST_POLLS_MS);
      if (!done) throw last;
      return;
    }
    case 'move_to_display':
      return moveToDisplay(appParam(ctx, step.param), String(ctx.params.display ?? 'next'), step.via);
    case 'open_url':
      return openUrl(String(ctx.params.url), step.via);
    case 'search_files': {
      const files = await searchFiles(String(ctx.params.query), step.limit ?? 10);
      ctx.data.files = files;
      return;
    }
    case 'set_volume':
      return setVolume(Number(ctx.params.level), step.via);
    case 'wait':
      await sleep(step.ms);
      return;
  }
}

// ── Verification ─────────────────────────────────────────────────────────────

export interface Verdict {
  outcome: RunOutcome;
  detail: string;
  /** The app is waiting on the person (e.g. unsaved work). Not a failed method. */
  needsUser?: boolean;
  /** The search ran and matched nothing. A true answer, not a failed method (A40). */
  nothingFound?: boolean;
  /** The app was already open, or was not open to be closed (A86). */
  noChange?: NoChange;
}

function poll(
  signal: AbortSignal,
  timeoutMs: number,
  test: () => Promise<boolean>,
  firstIntervalsMs?: readonly number[],
): Promise<boolean> {
  return pollUntil(test, { timeoutMs, firstIntervalsMs, check: () => checkAbort(signal) });
}

const BROWSERS = /safari|chrome|firefox|edge|msedge|arc|brave|opera|vivaldi|orion|zen|chromium|duckduckgo/i;

export async function verify(check: SkillVerification, ctx: ExecContext): Promise<Verdict> {
  switch (check.check) {
    case 'app_running': {
      const app = appParam(ctx, check.param);
      let seen: string[] = [];
      const ok = await poll(ctx.signal, APP_START_WAIT_MS, async () => (seen = await findRunning(app)).length > 0, QUICK_FIRST_POLLS_MS);
      return launchVerdict(app.name, ok, ctx.data[`wasOpen:${check.param}`] === true, seen);
    }
    case 'app_closed': {
      const app = appParam(ctx, check.param);
      const wasNotOpen = ctx.data[`wasNotOpen:${check.param}`] === true;
      // An app the quit step did not find is looked for once, not waited on.
      const ok = await poll(ctx.signal, wasNotOpen ? 0 : APP_CLOSE_WAIT_MS, async () => (await findRunning(app)).length === 0, QUICK_FIRST_POLLS_MS);
      // Still open after a close request that went through: the app is waiting
      // on the person (unverified, so it does not count against the method).
      // Not open in the first place is said as that, not as "closed" (A86).
      return closeVerdict(app.name, ok, wasNotOpen);
    }
    case 'app_frontmost': {
      const app = appParam(ctx, check.param);
      const id = PLATFORM === 'darwin' ? await macBundleId(app) : null;
      const needle = needleFor(app);
      let front: { id?: string; label: string } | null = null;
      const ok = await poll(ctx.signal, 4_000, async () => {
        front = await frontmostLabel();
        if (!front) return false;
        return (id && front.id === id) || squash(front.label).includes(needle);
      });
      if (front === null && PLATFORM === 'linux') return { outcome: 'unverified', detail: 'Cannot read the front window here.' };
      return ok
        ? { outcome: 'success', detail: `${app.name} is in front.` }
        : { outcome: 'failure', detail: `${app.name} is not in front.` };
    }
    case 'windows_side_by_side': {
      const left = appParam(ctx, check.left);
      const right = appParam(ctx, check.right);
      // A window still moving is looked at again for a few seconds before the
      // arrangement is called a failure (A60). The test returns true to stop.
      const found: { verdict: Verdict } = { verdict: { outcome: 'failure', detail: 'Could not find both windows.' } };
      await poll(
        ctx.signal,
        STATE_SETTLE_WAIT_MS,
        async () => {
          const report = await windowReport([left, right]);
          const [a, b] = report.windows;
          const s = report.screens[0];
          if (!a || !b || !s) {
            found.verdict = { outcome: 'failure', detail: 'Could not find both windows.' };
            return false;
          }
          const slack = 40;
          const leftOk = Math.abs(a.x - s.x) <= slack && a.x + a.w <= s.x + s.w / 2 + slack;
          const rightOk = Math.abs(b.x + b.w - (s.x + s.w)) <= slack && b.x >= s.x + s.w / 2 - slack;
          found.verdict =
            leftOk && rightOk
              ? { outcome: 'success', detail: `${left.name} is on the left and ${right.name} on the right.` }
              : { outcome: 'failure', detail: 'The windows did not end up side by side (the app may limit its size).' };
          return leftOk && rightOk;
        },
        SETTLE_FIRST_POLLS_MS,
      );
      return found.verdict;
    }
    case 'window_on_display': {
      const app = appParam(ctx, check.param);
      const before = ctx.data.displayBefore as number | undefined;
      const want = String(ctx.params.display ?? 'next');
      const found: { verdict: Verdict } = { verdict: { outcome: 'failure', detail: 'Could not find the window.' } };
      await poll(
        ctx.signal,
        STATE_SETTLE_WAIT_MS,
        async () => {
          const report = await windowReport([app]);
          const w = report.windows[0];
          if (!w) {
            found.verdict = { outcome: 'failure', detail: 'Could not find the window.' };
            return false;
          }
          if (report.screens.length < 2) {
            // Waiting will not connect a second display.
            found.verdict = { outcome: 'failure', detail: 'Only one display is connected.' };
            return true;
          }
          const ok =
            want === 'next' ? before === undefined || w.screen !== before : want === 'primary' ? w.screen === 0 : w.screen === Number(want) - 1;
          found.verdict = ok
            ? { outcome: 'success', detail: `${app.name} is on display ${w.screen + 1}.` }
            : { outcome: 'failure', detail: `${app.name} is still on display ${w.screen + 1}.` };
          return ok;
        },
        SETTLE_FIRST_POLLS_MS,
      );
      return found.verdict;
    }
    case 'browser_frontmost': {
      if (PLATFORM === 'linux') return { outcome: 'unverified', detail: 'Sent to the default browser.' };
      let label = '';
      const ok = await poll(ctx.signal, 5_000, async () => {
        const front = await frontmostLabel();
        label = front ? `${front.id ?? ''} ${front.label}` : '';
        return BROWSERS.test(label);
      });
      return ok
        ? { outcome: 'success', detail: 'The page is open in the browser.' }
        : { outcome: 'unverified', detail: 'Sent to the default browser, but it did not come to the front.' };
    }
    case 'files_found': {
      const files = (ctx.data.files as string[] | undefined) ?? [];
      return files.length
        ? { outcome: 'success', detail: `Found ${files.length} match${files.length === 1 ? '' : 'es'}.` }
        : { outcome: 'success', nothingFound: true, detail: NOTHING_FOUND_DETAIL };
    }
    case 'volume_is': {
      const want = Number(ctx.params.level);
      const found: { verdict: Verdict } = {
        verdict: { outcome: 'unverified', detail: 'The volume was set but could not be read back.' },
      };
      await poll(
        ctx.signal,
        STATE_SETTLE_WAIT_MS,
        async () => {
          const now = await readVolume();
          if (now === null) {
            // Cannot be read here; asking again will not change that.
            found.verdict = { outcome: 'unverified', detail: 'The volume was set but could not be read back.' };
            return true;
          }
          const ok = Math.abs(now - want) <= 3;
          found.verdict = ok
            ? { outcome: 'success', detail: `Volume is ${now}%.` }
            : { outcome: 'failure', detail: `Volume is ${now}%, not ${want}%.` };
          return ok;
        },
        SETTLE_FIRST_POLLS_MS,
      );
      return found.verdict;
    }
  }
}

/** For "move to the next display": remember where the window started. */
export async function noteDisplayBefore(ctx: ExecContext, param: string) {
  try {
    const report = await windowReport([appParam(ctx, param)]);
    ctx.data.displayBefore = report.windows[0]?.screen;
  } catch {
    // The move step reports the real problem.
  }
}

/** Runs a capability's verification on its own, to check computer use's claim. */
export async function verifyOnly(
  check: SkillVerification,
  params: SkillParams,
  signal: AbortSignal,
): Promise<Verdict> {
  const ctx: ExecContext = { params, apps: new Map(), signal, data: {} };
  const refs = 'param' in check ? [check.param] : 'left' in check ? [check.left, check.right] : [];
  for (const ref of refs) {
    if ((ref !== 'app' && ref !== 'second_app') || !params[ref]) continue;
    try {
      await resolveApp(ctx, ref);
    } catch {
      return { outcome: 'unverified', detail: 'Could not identify the app to check.' };
    }
  }
  if (check.check === 'files_found') return { outcome: 'unverified', detail: 'Nothing to check.' };
  return verify(check, ctx);
}
