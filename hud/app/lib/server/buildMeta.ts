import fs from 'fs';
import path from 'path';

export interface HudBuildMeta {
  gitHead: string;
  builtAt: string;
  nodeVersion: string;
}

function resolveWorkspaceRoot(): string {
  const cwd = process.cwd();
  const idx = cwd.toLowerCase().indexOf(`${path.sep}.next${path.sep}`);
  return idx > 0 ? cwd.slice(0, idx) : cwd;
}

/**
 * Reads `.next/build-prod/standalone/.build-meta.json` so the live HUD can report
 * which git commit and build timestamp the running server is actually serving.
 */
export function readHudBuildMeta(): HudBuildMeta | null {
  try {
    const metaPath = path.join(resolveWorkspaceRoot(), '.next', 'build-prod', 'standalone', '.build-meta.json');
    if (!fs.existsSync(metaPath)) return null;
    const raw = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Partial<HudBuildMeta>;
    if (typeof raw.builtAt !== 'string') return null;
    return {
      gitHead: typeof raw.gitHead === 'string' ? raw.gitHead : 'unknown',
      builtAt: raw.builtAt,
      nodeVersion: typeof raw.nodeVersion === 'string' ? raw.nodeVersion : 'unknown',
    };
  } catch {
    return null;
  }
}
