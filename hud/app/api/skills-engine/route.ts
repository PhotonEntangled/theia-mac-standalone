import { NextRequest, NextResponse } from 'next/server';
import { methodId } from '@/app/lib/skillsEngine/types';
import { PLATFORM, allSkills, communityStats, isEnabled, refreshRegistry, registryStatus } from '@/app/lib/server/skillsEngine/registry';
import { engineState, localStats, recentRuns, saveState } from '@/app/lib/server/skillsEngine/runs';
import { flushUploads } from '@/app/lib/server/skillsEngine/engine';
import { skillsCloud } from '@/app/lib/server/skillsEngine/cloud';

/**
 * GET  /api/skills-engine  → everything the Skills page shows
 * POST /api/skills-engine  { action: "set_enabled", slug, enabled }
 *                          { action: "set_sharing", enabled }
 *                          { action: "refresh" }
 */

function snapshot() {
  const local = localStats();
  const state = engineState();
  const skills = allSkills()
    .map((s) => {
      const method = methodId(s);
      const mine = local.get(method);
      const crowd = communityStats(method);
      return {
        slug: s.slug,
        version: s.version,
        method,
        name: s.name,
        description: s.description,
        capability: s.capability,
        platforms: s.platforms,
        source: s.source,
        compatible: s.platforms.includes(PLATFORM),
        enabled: isEnabled(s.slug),
        local: mine ?? null,
        community: crowd
          ? { attempts: crowd.attempts, successes: crowd.successes, failures: crowd.failures, installations: crowd.installations, confidence: crowd.confidence }
          : null,
      };
    })
    .sort((a, b) => a.capability.localeCompare(b.capability) || a.slug.localeCompare(b.slug));

  const computerUse = local.get('computer_use') ?? null;
  return {
    platform: PLATFORM,
    sharing: state.shareRuns,
    pendingUploads: state.pending.length,
    registry: registryStatus(),
    skills,
    computerUse,
    recent: recentRuns(40),
  };
}

export async function GET() {
  return NextResponse.json(snapshot());
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { action?: string; slug?: string; enabled?: boolean };
  const state = engineState();

  if (body.action === 'set_enabled' && typeof body.slug === 'string' && typeof body.enabled === 'boolean') {
    if (!allSkills().some((s) => s.slug === body.slug)) {
      return NextResponse.json({ error: 'No such skill.' }, { status: 404 });
    }
    state.enabled[body.slug] = body.enabled;
    saveState();
    void skillsCloud('/skills/preferences', '/api/desktop/skills/preferences', { slug: body.slug, enabled: body.enabled }).catch(() => {});
    return NextResponse.json(snapshot());
  }

  if (body.action === 'set_sharing' && typeof body.enabled === 'boolean') {
    state.shareRuns = body.enabled;
    // Turning sharing off drops anything not yet sent.
    if (!body.enabled) state.pending = [];
    saveState();
    if (body.enabled) void flushUploads().catch(() => {});
    return NextResponse.json(snapshot());
  }

  if (body.action === 'refresh') {
    await refreshRegistry(true);
    return NextResponse.json(snapshot());
  }

  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
}
