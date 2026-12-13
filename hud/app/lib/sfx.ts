/**
 * Lightweight SFX player. Caches Audio objects so repeated calls don't
 * re-parse the file. Each call to play() interrupts the previous instance
 * of the same file so rapid clicks don't stack infinitely.
 *
 * Sounds come from the SoundMorph "Users of Tomorrow" pack: only ones you
 * thumbed up in the review tool, assigned using your notes and tags, kept at
 * their full length and loudness-matched (EBU R128) so no single cue jumps out.
 * Several names have more than one take; each play picks one at random (never
 * the same take twice in a row).
 */

const cache: Record<string, HTMLAudioElement> = {};

/** Counter to detect stale closures on rapid re-plays of the same cached Audio element. */
let rateGen = 0;

export type SFXName =
  // Original names — every existing call site keeps working.
  | 'intro_sfx'
  | 'intro2'
  | 'loading'
  | 'app_close'
  | 'error'
  | 'calculating'
  | 'notification'
  | 'sfx_settings_open'
  | 'switch_interface'
  | 'select'
  | 'click_sfx'
  | 'click'
  | 'select_confirm'
  | 'slide1'
  | 'slide2'
  | 'slide3'
  | 'jarvis_intro_preferences'
  // Jarvis activity
  | 'command'        // Jarvis starts doing something in the world
  | 'command_done'   // ...and it worked
  | 'command_fail'   // ...and it failed
  | 'app_open'       // opening an app / URL
  | 'denied'         // refused: interface locked / ability disabled
  | 'data'           // a quick lookup (time, memory, calendar list…)
  | 'hologram'       // a widget or panel materialises
  | 'glitch'         // the voice link dropped with an error
  | 'connected'      // voice link is live
  | 'power_up'       // connecting
  | 'power_down'     // conversation ended
  | 'alarm'          // timer finished
  | 'tick'           // one of several things opening in a row
  // Boot sequence
  | 'bass_swell'
  | 'boot_bed'
  | 'hud_chatter'
  | 'intro_space'
  | 'online';

const U = '/assets/SFX/uot/';
const takes = (base: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${U}${base}_${i + 1}.ogg`);

// Every file here is a sound you thumbed up in the review tool; the comments
// quote the note you left on it where there was one.
const FILE_MAP: Record<SFXName, string[]> = {
  click:             takes('click', 2),            // Solo Beeps 11 "great simple sound for almost any click", Solo Beeps 54
  click_sfx:         takes('click_sfx', 3),        // Little Tech 01 / 09 / 14
  select:            takes('select', 2),           // Subtle Select 04 / 11
  select_confirm:    takes('select_confirm', 3),   // Confirm Glass 05 "really like this confirm", Subtle Confirm Simple 01 / 02
  sfx_settings_open: takes('panel_open', 2),       // Subtle Back 09 "open an app", Subtle Open 03
  app_open:          takes('app_open', 2),         // Subtle Back 07 "open an app", Subtle Open 01 "opening something"
  app_close:         takes('app_close', 2),        // Subtle Close 11 "good close app", Pause Interface 05
  switch_interface:  takes('switch', 2),           // Ship Set Tab 02 / 03
  notification:      takes('notification', 2),     // HUD Activate Screen 04, Slight Distort 07
  error:             takes('error', 2),            // Solo Beeps 45 "good error beep", HUD Confirm Denied
  command_fail:      takes('error', 2),
  denied:            [`${U}denied.ogg`],           // Ship Set Cancel 01
  calculating:       takes('calculating', 2),      // Calculations Spaced 01 / Solo Beeps 04 "calculating sounds"
  loading:           [`${U}loading.ogg`],          // Calculations Spaced 04 "amazing for anything calculating or loading"
  command:           takes('command', 4),          // Beep N Glitch 08 / 12 / 16 / 21
  command_done:      takes('command_done', 2),     // HUD Confirm Screens 04 / 03
  data:              takes('data', 2),             // Solo Beeps 55 / 02
  hologram:          takes('hologram', 3),         // Screens 10 / 11 / 02
  glitch:            takes('error', 2),
  connected:         [`${U}connected.ogg`],        // Solo Beeps 59 (tagged Voice connect)
  power_down:        [`${U}power_down.ogg`],       // Solo Beeps 58 (tagged Voice disconnect)
  power_up:          [`${U}power_up.ogg`],         // Subtle Powerup 07
  alarm:             [`${U}alarm.ogg`],            // Alarm Loops 17
  intro_sfx:         takes('intro_sfx', 2),        // Subtle Denied 13 / 10 "very good universal intro sound"
  tick:              [`${U}tick.ogg`],             // Solo Beeps 01 "repeated 3-5 times for opening multiple things"
  slide1:            [`${U}tick.ogg`],
  slide2:            [`${U}tick.ogg`],
  slide3:            [`${U}tick.ogg`],
  jarvis_intro_preferences: ['/assets/SFX/intro/jarvis-importing-all-preferences-from-home-inte.mp3'],

  intro2:            [`${U}intro2.ogg`],           // the boot hit from the intro you liked
  bass_swell:        [`${U}bass_swell.ogg`],
  boot_bed:          [`${U}boot_bed.ogg`],         // Ambiance Ship Loops 04 (tagged Intro / boot)
  hud_chatter:       [`${U}hud_chatter.ogg`],      // HUD Confirm A Hud 01 "good random chatter for an intro"
  intro_space:       [`${U}intro_space.ogg`],      // Confirm In Space 03 "good for intro"
  online:            [`${U}online.ogg`],           // Subtle Denied 13 over a soft bass
};

const SLIDE_SFX: SFXName[] = ['slide1', 'slide2', 'slide3'];

const lastTake: Partial<Record<SFXName, number>> = {};
const lastPlayedAt: Partial<Record<SFXName, number>> = {};

/** Picks a take for `name`, avoiding the one played last time. */
function pickFile(name: SFXName): string {
  const files = FILE_MAP[name];
  if (files.length === 1) return files[0];
  let i = Math.floor(Math.random() * files.length);
  if (i === lastTake[name]) i = (i + 1) % files.length;
  lastTake[name] = i;
  return files[i];
}

export function sfx(name: SFXName, volume = 1, rate = 1): void {
  if (typeof window === 'undefined') return;
  try {
    // Two identical cues inside a few frames (e.g. parallel tool calls) read
    // as one louder, phasey sound — drop the duplicate.
    const now = performance.now();
    if (now - (lastPlayedAt[name] ?? -1e9) < 60) return;
    lastPlayedAt[name] = now;

    const file = pickFile(name);
    let audio = cache[file];
    if (!audio) {
      audio = new Audio(file);
      cache[file] = audio;
    }
    audio.volume = Math.max(0, Math.min(1, volume));
    audio.currentTime = 0;
    audio.playbackRate = rate;
    const thisGen = ++rateGen;
    audio.dataset['rateGen'] = String(thisGen);
    void audio.play().then(() => {
      // Stale — a newer call has taken over the shared Audio element
      if (audio.dataset['rateGen'] !== String(thisGen)) return;
      // Re-assert after play() resolves — beats the Chromium quirk
      // where seeking or ended-state can silently reset playbackRate to 1.0
      if (audio.playbackRate !== rate) {
        audio.playbackRate = rate;
      }
    }).catch(() => { /* user hasn't interacted yet — silent fail */ });
  } catch {
    // Non-critical — never throw
  }
}

/**
 * Play a random slide sound — used for widget fly-out animations.
 *
 * The rate is worth passing when several fire in a row: a handful of files
 * repeat audibly, and a little pitch drift hides it.
 */
export function sfxSlide(volume = 1, rate = 1): void {
  const pick = SLIDE_SFX[Math.floor(Math.random() * SLIDE_SFX.length)];
  sfx(pick, volume, rate);
}

/** Play an SFX and resolve when it finishes (fresh Audio instance — safe for voice lines). */
export function playSfxAwait(name: SFXName, volume = 1): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  return new Promise((resolve) => {
    try {
      const audio = new Audio(pickFile(name));
      audio.volume = Math.max(0, Math.min(1, volume));
      const done = () => {
        audio.removeEventListener('ended', done);
        audio.removeEventListener('error', done);
        resolve();
      };
      audio.addEventListener('ended', done);
      audio.addEventListener('error', done);
      void audio.play().catch(() => resolve());
    } catch {
      resolve();
    }
  });
}

export function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

// ── Voice-command cues ──────────────────────────────────────────────────────
//
// Every tool Jarvis calls gets a cue when it starts, and a second one if it
// fails. Successful actions that change something also get a short confirm;
// lookups and UI moves don't, since Jarvis is about to say the answer anyway
// and a second beep would just talk over him.

type CommandKind = 'ui' | 'visual' | 'render' | 'open' | 'lookup' | 'task' | 'action' | 'silent';

const COMMAND_KIND: Record<string, CommandKind> = {
  // Moves around the interface
  navigate_to_page: 'ui', fullscreen: 'ui', desktop_mode: 'ui', ambient_mode: 'ui',
  set_theme: 'ui', set_persona: 'ui', hud_layout: 'ui',
  // Puts something on screen
  show_widget: 'visual', control_hud: 'visual', add_home_widget: 'visual', present: 'visual',
  show_image: 'visual', show_hud_text: 'visual', xray: 'visual', open_pdf: 'visual', map_command: 'visual',
  // Builds something visual and makes you wait for it
  build_widget: 'render', image_generation: 'render',
  // Opens an app or page
  open_application: 'open', open_url: 'open', open_terminal: 'open',
  // Reads something and reports back
  get_time: 'lookup', get_date: 'lookup', get_battery_level: 'lookup', get_location: 'lookup',
  get_now_playing: 'lookup', recall: 'lookup', list_calendar_events: 'lookup', list_app_skills: 'lookup',
  search_email: 'lookup', read_email: 'lookup', find_applications: 'lookup', find_datasheet: 'lookup',
  web_search: 'lookup', briefing: 'lookup',
  // Longer jobs Jarvis works through
  computer_use: 'task', jarvis_execute_task: 'task', claude_agent: 'task', coding_agent: 'task', cad_agent: 'task', run_shell_command: 'task',
  compose_writing: 'task', run_skill: 'task', app_skill: 'task', run_automation: 'task',
  // Has its own sound (lock screen / hang-up)
  lock_interface: 'silent', jarvis_disconnect: 'silent',
};

const START_CUE: Record<CommandKind, SFXName | null> = {
  ui: 'switch_interface',
  visual: 'hologram',
  render: 'command',
  open: 'app_open',
  lookup: 'data',
  task: 'command',
  action: 'command',
  silent: null,
};

/** While these run, a quiet background loop plays ("calculating / loading" and "rendering widgets while it waits"). */
const WAIT_LOOP: Partial<Record<CommandKind, LoopName>> = {
  task: 'loop_working',
  render: 'loop_rendering',
};

/** Anything not listed (smart home, printers, music, email, timers…) is an action. */
function commandKind(fnName: string): CommandKind {
  return COMMAND_KIND[fnName] ?? 'action';
}

/**
 * Plays the start cue and, for long jobs, starts the waiting loop.
 * Call the returned function when the command finishes (it stops the loop).
 */
export function sfxCommandStart(fnName: string): () => void {
  const kind = commandKind(fnName);
  const cue = START_CUE[kind];
  if (cue) sfxActivity(cue, 0.8);
  const loop = WAIT_LOOP[kind];
  return loop ? sfxLoop(loop, 0.7, 500) : () => {};
}

export type CommandOutcome = 'ok' | 'failed' | 'denied';

export function sfxCommandResult(fnName: string, outcome: CommandOutcome): void {
  if (outcome === 'failed') { sfxActivity('command_fail', 0.8); return; }
  if (outcome === 'denied') { sfxActivity('denied', 0.8); return; }
  const kind = commandKind(fnName);
  if (kind === 'action' || kind === 'task' || kind === 'render') sfxActivity('command_done', 0.8);
}

let lastActivitySoundAt = -Infinity;

/** Agent bursts stay ambient: one shared cue every five seconds at most. */
export function sfxActivity(name: SFXName = 'command', volume = 0.4): void {
  const now = performance.now();
  if (now - lastActivitySoundAt < 5_000) return;
  lastActivitySoundAt = now;
  sfx(name, volume);
}

// ── Background loops ────────────────────────────────────────────────────────

export type LoopName = 'loop_working' | 'loop_rendering';

const LOOP_FILE: Record<LoopName, string> = {
  loop_working:   `${U}loop_working.ogg`,    // Calculations Spaced 04
  loop_rendering: `${U}loop_rendering.ogg`,  // Drone Console Room Droneloop 10
};

const loops: Partial<Record<LoopName, { audio: HTMLAudioElement; users: number; fade?: number; target: number }>> = {};

function fadeTo(l: { audio: HTMLAudioElement; fade?: number }, to: number, ms: number, then?: () => void) {
  if (l.fade) window.clearInterval(l.fade);
  const from = l.audio.volume, steps = Math.max(1, Math.round(ms / 30));
  let i = 0;
  l.fade = window.setInterval(() => {
    i++;
    l.audio.volume = Math.max(0, Math.min(1, from + (to - from) * (i / steps)));
    if (i >= steps) { window.clearInterval(l.fade); l.fade = undefined; then?.(); }
  }, 30);
}

/**
 * Starts (or joins) a looping background sound and returns its stop function.
 * `delayMs` keeps quick jobs silent: the loop only starts if the job is still
 * running after that long. Overlapping jobs share one loop.
 */
export function sfxLoop(name: LoopName, volume = 0.7, delayMs = 0): () => void {
  if (typeof window === 'undefined') return () => {};
  let started = false, stopped = false;
  const begin = () => {
    if (stopped) return;
    started = true;
    try {
      let l = loops[name];
      if (!l) {
        const audio = new Audio(LOOP_FILE[name]);
        audio.loop = true;
        audio.volume = 0;
        l = loops[name] = { audio, users: 0, target: volume };
      }
      l.users++;
      if (l.users === 1) {
        l.audio.currentTime = 0;
        void l.audio.play().catch(() => {});
        fadeTo(l, volume, 400);
      }
    } catch { /* non-critical */ }
  };
  const timer = delayMs > 0 ? window.setTimeout(begin, delayMs) : (begin(), 0);
  return () => {
    if (stopped) return;
    stopped = true;
    if (!started) { window.clearTimeout(timer); return; }
    const l = loops[name];
    if (!l) return;
    l.users = Math.max(0, l.users - 1);
    if (l.users === 0) fadeTo(l, 0, 500, () => { if (l.users === 0) l.audio.pause(); });
  };
}
