import fs from 'fs';
import path from 'path';
import {
  methodId,
  validateSkill,
  wilsonLowerBound,
  type Capability,
  type MethodStats,
  type SkillDefinition,
  type SkillPlatform,
} from '@/app/lib/skillsEngine/types';
import { BUILTIN_SKILLS } from './builtins';
import { skillsCloud } from './cloud';
import { engineState, knownBroken, localStats, statKey } from './runs';

/**
 * Built-in skills plus whatever the account server's registry has approved,
 * cached on disk so a restart or an offline day changes nothing.
 */

export const PLATFORM = process.platform as SkillPlatform;
const REFRESH_MS = 30 * 60 * 1000;
const cacheFile = () => path.join(process.env.JARVIS_DATA_DIR || process.cwd(), 'jarvis-skills-registry.json');

interface CommunityStat {
  method: string;
  app_identity: string | null;
  attempts: number;
  successes: number;
  failures: number;
  installations: number;
  confidence: number;
}

interface RegistryCache {
  platform: SkillPlatform;
  fetchedAt: string;
  skills: unknown[];
  preferences: { skill_slug: string; enabled: boolean }[];
  stats: CommunityStat[];
}

let cache: RegistryCache | null = null;
let lastAttempt = 0;
let lastError: string | null = null;
let refreshing: Promise<void> | null = null;

function loadCache(): RegistryCache | null {
  if (cache) return cache;
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFile(), 'utf8')) as RegistryCache;
    if (parsed.platform === PLATFORM) cache = parsed;
  } catch {
    // Never fetched yet.
  }
  return cache;
}

export function refreshRegistry(force = false): Promise<void> {
  if (refreshing) return refreshing;
  if (!force && Date.now() - lastAttempt < 60_000) return Promise.resolve();
  lastAttempt = Date.now();
  refreshing = (async () => {
    const result = await skillsCloud('/skills/registry', '/api/desktop/skills/registry', { platform: PLATFORM });
    if (!result.ok || !result.data || typeof result.data !== 'object') {
      lastError = result.error ?? `Registry unavailable (${result.status}).`;
      return;
    }
    const data = result.data as Partial<RegistryCache>;
    cache = {
      platform: PLATFORM,
      fetchedAt: new Date().toISOString(),
      skills: Array.isArray(data.skills) ? data.skills : [],
      preferences: Array.isArray(data.preferences) ? data.preferences : [],
      stats: Array.isArray(data.stats) ? data.stats : [],
    };
    lastError = null;
    try {
      fs.writeFileSync(cacheFile(), JSON.stringify(cache), { mode: 0o600 });
    } catch {
      // Memory copy still works.
    }
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

function maybeRefresh() {
  const c = loadCache();
  const age = c ? Date.now() - Date.parse(c.fetchedAt) : Infinity;
  if (age > REFRESH_MS) void refreshRegistry().catch(() => {});
}

export function registryStatus() {
  const c = loadCache();
  return { fetchedAt: c?.fetchedAt ?? null, error: lastError, remoteSkills: c?.skills.length ?? 0 };
}

/** Every skill this build can run, newest version per slug. Includes other platforms. */
export function allSkills(): SkillDefinition[] {
  maybeRefresh();
  const bySlug = new Map<string, SkillDefinition>();
  for (const s of BUILTIN_SKILLS) bySlug.set(s.slug, s);
  for (const raw of loadCache()?.skills ?? []) {
    const scope = (raw as { scope?: string }).scope === 'personal' ? 'personal' : 'community';
    const skill = validateSkill(raw, scope);
    // A row this build cannot fully validate is ignored, not partly used.
    if (!skill) continue;
    const existing = bySlug.get(skill.slug);
    if (!existing || skill.version >= existing.version) bySlug.set(skill.slug, skill);
  }
  return [...bySlug.values()];
}

export function isEnabled(slug: string): boolean {
  const local = engineState().enabled[slug];
  if (typeof local === 'boolean') return local;
  const remote = loadCache()?.preferences.find((p) => p.skill_slug === slug);
  return remote ? remote.enabled : true;
}

export function communityStats(method: string, app?: string): CommunityStat | undefined {
  const rows = loadCache()?.stats ?? [];
  return rows.find((r) => r.method === method && (app ? r.app_identity?.toLowerCase() === app.toLowerCase() : r.app_identity === null));
}

export interface RankedSkill {
  skill: SkillDefinition;
  method: string;
  confidence: number;
  skipReason?: string;
}

/**
 * Orders the compatible, enabled skills for a capability. Evidence about this
 * app on this machine counts most, then this machine in general, then other
 * installations. Without evidence the registry's own order stands.
 */
export function rankSkills(capability: Capability, appIdentity?: string): RankedSkill[] {
  const local = localStats();
  const pooled = (method: string) => {
    const parts: [MethodStats | CommunityStat | undefined, number][] = [
      [appIdentity ? local.get(statKey(method, appIdentity)) : undefined, 3],
      [local.get(statKey(method)), 1],
      [appIdentity ? communityStats(method, appIdentity) : undefined, 1],
      [communityStats(method), 0.5],
    ];
    let successes = 0;
    let attempts = 0;
    for (const [s, w] of parts) {
      if (!s) continue;
      successes += s.successes * w;
      attempts += s.attempts * w;
    }
    return { confidence: wilsonLowerBound(successes, attempts), attempts };
  };

  const ranked = allSkills()
    .filter((s) => s.capability === capability && s.platforms.includes(PLATFORM) && isEnabled(s.slug))
    .map((skill, order) => {
      const method = methodId(skill);
      const { confidence, attempts } = pooled(method);
      const broken = knownBroken(method, appIdentity);
      const crowd = appIdentity ? communityStats(method, appIdentity) : undefined;
      const crowdBroken = crowd && crowd.attempts >= 5 && crowd.successes === 0 ? 'fails for everyone with this app' : undefined;
      return { skill, method, confidence, attempts, order, skipReason: broken ?? crowdBroken ?? undefined };
    });

  ranked.sort((a, b) => {
    if (!!a.skipReason !== !!b.skipReason) return a.skipReason ? 1 : -1;
    if (a.attempts && b.attempts && Math.abs(a.confidence - b.confidence) > 0.05) return b.confidence - a.confidence;
    if (!!a.attempts !== !!b.attempts) {
      // A proven method beats an untried one only if it is actually reliable.
      const proven = a.attempts ? a : b;
      if (proven.confidence >= 0.5) return proven === a ? -1 : 1;
    }
    return a.order - b.order;
  });
  return ranked.map(({ skill, method, confidence, skipReason }) => ({ skill, method, confidence, skipReason }));
}
