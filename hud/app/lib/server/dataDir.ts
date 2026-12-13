import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Resolves the permanent writable location for Desktop user state
 * (settings, approvals, projects, message history, coder sessions).
 *
 * Next.js standalone runs inside `.next/build/standalone`, which is deleted on
 * every rebuild. Never store persistent state inside `.next`: fall back to the
 * OS per-user AppData folder when running standalone without JARVIS_DATA_DIR.
 */
export function resolveJarvisDataDir(): string {
  const configured = process.env.JARVIS_DATA_DIR?.trim();
  const cwd = process.cwd();
  const inNextBuild = /[\\/]\.next(?:[\\/]|$)/i.test(cwd);

  const dir = configured
    ? path.resolve(configured)
    : inNextBuild
      ? (process.env.APPDATA
          ? path.join(process.env.APPDATA, 'AletheiaDesktop')
          : path.join(os.homedir(), '.aletheia-desktop'))
      : cwd;

  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
