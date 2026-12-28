import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readNotes, STUDIO_ROOT } from './kurzgesagtStudio';

export type ArchitectureLayer = 'interface' | 'local-engine' | 'spine' | 'execution-storage';

export interface ArchFileProbe {
  path: string;
  exists: boolean;
  bytes?: number;
}

export interface ArchCommitEntry {
  hash: string;
  date: string;
  subject: string;
}

export interface ArchActivePodRef {
  podId: string;
  title: string;
  mode: string;
  status: string;
}

export interface ArchitectureSubsystem {
  id: string;
  name: string;
  layer: ArchitectureLayer;
  host: 'local' | 'server';
  summary: string;
  plugInPoints: string[];
  keyFiles: ArchFileProbe[];
  fileCount: number;
  dependsOn: string[];
  recentCommits: ArchCommitEntry[];
  headCommit: string | null;
  dirtyCount: number;
  activePods: ArchActivePodRef[];
  featureItems: Array<{ id: string; code: string; title: string; status: string; effort: number; value: number }>;
  health: 'online' | 'degraded' | 'offline';
  meta?: Record<string, string | number | boolean>;
}

export interface ArchitectureEdge {
  from: string;
  to: string;
  kind: 'import' | 'service';
}

export interface SlotInTemplate {
  id: string;
  label: string;
  summary: string;
  targetSubsystems: string[];
  exactFiles: string[];
  podMode: 'dark-factory' | 'kurzgesagt' | 'debby' | 'nz-tradies';
  goalTemplate: string;
}

export interface SystemArchitectureSnapshot {
  ok: true;
  generatedAt: string;
  spineOnline: boolean;
  architectureDocPath: string;
  architectureDocExists: boolean;
  subsystems: ArchitectureSubsystem[];
  edges: ArchitectureEdge[];
  slotInTemplates: SlotInTemplate[];
}

const HUD_ROOT = process.cwd();
const ARCH_DOC_PATH = path.resolve(HUD_ROOT, '..', 'ARCHITECTURE.md');
const CACHE_TTL_MS = 15_000;
let cachedLocal: { ts: number; subsystems: ArchitectureSubsystem[] } | null = null;

interface LocalSubsystemSpec {
  id: string;
  name: string;
  layer: ArchitectureLayer;
  repoRoot: string;
  summary: string;
  plugInPoints: string[];
  keyFiles: string[];
  ownedDirs: string[];
  explicitDeps: string[];
}

const LOCAL_SPECS: LocalSubsystemSpec[] = [
  {
    id: 'hud-shell',
    name: 'Desktop HUD & Widgets',
    layer: 'interface',
    repoRoot: HUD_ROOT,
    summary: 'Next.js HUD shell, floating widgets (Agent Team, Studio, Paste Receiver), and live telemetry polls.',
    plugInPoints: [
      'app/components/HUD/HUDLayer.tsx',
      'app/components/HUD/widgets/*',
      'app/components/fx/HomeHud.tsx',
      'app/lib/widgets.ts',
    ],
    keyFiles: [
      'app/components/HUD/HUDLayer.tsx',
      'app/components/fx/HomeHud.tsx',
      'app/components/HUD/widgets/AgentTeamWidget.tsx',
      'app/lib/aletheiaActivity.ts',
      'app/lib/liveContext.ts',
      'app/lib/message/store.ts',
      'app/lib/widgets.ts',
    ],
    ownedDirs: ['app/components/HUD/widgets', 'app/components/aletheia'],
    explicitDeps: ['voice-pipeline', 'hud-tools', 'studio-player', 'spine-api'],
  },
  {
    id: 'voice-pipeline',
    name: 'Local Voice Sidecar & Chat',
    layer: 'local-engine',
    repoRoot: HUD_ROOT,
    summary: 'Silero VAD + Parakeet-TDT STT (CPU) + Kokoro-82M CUDA TTS (:62886), JEV Turn Gate, and zero-reasoning /api/voice/chat.',
    plugInPoints: ['scripts/local_voice.py', 'app/lib/voiceTurnGate.ts', 'app/api/aletheia/turn-gate/route.ts', 'app/api/voice/chat/route.ts', 'app/lib/localVoice.ts'],
    keyFiles: [
      'scripts/local_voice.py',
      'app/lib/localVoice.ts',
      'app/lib/voiceTurnGate.ts',
      'app/api/aletheia/turn-gate/route.ts',
      'app/lib/server/localVoiceSidecar.ts',
      'app/api/voice/chat/route.ts',
    ],
    ownedDirs: ['app/api/voice'],
    explicitDeps: ['spine-api', 'hud-tools'],
  },
  {
    id: 'studio-player',
    name: 'Kurzgesagt Studio & Checkpointed Pipeline',
    layer: 'local-engine',
    repoRoot: STUDIO_ROOT,
    summary: 'In-harness video player, frame-accurate director notes, project manifests, and 5-stage Plane 2 runner.',
    plugInPoints: [
      'projects/*.manifest.json',
      'pipeline/run-pipeline.mjs',
      'pipeline/lib/env.mjs',
      'src/scenes/SozoScenes.tsx',
      'app/components/HUD/widgets/KurzgesagtStudioWidget.tsx',
      'app/lib/server/kurzgesagtStudio.ts',
    ],
    keyFiles: [
      'projects/sozo.manifest.json',
      'pipeline/run-pipeline.mjs',
      'pipeline/lib/env.mjs',
      'out/SozoProposalFilm.mp4',
      'src/scenes/SozoScenes.tsx',
      'data/sozo-script.json',
      'src/data/sozo-timings.json',
      'out/sozo-render-report.json',
      'out/review-notes/SozoProposalFilm.mp4.notes.summary.json',
    ],
    ownedDirs: ['src/scenes', 'src/kit', 'pipeline', 'projects'],
    explicitDeps: ['studio-mirror', 'voice-pipeline'],
  },
  {
    id: 'research-connectors',
    name: 'YouTube & Discord Research Connectors',
    layer: 'interface',
    repoRoot: HUD_ROOT,
    summary: 'YouTube Data API v3 + OAuth Research playlist, bounded yt-dlp transcripts, and Discord clipboard/bot ingest.',
    plugInPoints: [
      'app/components/pages/YouTubePage.tsx',
      'app/lib/server/youtubeAuth.ts',
      'app/api/youtube/playlists/route.ts',
      'app/api/youtube/transcript/route.ts',
      'app/api/aletheia/research/discord/route.ts',
    ],
    keyFiles: [
      'app/components/pages/YouTubePage.tsx',
      'app/lib/server/youtubeAuth.ts',
      'app/api/youtube/oauth/route.ts',
      'app/api/youtube/playlists/route.ts',
      'app/api/youtube/transcript/route.ts',
      'app/api/aletheia/research/route.ts',
      'app/api/aletheia/research/discord/route.ts',
    ],
    ownedDirs: ['app/api/youtube', 'app/api/aletheia/research'],
    explicitDeps: ['spine-api', 'hud-tools', 'research-ingest'],
  },
  {
    id: 'hud-tools',
    name: 'HUD Tools, Search & Setup Intake',
    layer: 'interface',
    repoRoot: HUD_ROOT,
    summary: 'Client tool registry (functions.ts), SearXNG-first /api/web-search, /api/aletheia/setup-intake, and self-updater.',
    plugInPoints: [
      'app/lib/functions.ts',
      'app/lib/server/webSearch.ts',
      'app/lib/server/integrations/apiConnectors.ts',
      'app/api/aletheia/connectors/route.ts',
      'app/api/aletheia/setup-intake/route.ts',
      'app/lib/server/coder/locate.ts',
      'app/api/aletheia/self-update/route.ts',
    ],
    keyFiles: [
      'app/lib/functions.ts',
      'app/lib/server/webSearch.ts',
      'app/lib/server/integrations/apiConnectors.ts',
      'app/api/web-search/route.ts',
      'app/api/aletheia/connectors/route.ts',
      'app/api/aletheia/setup-intake/route.ts',
      'app/lib/server/coder/locate.ts',
      'app/api/aletheia/self-update/route.ts',
    ],
    ownedDirs: ['app/api/aletheia'],
    explicitDeps: ['web-search', 'spine-api'],
  },
];

export const SLOT_IN_TEMPLATES: SlotInTemplate[] = [
  {
    id: 'slot-hud-widget',
    label: 'New HUD Widget',
    summary: 'Add a native HUD widget or tab inside AgentTeamWidget + register it in HUDLayer.',
    targetSubsystems: ['hud-shell'],
    exactFiles: ['app/components/HUD/widgets/*', 'app/components/HUD/HUDLayer.tsx', 'app/lib/widgets.ts'],
    podMode: 'dark-factory',
    goalTemplate: 'Add new HUD widget scoped strictly to app/components/HUD/widgets/ and app/components/HUD/HUDLayer.tsx without duplicating existing AgentTeamWidget tabs.',
  },
  {
    id: 'slot-voice-tool',
    label: 'New Voice / Chat Tool',
    summary: 'Expose a new tool to THEIA voice/chat while keeping fast talk-tier tool packs lean.',
    targetSubsystems: ['voice-pipeline', 'hud-tools'],
    exactFiles: ['app/lib/functions.ts', 'app/api/voice/chat/route.ts'],
    podMode: 'dark-factory',
    goalTemplate: 'Add new tool in app/lib/functions.ts and wire its pack filter in app/api/voice/chat/route.ts.',
  },
  {
    id: 'slot-spine-route',
    label: 'New Spine API Route',
    summary: 'Add an authenticated Hono endpoint on theia-nerve and proxy it through jarvis-aletheia-dev.',
    targetSubsystems: ['spine-api', 'hud-tools'],
    exactFiles: ['server/routes/aletheia-api.ts', 'server/app.ts', 'app/api/aletheia/*'],
    podMode: 'dark-factory',
    goalTemplate: 'Implement Hono endpoint in server/routes/aletheia-api.ts + proxy route in jarvis-aletheia-dev/app/api/aletheia/.',
  },
  {
    id: 'slot-factory-pod',
    label: 'New Factory Pod / Gate Rule',
    summary: 'Modify specialist routing, plan.md scaffolding, or fast verification checks.',
    targetSubsystems: ['factory-pods', 'worker-jail'],
    exactFiles: ['server/lib/aletheia-gateway.ts', 'server/lib/kanban-verifier.ts', 'server/lib/pod-plan.ts'],
    podMode: 'dark-factory',
    goalTemplate: 'Update pod dispatch / fast verification gate in server/lib/kanban-verifier.ts and server/lib/aletheia-gateway.ts; verify with single-file vitest only.',
  },
  {
    id: 'slot-studio-scene',
    label: 'Studio Scene / Sozo Film Edit',
    summary: 'Update Sozo scenes, script beats, or director notes and sync to /srv/aletheia/video.',
    targetSubsystems: ['studio-player', 'studio-mirror'],
    exactFiles: ['src/scenes/SozoScenes.tsx', 'data/sozo-script.json', 'out/review-notes/SozoProposalFilm.mp4.notes.summary.json'],
    podMode: 'kurzgesagt',
    goalTemplate: 'Apply targeted scene/script fixes in Kurzgesagt Studio against the open director notes in /srv/aletheia/video/out/review-notes/SozoProposalFilm.mp4.notes.summary.json.',
  },
  {
    id: 'slot-search-source',
    label: 'Web Search / Research Source',
    summary: 'Add or tune a search provider across SearXNG, spine tools, and HUD fallback.',
    targetSubsystems: ['web-search', 'hud-tools'],
    exactFiles: ['server/lib/aletheia-tools.ts', 'apps/dpi-backend/src/scoped-fs.ts', 'app/lib/server/webSearch.ts'],
    podMode: 'debby',
    goalTemplate: 'Update bounded web search provider across server/lib/aletheia-tools.ts and app/lib/server/webSearch.ts with <=5s timeouts.',
  },
  {
    id: 'slot-research-connector',
    label: 'YouTube / Discord Research Connector',
    summary: 'Extend OAuth playlists, transcript extraction, or Discord research directive compilation into THEIA-Vault/Sources/.',
    targetSubsystems: ['research-connectors', 'research-ingest', 'vault-graph'],
    exactFiles: ['app/components/pages/YouTubePage.tsx', 'server/routes/aletheia-research.ts', 'server/lib/research-directive-compiler.ts'],
    podMode: 'debby',
    goalTemplate: 'Extend research ingestion and AI_PROPOSED directive compilation while preserving Gate A and strict provenance tags.',
  },
];

function runGitSafe(repoRoot: string, args: string[]): string {
  if (!fs.existsSync(path.join(repoRoot, '.git'))) return '';
  try {
    return execFileSync('git', ['-C', repoRoot, ...args], {
      encoding: 'utf8',
      timeout: 3_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function readRecentCommits(repoRoot: string, files: string[]): {
  commits: ArchCommitEntry[];
  headCommit: string | null;
  dirtyCount: number;
} {
  const headCommit = runGitSafe(repoRoot, ['rev-parse', '--short', 'HEAD']) || null;
  if (!headCommit) return { commits: [], headCommit: null, dirtyCount: 0 };

  const statusOut = runGitSafe(repoRoot, ['status', '--porcelain']);
  const dirtyCount = statusOut ? statusOut.split(/\r?\n/).filter(Boolean).length : 0;

  const existing = files.filter((f) => fs.existsSync(path.join(repoRoot, f)));
  const logArgs = ['log', '-n', '3', '--format=%h|%cs|%s', ...(existing.length > 0 ? ['--', ...existing] : [])];
  const rawLog = runGitSafe(repoRoot, logArgs);
  const commits: ArchCommitEntry[] = rawLog
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash = '', date = '', ...rest] = line.split('|');
      return { hash, date, subject: rest.join('|') };
    })
    .filter((c) => c.hash);

  return { commits, headCommit, dirtyCount };
}

function countFilesShallow(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.next') continue;
      if (entry.isFile()) count += 1;
      else if (entry.isDirectory()) count += countFilesShallow(path.join(dir, entry.name));
    }
  } catch {
    // non-fatal
  }
  return count;
}

export function scanLocalArchitectureSubsystems(forceRefresh = false): ArchitectureSubsystem[] {
  if (!forceRefresh && cachedLocal && Date.now() - cachedLocal.ts < CACHE_TTL_MS) {
    return cachedLocal.subsystems;
  }

  const subsystems: ArchitectureSubsystem[] = LOCAL_SPECS.map((spec) => {
    const keyFiles: ArchFileProbe[] = spec.keyFiles.map((f) => {
      const abs = path.join(spec.repoRoot, f);
      const exists = fs.existsSync(abs);
      let bytes: number | undefined;
      if (exists) {
        try {
          bytes = fs.statSync(abs).size;
        } catch {
          // ignore
        }
      }
      return { path: f, exists, ...(bytes !== undefined ? { bytes } : {}) };
    });

    const ownedCount = spec.ownedDirs.reduce(
      (sum, d) => sum + countFilesShallow(path.join(spec.repoRoot, d)),
      0,
    );
    const fileCount = Math.max(ownedCount, keyFiles.filter((k) => k.exists).length);
    const { commits, headCommit, dirtyCount } = readRecentCommits(spec.repoRoot, spec.keyFiles);

    const meta: Record<string, string | number | boolean> = {};
    if (spec.id === 'studio-player') {
      const notes = readNotes('SozoProposalFilm.mp4');
      meta.totalDirectorNotes = notes.length;
      meta.openDirectorNotes = notes.filter((n) => n.status === 'open').length;
    }

    const missing = keyFiles.some((k) => !k.exists);
    return {
      id: spec.id,
      name: spec.name,
      layer: spec.layer,
      host: 'local',
      summary: spec.summary,
      plugInPoints: spec.plugInPoints,
      keyFiles,
      fileCount,
      dependsOn: [...spec.explicitDeps],
      recentCommits: commits,
      headCommit,
      dirtyCount,
      activePods: [],
      featureItems: [],
      health: missing ? 'degraded' : 'online',
      ...(Object.keys(meta).length > 0 ? { meta } : {}),
    };
  });

  cachedLocal = { ts: Date.now(), subsystems };
  return subsystems;
}

export function buildArchitectureEdges(subsystems: ArchitectureSubsystem[]): ArchitectureEdge[] {
  const known = new Set(subsystems.map((s) => s.id));
  const byId = new Map(subsystems.map((s) => [s.id, s]));
  const edges: ArchitectureEdge[] = [];
  const seen = new Set<string>();

  for (const sub of subsystems) {
    for (const target of sub.dependsOn) {
      if (!known.has(target) || target === sub.id) continue;
      const key = `${sub.id}->${target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const targetSub = byId.get(target);
      edges.push({
        from: sub.id,
        to: target,
        kind: targetSub && targetSub.host !== sub.host ? 'service' : 'import',
      });
    }
  }
  return edges;
}

export function getArchitectureDocInfo(): { path: string; exists: boolean } {
  return { path: ARCH_DOC_PATH, exists: fs.existsSync(ARCH_DOC_PATH) };
}
