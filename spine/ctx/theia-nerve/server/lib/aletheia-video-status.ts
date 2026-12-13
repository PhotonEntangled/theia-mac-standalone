/**
 * Read-only Kurzgesagt Video Studio telemetry reader for /srv/aletheia/video/.
 * Used by GET /api/aletheia/video/status so Jarvis widgets can poll live pipeline state.
 * @module
 */

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_VIDEO_DIR = process.env.ALETHEIA_VIDEO_DIR || '/srv/aletheia/video';

export interface VideoArtifactSummary {
  name: string;
  path: string;
  ext: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface VideoPipelineAvailability {
  generateScript: boolean;
  buildAudio: boolean;
  kokoroSynth: boolean;
  soundDesign: boolean;
  render: boolean;
  criticLoop: boolean;
  remotionConfig: boolean;
  ready: boolean;
}

export interface VideoStatusPayload {
  ok: true;
  available: boolean;
  videoDir: string;
  studio: {
    name: string | null;
    version: string | null;
    description: string | null;
    scripts: string[];
  };
  pipeline: VideoPipelineAvailability;
  outDirExists: boolean;
  artifacts: VideoArtifactSummary[];
  latestRenderReport: {
    file: string;
    updatedAt: string;
    data: Record<string, unknown>;
  } | null;
  latestCriticReport: {
    file: string;
    updatedAt: string;
    data: Record<string, unknown>;
  } | null;
  checkedAt: string;
}

function fileExists(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed or unreadable report
  }
  return null;
}

function findNewestMatchingJson(
  dir: string,
  predicate: (name: string) => boolean,
): { file: string; updatedAt: string; data: Record<string, unknown> } | null {
  try {
    if (!fs.existsSync(dir)) return null;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const candidates: Array<{ name: string; fullPath: string; mtimeMs: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      if (!predicate(entry.name.toLowerCase())) continue;
      const fullPath = path.join(dir, entry.name);
      const stat = fs.statSync(fullPath);
      candidates.push({ name: entry.name, fullPath, mtimeMs: stat.mtimeMs });
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const cand of candidates) {
      const data = readJsonSafe(cand.fullPath);
      if (data) {
        return {
          file: cand.name,
          updatedAt: new Date(cand.mtimeMs).toISOString(),
          data,
        };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export function getAletheiaVideoStatus(videoDir = DEFAULT_VIDEO_DIR): VideoStatusPayload {
  const checkedAt = new Date().toISOString();
  const rootExists = fs.existsSync(videoDir);

  let studioName: string | null = null;
  let studioVersion: string | null = null;
  let studioDescription: string | null = null;
  let studioScripts: string[] = [];

  if (rootExists) {
    const pkg = readJsonSafe(path.join(videoDir, 'package.json'));
    if (pkg) {
      studioName = typeof pkg.name === 'string' ? pkg.name : null;
      studioVersion = typeof pkg.version === 'string' ? pkg.version : null;
      studioDescription = typeof pkg.description === 'string' ? pkg.description : null;
      if (pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts)) {
        studioScripts = Object.keys(pkg.scripts as Record<string, unknown>);
      }
    }
  }

  const pipelineDir = path.join(videoDir, 'pipeline');
  const pipeline: VideoPipelineAvailability = {
    generateScript: fileExists(path.join(pipelineDir, 'generate-script.mjs')),
    buildAudio: fileExists(path.join(pipelineDir, 'build-audio.mjs')),
    kokoroSynth: fileExists(path.join(pipelineDir, 'kokoro_synth.py')),
    soundDesign: fileExists(path.join(pipelineDir, 'sound_design.py')),
    render: fileExists(path.join(pipelineDir, 'render.mjs')),
    criticLoop: fileExists(path.join(pipelineDir, 'critic-loop.mjs')),
    remotionConfig: fileExists(path.join(videoDir, 'remotion.config.ts')),
    ready: false,
  };
  pipeline.ready =
    rootExists &&
    pipeline.generateScript &&
    pipeline.buildAudio &&
    pipeline.render &&
    pipeline.remotionConfig;

  const outDir = path.join(videoDir, 'out');
  const outDirExists = rootExists && fs.existsSync(outDir);
  const artifacts: VideoArtifactSummary[] = [];

  if (outDirExists) {
    try {
      const entries = fs.readdirSync(outDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!['.mp4', '.png', '.wav', '.mp3', '.json'].includes(ext)) continue;
        const fullPath = path.join(outDir, entry.name);
        const stat = fs.statSync(fullPath);
        artifacts.push({
          name: entry.name,
          path: fullPath,
          ext,
          sizeBytes: stat.size,
          updatedAt: stat.mtime.toISOString(),
        });
      }
      artifacts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } catch {
      // ignore unreadable out dir
    }
  }

  const latestRenderReport = outDirExists
    ? findNewestMatchingJson(outDir, (name) => name.includes('render-report'))
    : null;
  const latestCriticReport = outDirExists
    ? findNewestMatchingJson(outDir, (name) => name.includes('critic-report'))
    : null;

  return {
    ok: true,
    available: rootExists,
    videoDir,
    studio: {
      name: studioName,
      version: studioVersion,
      description: studioDescription,
      scripts: studioScripts,
    },
    pipeline,
    outDirExists,
    artifacts: artifacts.slice(0, 25),
    latestRenderReport,
    latestCriticReport,
    checkedAt,
  };
}
