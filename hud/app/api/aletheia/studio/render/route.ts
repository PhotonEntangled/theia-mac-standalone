import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { NextRequest, NextResponse } from 'next/server';
import {
  OUT_DIR,
  STUDIO_ROOT,
  loadStudioManifest,
  sanitizeVideoFileName,
} from '@/app/lib/server/kurzgesagtStudio';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RenderJobState {
  status: 'idle' | 'rendering' | 'done' | 'error';
  file: string;
  compositionId: string;
  startedAt: number;
  finishedAt?: number;
  logLines: string[];
  error?: string;
  outputMtimeMs?: number;
}

const renderJob: RenderJobState = {
  status: 'idle',
  file: 'SozoProposalFilm.mp4',
  compositionId: 'SozoProposalFilm',
  startedAt: 0,
  logLines: [],
};

function appendLog(chunk: Buffer | string) {
  const lines = chunk
    .toString('utf-8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return;
  renderJob.logLines.push(...lines);
  if (renderJob.logLines.length > 40) {
    renderJob.logLines = renderJob.logLines.slice(-40);
  }
}

export async function GET() {
  return NextResponse.json({ ok: true, job: renderJob }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  let body: { file?: string } = {};
  try {
    body = (await req.json()) as { file?: string };
  } catch {
    body = {};
  }

  if (renderJob.status === 'rendering') {
    return NextResponse.json({ ok: false, error: 'A render is already in progress.', job: renderJob }, { status: 409 });
  }

  const file = sanitizeVideoFileName(body.file || 'SozoProposalFilm.mp4') || 'SozoProposalFilm.mp4';
  const manifest = loadStudioManifest(file);
  const outRel = `out/${file}`;
  const outAbs = path.join(OUT_DIR, file);

  renderJob.status = 'rendering';
  renderJob.file = file;
  renderJob.compositionId = manifest.compositionId;
  renderJob.startedAt = Date.now();
  renderJob.finishedAt = undefined;
  renderJob.error = undefined;
  renderJob.logLines = [`Starting Remotion render for ${manifest.compositionId} -> ${outRel}`];

  const cmd = `npx remotion render src/index.ts ${manifest.compositionId} "${outRel}" --codec=h264 --pixel-format=yuv420p --crf=18`;
  const proc = spawn(cmd, [], {
    cwd: STUDIO_ROOT,
    shell: true,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  proc.stdout?.on('data', appendLog);
  proc.stderr?.on('data', appendLog);

  proc.on('error', (err) => {
    renderJob.status = 'error';
    renderJob.finishedAt = Date.now();
    renderJob.error = err.message;
  });

  proc.on('close', (code) => {
    renderJob.finishedAt = Date.now();
    if (code === 0 && fs.existsSync(outAbs)) {
      try {
        renderJob.outputMtimeMs = fs.statSync(outAbs).mtimeMs;
      } catch {
        renderJob.outputMtimeMs = Date.now();
      }
      if (file === 'SozoProposalFilm.mp4') {
        try {
          fs.copyFileSync(outAbs, path.join(os.homedir(), 'Downloads', 'SozoProposalFilm.mp4'));
          appendLog('Synced updated SozoProposalFilm.mp4 to Downloads.');
        } catch {
          // non-fatal if Downloads file is locked
        }
      }
      renderJob.status = 'done';
      appendLog('Render complete.');
    } else {
      renderJob.status = 'error';
      renderJob.error = `Remotion exited with code ${code ?? 'unknown'}`;
    }
  });

  return NextResponse.json({ ok: true, job: renderJob });
}
