import { validateSkill, type SkillDefinition } from '@/app/lib/skillsEngine/types';

/**
 * The seed procedures. The first method of each capability is identical to
 * the one in the account server's migration; the second methods added for A61
 * (`close_app.apple_event`, `arrange_windows.app_scripting`,
 * `switch_monitor.app_scripting`, `open_url.open_location`,
 * `set_volume.second_tool`) exist only here, and each sits after its first
 * method, the order an untried method is ranked in. They ship with the app so the engine works offline and before
 * the registry has ever been fetched; a newer approved version from the
 * registry replaces one of these by slug.
 */
const RAW = [
  {
    slug: 'launch_app.default',
    version: 1,
    capability: 'launch_app',
    name: 'Open an app',
    description: "Opens the installed app through the operating system's own launcher.",
    platforms: ['darwin', 'win32', 'linux'],
    parameters: [{ name: 'app', type: 'app', required: true }],
    steps: [
      { tool: 'resolve_app', param: 'app' },
      { tool: 'launch_app', param: 'app', via: 'default' },
    ],
    verification: { check: 'app_running', param: 'app' },
  },
  {
    slug: 'launch_app.alternate',
    version: 1,
    capability: 'launch_app',
    name: 'Open an app another way',
    description: 'Opens the app by bundle identifier (macOS), through Explorer (Windows) or xdg-open (Linux).',
    platforms: ['darwin', 'win32', 'linux'],
    parameters: [{ name: 'app', type: 'app', required: true }],
    steps: [
      { tool: 'resolve_app', param: 'app' },
      { tool: 'launch_app', param: 'app', via: 'alternate' },
    ],
    verification: { check: 'app_running', param: 'app' },
  },
  {
    slug: 'close_app.graceful',
    version: 1,
    capability: 'close_app',
    name: 'Close an app',
    description: 'Asks the app to quit normally, so it can save or prompt about unsaved work.',
    platforms: ['darwin', 'win32', 'linux'],
    parameters: [{ name: 'app', type: 'app', required: true }],
    steps: [
      { tool: 'resolve_app', param: 'app' },
      { tool: 'quit_app', param: 'app' },
    ],
    verification: { check: 'app_closed', param: 'app' },
  },
  {
    slug: 'close_app.apple_event',
    version: 1,
    capability: 'close_app',
    name: 'Close an app another way',
    description: 'Sends the app a quit request by Apple Event, addressed by bundle identifier. It can still save or prompt about unsaved work.',
    platforms: ['darwin'],
    parameters: [{ name: 'app', type: 'app', required: true }],
    steps: [
      { tool: 'resolve_app', param: 'app' },
      { tool: 'quit_app', param: 'app', via: 'alternate' },
    ],
    verification: { check: 'app_closed', param: 'app' },
  },
  {
    slug: 'focus_app.activate',
    version: 1,
    capability: 'focus_app',
    name: 'Switch to an app',
    description: "Brings a running app's window to the front.",
    platforms: ['darwin', 'win32', 'linux'],
    parameters: [{ name: 'app', type: 'app', required: true }],
    steps: [
      { tool: 'resolve_app', param: 'app' },
      { tool: 'activate_app', param: 'app' },
    ],
    verification: { check: 'app_frontmost', param: 'app' },
  },
  {
    slug: 'focus_app.reopen',
    version: 1,
    capability: 'focus_app',
    name: 'Switch to an app by reopening it',
    description: 'Asks the launcher to open the app, which on macOS brings an already-running app forward.',
    platforms: ['darwin'],
    parameters: [{ name: 'app', type: 'app', required: true }],
    steps: [
      { tool: 'resolve_app', param: 'app' },
      { tool: 'launch_app', param: 'app', via: 'default' },
    ],
    verification: { check: 'app_frontmost', param: 'app' },
  },
  {
    slug: 'arrange_windows.side_by_side',
    version: 1,
    capability: 'arrange_windows',
    name: 'Split screen',
    description: "Places two apps' windows side by side on the main display.",
    platforms: ['darwin', 'win32'],
    parameters: [
      { name: 'app', type: 'app', required: true },
      { name: 'second_app', type: 'app', required: true },
    ],
    steps: [
      { tool: 'resolve_app', param: 'app' },
      { tool: 'resolve_app', param: 'second_app' },
      { tool: 'tile_windows', left: 'app', right: 'second_app' },
    ],
    verification: { check: 'windows_side_by_side', left: 'app', right: 'second_app' },
  },
  {
    slug: 'arrange_windows.app_scripting',
    version: 1,
    capability: 'arrange_windows',
    name: 'Split screen another way',
    description: "Places two apps' windows side by side by asking each app to move its own front window.",
    platforms: ['darwin'],
    parameters: [
      { name: 'app', type: 'app', required: true },
      { name: 'second_app', type: 'app', required: true },
    ],
    steps: [
      { tool: 'resolve_app', param: 'app' },
      { tool: 'resolve_app', param: 'second_app' },
      { tool: 'tile_windows', left: 'app', right: 'second_app', via: 'alternate' },
    ],
    verification: { check: 'windows_side_by_side', left: 'app', right: 'second_app' },
  },
  {
    slug: 'switch_monitor.move_window',
    version: 1,
    capability: 'switch_monitor',
    name: 'Move a window to another display',
    description: "Moves an app's front window to the next or a numbered display.",
    platforms: ['darwin', 'win32'],
    parameters: [
      { name: 'app', type: 'app', required: true },
      { name: 'display', type: 'display', required: false },
    ],
    steps: [
      { tool: 'resolve_app', param: 'app' },
      { tool: 'move_to_display', param: 'app', display: 'display' },
    ],
    verification: { check: 'window_on_display', param: 'app', display: 'display' },
  },
  {
    slug: 'switch_monitor.app_scripting',
    version: 1,
    capability: 'switch_monitor',
    name: 'Move a window to another display another way',
    description: 'Moves the front window to the next or a numbered display by asking the app to move it.',
    platforms: ['darwin'],
    parameters: [
      { name: 'app', type: 'app', required: true },
      { name: 'display', type: 'display', required: false },
    ],
    steps: [
      { tool: 'resolve_app', param: 'app' },
      { tool: 'move_to_display', param: 'app', display: 'display', via: 'alternate' },
    ],
    verification: { check: 'window_on_display', param: 'app', display: 'display' },
  },
  {
    slug: 'open_url.default_browser',
    version: 1,
    capability: 'open_url',
    name: 'Open a website',
    description: 'Opens an http or https address in the default browser.',
    platforms: ['darwin', 'win32', 'linux'],
    parameters: [{ name: 'url', type: 'url', required: true }],
    steps: [{ tool: 'open_url', param: 'url' }],
    verification: { check: 'browser_frontmost' },
  },
  {
    slug: 'open_url.open_location',
    version: 1,
    capability: 'open_url',
    name: 'Open a website another way',
    description: "Opens the address through 'open location' (macOS), the URL handler (Windows) or gio (Linux).",
    platforms: ['darwin', 'win32', 'linux'],
    parameters: [{ name: 'url', type: 'url', required: true }],
    steps: [{ tool: 'open_url', param: 'url', via: 'alternate' }],
    verification: { check: 'browser_frontmost' },
  },
  {
    slug: 'locate_file.search',
    version: 1,
    capability: 'locate_file',
    name: 'Find a file',
    description: "Searches the user's own folders by file name and lists the matches.",
    platforms: ['darwin', 'win32', 'linux'],
    parameters: [{ name: 'query', type: 'text', required: true }],
    steps: [{ tool: 'search_files', param: 'query', limit: 10 }],
    verification: { check: 'files_found' },
  },
  {
    slug: 'set_volume.system',
    version: 1,
    capability: 'set_volume',
    name: 'Set the volume',
    description: 'Sets the system output volume to a percentage.',
    platforms: ['darwin', 'win32', 'linux'],
    parameters: [{ name: 'level', type: 'number', required: true, min: 0, max: 100 }],
    steps: [{ tool: 'set_volume', param: 'level' }],
    verification: { check: 'volume_is', param: 'level' },
  },
  {
    slug: 'set_volume.second_tool',
    version: 1,
    capability: 'set_volume',
    name: 'Set the volume another way',
    description: 'Sets the output volume through JavaScript for Automation (macOS) or wpctl (Linux).',
    platforms: ['darwin', 'linux'],
    parameters: [{ name: 'level', type: 'number', required: true, min: 0, max: 100 }],
    steps: [{ tool: 'set_volume', param: 'level', via: 'alternate' }],
    verification: { check: 'volume_is', param: 'level' },
  },
];

export const BUILTIN_SKILLS: SkillDefinition[] = RAW.map((raw) => {
  const skill = validateSkill(raw, 'builtin');
  if (!skill) throw new Error(`Built-in skill ${raw.slug} is invalid`);
  return skill;
});
