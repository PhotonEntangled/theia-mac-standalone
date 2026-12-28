import { NextRequest, NextResponse } from 'next/server';
import {
  buildArchitectureEdges,
  getArchitectureDocInfo,
  scanLocalArchitectureSubsystems,
  SLOT_IN_TEMPLATES,
  type ArchitectureSubsystem,
  type SystemArchitectureSnapshot,
} from '@/app/lib/server/architectureScanner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_ORIGIN = 'http://127.0.0.1:30190';

function aletheiaOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_ORIGIN;
}

function authHeaders(): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

const OFFLINE_SERVER_FALLBACKS: ArchitectureSubsystem[] = [
  {
    id: 'spine-api',
    name: 'Spine API & OpenAI Proxy',
    layer: 'spine',
    host: 'server',
    summary: 'Primary spine offline or unreachable.',
    plugInPoints: ['server/routes/aletheia-api.ts'],
    keyFiles: [],
    fileCount: 0,
    dependsOn: ['factory-pods', 'vault-graph', 'web-search'],
    recentCommits: [],
    headCommit: null,
    dirtyCount: 0,
    activePods: [],
    featureItems: [],
    health: 'offline',
  },
  {
    id: 'factory-pods',
    name: 'Factory Pods & Fast Verifier',
    layer: 'spine',
    host: 'server',
    summary: 'Kanban pods and fast verifier (offline).',
    plugInPoints: ['server/lib/kanban-verifier.ts'],
    keyFiles: [],
    fileCount: 0,
    dependsOn: ['worker-jail', 'studio-mirror'],
    recentCommits: [],
    headCommit: null,
    dirtyCount: 0,
    activePods: [],
    featureItems: [],
    health: 'offline',
  },
  {
    id: 'web-search',
    name: 'Self-Hosted Search & Reader',
    layer: 'spine',
    host: 'server',
    summary: 'SearXNG & parallel fallback (offline).',
    plugInPoints: ['server/lib/aletheia-tools.ts'],
    keyFiles: [],
    fileCount: 0,
    dependsOn: [],
    recentCommits: [],
    headCommit: null,
    dirtyCount: 0,
    activePods: [],
    featureItems: [],
    health: 'offline',
  },
  {
    id: 'worker-jail',
    name: 'Durable-Pi Worker & bwrap Jail',
    layer: 'execution-storage',
    host: 'server',
    summary: 'Sandboxed durable-pi runtime (offline).',
    plugInPoints: ['apps/dpi-backend/src/scoped-fs.ts'],
    keyFiles: [],
    fileCount: 0,
    dependsOn: ['studio-mirror', 'web-search'],
    recentCommits: [],
    headCommit: null,
    dirtyCount: 0,
    activePods: [],
    featureItems: [],
    health: 'offline',
  },
  {
    id: 'vault-graph',
    name: 'Vault, QMD, Code Graph & Feature Map',
    layer: 'execution-storage',
    host: 'server',
    summary: 'SQLite graphs + QMD (offline).',
    plugInPoints: ['server/lib/aletheia-code-graph.ts'],
    keyFiles: [],
    fileCount: 0,
    dependsOn: [],
    recentCommits: [],
    headCommit: null,
    dirtyCount: 0,
    activePods: [],
    featureItems: [],
    health: 'offline',
  },
  {
    id: 'studio-mirror',
    name: 'Kurzgesagt Studio Server Mirror',
    layer: 'execution-storage',
    host: 'server',
    summary: '/srv/aletheia/video mirror (offline).',
    plugInPoints: ['/srv/aletheia/video/out/review-notes/SozoProposalFilm.mp4.notes.summary.json'],
    keyFiles: [],
    fileCount: 0,
    dependsOn: [],
    recentCommits: [],
    headCommit: null,
    dirtyCount: 0,
    activePods: [],
    featureItems: [],
    health: 'offline',
  },
  {
    id: 'research-ingest',
    name: 'Research Ingest & Directive Compiler',
    layer: 'spine',
    host: 'server',
    summary: 'Discord official bot + clipboard parser & YouTube directive compiler (offline).',
    plugInPoints: ['server/routes/aletheia-research.ts', 'server/lib/discord-ingest.ts'],
    keyFiles: [],
    fileCount: 0,
    dependsOn: ['vault-graph'],
    recentCommits: [],
    headCommit: null,
    dirtyCount: 0,
    activePods: [],
    featureItems: [],
    health: 'offline',
  },
];

export async function GET(req: NextRequest) {
  const refresh = req.nextUrl.searchParams.get('refresh') === '1' || req.nextUrl.searchParams.get('refresh') === 'true';
  const localSubsystems = scanLocalArchitectureSubsystems(refresh);
  const docInfo = getArchitectureDocInfo();

  let serverSubsystems: ArchitectureSubsystem[] = OFFLINE_SERVER_FALLBACKS;
  let spineOnline = false;

  try {
    const res = await fetch(
      `${aletheiaOrigin()}/api/aletheia/architecture${refresh ? '?refresh=1' : ''}`,
      {
        headers: authHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (res.ok) {
      const json = (await res.json()) as { ok?: boolean; subsystems?: ArchitectureSubsystem[] };
      if (json.ok && Array.isArray(json.subsystems) && json.subsystems.length > 0) {
        serverSubsystems = json.subsystems;
        spineOnline = true;
      }
    }
  } catch {
    // Graceful degradation when spine is offline
  }

  const subsystems = [...localSubsystems, ...serverSubsystems];
  const payload: SystemArchitectureSnapshot = {
    ok: true,
    generatedAt: new Date().toISOString(),
    spineOnline,
    architectureDocPath: docInfo.path,
    architectureDocExists: docInfo.exists,
    subsystems,
    edges: buildArchitectureEdges(subsystems),
    slotInTemplates: SLOT_IN_TEMPLATES,
  };

  return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } });
}
