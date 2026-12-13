import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  deleteSceneRecording,
  deleteVoiceover,
  enqueueVoiceover,
  getSceneRecording,
  getVoiceover,
  listVoiceovers,
  normalizeAudioMimeType,
  saveSceneRecording,
  saveVoiceoverRecording,
  stitchSceneRecordings,
} from './aletheia-voiceovers.js';

function makeSilentWavBuffer(durationSeconds = 0.25, sampleRate = 16000): Buffer {
  const numSamples = Math.max(1, Math.round(durationSeconds * sampleRate));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  // Write a subtle 440Hz sine wave so it's valid non-zero audio
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 4000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

describe('aletheia-voiceovers (Batch Voiceover Queue & Audio Storage)', () => {
  const tmpDirs: string[] = [];

  function makeStoreOpts() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-voiceovers-'));
    tmpDirs.push(dir);
    return {
      queuePath: path.join(dir, 'voiceover-queue.json'),
      audioDir: path.join(dir, 'voiceovers'),
    };
  }

  afterEach(() => {
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auto-seeds Kurzgesagt Short v3 item #1 with 6 scenes when queue is empty', () => {
    const opts = makeStoreOpts();
    const res = listVoiceovers(opts);

    expect(res.items).toHaveLength(1);
    expect(res.pendingCount).toBe(1);
    expect(res.recordedCount).toBe(0);
    expect(res.items[0].id).toBe('vo-kurzgesagt-short-v3');
    expect(res.items[0].title).toBe('How Do You Know an Idea Means Anything?');
    expect(res.items[0].scenes).toHaveLength(6);
    expect(res.items[0].estimatedSeconds).toBe(58);
  });

  it('normalizes supported audio MIME types and rejects unsupported ones', () => {
    expect(normalizeAudioMimeType('audio/mp4')).toEqual({ mimeType: 'audio/mp4', ext: '.m4a' });
    expect(normalizeAudioMimeType('audio/webm;codecs=opus')).toEqual({
      mimeType: 'audio/webm',
      ext: '.webm',
    });
    expect(normalizeAudioMimeType('audio/wav')).toEqual({ mimeType: 'audio/wav', ext: '.wav' });
    expect(normalizeAudioMimeType('audio/mpeg')).toEqual({ mimeType: 'audio/mpeg', ext: '.mp3' });
    expect(() => normalizeAudioMimeType('application/pdf')).toThrow(/Unsupported audio MIME type/);
  });

  it('supports enqueue, recording upload, retake format switch, and delete cleanup', () => {
    const opts = makeStoreOpts();
    const item = enqueueVoiceover(
      {
        title: 'Test Short v4',
        script: 'Hello world. This is a quick voiceover test script.',
        sourcePath: '/tmp/test-script.md',
        scenes: [
          {
            id: 's1',
            title: '1. Hook',
            window: '00:00 – 00:05',
            lines: ['Hello world.'],
          },
        ],
      },
      opts,
    );

    expect(item.status).toBe('pending');
    expect(listVoiceovers(opts).pendingCount).toBe(2);

    // Upload initial take as audio/webm;codecs=opus
    const webmBuf = Buffer.from('fake-webm-audio-bytes');
    const recorded = saveVoiceoverRecording(
      item.id,
      {
        buffer: webmBuf,
        mimeType: 'audio/webm;codecs=opus',
        durationSeconds: 12.46,
      },
      opts,
    );
    expect(recorded).not.toBeNull();
    expect(recorded?.status).toBe('recorded');
    expect(recorded?.durationSeconds).toBe(12.5);
    expect(recorded?.audioFilename).toBe(`${item.id}.webm`);
    expect(recorded?.audioPath && fs.existsSync(recorded.audioPath)).toBe(true);
    const oldWebmPath = recorded!.audioPath!;

    // Retake as iOS audio/mp4 -> replaces old .webm with .m4a
    const mp4Buf = Buffer.from('fake-m4a-audio-bytes-longer');
    const retaken = saveVoiceoverRecording(
      item.id,
      {
        buffer: mp4Buf,
        mimeType: 'audio/mp4',
        durationSeconds: 14.2,
      },
      opts,
    );
    expect(retaken?.audioFilename).toBe(`${item.id}.m4a`);
    expect(retaken?.audioSizeBytes).toBe(mp4Buf.length);
    expect(fs.existsSync(oldWebmPath)).toBe(false);
    expect(retaken?.audioPath && fs.existsSync(retaken.audioPath)).toBe(true);
    expect(getVoiceover(item.id, opts)?.status).toBe('recorded');

    // Delete item and verify audio file is removed
    const m4aPath = retaken!.audioPath!;
    const del = deleteVoiceover(item.id, opts);
    expect(del.removed?.id).toBe(item.id);
    expect(fs.existsSync(m4aPath)).toBe(false);
    expect(getVoiceover(item.id, opts)).toBeNull();
  });

  it('supports per-scene upload, format switch retake, delete, and ffmpeg stitch', () => {
    const opts = makeStoreOpts();
    const item = enqueueVoiceover(
      {
        title: 'Scene Stitch Test',
        script: 'Scene one line.\n\nScene two line.',
        scenes: [
          { id: 'scene_a', title: '1. Intro', lines: ['Scene one line.'] },
          { id: 'scene_b', title: '2. Outro', lines: ['Scene two line.'] },
        ],
      },
      opts,
    );

    const wav1 = makeSilentWavBuffer(0.3);
    const wav2 = makeSilentWavBuffer(0.4);

    // Save scene 0 as webm first, then retake as wav -> old webm should be removed
    const s0First = saveSceneRecording(
      item.id,
      0,
      { buffer: Buffer.from('fake-scene-webm'), mimeType: 'audio/webm', durationSeconds: 1.2 },
      opts,
    );
    const oldScene0Path = s0First?.scenes[0].recording?.audioPath;
    expect(oldScene0Path && fs.existsSync(oldScene0Path)).toBe(true);
    expect(s0First?.scenes[0].recording?.audioFilename).toBe('scene-1.webm');

    const s0Retake = saveSceneRecording(
      item.id,
      0,
      { buffer: wav1, mimeType: 'audio/wav', durationSeconds: 0.3 },
      opts,
    );
    expect(fs.existsSync(oldScene0Path!)).toBe(false);
    expect(s0Retake?.scenes[0].recording?.audioFilename).toBe('scene-1.wav');
    expect(s0Retake?.scenes[0].recording?.durationSeconds).toBe(0.3);

    // Save scene 1 as wav
    const s1 = saveSceneRecording(
      item.id,
      1,
      { buffer: wav2, mimeType: 'audio/wav', durationSeconds: 0.4 },
      opts,
    );
    expect(s1?.scenes[1].recording?.audioFilename).toBe('scene-2.wav');

    const fetchedScene1 = getSceneRecording(item.id, 1, opts);
    expect(fetchedScene1?.recording.sceneId).toBe('scene_b');
    expect(fs.existsSync(fetchedScene1!.recording.audioPath)).toBe(true);

    // Verify out-of-range scene index throws
    expect(() =>
      saveSceneRecording(item.id, 5, { buffer: wav1, mimeType: 'audio/wav' }, opts),
    ).toThrow(/out of range/);

    // Check ffmpeg availability and run real stitch
    let hasFfmpeg = true;
    try {
      execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    } catch {
      hasFfmpeg = false;
    }

    if (hasFfmpeg) {
      const stitched = stitchSceneRecordings(item.id, { ...opts, gapSeconds: 0.1 });
      expect(stitched).not.toBeNull();
      expect(stitched?.status).toBe('recorded');
      expect(stitched?.mimeType).toBe('audio/wav');
      expect(stitched?.audioFilename).toBe(`${item.id}.wav`);
      expect(stitched?.audioPath && fs.existsSync(stitched.audioPath)).toBe(true);
      expect(stitched?.audioSizeBytes && stitched.audioSizeBytes > 44).toBe(true);
      // 0.3 + 0.1 + 0.4 = 0.8s
      expect(stitched?.durationSeconds).toBeGreaterThanOrEqual(0.7);
      expect(stitched?.durationSeconds).toBeLessThanOrEqual(0.95);
      // Both per-scene recordings are preserved after stitch
      expect(stitched?.scenes[0].recording?.audioFilename).toBe('scene-1.wav');
      expect(stitched?.scenes[1].recording?.audioFilename).toBe('scene-2.wav');
    }

    // Delete scene 1 recording
    const scene1Path = fetchedScene1!.recording.audioPath;
    const afterDelScene = deleteSceneRecording(item.id, 1, opts);
    expect(afterDelScene?.scenes[1].recording).toBeUndefined();
    expect(fs.existsSync(scene1Path)).toBe(false);
    expect(getSceneRecording(item.id, 1, opts)).toBeNull();

    // Deleting the whole voiceover removes the per-scene folder as well
    const sceneDir = path.dirname(scene1Path);
    expect(fs.existsSync(sceneDir)).toBe(true);
    deleteVoiceover(item.id, opts);
    expect(fs.existsSync(sceneDir)).toBe(false);
  });

  it('throws when stitching an item with no recorded scenes', () => {
    const opts = makeStoreOpts();
    expect(() => stitchSceneRecordings('vo-kurzgesagt-short-v3', opts)).toThrow(
      /No recorded scene clips found to stitch/,
    );
  });

  it('normalizes browser MediaRecorder container MIME variants (video/webm, video/mp4, audio/x-matroska)', () => {
    expect(normalizeAudioMimeType('video/webm;codecs=opus')).toEqual({
      mimeType: 'audio/webm',
      ext: '.webm',
    });
    expect(normalizeAudioMimeType('video/mp4')).toEqual({
      mimeType: 'audio/mp4',
      ext: '.m4a',
    });
    expect(normalizeAudioMimeType('audio/x-matroska;codecs=opus')).toEqual({
      mimeType: 'audio/webm',
      ext: '.webm',
    });
    expect(normalizeAudioMimeType('audio/mp4;codecs=mp4a.40.2')).toEqual({
      mimeType: 'audio/mp4',
      ext: '.m4a',
    });
  });
});
