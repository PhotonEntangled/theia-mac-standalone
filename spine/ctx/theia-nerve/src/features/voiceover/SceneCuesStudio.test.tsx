import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { useState } from 'react';
import { SceneCuesStudio } from './SceneCuesStudio';
import { resolveEffectiveMimeType, shouldUseTimeslice, type VoiceoverItem } from './types';

class MockMediaStream {
  tracks = [{ stop: vi.fn() }];
  getTracks() {
    return this.tracks;
  }
}

class MockMediaRecorder {
  static instances: MockMediaRecorder[] = [];
  static nextChunk: Blob | null = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' });
  static isTypeSupported = vi.fn((mime: string) => mime.includes('webm') || mime.includes('mp4'));

  state: 'inactive' | 'recording' | 'paused' = 'inactive';
  mimeType: string;
  startTimeslice: number | undefined;
  requestDataCalled = false;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((e: Event) => void) | null = null;

  constructor(_stream: MediaStream, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType || 'audio/webm';
    MockMediaRecorder.instances.push(this);
  }

  start(timeslice?: number) {
    this.startTimeslice = timeslice;
    this.state = 'recording';
  }

  requestData() {
    this.requestDataCalled = true;
  }

  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    const chunk = MockMediaRecorder.nextChunk;
    if (chunk && this.ondataavailable) {
      this.ondataavailable({ data: chunk });
    }
    if (this.onstop) {
      this.onstop();
    }
  }
}

function makeItem(): VoiceoverItem {
  return {
    id: 'vo-test-1',
    title: 'Test Short',
    script: 'Line one.\nLine two.',
    estimatedSeconds: 20,
    status: 'pending',
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
    scenes: [
      { id: 's1', title: '1. Hook', lines: ['First scene line.'] },
      { id: 's2', title: '2. Body', lines: ['Second scene line.'] },
    ],
  };
}

function Harness({
  onError = vi.fn(),
  onStitchSubmitted = vi.fn(async () => {}),
}: {
  onError?: (m: string | null) => void;
  onStitchSubmitted?: (item: VoiceoverItem) => Promise<void>;
}) {
  const [item, setItem] = useState<VoiceoverItem>(makeItem);
  return (
    <SceneCuesStudio
      item={item}
      onItemUpdated={setItem}
      onStitchSubmitted={onStitchSubmitted}
      onError={onError}
    />
  );
}

describe('SceneCuesStudio', () => {
  const origFetch = globalThis.fetch;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    MockMediaRecorder.instances = [];
    MockMediaRecorder.nextChunk = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' });

    (window as unknown as { MediaRecorder: typeof MockMediaRecorder }).MediaRecorder =
      MockMediaRecorder;
    (navigator as unknown as { mediaDevices: { getUserMedia: ReturnType<typeof vi.fn> } }).mediaDevices = {
      getUserMedia: vi.fn().mockResolvedValue(new MockMediaStream()),
    };
    URL.createObjectURL = vi.fn(() => 'blob:mock-scene-take');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it('saves scene 0 on Stop, enables Play/Redo/Delete, and advances Record Next Empty to #2', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => {
        const updated = makeItem();
        updated.scenes[0].recording = {
          sceneIndex: 0,
          sceneId: 's1',
          recordedAt: '2026-12-06T00:01:00.000Z',
          durationSeconds: 1.5,
          mimeType: 'audio/webm',
          audioFilename: 'scene-1.webm',
          audioSizeBytes: 4,
        };
        return { ok: true, item: updated };
      },
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(<Harness />);

    expect(screen.getByTestId('vo-record-next-empty-btn').textContent).toContain('#1');

    await act(async () => {
      fireEvent.click(screen.getByTestId('vo-record-next-empty-btn'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('vo-scene-stop-0')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('vo-scene-stop-0'));
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      '/api/aletheia/voiceovers/vo-test-1/scenes/0/recording',
    );

    expect(screen.getByTestId('vo-scene-play-0')).toBeTruthy();
    expect(screen.getByTestId('vo-scene-redo-0')).toBeTruthy();
    expect(screen.getByTestId('vo-scene-delete-0')).toBeTruthy();
    expect(screen.getByTestId('vo-record-next-empty-btn').textContent).toContain('#2');
  });

  it('keeps local take playable and shows Retry Save when upload fails, then saves on retry', async () => {
    let attempt = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      attempt += 1;
      if (attempt === 1) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ error: 'Disk busy' }),
        };
      }
      const updated = makeItem();
      updated.scenes[0].recording = {
        sceneIndex: 0,
        sceneId: 's1',
        recordedAt: '2026-12-06T00:02:00.000Z',
        durationSeconds: 1.2,
        mimeType: 'audio/webm',
        audioFilename: 'scene-1.webm',
        audioSizeBytes: 4,
      };
      return {
        ok: true,
        json: async () => ({ ok: true, item: updated }),
      };
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(<Harness />);

    await act(async () => {
      fireEvent.click(screen.getByTestId('vo-scene-record-0'));
    });
    await waitFor(() => expect(screen.getByTestId('vo-scene-stop-0')).toBeTruthy());

    await act(async () => {
      fireEvent.click(screen.getByTestId('vo-scene-stop-0'));
    });

    // Take is kept locally with inline error banner and Retry Save button
    await waitFor(() => {
      expect(screen.getByTestId('vo-scene-error-0')).toBeTruthy();
    });
    expect(screen.getByTestId('vo-scene-play-0')).toBeTruthy();
    expect(screen.getByTestId('vo-scene-retry-0')).toBeTruthy();

    // Retry Save succeeds and clears error banner
    await act(async () => {
      fireEvent.click(screen.getByTestId('vo-scene-retry-0'));
    });
    await waitFor(() => {
      expect(screen.queryByTestId('vo-scene-error-0')).toBeNull();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('surfaces a clear error when MediaRecorder captures 0 bytes instead of silently vanishing', async () => {
    MockMediaRecorder.nextChunk = new Blob([], { type: 'audio/webm' });
    const onError = vi.fn();
    render(<Harness onError={onError} />);

    await act(async () => {
      fireEvent.click(screen.getByTestId('vo-scene-record-0'));
    });
    await waitFor(() => expect(screen.getByTestId('vo-scene-stop-0')).toBeTruthy());

    await act(async () => {
      fireEvent.click(screen.getByTestId('vo-scene-stop-0'));
    });

    await waitFor(() => {
      expect(onError).toHaveBeenCalledWith(expect.stringMatching(/No audio was captured/i));
    });
  });

  it('disables timeslice for audio/mp4 and normalizes container MIME types', () => {
    expect(shouldUseTimeslice('audio/mp4')).toBe(false);
    expect(shouldUseTimeslice('audio/mp4;codecs=mp4a.40.2')).toBe(false);
    expect(resolveEffectiveMimeType([new Blob(['x'], { type: 'video/webm;codecs=opus' })])).toBe(
      'audio/webm',
    );
    expect(resolveEffectiveMimeType([new Blob(['x'], { type: 'video/mp4' })])).toBe('audio/mp4');
  });
});
