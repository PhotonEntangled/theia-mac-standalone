export interface VoiceoverSceneRecording {
  sceneIndex: number;
  sceneId: string;
  recordedAt: string;
  durationSeconds?: number;
  mimeType: string;
  audioFilename: string;
  audioPath?: string;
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
  status: 'pending' | 'recorded';
  createdAt: string;
  updatedAt: string;
  recordedAt?: string;
  durationSeconds?: number;
  mimeType?: string;
  audioFilename?: string;
  audioPath?: string;
  audioSizeBytes?: number;
}

export function isAppleWebKit(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' &&
      typeof navigator.maxTouchPoints === 'number' &&
      navigator.maxTouchPoints > 1);
  const isMacSafari =
    /Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/.test(ua);
  return isIOS || isMacSafari;
}

export function pickRecorderMimeType(): string {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return '';
  const candidates = isAppleWebKit()
    ? ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg']
    : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];

  for (const mime of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

/**
 * Safari / iOS WebKit MediaRecorder with audio/mp4 can emit 0-byte or dropped
 * chunks when started with a timeslice. Use no-timeslice start() on WebKit/MP4
 * and 250ms timeslice on Chromium/Firefox WebM/Ogg.
 */
export function shouldUseTimeslice(mimeType: string): boolean {
  const lower = (mimeType || '').toLowerCase();
  if (isAppleWebKit() || lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) {
    return false;
  }
  return true;
}

export function resolveEffectiveMimeType(
  chunks: Blob[],
  recorderMime?: string,
  requestedMime?: string,
): string {
  const chunkMime = chunks.find((c) => c && typeof c.type === 'string' && c.type.trim())?.type;
  const raw =
    chunkMime || recorderMime || requestedMime || (isAppleWebKit() ? 'audio/mp4' : 'audio/webm');
  const base = raw.split(';')[0].trim().toLowerCase();
  if (base === 'video/webm') return 'audio/webm';
  if (base === 'video/mp4') return 'audio/mp4';
  if (base === 'audio/x-matroska' || base === 'audio/matroska') return 'audio/webm';
  return base || 'audio/webm';
}

export function mimeToExt(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return 'm4a';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('ogg')) return 'ogg';
  return 'webm';
}

export function formatTimer(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function formatSecondsShort(seconds: number): string {
  const safe = Math.max(0, seconds);
  return `${safe.toFixed(1)}s`;
}
