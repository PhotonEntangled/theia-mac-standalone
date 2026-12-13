/**
 * Web Audio API utilities for THEIA Voiceover Studio:
 * - Cross-browser AudioContext creation (including webkitAudioContext on iOS Safari)
 * - Blob -> AudioBuffer decoding
 * - Nondestructive Cut / Remove Range with smooth crossfade
 * - Seamless Punch-In Replace Range with sample-rate matching & edge crossfades
 * - Clean 16-bit PCM WAV encoding for universal playback and server upload
 * - Waveform peak extraction for canvas rendering
 */

export function createAudioContext(): AudioContext {
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) {
    throw new Error('Web Audio API is not supported in this browser.');
  }
  return new Ctor();
}

export async function decodeBlobToAudioBuffer(blob: Blob): Promise<AudioBuffer> {
  const arrayBuffer = await blob.arrayBuffer();
  const ctx = createAudioContext();
  try {
    // Copy buffer so Safari's decodeAudioData detaching behavior never mutates shared memory
    const copy = arrayBuffer.slice(0);
    return await ctx.decodeAudioData(copy);
  } finally {
    void ctx.close().catch(() => {});
  }
}

function getMonoSamples(buffer: AudioBuffer): Float32Array {
  const length = buffer.length;
  const numChannels = buffer.numberOfChannels;
  if (numChannels === 1) {
    return new Float32Array(buffer.getChannelData(0));
  }
  const mono = new Float32Array(length);
  for (let ch = 0; ch < numChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += data[i] / numChannels;
    }
  }
  return mono;
}

function resampleLinear(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || samples.length === 0) return samples;
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIdx = i * ratio;
    const low = Math.floor(srcIdx);
    const high = Math.min(samples.length - 1, low + 1);
    const frac = srcIdx - low;
    out[i] = samples[low] * (1 - frac) + samples[high] * frac;
  }
  return out;
}

function buildMonoAudioBuffer(samples: Float32Array, sampleRate: number): AudioBuffer {
  const ctx = createAudioContext();
  try {
    const buf = ctx.createBuffer(1, Math.max(1, samples.length), sampleRate);
    buf.getChannelData(0).set(samples.length > 0 ? samples : new Float32Array(1));
    return buf;
  } finally {
    void ctx.close().catch(() => {});
  }
}

/**
 * Splices out [startSec, endSec] from an AudioBuffer with a short crossfade at the join.
 */
export function cutAudioBufferRange(
  buffer: AudioBuffer,
  startSec: number,
  endSec: number,
  crossfadeSec = 0.015,
): AudioBuffer {
  const sr = buffer.sampleRate;
  const mono = getMonoSamples(buffer);
  const startIdx = Math.max(0, Math.min(mono.length, Math.round(startSec * sr)));
  const endIdx = Math.max(startIdx, Math.min(mono.length, Math.round(endSec * sr)));

  if (endIdx <= startIdx) return buffer;

  const leftLen = startIdx;
  const rightLen = mono.length - endIdx;
  if (leftLen + rightLen === 0) {
    throw new Error('Cannot cut the entire recording. Use Reset or Retake instead.');
  }

  const maxFade = Math.floor(crossfadeSec * sr);
  const fade = Math.min(maxFade, Math.floor(leftLen / 2), Math.floor(rightLen / 2));

  const outLen = leftLen + rightLen - fade;
  const out = new Float32Array(outLen);

  // Copy untouched left prefix
  const leftSolid = leftLen - fade;
  if (leftSolid > 0) {
    out.set(mono.subarray(0, leftSolid), 0);
  }

  // Equal-power / linear crossfade region at the splice point
  for (let i = 0; i < fade; i++) {
    const t = fade > 1 ? i / (fade - 1) : 0.5;
    const leftSample = mono[leftSolid + i];
    const rightSample = mono[endIdx + i];
    out[leftSolid + i] = leftSample * (1 - t) + rightSample * t;
  }

  // Copy remaining right suffix
  if (rightLen - fade > 0) {
    out.set(mono.subarray(endIdx + fade), leftSolid + fade);
  }

  return buildMonoAudioBuffer(out, sr);
}

/**
 * Replaces [startSec, endSec] in `base` with `replacement` using short crossfades at both boundaries.
 */
export function replaceAudioBufferRange(
  base: AudioBuffer,
  startSec: number,
  endSec: number,
  replacement: AudioBuffer,
  crossfadeSec = 0.015,
): AudioBuffer {
  const sr = base.sampleRate;
  const baseMono = getMonoSamples(base);
  const repMono = resampleLinear(getMonoSamples(replacement), replacement.sampleRate, sr);

  const startIdx = Math.max(0, Math.min(baseMono.length, Math.round(startSec * sr)));
  const endIdx = Math.max(startIdx, Math.min(baseMono.length, Math.round(endSec * sr)));

  const left = baseMono.subarray(0, startIdx);
  const right = baseMono.subarray(endIdx);

  const maxFade = Math.floor(crossfadeSec * sr);
  const fadeIn = Math.min(maxFade, Math.floor(left.length / 2), Math.floor(repMono.length / 3));
  const fadeOut = Math.min(maxFade, Math.floor(right.length / 2), Math.floor(repMono.length / 3));

  const outLen = left.length + repMono.length + right.length - fadeIn - fadeOut;
  const out = new Float32Array(Math.max(1, outLen));

  let cursor = 0;
  const leftSolid = left.length - fadeIn;
  if (leftSolid > 0) {
    out.set(left.subarray(0, leftSolid), cursor);
    cursor += leftSolid;
  }

  // Crossfade left -> replacement
  for (let i = 0; i < fadeIn; i++) {
    const t = fadeIn > 1 ? i / (fadeIn - 1) : 0.5;
    out[cursor++] = left[leftSolid + i] * (1 - t) + repMono[i] * t;
  }

  // Middle of replacement
  const repMidEnd = repMono.length - fadeOut;
  if (repMidEnd > fadeIn) {
    out.set(repMono.subarray(fadeIn, repMidEnd), cursor);
    cursor += repMidEnd - fadeIn;
  }

  // Crossfade replacement -> right
  for (let i = 0; i < fadeOut; i++) {
    const t = fadeOut > 1 ? i / (fadeOut - 1) : 0.5;
    out[cursor++] = repMono[repMidEnd + i] * (1 - t) + right[i] * t;
  }

  // Remaining right
  if (right.length - fadeOut > 0) {
    out.set(right.subarray(fadeOut), cursor);
  }

  return buildMonoAudioBuffer(out, sr);
}

/**
 * Encodes an AudioBuffer into a clean 16-bit PCM mono WAV Blob.
 */
export function encodeAudioBufferToWav(buffer: AudioBuffer): Blob {
  const mono = getMonoSamples(buffer);
  const sampleRate = buffer.sampleRate;
  const numSamples = mono.length;
  const dataBytes = numSamples * 2;
  const wav = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(wav);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, mono[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([wav], { type: 'audio/wav' });
}

/**
 * Computes normalized peak amplitudes in [0, 1] across `buckets` columns.
 */
export function computeWaveformPeaks(buffer: AudioBuffer, buckets: number): Float32Array {
  const count = Math.max(1, Math.floor(buckets));
  const peaks = new Float32Array(count);
  const mono = getMonoSamples(buffer);
  if (mono.length === 0) return peaks;

  const samplesPerBucket = mono.length / count;
  let globalMax = 0.001;

  for (let b = 0; b < count; b++) {
    const start = Math.floor(b * samplesPerBucket);
    const end = Math.min(mono.length, Math.max(start + 1, Math.floor((b + 1) * samplesPerBucket)));
    let peak = 0;
    for (let i = start; i < end; i++) {
      const v = Math.abs(mono[i]);
      if (v > peak) peak = v;
    }
    peaks[b] = peak;
    if (peak > globalMax) globalMax = peak;
  }

  // Normalize slightly so quiet speech still reads clearly on canvas
  const scale = globalMax > 0.05 ? 1 / globalMax : 1 / 0.05;
  for (let b = 0; b < count; b++) {
    peaks[b] = Math.min(1, peaks[b] * scale);
  }
  return peaks;
}
