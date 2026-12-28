export const MAX_VISION_IMAGES = 6;
export const MAX_INLINE_TEXT_BYTES = 6_000;

export interface UserMessageAttachment {
  id: string;
  kind: 'image' | 'video' | 'file';
  name: string;
  mime: string;
  size: number;
  previewUrl?: string;
  memoryFileId?: string;
  frameCount?: number;
}

export interface PreparedAttachment extends UserMessageAttachment {
  dataUrls?: string[];
  inlineText?: string;
}

export interface ComposerSendPayload {
  images: Array<{ name: string; dataUrl: string }>;
  attachments: UserMessageAttachment[];
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function buildAttachmentPromptAndImages(
  userText: string,
  attachments: PreparedAttachment[],
): {
  promptText: string;
  images: Array<{ name: string; dataUrl: string }>;
  summaryAttachments: UserMessageAttachment[];
} {
  const images: Array<{ name: string; dataUrl: string }> = [];
  const fileNotes: string[] = [];

  for (const att of attachments) {
    if (att.kind === 'image' && Array.isArray(att.dataUrls)) {
      for (const url of att.dataUrls) {
        if (images.length >= MAX_VISION_IMAGES) break;
        if (typeof url === 'string' && url.startsWith('data:image/')) {
          images.push({ name: att.name, dataUrl: url });
        }
      }
    }
  }

  for (const att of attachments) {
    if (att.kind === 'video') {
      const frames = Array.isArray(att.dataUrls) ? att.dataUrls : [];
      let addedFrames = 0;
      for (const url of frames) {
        if (images.length >= MAX_VISION_IMAGES) break;
        if (typeof url === 'string' && url.startsWith('data:image/')) {
          images.push({ name: `${att.name} [frame ${addedFrames + 1}]`, dataUrl: url });
          addedFrames += 1;
        }
      }
      const memRef = att.memoryFileId ? `memory_files id="${att.memoryFileId}"` : 'uploaded locally';
      const frameNote = addedFrames > 0 ? `${addedFrames} keyframes attached for visual inspection` : 'no keyframes extracted';
      fileNotes.push(`[Attached video: "${att.name}" (${formatFileSize(att.size)}) — ${memRef}; ${frameNote}]`);
    } else if (att.kind === 'file') {
      const memRef = att.memoryFileId ? `memory_files id="${att.memoryFileId}" (use memory_files read/search)` : 'uploaded locally';
      let note = `[Attached file: "${att.name}" (${att.mime || 'file'}, ${formatFileSize(att.size)}) — ${memRef}]`;
      if (att.inlineText && att.inlineText.trim()) {
        note += `\n\`\`\`\n${att.inlineText.slice(0, MAX_INLINE_TEXT_BYTES)}\n\`\`\``;
      }
      fileNotes.push(note);
    }
  }

  const trimmed = userText.trim();
  const baseText =
    trimmed ||
    (attachments.some((a) => a.kind === 'file' || a.kind === 'video')
      ? 'Please inspect the attached image(s)/file(s).'
      : 'Please inspect the attached image(s).');

  const promptText = fileNotes.length > 0 ? `${baseText}\n\n${fileNotes.join('\n')}` : baseText;

  const summaryAttachments: UserMessageAttachment[] = attachments.map((att) => ({
    id: att.id,
    kind: att.kind,
    name: att.name,
    mime: att.mime,
    size: att.size,
    ...(att.previewUrl ? { previewUrl: att.previewUrl } : {}),
    ...(att.memoryFileId ? { memoryFileId: att.memoryFileId } : {}),
    ...(att.frameCount !== undefined ? { frameCount: att.frameCount } : {}),
  }));

  return { promptText, images, summaryAttachments };
}

export function messagesHaveImage(messages: ReadonlyArray<{ content?: unknown }>): boolean {
  for (const msg of messages) {
    if (!msg || !Array.isArray(msg.content)) continue;
    for (const part of msg.content as Array<{ type?: unknown }>) {
      if (part && (part.type === 'image_url' || part.type === 'input_image')) {
        return true;
      }
    }
  }
  return false;
}
