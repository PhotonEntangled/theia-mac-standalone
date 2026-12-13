/**
 * Fuzzy matching between what the user said and the apps actually installed.
 *
 * Speech-to-text hears names, not spellings: "Bamboo Studio" for BambuStudio,
 * "mine craft" for Minecraft Launcher, "VS code" for Visual Studio Code. So
 * names are compared with spaces and punctuation removed, scored on spelling
 * distance, and allowed to match the start of a longer name.
 */

export type InstalledApp = {
  name: string;
  /** Windows: AppUserModelID or shortcut path. macOS: .app path. Linux: .desktop path. */
  target: string;
  kind: 'appx' | 'shortcut' | 'bundle' | 'desktop';
};

export type AppMatch = InstalledApp & { score: number };

/** Spoken names that share no spelling with the real one. */
const ALIASES: Record<string, string[]> = {
  vscode: ['visualstudiocode', 'code'],
  vs: ['visualstudiocode'],
  code: ['visualstudiocode'],
  chrome: ['googlechrome'],
  word: ['microsoftword'],
  excel: ['microsoftexcel'],
  powerpoint: ['microsoftpowerpoint'],
  outlook: ['microsoftoutlook', 'outlooknew'],
  teams: ['microsoftteams'],
  edge: ['microsoftedge'],
  explorer: ['fileexplorer'],
  files: ['fileexplorer', 'finder'],
  settings: ['settings', 'systemsettings', 'systempreferences'],
  terminal: ['terminal', 'windowsterminal', 'iterm'],
  cmd: ['commandprompt'],
  bambu: ['bambustudio'],
  bamboo: ['bambustudio'],
  bamboostudio: ['bambustudio'],
  orca: ['orcaslicer'],
  prusa: ['prusaslicer'],
  fusion: ['autodeskfusion', 'fusion360'],
  fusion360: ['autodeskfusion', 'fusion360'],
  steam: ['steam'],
  minecraft: ['minecraftlauncher', 'minecraft'],
};

/** Words people add that are not part of the name. */
const FILLER = /\b(the|my|app|application|program|please|for me)\b/g;

export function normalize(name: string): string {
  return name
    .toLowerCase()
    .replace(/\.(app|exe|lnk|desktop)$/i, '')
    .replace(/[^a-z0-9]+/g, '');
}

function spokenNormalize(query: string): string {
  return normalize(query.toLowerCase().replace(FILLER, ' '));
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = curr;
  }
  return prev[b.length];
}

function similarity(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  return longest ? 1 - levenshtein(a, b) / longest : 0;
}

function initials(name: string): string {
  return name
    .split(/[^A-Za-z0-9]+|(?<=[a-z])(?=[A-Z])/)
    .filter(Boolean)
    .map((w) => w[0].toLowerCase())
    .join('');
}

/** 0–1, how likely `app` is what was meant by `query`. */
export function scoreApp(query: string, app: InstalledApp): number {
  const q = spokenNormalize(query);
  const name = normalize(app.name);
  if (!q || !name) return 0;
  if (q === name) return 1;

  let best = 0;
  const bump = (s: number) => {
    if (s > best) best = s;
  };

  for (const alias of ALIASES[q] ?? []) {
    if (name === alias) bump(0.97);
    else if (name.startsWith(alias)) bump(0.93);
  }

  // "minecraft" → "Minecraft Launcher", "bambu" → "BambuStudio"
  if (name.startsWith(q)) bump(0.9 + 0.05 * (q.length / name.length));
  else if (q.length >= 3 && name.includes(q)) bump(0.82 + 0.05 * (q.length / name.length));
  // The query has extra words: confident only when the extra is small, so
  // "notepad plus plus" does not open plain Notepad.
  if (name.length >= 4 && q.includes(name)) bump(0.55 + 0.35 * (name.length / q.length));

  // Whole words in common: "fusion 360" → "Autodesk Fusion"
  const queryWords = query.toLowerCase().replace(FILLER, ' ').split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  const nameWords = new Set(app.name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  if (queryWords.length) {
    const shared = queryWords.filter((w) => nameWords.has(w)).length;
    if (shared) bump(0.6 + 0.25 * (shared / queryWords.length) + (shared === queryWords.length ? 0.1 : 0));
  }

  // Misheard spellings: "bamboostudio" vs "bambustudio"
  bump(similarity(q, name));
  // Misheard prefix of a longer name: "minecraf" vs "minecraftlauncher"
  if (name.length > q.length) bump(similarity(q, name.slice(0, q.length)) * 0.9);

  // "vsc" → "Visual Studio Code"
  const init = initials(app.name);
  if (q.length >= 2 && init.length >= 2 && init === q) bump(0.88);

  // Start-menu clutter that shares the app's name.
  if (!/uninstall|readme|help|manual|website|release notes/.test(q) && /uninstall|readme|help|manual|website|release notes/i.test(app.name)) {
    best *= 0.6;
  }
  return best;
}

/** Best matches first. Ties go to the shorter (more canonical) name. */
export function rankApps(query: string, apps: InstalledApp[], limit = 8): AppMatch[] {
  return apps
    .map((app) => ({ ...app, score: scoreApp(query, app) }))
    .filter((m) => m.score > 0.45)
    .sort((a, b) => b.score - a.score || a.name.length - b.name.length)
    .slice(0, limit);
}

/** Good enough to launch without asking. */
export const CONFIDENT_MATCH = 0.78;
