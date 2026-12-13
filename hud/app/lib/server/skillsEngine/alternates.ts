/**
 * Second, command-based ways to do what the single-method skills do (A61, the
 * concrete form of A23). Each one goes a different route from the first
 * method, so a failure of the first leaves something to try before the
 * request is handed to the agent or the screen.
 *
 * Nothing here imports anything, so the tests can load it directly. Values
 * reach the scripts as arguments, never spliced into the script text.
 */

export type AltPlatform = 'darwin' | 'win32' | 'linux';

export interface AltCommand {
  file: string;
  args: string[];
}

/**
 * Asks an app to quit with an Apple Event, addressed by bundle identifier.
 * The first method uses NSRunningApplication.terminate instead. The reply is
 * not waited for: an app that stops to ask about unsaved work would otherwise
 * hold the script until it times out, and the verification decides anyway.
 * Never starts an app that is not running. Needs the Automation permission
 * for that app (macOS asks the first time).
 */
export const MAC_QUIT_BY_EVENT = `on run argv
  set appId to item 1 of argv
  try
    set isUp to (application id appId is running)
  on error
    -- macOS does not know this identifier, so nothing with it can be open.
    return "not_running"
  end try
  if isUp then
    ignoring application responses
      tell application id appId to quit
    end ignoring
    return "ok"
  end if
  return "not_running"
end run`;

/**
 * Moves windows through the app's own scripting (its "bounds of window"),
 * where the first method goes through System Events. It needs the Automation
 * permission for that app and not Accessibility, so it can work when
 * Accessibility has not been granted; an app with no scripting support makes
 * it fail, and the engine moves on as before.
 *
 *   tile <left id> <right id>     halves of the main display
 *   move <id> <next|primary|N>    centred on that display, size kept if it fits
 */
export const MAC_APP_WINDOWS = `
function run(argv) {
  ObjC.import('AppKit');
  const mode = argv[0];
  const all = $.NSScreen.screens;
  const mainH = all.objectAtIndex(0).frame.size.height;
  const screens = [];
  for (let i = 0; i < all.count; i++) {
    const v = all.objectAtIndex(i).visibleFrame;
    screens.push({ x: v.origin.x, y: mainH - (v.origin.y + v.size.height), w: v.size.width, h: v.size.height });
  }
  const front = (id) => {
    let app = null;
    try { app = Application(id); } catch (e) { app = null; }
    if (!app || !app.running()) throw new Error('not running: ' + id);
    const ws = app.windows;
    if (!ws.length) throw new Error('no window: ' + id);
    return ws[0];
  };
  const place = (w, x, y, width, height) => {
    w.bounds = { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
  };
  if (mode === 'tile') {
    const s = screens[0];
    const half = Math.floor(s.w / 2);
    const windows = [front(argv[1]), front(argv[2])];
    windows.forEach((w, i) => place(w, s.x + i * half, s.y, half, s.h));
    return 'ok';
  }
  if (mode === 'move') {
    const w = front(argv[1]);
    const b = w.bounds();
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    let from = screens.findIndex((s) => cx >= s.x && cx < s.x + s.w && cy >= s.y && cy < s.y + s.h);
    if (from < 0) from = 0;
    const target = argv[2] === 'primary' ? 0 : argv[2] === 'next' ? (from + 1) % screens.length : Number(argv[2]) - 1;
    if (!(target >= 0 && target < screens.length)) throw new Error('no display ' + argv[2]);
    const s = screens[target];
    const width = Math.min(b.width, s.w), height = Math.min(b.height, s.h);
    place(w, s.x + Math.floor((s.w - width) / 2), s.y + Math.floor((s.h - height) / 2), width, height);
    return 'ok';
  }
  throw new Error('unknown mode ' + mode);
}`;

const MAC_OPEN_LOCATION = `on run argv
  open location (item 1 of argv)
end run`;

const MAC_SET_VOLUME = `
function run(argv) {
  const app = Application.currentApplication();
  app.includeStandardAdditions = true;
  app.setVolume(null, { outputVolume: Number(argv[0]), outputMuted: false });
  return 'ok';
}`;

/**
 * Opening an address without the launcher the first method uses (`open`,
 * `Start-Process`, `xdg-open`). Only http and https, checked again here.
 */
export function openUrlAlternate(platform: AltPlatform, url: string): AltCommand | null {
  if (!/^https?:\/\//i.test(url)) return null;
  if (platform === 'darwin') return { file: '/usr/bin/osascript', args: ['-e', MAC_OPEN_LOCATION, url] };
  if (platform === 'win32') return { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] };
  return { file: 'gio', args: ['open', url] };
}

/**
 * Setting the output volume another way: on macOS through JavaScript for
 * Automation (the first method is AppleScript; both end in the same system
 * call, so this mostly covers a script that failed to run, not a device that
 * refuses), on Linux through PipeWire's own tool where `pactl` is missing.
 * Windows has no second command and answers null.
 */
export function setVolumeAlternate(platform: AltPlatform, level: number): AltCommand | null {
  if (!Number.isFinite(level)) return null;
  const n = Math.max(0, Math.min(100, Math.round(level)));
  if (platform === 'darwin') return { file: '/usr/bin/osascript', args: ['-l', 'JavaScript', '-e', MAC_SET_VOLUME, String(n)] };
  if (platform === 'linux') return { file: 'wpctl', args: ['set-volume', '@DEFAULT_AUDIO_SINK@', `${n}%`] };
  return null;
}
