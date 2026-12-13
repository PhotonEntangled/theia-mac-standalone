/**
 * Jarvis pages and the URLs they live at.
 *
 * Navigation inside the app is still a client event (`jarvis:navigate`), but
 * each page also has a real path so a phone or projector can open
 * /homeassistant without clicking through the page menu.
 */

export type JarvisPage =
  | 'home'
  | 'news'
  | 'map'
  | 'calendar'
  | 'home-assistant'
  | '3d-printers'
  | 'music'
  | 'round-display'
  | 'manufacturing'
  | 'social'
  | 'audio-test'
  | 'automations'
  | 'youtube'
  | 'devices'
  | 'skills'
  | 'cnc'
  | 'projects'
  | 'message'
  | 'cockpit'
  | 'memory';

export const VALID_PAGES: JarvisPage[] = [
  'home',
  'news',
  'map',
  'calendar',
  'home-assistant',
  '3d-printers',
  'music',
  'round-display',
  'manufacturing',
  'social',
  'audio-test',
  'automations',
  'youtube',
  'devices',
  'skills',
  'cnc',
  'projects',
  'message',
  'cockpit',
  'memory',
];

/** Canonical path for each page. Home is `/`. */
export const PAGE_PATH: Record<JarvisPage, string> = {
  home: '/',
  news: '/news',
  map: '/map',
  calendar: '/calendar',
  'home-assistant': '/homeassistant',
  '3d-printers': '/printers',
  music: '/music',
  'round-display': '/round-display',
  manufacturing: '/manufacturing',
  social: '/social',
  'audio-test': '/audio-test',
  automations: '/automations',
  youtube: '/youtube',
  devices: '/devices',
  skills: '/skills',
  cnc: '/cnc',
  projects: '/projects',
  message: '/message',
  cockpit: '/cockpit',
  memory: '/memory',
};

/**
 * Extra slugs that resolve to a page. `/desktop-overlay` is a real Next route of
 * its own, so it is not listed.
 */
const SLUG_ALIASES: Record<string, JarvisPage> = {
  home: 'home',
  'home-assistant': 'home-assistant',
  '3d-printers': '3d-printers',
  printers: '3d-printers',
  round: 'round-display',
  messages: 'message',
  chat: 'message',
  tsf: 'cockpit',
  nerve: 'cockpit',
  factory: 'cockpit',
};

export function pageFromPath(pathname: string): JarvisPage | null {
  const slug = pathname.replace(/^\//, '').split('/')[0] ?? '';
  if (!slug) return 'home';
  if (SLUG_ALIASES[slug]) return SLUG_ALIASES[slug];
  const match = VALID_PAGES.find((page) => PAGE_PATH[page] === `/${slug}`);
  return match ?? null;
}

export function pathForPage(page: JarvisPage): string {
  return PAGE_PATH[page];
}

export function isPageSlug(slug: string): boolean {
  return pageFromPath(`/${slug}`) !== null;
}
