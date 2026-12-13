import { NextRequest, NextResponse } from 'next/server';
import { CONFIDENT_MATCH, rankApps } from '@/app/lib/appMatch';
import { findRunning, launchApp, listInstalledApps } from '@/app/lib/server/installedApps';

/**
 * GET  /api/apps?q=bamboo  → installed apps ranked against what the user said
 * GET  /api/apps           → every installed app name
 * POST /api/apps {name}    → open the best match, and report exactly what ran
 */

const FALLBACK_SETTLE_MS = 2000;

function summarize(apps: { name: string; score?: number }[]) {
  return apps.map((a) => (a.score === undefined ? a.name : { name: a.name, score: Math.round(a.score * 100) / 100 }));
}

export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get('q') ?? '').trim();
  const fresh = req.nextUrl.searchParams.get('refresh') === '1';
  try {
    const apps = await listInstalledApps(fresh);
    if (!q) {
      const names = [...new Set(apps.map((a) => a.name))].sort((a, b) => a.localeCompare(b));
      return NextResponse.json({ platform: process.platform, total: names.length, apps: names.slice(0, 600) });
    }
    const matches = rankApps(q, apps, 10);
    return NextResponse.json({
      platform: process.platform,
      query: q,
      total: apps.length,
      matches: summarize(matches),
      confident: (matches[0]?.score ?? 0) >= CONFIDENT_MATCH,
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  // Launches an app on this computer: this machine only.
  const refused = (await import('@/app/lib/server/localOnly')).refuseNonLocal(req, true);
  if (refused) return refused;
  let name = '';
  try {
    const body = (await req.json()) as { name?: string };
    name = (body.name ?? '').trim();
  } catch {
    // Handled below.
  }
  if (!name) return NextResponse.json({ error: 'Say which application to open.' }, { status: 400 });

  try {
    let apps = await listInstalledApps();
    let matches = rankApps(name, apps, 6);
    // Just installed? The cached list may predate it.
    if ((matches[0]?.score ?? 0) < CONFIDENT_MATCH) {
      apps = await listInstalledApps(true);
      matches = rankApps(name, apps, 6);
    }

    const top = matches[0];
    if (!top || top.score < CONFIDENT_MATCH) {
      return NextResponse.json({
        success: false,
        opened: false,
        platform: process.platform,
        query: name,
        reason: top
          ? `No installed app is a confident match for "${name}". Closest: ${matches.map((m) => m.name).join(', ')}.`
          : `Nothing installed resembles "${name}" (searched ${apps.length} apps).`,
        candidates: summarize(matches),
        attempts: [],
      });
    }

    // Answer as soon as the launch command returns: anything slower than the
    // agent's 3s soft timeout makes it speak a filler ("One moment") first.
    const attempts = await launchApp(top);
    let launched = attempts.some((a) => a.exitCode === 0 && !a.unverified);
    let running: string[] = [];
    // The explorer.exe fallback's exit code means nothing, so only that path
    // waits to see whether the app actually appeared.
    if (!launched && attempts.some((a) => a.unverified)) {
      await new Promise((r) => setTimeout(r, FALLBACK_SETTLE_MS));
      running = await findRunning(top);
      launched = running.length > 0;
    }

    return NextResponse.json({
      success: launched,
      opened: launched,
      platform: process.platform,
      query: name,
      app: top.name,
      matchScore: Math.round(top.score * 100) / 100,
      target: top.target,
      ...(running.length ? { running } : {}),
      note: launched
        ? `${top.name} is starting. Tell the user you are opening it; do not claim it is already open and running.`
        : `Every launch attempt failed; see attempts for the exact output.`,
      alternatives: summarize(matches.slice(1, 4)),
      attempts,
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err), query: name }, { status: 500 });
  }
}
