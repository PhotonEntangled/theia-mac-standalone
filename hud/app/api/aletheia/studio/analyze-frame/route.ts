import { NextRequest, NextResponse } from 'next/server';
import {
  extractSceneSourceSnippet,
  loadStudioManifest,
  readNotes,
  resolveFrameContext,
  sanitizeVideoFileName,
  saveFrameThumbnail,
  type StudioDirectorNote,
  writeNotes,
} from '@/app/lib/server/kurzgesagtStudio';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_PROXY = 'http://127.0.0.1:30190/api/aletheia/v1';

function proxyBase(): string {
  const configured = process.env.JARVIS_AI_PROXY?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  return DEFAULT_PROXY;
}

function authHeaders(): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function callAnalyzer(params: {
  model: string;
  systemPrompt: string;
  userText: string;
  imageDataUrl?: string;
}): Promise<{ observation: string; remotionFix: string } | null> {
  const content: Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> = [
    { type: 'text', text: params.userText },
  ];
  if (params.imageDataUrl && params.imageDataUrl.startsWith('data:image/')) {
    content.push({ type: 'image_url', image_url: { url: params.imageDataUrl } });
  }

  const res = await fetch(`${proxyBase()}/chat/completions`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      model: params.model,
      temperature: 0.15,
      max_tokens: 700,
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: content.length === 1 ? params.userText : content },
      ],
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(25_000),
  });

  if (!res.ok) return null;
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const raw = data.choices?.[0]?.message?.content ?? '';
  const parsed = extractJsonObject(raw);
  if (!parsed) return null;
  const observation = typeof parsed.observation === 'string' ? parsed.observation.trim() : '';
  const remotionFix = typeof parsed.remotionFix === 'string' ? parsed.remotionFix.trim() : '';
  if (!observation) return null;
  return {
    observation,
    remotionFix: remotionFix || 'Inspect the scene component layout and spring timing around this frame.',
  };
}

export async function POST(req: NextRequest) {
  let body: {
    file?: string;
    timestampSec?: number;
    imageDataUrl?: string;
    userHint?: string;
    autoSave?: boolean;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const file = sanitizeVideoFileName(body.file || 'SozoProposalFilm.mp4');
  if (!file) {
    return NextResponse.json({ ok: false, error: 'Video file not found' }, { status: 404 });
  }

  const manifest = loadStudioManifest(file);
  const ctx = resolveFrameContext(manifest, Number(body.timestampSec) || 0);
  const codeSnippet = extractSceneSourceSnippet(
    ctx.scene.sourceFile,
    ctx.scene.startLine,
    ctx.scene.endLine,
    4600,
  );
  const userHint = typeof body.userHint === 'string' ? body.userHint.trim() : '';
  const imageDataUrl =
    typeof body.imageDataUrl === 'string' && body.imageDataUrl.startsWith('data:image/')
      ? body.imageDataUrl
      : undefined;

  const systemPrompt = [
    'You are a precision Remotion motion-graphics director auditing a paused video frame.',
    'Return ONLY valid JSON (no markdown fences, no prose outside JSON) with this exact schema:',
    '{',
    '  "observation": "1-2 concise plain-English sentences describing what needs changing on this exact frame (zero AI cliches, zero em-dashes).",',
    '  "remotionFix": "Concrete Remotion code change naming the exact component, element, style, or timing prop in sourceFile."',
    '}',
    'If the user provided a hint, honor it directly and translate it into an exact frame-level observation and Remotion fix.',
    'If no hint was provided, inspect the frame and code for layout overlaps, subtitle/caption collisions, weak contrast, clipped elements, static holds, or visual-to-narration mismatches.',
  ].join('\n');

  const userText = [
    `Video: ${file} (${manifest.compositionId}, ${manifest.width}x${manifest.height} @ ${ctx.fps}fps)`,
    `Paused at: ${ctx.formattedTime} (Frame ${ctx.frame} of ${ctx.totalFrames})`,
    `Scene: ${ctx.scene.id} — "${ctx.scene.title}"`,
    `Component: ${ctx.scene.componentName} in ${ctx.scene.sourceFile} (lines ${ctx.scene.startLine ?? '?'}-${ctx.scene.endLine ?? '?'})`,
    `Active Narration Beat: ${ctx.beat ? `[${ctx.beat.id}] "${ctx.beat.text}" (${ctx.beat.startFrame}-${ctx.beat.endFrame})` : 'None'}`,
    userHint ? `User hint / focus: ${userHint}` : 'User hint: None (perform an autonomous director audit of this frame).',
    codeSnippet ? `\nRelevant Remotion code:\n${codeSnippet}` : '',
  ].filter(Boolean).join('\n');

  const visionModel = process.env.JARVIS_STUDIO_VISION_MODEL?.trim() || 'google/gemini-3.8-flash';
  const fallbackModel = 'qwen/qwen4-35b-a3b';

  let result: { observation: string; remotionFix: string } | null = null;
  try {
    result = await callAnalyzer({
      model: imageDataUrl ? visionModel : fallbackModel,
      systemPrompt,
      userText,
      imageDataUrl,
    });
  } catch {
    result = null;
  }

  if (!result && imageDataUrl) {
    try {
      result = await callAnalyzer({
        model: fallbackModel,
        systemPrompt,
        userText: `${userText}\n\nNote: Vision attachment unavailable; diagnose from code and beat timing.`,
      });
    } catch {
      result = null;
    }
  }

  if (!result) {
    result = {
      observation: userHint
        ? `At ${ctx.formattedTime} (Frame ${ctx.frame}, ${ctx.scene.componentName}): ${userHint}`
        : `Review ${ctx.scene.componentName} at ${ctx.formattedTime} (Frame ${ctx.frame}) during beat "${ctx.beat?.text ?? ctx.scene.title}" for layout spacing and motion pacing.`,
      remotionFix: `Inspect ${ctx.scene.sourceFile}${ctx.scene.startLine ? `:${ctx.scene.startLine}` : ''} (${ctx.scene.componentName}) around local frame ${Math.max(0, ctx.frame - ctx.scene.startFrame)}.`,
    };
  }

  let savedNote: StudioDirectorNote | undefined;
  let notes: StudioDirectorNote[] | undefined;

  if (body.autoSave !== false) {
    const id = `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    if (imageDataUrl) saveFrameThumbnail(id, imageDataUrl);
    savedNote = {
      id,
      videoFile: file,
      createdAt: Date.now(),
      author: 'theia-vision',
      status: 'open',
      timestampSec: ctx.timestampSec,
      formattedTime: ctx.formattedTime,
      frame: ctx.frame,
      fps: ctx.fps,
      sceneId: ctx.scene.id,
      sceneTitle: ctx.scene.title,
      componentName: ctx.scene.componentName,
      sourceFile: ctx.scene.sourceFile,
      beatId: ctx.beat?.id ?? '',
      beatText: ctx.beat?.text ?? '',
      note: result.observation,
      remotionFix: result.remotionFix,
      ...(imageDataUrl ? { thumbnailDataUrl: imageDataUrl } : {}),
    };
    const nextNotes = [...readNotes(file), savedNote];
    writeNotes(file, nextNotes);
    notes = readNotes(file);
  }

  return NextResponse.json({
    ok: true,
    observation: result.observation,
    remotionFix: result.remotionFix,
    frameContext: ctx,
    ...(savedNote ? { savedNote, notes } : {}),
  });
}
