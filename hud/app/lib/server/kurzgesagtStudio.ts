import fs from 'fs';
import path from 'path';

export const STUDIO_ROOT =
  process.env.KURZGESAGT_STUDIO_DIR?.trim() || 'C:\\Projects\\Aletheia Nexus\\kurzgesagt-studio';
export const OUT_DIR = path.join(STUDIO_ROOT, 'out');
export const NOTES_DIR = path.join(OUT_DIR, 'review-notes');
export const FRAMES_DIR = path.join(NOTES_DIR, 'frames');

export interface StudioSceneMeta {
  id: string;
  title: string;
  startSec: number;
  endSec: number;
  startFrame: number;
  endFrame: number;
  durationInFrames: number;
  componentName: string;
  sourceFile: string;
  startLine?: number;
  endLine?: number;
}

export interface StudioBeatMeta {
  id: string;
  sceneId: string;
  text: string;
  startSec: number;
  endSec: number;
  startFrame: number;
  endFrame: number;
}

export interface StudioProjectManifest {
  slug: string;
  title: string;
  compositionId: string;
  width: number;
  height: number;
  fps: number;
  scriptPath: string;
  timingsPath: string;
  audioOutPath?: string;
  scenesFile: string;
  sceneComponentPrefix?: string;
  outputFile: string;
  renderReportPath?: string;
  copyToDownloads?: boolean;
}

export interface StudioManifest {
  videoFile: string;
  projectSlug?: string;
  compositionId: string;
  fps: number;
  width: number;
  height: number;
  totalDurationSec: number;
  totalFrames: number;
  scenes: StudioSceneMeta[];
  beats: StudioBeatMeta[];
}

export function listStudioProjectManifests(): StudioProjectManifest[] {
  const dir = path.join(STUDIO_ROOT, 'projects');
  try {
    if (!fs.existsSync(dir)) return [];
    const list: StudioProjectManifest[] = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.manifest.json')) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8')) as StudioProjectManifest;
        if (parsed?.slug && parsed?.compositionId) list.push(parsed);
      } catch {
        // skip invalid manifest
      }
    }
    return list;
  } catch {
    return [];
  }
}

export function findProjectManifestForVideo(videoFile: string): StudioProjectManifest | null {
  const lower = videoFile.trim().toLowerCase();
  const manifests = listStudioProjectManifests();
  return (
    manifests.find((m) => m.outputFile.toLowerCase() === lower) ??
    manifests.find((m) => m.slug.toLowerCase() === lower) ??
    null
  );
}

export function readPipelineState(): Record<string, unknown> | null {
  const statePath = path.join(OUT_DIR, '.pipeline-state.json');
  try {
    if (!fs.existsSync(statePath)) return null;
    return JSON.parse(fs.readFileSync(statePath, 'utf-8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface StudioDirectorNote {
  id: string;
  videoFile: string;
  createdAt: number;
  author: 'user' | 'voice' | 'theia-vision';
  status: 'open' | 'addressed';
  timestampSec: number;
  formattedTime: string;
  frame: number;
  fps: number;
  sceneId: string;
  sceneTitle: string;
  componentName: string;
  sourceFile: string;
  beatId: string;
  beatText: string;
  note: string;
  remotionFix?: string;
  thumbnailDataUrl?: string;
}

export interface StudioVideoEntry {
  file: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface FrameContext {
  timestampSec: number;
  formattedTime: string;
  frame: number;
  fps: number;
  totalFrames: number;
  scene: StudioSceneMeta;
  beat: StudioBeatMeta | null;
}

export function sanitizeVideoFileName(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^[a-zA-Z0-9._-]+\.mp4$/.test(trimmed)) return null;
  const fullPath = path.join(OUT_DIR, trimmed);
  try {
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

export function listStudioVideos(): StudioVideoEntry[] {
  try {
    if (!fs.existsSync(OUT_DIR)) return [];
    const entries = fs.readdirSync(OUT_DIR);
    const videos: StudioVideoEntry[] = [];
    for (const name of entries) {
      if (!/^[a-zA-Z0-9._-]+\.mp4$/i.test(name)) continue;
      const fullPath = path.join(OUT_DIR, name);
      try {
        const st = fs.statSync(fullPath);
        if (st.isFile()) {
          videos.push({ file: name, sizeBytes: st.size, mtimeMs: st.mtimeMs });
        }
      } catch {
        // skip unreadable entry
      }
    }
    videos.sort((a, b) => {
      if (a.file === 'SozoProposalFilm.mp4') return -1;
      if (b.file === 'SozoProposalFilm.mp4') return 1;
      return b.mtimeMs - a.mtimeMs;
    });
    return videos;
  } catch {
    return [];
  }
}

export function formatTimestamp(sec: number): string {
  const clamped = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(clamped / 60);
  const rem = clamped - mins * 60;
  const wholeSecs = Math.floor(rem);
  const centis = Math.floor((rem - wholeSecs) * 100);
  return `${String(mins).padStart(2, '0')}:${String(wholeSecs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function scanComponentLineRanges(sourceFile: string, componentNames: string[]): Map<string, { startLine: number; endLine: number }> {
  const ranges = new Map<string, { startLine: number; endLine: number }>();
  const fullPath = path.join(STUDIO_ROOT, sourceFile);
  try {
    if (!fs.existsSync(fullPath)) return ranges;
    const lines = fs.readFileSync(fullPath, 'utf-8').split(/\r?\n/);
    const hits: Array<{ name: string; line: number }> = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const name of componentNames) {
        if (
          line.includes(`export const ${name}`) ||
          line.includes(`export function ${name}`) ||
          line.includes(`const ${name}:`) ||
          line.includes(`function ${name}(`)
        ) {
          hits.push({ name, line: i + 1 });
        }
      }
    }
    for (let i = 0; i < hits.length; i++) {
      const current = hits[i];
      const next = hits[i + 1];
      const endLine = next ? Math.max(current.line, next.line - 1) : lines.length;
      ranges.set(current.name, { startLine: current.line, endLine });
    }
  } catch {
    // non-fatal
  }
  return ranges;
}

interface RawTimingFile {
  fps?: number;
  width?: number;
  height?: number;
  totalDurationSec?: number;
  totalFrames?: number;
  scenes?: Array<{
    id?: string;
    title?: string;
    startSec?: number;
    endSec?: number;
    startFrame?: number;
    endFrame?: number;
    durationInFrames?: number;
  }>;
  beats?: Array<{
    id?: string;
    sceneId?: string;
    text?: string;
    startSec?: number;
    endSec?: number;
    startFrame?: number;
    endFrame?: number;
  }>;
}

export function loadStudioManifest(videoFile: string): StudioManifest {
  const matched = findProjectManifestForVideo(videoFile);
  const isSozo = matched ? matched.slug === 'sozo' : /sozo/i.test(videoFile);
  const compositionId = matched?.compositionId || (isSozo ? 'SozoProposalFilm' : 'KurzgesagtShort');
  const timingsPath = matched
    ? path.join(STUDIO_ROOT, matched.timingsPath)
    : path.join(STUDIO_ROOT, 'src', 'data', isSozo ? 'sozo-timings.json' : 'timings.json');
  const sourceFile = matched?.scenesFile || (isSozo ? 'src/scenes/SozoScenes.tsx' : 'src/scenes/Scenes.tsx');
  const componentPrefix = matched?.sceneComponentPrefix || (isSozo ? 'SozoScene' : 'Scene');

  let raw: RawTimingFile = {};
  try {
    if (fs.existsSync(timingsPath)) {
      raw = JSON.parse(fs.readFileSync(timingsPath, 'utf-8')) as RawTimingFile;
    }
  } catch {
    raw = {};
  }

  const scriptTitles = new Map<string, string>();
  if (!isSozo) {
    try {
      const scriptPath = path.join(STUDIO_ROOT, 'src', 'data', 'script.json');
      if (fs.existsSync(scriptPath)) {
        const s = JSON.parse(fs.readFileSync(scriptPath, 'utf-8')) as {
          scenes?: Array<{ id?: string; headline?: string; title?: string }>;
        };
        for (const sc of s.scenes ?? []) {
          if (sc.id) scriptTitles.set(sc.id, sc.title || sc.headline || sc.id);
        }
      }
    } catch {
      // ignore
    }
  }

  const fps = typeof raw.fps === 'number' && raw.fps > 0 ? raw.fps : (matched?.fps ?? 60);
  const width = typeof raw.width === 'number' && raw.width > 0 ? raw.width : (matched?.width ?? (isSozo ? 1920 : 1080));
  const height = typeof raw.height === 'number' && raw.height > 0 ? raw.height : (matched?.height ?? (isSozo ? 1080 : 1920));
  const totalDurationSec = typeof raw.totalDurationSec === 'number' && raw.totalDurationSec > 0 ? raw.totalDurationSec : 60;
  const totalFrames = typeof raw.totalFrames === 'number' && raw.totalFrames > 0 ? raw.totalFrames : Math.ceil(totalDurationSec * fps);

  const rawScenes = Array.isArray(raw.scenes) ? raw.scenes : [];
  const componentNames = rawScenes.map((_, idx) => `${componentPrefix}${idx + 1}`);
  const lineRanges = scanComponentLineRanges(sourceFile, componentNames);

  const scenes: StudioSceneMeta[] = rawScenes.map((s, idx) => {
    const id = s.id || `scene_${idx + 1}`;
    const componentName = componentNames[idx] || `Scene${idx + 1}`;
    const startSec = typeof s.startSec === 'number' ? s.startSec : 0;
    const endSec = typeof s.endSec === 'number' ? s.endSec : startSec + 5;
    const startFrame = typeof s.startFrame === 'number' ? s.startFrame : Math.round(startSec * fps);
    const endFrame = typeof s.endFrame === 'number' ? s.endFrame : Math.round(endSec * fps);
    const durationInFrames = typeof s.durationInFrames === 'number' ? s.durationInFrames : Math.max(1, endFrame - startFrame);
    const range = lineRanges.get(componentName);
    return {
      id,
      title: s.title || scriptTitles.get(id) || id,
      startSec,
      endSec,
      startFrame,
      endFrame,
      durationInFrames,
      componentName,
      sourceFile,
      ...(range ? { startLine: range.startLine, endLine: range.endLine } : {}),
    };
  });

  const beats: StudioBeatMeta[] = (Array.isArray(raw.beats) ? raw.beats : []).map((b, idx) => {
    const startSec = typeof b.startSec === 'number' ? b.startSec : 0;
    const endSec = typeof b.endSec === 'number' ? b.endSec : startSec;
    return {
      id: b.id || `beat_${idx + 1}`,
      sceneId: b.sceneId || scenes[0]?.id || 'scene_1',
      text: b.text || '',
      startSec,
      endSec,
      startFrame: typeof b.startFrame === 'number' ? b.startFrame : Math.round(startSec * fps),
      endFrame: typeof b.endFrame === 'number' ? b.endFrame : Math.round(endSec * fps),
    };
  });

  return {
    videoFile,
    ...(matched?.slug ? { projectSlug: matched.slug } : {}),
    compositionId,
    fps,
    width,
    height,
    totalDurationSec,
    totalFrames,
    scenes,
    beats,
  };
}

export function resolveFrameContext(manifest: StudioManifest, rawTimestampSec: number): FrameContext {
  const clamped = Math.max(0, Math.min(manifest.totalDurationSec, Number.isFinite(rawTimestampSec) ? rawTimestampSec : 0));
  const frame = Math.min(manifest.totalFrames, Math.max(0, Math.round(clamped * manifest.fps)));

  let scene =
    manifest.scenes.find((s) => clamped >= s.startSec && clamped <= s.endSec) ??
    manifest.scenes.reduce<StudioSceneMeta | null>((best, s) => {
      if (!best) return s;
      const dBest = Math.min(Math.abs(clamped - best.startSec), Math.abs(clamped - best.endSec));
      const dCur = Math.min(Math.abs(clamped - s.startSec), Math.abs(clamped - s.endSec));
      return dCur < dBest ? s : best;
    }, null);

  if (!scene) {
    scene = {
      id: 'scene_1',
      title: 'Scene 1',
      startSec: 0,
      endSec: manifest.totalDurationSec,
      startFrame: 0,
      endFrame: manifest.totalFrames,
      durationInFrames: manifest.totalFrames,
      componentName: manifest.compositionId === 'SozoProposalFilm' ? 'SozoScene1' : 'Scene1',
      sourceFile: manifest.compositionId === 'SozoProposalFilm' ? 'src/scenes/SozoScenes.tsx' : 'src/scenes/Scenes.tsx',
    };
  }

  const sceneBeats = manifest.beats.filter((b) => b.sceneId === scene.id);
  const beat =
    manifest.beats.find((b) => clamped >= b.startSec && clamped <= b.endSec) ??
    sceneBeats.reduce<StudioBeatMeta | null>((best, b) => {
      if (!best) return b;
      const dBest = Math.min(Math.abs(clamped - best.startSec), Math.abs(clamped - best.endSec));
      const dCur = Math.min(Math.abs(clamped - b.startSec), Math.abs(clamped - b.endSec));
      return dCur < dBest ? b : best;
    }, null);

  return {
    timestampSec: Number(clamped.toFixed(3)),
    formattedTime: formatTimestamp(clamped),
    frame,
    fps: manifest.fps,
    totalFrames: manifest.totalFrames,
    scene,
    beat,
  };
}

export function extractSceneSourceSnippet(
  sourceFile: string,
  startLine?: number,
  endLine?: number,
  maxChars = 4800,
): string {
  const fullPath = path.join(STUDIO_ROOT, sourceFile);
  try {
    if (!fs.existsSync(fullPath)) return '';
    const lines = fs.readFileSync(fullPath, 'utf-8').split(/\r?\n/);
    const start = Math.max(0, (startLine ?? 1) - 1);
    const end = Math.min(lines.length, endLine ?? Math.min(lines.length, start + 140));
    const slice = lines.slice(start, end).map((l, idx) => `${start + idx + 1}: ${l}`).join('\n');
    return slice.length > maxChars ? `${slice.slice(0, maxChars)}\n... [truncated]` : slice;
  } catch {
    return '';
  }
}

function notesFilePath(videoFile: string): string {
  return path.join(NOTES_DIR, `${videoFile}.notes.json`);
}

export type SlimStudioDirectorNote = Omit<StudioDirectorNote, 'thumbnailDataUrl'>;

export function buildSlimDirectorNotes(notes: StudioDirectorNote[]): SlimStudioDirectorNote[] {
  return [...notes]
    .sort((a, b) => a.frame - b.frame || a.createdAt - b.createdAt)
    .map(({ thumbnailDataUrl: _thumb, ...rest }) => rest);
}

export function formatDirectorNotesMarkdown(videoFile: string, notes: StudioDirectorNote[]): string {
  const sorted = buildSlimDirectorNotes(notes);
  const openNotes = sorted.filter((n) => n.status === 'open');
  const closedNotes = sorted.filter((n) => n.status !== 'open');
  const lines: string[] = [
    `# Director Notes — ${videoFile}`,
    '',
    `- **Total:** ${sorted.length} · **Open:** ${openNotes.length} · **Done/Addressed:** ${closedNotes.length}`,
    `- **Updated:** ${new Date().toISOString()}`,
    '',
  ];

  const renderGroup = (title: string, items: SlimStudioDirectorNote[]) => {
    lines.push(`## ${title} (${items.length})`, '');
    if (items.length === 0) {
      lines.push('_None._', '');
      return;
    }
    for (const [idx, n] of items.entries()) {
      lines.push(
        `### ${idx + 1}. [${n.formattedTime} · f${n.frame}] ${n.sceneTitle || n.sceneId} (\`${n.componentName}\`)`,
        `- **ID:** \`${n.id}\` · **Status:** \`${n.status}\` · **Author:** \`${n.author}\``,
        `- **Source:** \`${n.sourceFile}\`${n.beatId ? ` · **Beat:** \`${n.beatId}\`` : ''}`,
        ...(n.beatText ? [`- **Narration:** ${n.beatText}`] : []),
        `- **Note:** ${n.note}`,
        ...(n.remotionFix ? [`- **Remotion Fix:** ${n.remotionFix}`] : []),
        '',
      );
    }
  };

  renderGroup('Open Notes', openNotes);
  renderGroup('Done / Addressed Notes', closedNotes);
  return lines.join('\n');
}

function resolveSpineOriginForSync(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return 'http://127.0.0.1:30190';
}

function syncNotesToAletheiaServer(
  videoFile: string,
  slimNotes: SlimStudioDirectorNote[],
  markdown: string,
): void {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  void fetch(`${resolveSpineOriginForSync()}/api/aletheia/studio/sync-notes`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ videoFile, summaryNotes: slimNotes, markdown }),
    signal: AbortSignal.timeout(4_500),
  }).catch(() => {
    // non-fatal when spine is offline
  });
}

export function readNotes(videoFile: string): StudioDirectorNote[] {
  const filePath = notesFilePath(videoFile);
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
    return Array.isArray(parsed) ? (parsed as StudioDirectorNote[]) : [];
  } catch {
    return [];
  }
}

export function writeNotes(videoFile: string, notes: StudioDirectorNote[]): void {
  fs.mkdirSync(NOTES_DIR, { recursive: true });
  const sorted = [...notes].sort((a, b) => a.frame - b.frame || a.createdAt - b.createdAt);
  fs.writeFileSync(notesFilePath(videoFile), JSON.stringify(sorted, null, 2), 'utf-8');
  const slim = buildSlimDirectorNotes(sorted);
  const markdown = formatDirectorNotesMarkdown(videoFile, sorted);
  fs.writeFileSync(path.join(NOTES_DIR, `${videoFile}.notes.summary.json`), JSON.stringify(slim, null, 2), 'utf-8');
  fs.writeFileSync(path.join(NOTES_DIR, `${videoFile}.notes.md`), markdown, 'utf-8');
  syncNotesToAletheiaServer(videoFile, slim, markdown);
}

export function saveFrameThumbnail(noteId: string, thumbnailDataUrl?: string): void {
  if (!thumbnailDataUrl || !thumbnailDataUrl.startsWith('data:image/')) return;
  const comma = thumbnailDataUrl.indexOf(',');
  if (comma < 0) return;
  try {
    fs.mkdirSync(FRAMES_DIR, { recursive: true });
    const buf = Buffer.from(thumbnailDataUrl.slice(comma + 1), 'base64');
    fs.writeFileSync(path.join(FRAMES_DIR, `${noteId}.jpg`), buf);
  } catch {
    // non-fatal
  }
}

export function deleteFrameThumbnail(noteId: string): void {
  try {
    const p = path.join(FRAMES_DIR, `${noteId}.jpg`);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch {
    // non-fatal
  }
}
