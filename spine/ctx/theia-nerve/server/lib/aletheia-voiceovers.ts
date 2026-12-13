/**
 * Batch Voiceover Queue & Audio Storage for THEIA Voiceover Studio.
 *
 * - Queue metadata stored in `/srv/aletheia/data/voiceover-queue.json`.
 * - Master recorded audio files saved to `/srv/aletheia/data/voiceovers/<id>.<ext>`.
 * - Per-scene audio clips saved to `/srv/aletheia/data/voiceovers/<id>/scene-<n>.<ext>`.
 * - Auto-seeds Item #1 (Kurzgesagt Short v3 — Mass-Audience Educator Script) when queue is unseeded.
 * @module
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_VOICEOVER_QUEUE_PATH = '/srv/aletheia/data/voiceover-queue.json';
export const DEFAULT_VOICEOVER_AUDIO_DIR = '/srv/aletheia/data/voiceovers';
export const MAX_VOICEOVER_AUDIO_BYTES = 25 * 1024 * 1024; // 25 MB (accommodates WAV masters)

export type VoiceoverStatus = 'pending' | 'recorded';

export interface VoiceoverSceneRecording {
  sceneIndex: number;
  sceneId: string;
  recordedAt: string;
  durationSeconds?: number;
  mimeType: string;
  audioFilename: string;
  audioPath: string;
  audioSizeBytes: number;
}

export interface VoiceoverScene {
  id: string;
  title: string;
  window?: string;
  visualCue?: string;
  lines: string[];
  recording?: VoiceoverSceneRecording;
}

export interface VoiceoverItem {
  id: string;
  title: string;
  script: string;
  estimatedSeconds: number;
  scenes: VoiceoverScene[];
  sourcePath?: string;
  pronunciationNote?: string;
  status: VoiceoverStatus;
  createdAt: string;
  updatedAt: string;
  recordedAt?: string;
  durationSeconds?: number;
  mimeType?: string;
  audioFilename?: string;
  audioPath?: string;
  audioSizeBytes?: number;
}

interface VoiceoverQueueFile {
  version: 1;
  seeded: boolean;
  items: VoiceoverItem[];
}

export interface VoiceoverStoreOptions {
  queuePath?: string;
  audioDir?: string;
  skipAutoSeed?: boolean;
}

export interface EnqueueVoiceoverInput {
  title: string;
  script: string;
  estimatedSeconds?: number;
  scenes?: VoiceoverScene[];
  sourcePath?: string;
  pronunciationNote?: string;
}

const MIME_TO_NORMALIZED: Record<string, { mimeType: string; ext: string }> = {
  'audio/mp4': { mimeType: 'audio/mp4', ext: '.m4a' },
  'video/mp4': { mimeType: 'audio/mp4', ext: '.m4a' },
  'audio/m4a': { mimeType: 'audio/m4a', ext: '.m4a' },
  'audio/x-m4a': { mimeType: 'audio/x-m4a', ext: '.m4a' },
  'audio/aac': { mimeType: 'audio/aac', ext: '.m4a' },
  'audio/webm': { mimeType: 'audio/webm', ext: '.webm' },
  'video/webm': { mimeType: 'audio/webm', ext: '.webm' },
  'audio/x-matroska': { mimeType: 'audio/webm', ext: '.webm' },
  'audio/matroska': { mimeType: 'audio/webm', ext: '.webm' },
  'audio/wav': { mimeType: 'audio/wav', ext: '.wav' },
  'audio/wave': { mimeType: 'audio/wave', ext: '.wav' },
  'audio/x-wav': { mimeType: 'audio/x-wav', ext: '.wav' },
  'audio/mpeg': { mimeType: 'audio/mpeg', ext: '.mp3' },
  'audio/mp3': { mimeType: 'audio/mp3', ext: '.mp3' },
  'audio/ogg': { mimeType: 'audio/ogg', ext: '.ogg' },
};

export function normalizeAudioMimeType(rawMime?: string): { mimeType: string; ext: string } {
  const base = String(rawMime || 'audio/webm')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const entry = MIME_TO_NORMALIZED[base];
  if (!entry) {
    throw new Error(
      `Unsupported audio MIME type "${base || 'unknown'}". Supported: audio/mp4, audio/webm, audio/wav, audio/mpeg, audio/ogg.`,
    );
  }
  return entry;
}

export function buildDefaultSeedVoiceover(nowIso = new Date().toISOString()): VoiceoverItem {
  const script = [
    'When two people argue over a big idea, how do you know it means anything?',
    'Thinker Charles Peirce had a simple test: ask what real difference it makes in life.',
    '',
    'Picture a hiker circling a tree, while a squirrel scoots around on the far side.',
    'Did he go around the squirrel? William James showed the fight ends once you clarify around.',
    '',
    'Older thinkers wanted one unbreakable chain of proof, where a single flaw snaps everything.',
    'Peirce flipped that: real knowledge is a woven cable, many thin strands holding strong together.',
    '',
    'Even pragmatists split on truth. Peirce pictured honest research zooming in on one answer.',
    'James leaned practical: an idea counts as true when it works and guides life well.',
    '',
    'Bertrand Russell pushed back: believing in Santa makes kids happy, yet that never makes him real.',
    'That exposes the real tension: a useful belief is not automatically a true one.',
    '',
    'Still, pragmatism leaves a bold challenge: thinking is not watching, it is how we act.',
    'So test your biggest belief today: if it were true, what would actually change?',
  ].join('\n');

  return {
    id: 'vo-kurzgesagt-short-v3',
    title: 'How Do You Know an Idea Means Anything?',
    script,
    estimatedSeconds: 58,
    pronunciationNote: 'Peirce is pronounced "Purse" (Charles Sanders Peirce).',
    sourcePath: '/cursor/stores/bc-8f164f20-30ad-43bb-b154-974e661599c3/docs/kurzgesagt-short-v3-script.md',
    status: 'pending',
    createdAt: nowIso,
    updatedAt: nowIso,
    scenes: [
      {
        id: 'hook_maxim',
        title: '1. The Real-World Test',
        window: '00:00 – 00:08.6',
        visualCue: 'Idea-seed sprouting into ACTION / HABIT / TEST / EFFECT · PRAGMATISM card',
        lines: [
          'When two people argue over a big idea, how do you know it means anything?',
          'Thinker Charles Peirce (“Purse”) had a simple test: ask what real difference it makes in life.',
        ],
      },
      {
        id: 'squirrel_riddle',
        title: '2. The Squirrel Puzzle',
        window: '00:08.6 – 00:18.1',
        visualCue: 'Hiker orbiting tree while squirrel scoots · SENSE A COMPASS vs SENSE B FACING',
        lines: [
          'Picture a hiker circling a tree, while a squirrel scoots around on the far side.',
          'Did he go around the squirrel? William James showed the fight ends once you clarify around.',
        ],
      },
      {
        id: 'chain_vs_cable',
        title: '3. Cable Not Chain',
        window: '00:18.1 – 00:28.1',
        visualCue: 'Single chain snaps; 6-strand glowing woven cable holds · FALLIBILISM card',
        lines: [
          'Older thinkers wanted one unbreakable chain of proof, where a single flaw snaps everything.',
          'Peirce flipped that: real knowledge is a woven cable, many thin strands holding strong together.',
        ],
      },
      {
        id: 'truth_clash',
        title: '4. Two Views of Truth',
        window: '00:28.1 – 00:37.8',
        visualCue: 'Peirce converging star vs James glowing stepping stones (ACT → WORKS → LINKS → TRUE)',
        lines: [
          'Even pragmatists split on truth. Peirce pictured honest research zooming in on one answer.',
          'James leaned practical: an idea counts as true when it works and guides life well.',
        ],
      },
      {
        id: 'santa_objection',
        title: '5. The Santa Test',
        window: '00:37.8 – 00:47.7',
        visualCue: 'Glowing Santa orb casting ? shadow above tilting balance scale (USEFUL ≠ TRUE?)',
        lines: [
          'Bertrand Russell pushed back: believing in Santa makes kids happy, yet that never makes him real.',
          'That exposes the real tension: a useful belief is not automatically a true one.',
        ],
      },
      {
        id: 'takeaway_agency',
        title: '6. Shape Your World',
        window: '00:47.7 – 00:58.1',
        visualCue: 'THINKING = ACTING cloud, hand reaching to rotating planet & celebrating Guide Bird',
        lines: [
          'Still, pragmatism leaves a bold challenge: thinking is not watching, it is how we act.',
          'So test your biggest belief today: if it were true, what would actually change?',
        ],
      },
    ],
  };
}

function resolveQueuePath(opts?: VoiceoverStoreOptions): string {
  return opts?.queuePath || process.env.ALETHEIA_VOICEOVER_QUEUE_PATH || DEFAULT_VOICEOVER_QUEUE_PATH;
}

function resolveAudioDir(opts?: VoiceoverStoreOptions): string {
  return opts?.audioDir || process.env.ALETHEIA_VOICEOVER_AUDIO_DIR || DEFAULT_VOICEOVER_AUDIO_DIR;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function loadQueueFile(opts?: VoiceoverStoreOptions): VoiceoverQueueFile {
  const queuePath = resolveQueuePath(opts);
  if (fs.existsSync(queuePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(queuePath, 'utf8')) as Partial<VoiceoverQueueFile>;
      if (Array.isArray(parsed.items)) {
        const file: VoiceoverQueueFile = {
          version: 1,
          seeded: Boolean(parsed.seeded),
          items: parsed.items,
        };
        if (!opts?.skipAutoSeed && !file.seeded && file.items.length === 0) {
          file.items = [buildDefaultSeedVoiceover()];
          file.seeded = true;
          atomicWriteJson(queuePath, file);
        }
        return file;
      }
    } catch {
      // Fall through to re-seed
    }
  }

  const initial: VoiceoverQueueFile = {
    version: 1,
    seeded: !opts?.skipAutoSeed,
    items: opts?.skipAutoSeed ? [] : [buildDefaultSeedVoiceover()],
  };
  atomicWriteJson(queuePath, initial);
  return initial;
}

function saveQueueFile(file: VoiceoverQueueFile, opts?: VoiceoverStoreOptions): void {
  atomicWriteJson(resolveQueuePath(opts), file);
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
}

function estimateSecondsFromScript(script: string): number {
  const words = script.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(5, Math.round((words / 170) * 60));
}

function probeAudioDurationSeconds(filePath: string): number | undefined {
  try {
    const out = execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 },
    ).trim();
    const val = Number(out);
    if (Number.isFinite(val) && val > 0) {
      return Math.round(val * 10) / 10;
    }
  } catch {
    // ffprobe optional for synthetic buffers or environments without ffprobe
  }
  return undefined;
}

export function listVoiceovers(opts?: VoiceoverStoreOptions): {
  items: VoiceoverItem[];
  pendingCount: number;
  recordedCount: number;
} {
  const file = loadQueueFile(opts);
  const pendingCount = file.items.filter((i) => i.status === 'pending').length;
  const recordedCount = file.items.filter((i) => i.status === 'recorded').length;
  return {
    items: file.items,
    pendingCount,
    recordedCount,
  };
}

export function getVoiceover(id: string, opts?: VoiceoverStoreOptions): VoiceoverItem | null {
  const file = loadQueueFile(opts);
  return file.items.find((i) => i.id === id) || null;
}

export function enqueueVoiceover(
  input: EnqueueVoiceoverInput,
  opts?: VoiceoverStoreOptions,
): VoiceoverItem {
  const title = String(input.title || '').trim();
  const script = String(input.script || '').trim();
  if (!title) throw new Error('title is required');
  if (!script) throw new Error('script is required');

  const now = new Date().toISOString();
  const estimatedSeconds =
    typeof input.estimatedSeconds === 'number' && Number.isFinite(input.estimatedSeconds) && input.estimatedSeconds > 0
      ? Math.round(input.estimatedSeconds)
      : estimateSecondsFromScript(script);

  const scenes: VoiceoverScene[] = Array.isArray(input.scenes)
    ? input.scenes
        .filter((s) => s && typeof s.title === 'string')
        .map((s, idx) => ({
          id: sanitizeId(s.id || `scene_${idx + 1}`) || `scene_${idx + 1}`,
          title: String(s.title).trim(),
          ...(typeof s.window === 'string' && s.window.trim() ? { window: s.window.trim() } : {}),
          ...(typeof s.visualCue === 'string' && s.visualCue.trim() ? { visualCue: s.visualCue.trim() } : {}),
          lines: Array.isArray(s.lines) ? s.lines.map((l) => String(l).trim()).filter(Boolean) : [],
        }))
    : [];

  const item: VoiceoverItem = {
    id: `vo-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    title: title.slice(0, 180),
    script,
    estimatedSeconds,
    scenes,
    ...(input.sourcePath ? { sourcePath: String(input.sourcePath).trim().slice(0, 500) } : {}),
    ...(input.pronunciationNote
      ? { pronunciationNote: String(input.pronunciationNote).trim().slice(0, 300) }
      : {}),
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  };

  const file = loadQueueFile(opts);
  file.items.push(item);
  file.seeded = true;
  saveQueueFile(file, opts);
  return item;
}

export function saveVoiceoverRecording(
  id: string,
  params: {
    buffer: Buffer;
    mimeType?: string;
    durationSeconds?: number;
  },
  opts?: VoiceoverStoreOptions,
): VoiceoverItem | null {
  if (!Buffer.isBuffer(params.buffer) || params.buffer.length === 0) {
    throw new Error('Recorded audio buffer is empty');
  }
  if (params.buffer.length > MAX_VOICEOVER_AUDIO_BYTES) {
    throw new Error(`Audio recording exceeds ${Math.round(MAX_VOICEOVER_AUDIO_BYTES / (1024 * 1024))} MB limit`);
  }

  const file = loadQueueFile(opts);
  const idx = file.items.findIndex((i) => i.id === id);
  if (idx < 0) return null;

  const { mimeType, ext } = normalizeAudioMimeType(params.mimeType);
  const audioDir = resolveAudioDir(opts);
  if (!fs.existsSync(audioDir)) {
    fs.mkdirSync(audioDir, { recursive: true });
  }

  const safeId = sanitizeId(id) || `vo-${Date.now().toString(36)}`;
  const prevAudioPath = file.items[idx].audioPath;
  const filename = `${safeId}${ext}`;
  const destPath = path.join(audioDir, filename);

  // Remove old file if extension changed (e.g., retake in different format)
  if (prevAudioPath && prevAudioPath !== destPath && fs.existsSync(prevAudioPath)) {
    try {
      fs.unlinkSync(prevAudioPath);
    } catch {
      // Best-effort cleanup
    }
  }

  const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, params.buffer);
  fs.renameSync(tmpPath, destPath);

  const now = new Date().toISOString();
  const durationSeconds =
    typeof params.durationSeconds === 'number' && Number.isFinite(params.durationSeconds) && params.durationSeconds > 0
      ? Math.round(params.durationSeconds * 10) / 10
      : probeAudioDurationSeconds(destPath);

  const updated: VoiceoverItem = {
    ...file.items[idx],
    status: 'recorded',
    updatedAt: now,
    recordedAt: now,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    mimeType,
    audioFilename: filename,
    audioPath: destPath,
    audioSizeBytes: params.buffer.length,
  };

  file.items[idx] = updated;
  saveQueueFile(file, opts);
  return updated;
}

export function saveSceneRecording(
  id: string,
  sceneIndex: number,
  params: {
    buffer: Buffer;
    mimeType?: string;
    durationSeconds?: number;
  },
  opts?: VoiceoverStoreOptions,
): VoiceoverItem | null {
  if (!Number.isInteger(sceneIndex) || sceneIndex < 0) {
    throw new Error('sceneIndex must be a non-negative integer');
  }
  if (!Buffer.isBuffer(params.buffer) || params.buffer.length === 0) {
    throw new Error('Recorded scene audio buffer is empty');
  }
  if (params.buffer.length > MAX_VOICEOVER_AUDIO_BYTES) {
    throw new Error(`Scene audio exceeds ${Math.round(MAX_VOICEOVER_AUDIO_BYTES / (1024 * 1024))} MB limit`);
  }

  const file = loadQueueFile(opts);
  const idx = file.items.findIndex((i) => i.id === id);
  if (idx < 0) return null;

  const item = file.items[idx];
  if (sceneIndex >= item.scenes.length) {
    throw new Error(`Scene index ${sceneIndex} out of range (item has ${item.scenes.length} scenes)`);
  }

  const { mimeType, ext } = normalizeAudioMimeType(params.mimeType);
  const safeId = sanitizeId(id) || `vo-${Date.now().toString(36)}`;
  const sceneDir = path.join(resolveAudioDir(opts), safeId);
  if (!fs.existsSync(sceneDir)) {
    fs.mkdirSync(sceneDir, { recursive: true });
  }

  const scene = item.scenes[sceneIndex];
  const prevPath = scene.recording?.audioPath;
  const filename = `scene-${sceneIndex + 1}${ext}`;
  const destPath = path.join(sceneDir, filename);

  if (prevPath && prevPath !== destPath && fs.existsSync(prevPath)) {
    try {
      fs.unlinkSync(prevPath);
    } catch {
      // Best-effort cleanup
    }
  }

  const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, params.buffer);
  fs.renameSync(tmpPath, destPath);

  const now = new Date().toISOString();
  const durationSeconds =
    typeof params.durationSeconds === 'number' && Number.isFinite(params.durationSeconds) && params.durationSeconds > 0
      ? Math.round(params.durationSeconds * 10) / 10
      : probeAudioDurationSeconds(destPath);

  const recording: VoiceoverSceneRecording = {
    sceneIndex,
    sceneId: scene.id,
    recordedAt: now,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    mimeType,
    audioFilename: filename,
    audioPath: destPath,
    audioSizeBytes: params.buffer.length,
  };

  const nextScenes = item.scenes.map((s, i) => (i === sceneIndex ? { ...s, recording } : s));
  const updated: VoiceoverItem = {
    ...item,
    scenes: nextScenes,
    updatedAt: now,
  };

  file.items[idx] = updated;
  saveQueueFile(file, opts);
  return updated;
}

export function getSceneRecording(
  id: string,
  sceneIndex: number,
  opts?: VoiceoverStoreOptions,
): { item: VoiceoverItem; scene: VoiceoverScene; recording: VoiceoverSceneRecording } | null {
  if (!Number.isInteger(sceneIndex) || sceneIndex < 0) return null;
  const item = getVoiceover(id, opts);
  if (!item || sceneIndex >= item.scenes.length) return null;
  const scene = item.scenes[sceneIndex];
  if (!scene.recording) return null;
  return { item, scene, recording: scene.recording };
}

export function deleteSceneRecording(
  id: string,
  sceneIndex: number,
  opts?: VoiceoverStoreOptions,
): VoiceoverItem | null {
  if (!Number.isInteger(sceneIndex) || sceneIndex < 0) {
    throw new Error('sceneIndex must be a non-negative integer');
  }
  const file = loadQueueFile(opts);
  const idx = file.items.findIndex((i) => i.id === id);
  if (idx < 0) return null;

  const item = file.items[idx];
  if (sceneIndex >= item.scenes.length) {
    throw new Error(`Scene index ${sceneIndex} out of range (item has ${item.scenes.length} scenes)`);
  }

  const prev = item.scenes[sceneIndex].recording;
  if (prev?.audioPath && fs.existsSync(prev.audioPath)) {
    try {
      fs.unlinkSync(prev.audioPath);
    } catch {
      // Best-effort cleanup
    }
  }

  const now = new Date().toISOString();
  const nextScenes = item.scenes.map((s, i) => {
    if (i !== sceneIndex) return s;
    const { recording: _removed, ...rest } = s;
    return rest;
  });

  const updated: VoiceoverItem = {
    ...item,
    scenes: nextScenes,
    updatedAt: now,
  };

  file.items[idx] = updated;
  saveQueueFile(file, opts);
  return updated;
}

export function stitchSceneRecordings(
  id: string,
  opts?: VoiceoverStoreOptions & { ffmpegPath?: string; gapSeconds?: number },
): VoiceoverItem | null {
  const file = loadQueueFile(opts);
  const idx = file.items.findIndex((i) => i.id === id);
  if (idx < 0) return null;

  const item = file.items[idx];
  const recordedClips = item.scenes
    .map((scene, sceneIndex) => ({ scene, sceneIndex, recording: scene.recording }))
    .filter(
      (entry): entry is { scene: VoiceoverScene; sceneIndex: number; recording: VoiceoverSceneRecording } =>
        Boolean(entry.recording?.audioPath && fs.existsSync(entry.recording.audioPath)),
    );

  if (recordedClips.length === 0) {
    throw new Error('No recorded scene clips found to stitch');
  }

  const audioDir = resolveAudioDir(opts);
  if (!fs.existsSync(audioDir)) {
    fs.mkdirSync(audioDir, { recursive: true });
  }

  const safeId = sanitizeId(id) || `vo-${Date.now().toString(36)}`;
  const filename = `${safeId}.wav`;
  const destPath = path.join(audioDir, filename);
  const tmpOutPath = path.join(os.tmpdir(), `${safeId}-stitch-${process.pid}-${Date.now()}.wav`);

  const ffmpegBin = opts?.ffmpegPath || 'ffmpeg';
  const gapSeconds =
    typeof opts?.gapSeconds === 'number' && Number.isFinite(opts.gapSeconds) && opts.gapSeconds >= 0
      ? opts.gapSeconds
      : 0.2;

  const args: string[] = ['-y'];
  for (const clip of recordedClips) {
    args.push('-i', clip.recording.audioPath);
  }

  const filterParts: string[] = [];
  const concatInputs: string[] = [];
  for (let i = 0; i < recordedClips.length; i++) {
    filterParts.push(`[${i}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=mono[a${i}]`);
    concatInputs.push(`[a${i}]`);
    if (gapSeconds > 0 && i < recordedClips.length - 1) {
      filterParts.push(`aevalsrc=0:d=${gapSeconds.toFixed(3)}:s=44100:c=mono[g${i}]`);
      concatInputs.push(`[g${i}]`);
    }
  }
  filterParts.push(`${concatInputs.join('')}concat=n=${concatInputs.length}:v=0:a=1[outa]`);

  args.push(
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[outa]',
    '-ac',
    '1',
    '-ar',
    '44100',
    '-c:a',
    'pcm_s16le',
    tmpOutPath,
  );

  try {
    execFileSync(ffmpegBin, args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 60_000 });
  } catch (err) {
    try {
      if (fs.existsSync(tmpOutPath)) fs.unlinkSync(tmpOutPath);
    } catch {
      // ignore
    }
    const stderr =
      err && typeof err === 'object' && 'stderr' in err && Buffer.isBuffer((err as { stderr: unknown }).stderr)
        ? (err as { stderr: Buffer }).stderr.toString('utf8').slice(-400)
        : '';
    throw new Error(`ffmpeg stitch failed${stderr ? `: ${stderr.trim()}` : ''}`);
  }

  const prevAudioPath = item.audioPath;
  if (prevAudioPath && prevAudioPath !== destPath && fs.existsSync(prevAudioPath)) {
    try {
      fs.unlinkSync(prevAudioPath);
    } catch {
      // Best-effort cleanup
    }
  }

  const stagedPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
  fs.copyFileSync(tmpOutPath, stagedPath);
  fs.unlinkSync(tmpOutPath);
  fs.renameSync(stagedPath, destPath);

  const stat = fs.statSync(destPath);
  const probedDuration = probeAudioDurationSeconds(destPath);
  const summedDuration = recordedClips.reduce(
    (acc, c) => acc + (c.recording.durationSeconds || 0),
    gapSeconds * Math.max(0, recordedClips.length - 1),
  );
  const durationSeconds =
    probedDuration !== undefined
      ? probedDuration
      : summedDuration > 0
        ? Math.round(summedDuration * 10) / 10
        : undefined;

  const refreshedScenes = item.scenes.map((scene) => {
    if (!scene.recording || scene.recording.durationSeconds !== undefined) return scene;
    const d = probeAudioDurationSeconds(scene.recording.audioPath);
    return d !== undefined ? { ...scene, recording: { ...scene.recording, durationSeconds: d } } : scene;
  });

  const now = new Date().toISOString();
  const updated: VoiceoverItem = {
    ...item,
    scenes: refreshedScenes,
    status: 'recorded',
    updatedAt: now,
    recordedAt: now,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    mimeType: 'audio/wav',
    audioFilename: filename,
    audioPath: destPath,
    audioSizeBytes: stat.size,
  };

  file.items[idx] = updated;
  saveQueueFile(file, opts);
  return updated;
}

export function deleteVoiceover(
  id: string,
  opts?: VoiceoverStoreOptions,
): { removed: VoiceoverItem | null; remainingCount: number } {
  const file = loadQueueFile(opts);
  const idx = file.items.findIndex((i) => i.id === id);
  if (idx < 0) {
    return { removed: null, remainingCount: file.items.length };
  }

  const [removed] = file.items.splice(idx, 1);
  if (removed.audioPath && fs.existsSync(removed.audioPath)) {
    try {
      fs.unlinkSync(removed.audioPath);
    } catch {
      // Best-effort cleanup
    }
  }

  const safeId = sanitizeId(id);
  if (safeId) {
    const sceneDir = path.join(resolveAudioDir(opts), safeId);
    if (fs.existsSync(sceneDir)) {
      try {
        fs.rmSync(sceneDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    }
  }

  saveQueueFile(file, opts);
  return { removed, remainingCount: file.items.length };
}
