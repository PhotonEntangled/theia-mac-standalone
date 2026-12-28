import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { NextRequest, NextResponse } from 'next/server';
import {
  OUT_DIR,
  STUDIO_ROOT,
  findProjectManifestForVideo,
  loadStudioManifest,
  readPipelineState,
  sanitizeVideoFileName,
} from '@/app/lib/server/kurzgesagtStudio';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface StageState {
  status: 'pending' | 'running' | 'done' | 'skipped' | 'warn' | 'error';
  detail?: string;
}

interface RenderJobState {
  status: 'idle' | 'rendering' | 'done' | 'error';
  project?: string;
  file: string;
  compositionId: string;
  currentStage?: string;
  stages?: Record<string, StageState>;
  startedAt: number;
  finishedAt?: number;
  logLines: string[];
  error?: string;
  outputMtimeMs?: number;
}

const renderJob: RenderJobState = {
  status: 'idle',
  project: 'sozo',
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
  if (renderJob.logLines.length > 50) {
    renderJob.logLines = renderJob.logLines.slice(-50);
  }
}

function mergeDiskPipelineState(): RenderJobState {
  const disk = readPipelineState();
  if (!disk) return renderJob;
  const diskStatus = disk.status === 'running' ? 'rendering' : disk.status === 'done' || disk.status === 'error' ? disk.status : renderJob.status;
  // Prefer active in-memory process state if running, otherwise hydrate from persisted pipeline state
  const useDisk = renderJob.status !== 'rendering' || Number(disk.startedAt || 0) >= renderJob.startedAt - 2000;
  if (!useDisk) return renderJob;
  return {
    ...renderJob,
    status: diskStatus,
    project: typeof disk.project === 'string' ? disk.project : renderJob.project,
    file: typeof disk.file === 'string' && disk.file ? disk.file : renderJob.file,
    compositionId: typeof disk.compositionId === 'string' && disk.compositionId ? disk.compositionId : renderJob.compositionId,
    currentStage: typeof disk.currentStage === 'string' ? disk.currentStage : renderJob.currentStage,
    stages: (disk.stages as Record<string, StageState> | undefined) ?? renderJob.stages,
    startedAt: typeof disk.startedAt === 'number' ? disk.startedAt : renderJob.startedAt,
    finishedAt: typeof disk.finishedAt === 'number' ? disk.finishedAt : renderJob.finishedAt,
    logLines: Array.isArray(disk.logLines) && disk.logLines.length > 0 ? (disk.logLines as string[]) : renderJob.logLines,
    error: typeof disk.error === 'string' ? disk.error : renderJob.error,
    outputMtimeMs: typeof disk.outputMtimeMs === 'number' ? disk.outputMtimeMs : renderJob.outputMtimeMs,
  };
}

export async function GET() {
  return NextResponse.json({ ok: true, job: mergeDiskPipelineState() }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  let body: { file?: string; project?: string; skipQa?: boolean; forceAudio?: boolean } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }

  if (renderJob.status === 'rendering') {
    return NextResponse.json({ ok: false, error: 'A pipeline run is already in progress.', job: mergeDiskPipelineState() }, { status: 409 });
  }

  const file = sanitizeVideoFileName(body.file || 'SozoProposalFilm.mp4') || 'SozoProposalFilm.mp4';
  const manifest = loadStudioManifest(file);
  const projectManifest = findProjectManifestForVideo(file);
  const projectSlug = body.project?.trim() || projectManifest?.slug || (/sozo/i.test(file) ? 'sozo' : 'kurzgesagt-short');
  const outAbs = path.join(OUT_DIR, file);

  renderJob.status = 'rendering';
  renderJob.project = projectSlug;
  renderJob.file = file;
  renderJob.compositionId = manifest.compositionId;
  renderJob.currentStage = 'preflight';
  renderJob.stages = undefined;
  renderJob.startedAt = Date.now();
  renderJob.finishedAt = undefined;
  renderJob.error = undefined;
  renderJob.logLines = [`Starting verified pipeline (${projectSlug}) for ${manifest.compositionId}...`];

  const runnerScript = path.join(STUDIO_ROOT, 'pipeline', 'run-pipeline.mjs');
  const runnerArgs = [runnerScript, '--project', projectSlug];
  if (body.skipQa) runnerArgs.push('--skip-qa');
  if (body.forceAudio) runnerArgs.push('--force-audio');

  const proc = spawn(process.execPath, runnerArgs, {
    cwd: STUDIO_ROOT,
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
      renderJob.status = 'done';
      appendLog('Verified pipeline complete.');
    } else {
      const disk = readPipelineState();
      renderJob.status = 'error';
      renderJob.error = (typeof disk?.error === 'string' && disk.error) || `Pipeline exited with code ${code ?? 'unknown'}`;
    }
  });

  return NextResponse.json({ ok: true, job: mergeDiskPipelineState() });
}
