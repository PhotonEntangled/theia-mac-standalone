import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachMicStream } from '@/features/voice/audio-bus';
import { useLiveCall } from './useLiveCall';

vi.mock('@/features/voice/audio-bus', () => ({
  attachMicStream: vi.fn(),
  detachMicStream: vi.fn(),
  unlockAudioContext: vi.fn(),
}));

class Recorder {
  static isTypeSupported = (mime: string) => mime === 'audio/mp4';
  state = 'inactive';
  mimeType: string;
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;
  start = vi.fn(() => {
    this.state = 'recording';
  });
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['header'], { type: this.mimeType }) });
    this.ondataavailable?.({ data: new Blob(['last audio frame'], { type: this.mimeType }) });
    this.onstop?.();
  }
  constructor(_stream: MediaStream, { mimeType }: MediaRecorderOptions) {
    this.mimeType = mimeType!;
    recorders.push(this);
  }
}

let recorders: Recorder[];
let rms: number;
const track = Object.assign(new EventTarget(), { enabled: true, stop: vi.fn() });
const getUserMedia = vi.fn(async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }));
const fetchStt = vi.fn<typeof fetch>();
let originalMediaDevices: PropertyDescriptor | undefined;

async function advance(ms: number, level: number) {
  rms = level;
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

describe('shared Live Call microphone', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    vi.stubGlobal('MediaRecorder', Recorder);
    vi.stubGlobal('fetch', fetchStt);
    originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    vi.mocked(attachMicStream).mockReturnValue({
      fftSize: 128,
      getFloatTimeDomainData: (array: Float32Array) => array.fill(rms),
    } as AnalyserNode);
    fetchStt.mockReset().mockResolvedValue({
      ok: true, json: async () => ({ text: 'Show my first paper' }),
    } as Response);
    track.stop.mockClear();
    getUserMedia.mockClear();
    track.enabled = true;
    rms = 0;
    recorders = [];
  });

  afterEach(() => {
    if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('auto-sends after 1.2 seconds, keeps the final MP4 chunks, then reuses the call mic', async () => {
    const onUtterance = vi.fn();
    const onInterrupt = vi.fn();
    const props = { active: true, isGenerating: false, isSpeaking: false, onUtterance, onInterrupt };
    const { result, rerender, unmount } = renderHook(useLiveCall, { initialProps: props });
    await advance(1500, 0.002);
    expect(result.current.micReady).toBe(true);
    expect(recorders).toHaveLength(0);
    await advance(400, 0.027);
    expect(result.current.capturing).toBe(true);
    expect(recorders[0].start).toHaveBeenCalledWith();
    await advance(1160, 0.002);
    expect(fetchStt).not.toHaveBeenCalled();
    await advance(80, 0.002);
    const [url, options] = fetchStt.mock.calls[0];
    expect(url).toBe('/api/transcribe');
    const file = (options?.body as FormData).get('file') as File;
    expect([file.type, file.name, file.size]).toEqual(['audio/mp4', 'live-utterance.m4a', 22]);
    expect(onUtterance).toHaveBeenCalledExactlyOnceWith('Show my first paper');

    rerender({ ...props, isGenerating: true });
    await advance(400, 0.03);
    expect(recorders).toHaveLength(1);
    rerender({ ...props, isSpeaking: true });
    await advance(400, 0.03); // ordinary residual playback must not count as barge-in
    rerender(props);
    await advance(300, 0.027);
    act(() => result.current.handleWaveTap());
    await advance(0, 0);
    expect(onUtterance).toHaveBeenCalledTimes(2);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    unmount();
    expect(track.stop).toHaveBeenCalledTimes(1);
  });

  it('ignores microphone noise and interrupt gestures throughout 90 seconds of Thinking', async () => {
    const onUtterance = vi.fn();
    const onInterrupt = vi.fn();
    const props = { active: true, isGenerating: true, isSpeaking: false, onUtterance, onInterrupt };
    const { result, rerender } = renderHook(useLiveCall, { initialProps: props });
    await advance(23_000, 0.1);
    act(() => result.current.handleWaveTap());
    act(() => result.current.interrupt());
    await advance(67_000, 0.1);
    expect(recorders).toHaveLength(0);
    expect(onInterrupt).not.toHaveBeenCalled();
    expect(fetchStt).not.toHaveBeenCalled();
    expect(result.current.micReady).toBe(true);
    rerender({ ...props, isGenerating: false });
    await advance(420, 0.03);
    expect(recorders).toHaveLength(1);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('keeps only confirmed voice barge-in and supports real mic mute', async () => {
    const onUtterance = vi.fn();
    const onInterrupt = vi.fn();
    const props = { active: true, isGenerating: false, isSpeaking: true, onUtterance, onInterrupt };
    const { result, rerender } = renderHook(useLiveCall, { initialProps: props });
    await advance(100, 0);
    await advance(80, 0.09);
    await advance(350, 0);
    expect(onInterrupt).not.toHaveBeenCalled();
    expect(fetchStt).not.toHaveBeenCalled();
    await advance(280, 0.09);
    expect(onInterrupt).toHaveBeenCalledTimes(1);
    expect(result.current.capturing).toBe(true);
    rerender({ ...props, isSpeaking: false });
    await advance(1240, 0);
    expect(onUtterance).toHaveBeenCalledTimes(1);
    act(() => result.current.toggleMute());
    expect(track.enabled).toBe(false);
    await advance(500, 0.09);
    expect(recorders).toHaveLength(2);
    act(() => result.current.handleWaveTap());
    expect(track.enabled).toBe(true);
  });
});
