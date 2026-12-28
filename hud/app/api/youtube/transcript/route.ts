import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { NextRequest, NextResponse } from 'next/server';
import { ALETHEIA_YOUTUBE_VAULT_DIR } from '@/app/lib/server/youtubeAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const execFileAsync = promisify(execFile);
const MAX_BATCH = 5;
const DEFAULT_ORIGIN = 'http://127.0.0.1:30190';

function spineOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_ORIGIN;
}

function spineHeaders(): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const h: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

function formatMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56) || 'video';
}

function extractBalancedJsonObject(text: string, marker: string): string | null {
  const idx = text.indexOf(marker);
  if (idx < 0) return null;
  const start = text.indexOf('{', idx + marker.length);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

async function fetchTranscriptFromWatchPage(videoId: string): Promise<{
  title?: string;
  channel?: string;
  lines: string[];
  language?: string;
  kind?: string;
} | null> {
  const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) return null;
  const html = await res.text();
  const playerJson = extractBalancedJsonObject(html, 'var ytInitialPlayerResponse =');
  if (!playerJson) return null;
  const player = JSON.parse(playerJson) as {
    videoDetails?: { title?: string; author?: string };
    captions?: {
      playerCaptionsTracklistRenderer?: {
        captionTracks?: Array<{ baseUrl?: string; languageCode?: string; kind?: string }>;
      };
    };
  };
  const tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
  const english =
    tracks.find((t) => t.languageCode?.startsWith('en') && t.kind !== 'asr') ??
    tracks.find((t) => t.languageCode?.startsWith('en')) ??
    tracks[0];
  if (!english?.baseUrl) return null;

  const capUrl = `${english.baseUrl}${english.baseUrl.includes('?') ? '&' : '?'}fmt=json3`;
  const capRes = await fetch(capUrl, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  if (!capRes.ok) return null;
  const capJson = (await capRes.json().catch(() => null)) as {
    events?: Array<{ tStartMs?: number; segs?: Array<{ utf8?: string }> }>;
  } | null;
  if (!capJson?.events?.length) return null;

  const lines: string[] = [];
  for (const ev of capJson.events) {
    const text = (ev.segs ?? [])
      .map((s) => s.utf8 || '')
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    lines.push(`[${formatMs(ev.tStartMs ?? 0)}] ${text}`);
  }
  if (!lines.length) return null;
  return {
    title: player.videoDetails?.title,
    channel: player.videoDetails?.author,
    lines,
    language: english.languageCode || 'en',
    kind: english.kind === 'asr' ? 'auto-captions' : 'manual-captions',
  };
}

async function fetchTranscriptViaYtDlp(videoId: string): Promise<{ lines: string[]; kind: string } | null> {
  const tmpDir = path.join(ALETHEIA_YOUTUBE_VAULT_DIR, '.tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const outTpl = path.join(tmpDir, `${videoId}.%(ext)s`);
  try {
    await execFileAsync(
      'yt-dlp',
      [
        '--skip-download',
        '--write-sub',
        '--write-auto-sub',
        '--sub-lang',
        'en',
        '--sub-format',
        'vtt',
        '-o',
        outTpl,
        `https://www.youtube.com/watch?v=${videoId}`,
      ],
      { timeout: 25_000 },
    );
    const vttFile = fs.readdirSync(tmpDir).find((f) => f.startsWith(`${videoId}.`) && f.endsWith('.vtt'));
    if (!vttFile) return null;
    const raw = fs.readFileSync(path.join(tmpDir, vttFile), 'utf-8');
    try {
      fs.unlinkSync(path.join(tmpDir, vttFile));
    } catch {
      /* ignore */
    }
    const lines: string[] = [];
    let currentTime = '00:00';
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line === 'WEBVTT' || line.startsWith('Kind:') || line.startsWith('Language:')) continue;
      const tm = line.match(/^(?:\d{2}:)?(\d{2}:\d{2})\.\d{3}\s*-->/);
      if (tm?.[1]) {
        currentTime = tm[1];
        continue;
      }
      const clean = line.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      if (!clean || lines[lines.length - 1]?.endsWith(clean)) continue;
      lines.push(`[${currentTime}] ${clean}`);
    }
    return lines.length ? { lines, kind: 'yt-dlp-vtt' } : null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  let body: {
    videos?: Array<{ id: string; title?: string; channel?: string; published?: string | null }>;
    compileDirective?: boolean;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request.' }, { status: 400 });
  }

  const videos = Array.isArray(body.videos) ? body.videos.filter((v) => v?.id) : [];
  if (videos.length === 0) {
    return NextResponse.json({ ok: false, error: 'Provide at least 1 video.' }, { status: 400 });
  }
  if (videos.length > MAX_BATCH) {
    return NextResponse.json(
      { ok: false, error: `Batch cap is ${MAX_BATCH} videos per run to prevent auto-analysis floods.` },
      { status: 400 },
    );
  }

  fs.mkdirSync(ALETHEIA_YOUTUBE_VAULT_DIR, { recursive: true });
  const results: Array<{
    videoId: string;
    ok: boolean;
    vaultFile?: string;
    directiveFile?: string;
    lineCount?: number;
    error?: string;
  }> = [];

  for (const v of videos) {
    const id = String(v.id).trim();
    try {
      const watchRes = await fetchTranscriptFromWatchPage(id);
      const ytdlpRes = !watchRes ? await fetchTranscriptViaYtDlp(id) : null;
      const lines = watchRes?.lines ?? ytdlpRes?.lines ?? [];
      if (lines.length === 0) {
        results.push({ videoId: id, ok: false, error: 'NO_CAPTIONS_AVAILABLE' });
        continue;
      }

      const title = v.title || watchRes?.title || `YouTube ${id}`;
      const channel = v.channel || watchRes?.channel || 'Unknown Channel';
      const fileName = `${id}-${slugify(title)}.md`;
      const vaultFile = path.join(ALETHEIA_YOUTUBE_VAULT_DIR, fileName);
      const url = `https://www.youtube.com/watch?v=${id}`;

      const md = [
        '---',
        `source_type: youtube`,
        `video_id: "${id}"`,
        `title: "${title.replace(/"/g, '\\"')}"`,
        `channel: "${channel.replace(/"/g, '\\"')}"`,
        `url: "${url}"`,
        `caption_kind: "${watchRes?.kind ?? ytdlpRes?.kind ?? 'captions'}"`,
        `editorial_state: AI_PROPOSED`,
        `ingested_at: "${new Date().toISOString()}"`,
        '---',
        '',
        `# ${title}`,
        '',
        `- **Channel:** ${channel}`,
        `- **URL:** ${url}`,
        `- **Lines:** ${lines.length}`,
        '',
        '## Verbatim Timestamped Transcript (`QUOTE` Source)',
        '',
        ...lines,
        '',
      ].join('\n');

      fs.writeFileSync(vaultFile, md, 'utf-8');

      let directiveFile: string | undefined;
      if (body.compileDirective !== false) {
        try {
          const compRes = await fetch(`${spineOrigin()}/api/aletheia/research/compile-directive`, {
            method: 'POST',
            headers: spineHeaders(),
            body: JSON.stringify({
              sourceType: 'youtube',
              sourceId: id,
              title,
              authorOrChannel: channel,
              url,
              transcriptText: lines.join('\n').slice(0, 28_000),
            }),
            signal: AbortSignal.timeout(45_000),
          });
          if (compRes.ok) {
            const compJson = (await compRes.json()) as { directivePath?: string; markdown?: string; fileName?: string };
            directiveFile = compJson.directivePath;
            if (compJson.markdown && compJson.fileName) {
              fs.writeFileSync(path.join(ALETHEIA_YOUTUBE_VAULT_DIR, compJson.fileName), compJson.markdown, 'utf-8');
            }
          }
        } catch {
          // Spine offline or busy; raw transcript is already saved safely
        }
      }

      results.push({
        videoId: id,
        ok: true,
        vaultFile,
        ...(directiveFile ? { directiveFile } : {}),
        lineCount: lines.length,
      });
    } catch (err) {
      results.push({ videoId: id, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }

  return NextResponse.json({
    ok: results.some((r) => r.ok),
    results,
  });
}
