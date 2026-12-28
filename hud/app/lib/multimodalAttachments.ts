'use client';

import {
  MAX_INLINE_TEXT_BYTES,
  type PreparedAttachment,
} from './multimodalFormat';

const TEXT_LIKE_EXT_RE = /\.(txt|md|markdown|json|jsonl|csv|tsv|yaml|yml|toml|ini|log|xml|html|htm|css|js|jsx|ts|tsx|py|sh|ps1|sql|env)$/i;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Failed to read file as data URL'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
    reader.readAsDataURL(file);
  });
}

export async function compressImageFile(file: File, maxEdge = 1280, quality = 0.82): Promise<string> {
  const rawUrl = await readFileAsDataUrl(file);
  if (typeof document === 'undefined') return rawUrl;

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) {
          resolve(rawUrl);
          return;
        }
        const scale = Math.min(1, maxEdge / Math.max(w, h));
        const cw = Math.max(1, Math.round(w * scale));
        const ch = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, cw, ch);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch {
        resolve(rawUrl);
      }
    };
    img.onerror = () => resolve(rawUrl);
    img.src = rawUrl;
  });
}

export async function extractVideoKeyframes(file: File, maxFrames = 4, maxEdge = 960): Promise<string[]> {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return [];
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';

  return new Promise((resolve) => {
    let settled = false;
    const finish = (frames: string[]) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      URL.revokeObjectURL(objectUrl);
      resolve(frames);
    };

    const timeout = window.setTimeout(() => finish([]), 4500);

    video.onerror = () => finish([]);
    video.onloadedmetadata = async () => {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const vw = video.videoWidth || 640;
      const vh = video.videoHeight || 360;
      const scale = Math.min(1, maxEdge / Math.max(vw, vh));
      const cw = Math.max(1, Math.round(vw * scale));
      const ch = Math.max(1, Math.round(vh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        finish([]);
        return;
      }

      const ratios = duration > 0.2 ? [0.1, 0.35, 0.65, 0.9].slice(0, maxFrames) : [0];
      const frames: string[] = [];

      for (const ratio of ratios) {
        if (settled) return;
        const targetTime = duration * ratio;
        await new Promise<void>((seekDone) => {
          const onSeeked = () => {
            video.removeEventListener('seeked', onSeeked);
            try {
              ctx.drawImage(video, 0, 0, cw, ch);
              frames.push(canvas.toDataURL('image/jpeg', 0.78));
            } catch {
              /* ignore single frame failure */
            }
            seekDone();
          };
          video.addEventListener('seeked', onSeeked);
          try {
            video.currentTime = targetTime;
          } catch {
            video.removeEventListener('seeked', onSeeked);
            seekDone();
          }
        });
      }
      finish(frames);
    };

    video.src = objectUrl;
  });
}

export async function uploadToMemoryFiles(
  file: File,
): Promise<{ id: string; name: string; kind: string; size: number } | null> {
  try {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch('/api/memory/files', { method: 'POST', body: form });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      files?: Array<{ id: string; name: string; kind: string; size: number }>;
    };
    return data.files?.[0] ?? null;
  } catch {
    return null;
  }
}

export async function prepareFilesForChat(files: FileList | File[]): Promise<PreparedAttachment[]> {
  const list = Array.from(files ?? []).slice(0, 8);
  const out: PreparedAttachment[] = [];

  for (let i = 0; i < list.length; i += 1) {
    const file = list[i];
    if (!file) continue;
    const id = `att_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 6)}`;
    const mime = file.type || '';

    if (mime.startsWith('image/')) {
      const dataUrl = await compressImageFile(file);
      out.push({
        id,
        kind: 'image',
        name: file.name || `image-${i + 1}.jpg`,
        mime: mime || 'image/jpeg',
        size: file.size,
        previewUrl: dataUrl,
        dataUrls: [dataUrl],
      });
      continue;
    }

    if (mime.startsWith('video/')) {
      const [uploaded, frames] = await Promise.all([
        uploadToMemoryFiles(file),
        extractVideoKeyframes(file, 4),
      ]);
      out.push({
        id,
        kind: 'video',
        name: uploaded?.name || file.name || `video-${i + 1}.mp4`,
        mime: mime || 'video/mp4',
        size: file.size,
        previewUrl: frames[0],
        dataUrls: frames,
        frameCount: frames.length,
        ...(uploaded?.id ? { memoryFileId: uploaded.id } : {}),
      });
      continue;
    }

    const uploaded = await uploadToMemoryFiles(file);
    let inlineText: string | undefined;
    if (
      (mime.startsWith('text/') || mime === 'application/json' || TEXT_LIKE_EXT_RE.test(file.name)) &&
      file.size <= MAX_INLINE_TEXT_BYTES
    ) {
      try {
        inlineText = await file.text();
      } catch {
        /* ignore text read error */
      }
    }

    out.push({
      id,
      kind: 'file',
      name: uploaded?.name || file.name || `file-${i + 1}`,
      mime: mime || 'application/octet-stream',
      size: file.size,
      ...(uploaded?.id ? { memoryFileId: uploaded.id } : {}),
      ...(inlineText ? { inlineText } : {}),
    });
  }

  return out;
}
