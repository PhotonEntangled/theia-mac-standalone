/**
 * First-run state and the catalogue of apps Jarvis suggests connecting.
 *
 * The first-run experience plays before sign-in on a fresh install. Machines
 * that were set up under the old wizard (or have any saved settings) are
 * treated as done, so existing users are never sent back through the tour.
 */

import { loadServerSettings } from './serverSettings';

export const FIRST_RUN_DONE_KEY = 'jarvis_first_run_done';
/** Written by the wizard this replaced; still honoured. */
const LEGACY_DONE_KEY = 'jarvis_onboarding_done';

/** Settings → "Replay" fires this. */
export const SHOW_ONBOARDING_EVENT = 'jarvis:show-onboarding';
/** Fired when an app finishes connecting, so the HUD can play the install popup. */
export const MODULE_INSTALLED_EVENT = 'jarvis:module-installed';

export interface ModuleInstalledDetail {
  slug: string;
  name: string;
  logo?: string | null;
}

export async function isFirstRunPending(): Promise<boolean> {
  try {
    if (localStorage.getItem(FIRST_RUN_DONE_KEY) || localStorage.getItem(LEGACY_DONE_KEY)) return false;
    if (localStorage.getItem('jarvis_settings')) return false;
  } catch {
    return false;
  }
  try {
    // An existing account on a fresh install has its settings on the local server.
    const server = await Promise.race([
      loadServerSettings(),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
    ]);
    if (server && (server as Record<string, unknown>).jarvis_settings) {
      markFirstRunDone();
      return false;
    }
  } catch {
    // No local server answer: a fresh machine is the likelier case.
  }
  return true;
}

export function markFirstRunDone() {
  try {
    localStorage.setItem(FIRST_RUN_DONE_KEY, '1');
    localStorage.setItem(LEGACY_DONE_KEY, '1');
  } catch {
    /* private mode — the tour simply shows again */
  }
}

export interface SuiteApp {
  slug: string;
  name: string;
  /** What Jarvis gains, in one line. */
  power: string;
  /** Something to say once it is connected. */
  example: string;
  /** Short abilities listed in the install popup. */
  abilities: string[];
  glyph: string;
  color: string;
  recommended?: boolean;
}

/**
 * The apps worth connecting first, in order. The top three are the ones that
 * change day-to-day use the most: inbox, schedule, team chat.
 */
export const SUITE_APPS: SuiteApp[] = [
  {
    slug: 'gmail',
    name: 'Gmail',
    power: 'Reads, drafts and sends your email',
    example: '“Jarvis, anything urgent in my inbox?”',
    abilities: ['Search and read mail', 'Draft replies', 'Send on your say-so'],
    glyph: 'M',
    color: '#ea4335',
    recommended: true,
  },
  {
    slug: 'googlecalendar',
    name: 'Google Calendar',
    power: 'Knows your day and books meetings',
    example: '“What’s on my schedule tomorrow?”',
    abilities: ['Read your agenda', 'Create events', 'Brief you each morning'],
    glyph: '31',
    color: '#4285f4',
    recommended: true,
  },
  {
    slug: 'slack',
    name: 'Slack',
    power: 'Messages your team for you',
    example: '“Tell the team I’m running ten minutes late.”',
    abilities: ['Read channels', 'Send messages', 'Summarise threads'],
    glyph: '#',
    color: '#e01e5a',
    recommended: true,
  },
  {
    slug: 'notion',
    name: 'Notion',
    power: 'Finds and writes your notes',
    example: '“Add this to my project notes.”',
    abilities: ['Search pages', 'Create pages', 'Update databases'],
    glyph: 'N',
    color: '#e5e7eb',
  },
  {
    slug: 'github',
    name: 'GitHub',
    power: 'Watches your repos and issues',
    example: '“Any new issues on my repo?”',
    abilities: ['List issues and PRs', 'Open issues', 'Review activity'],
    glyph: 'GH',
    color: '#a78bfa',
  },
  {
    slug: 'googledrive',
    name: 'Google Drive',
    power: 'Finds any file in seconds',
    example: '“Open the latest pitch deck.”',
    abilities: ['Search files', 'Open documents', 'Share links'],
    glyph: 'Dr',
    color: '#34a853',
  },
];

/** Built in from the start; shown as the modules already in the suite. */
export const CORE_MODULES = [
  { id: 'voice', name: 'Voice', glyph: 'mic' },
  { id: 'hud', name: 'HUD', glyph: 'grid' },
  { id: 'computer', name: 'Computer control', glyph: 'cursor' },
  { id: 'web', name: 'Web search', glyph: 'globe' },
  { id: 'images', name: 'Image generation', glyph: 'spark' },
  { id: 'home', name: 'Smart home', glyph: 'home' },
] as const;

export function announceModuleInstalled(detail: ModuleInstalledDetail) {
  window.dispatchEvent(new CustomEvent<ModuleInstalledDetail>(MODULE_INSTALLED_EVENT, { detail }));
}
