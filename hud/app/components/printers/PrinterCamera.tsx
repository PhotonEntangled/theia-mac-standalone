'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * A live view from a printer's camera.
 *
 * Printers send their picture three different ways, and this shows whichever
 * one the printer has (the app's local server says which):
 *
 *   mjpeg   a stream of pictures, shown in an <img>            (Elegoo, Klipper, Bambu P1/A1)
 *   webrtc  video straight from the printer, shown in a <video> (Creality)
 *   h264    video the server passes through, decoded here onto a canvas (Bambu X1/H2)
 *
 * If the stream drops it is tried again, a little later each time.
 */

type Kind = 'mjpeg' | 'webrtc' | 'h264';
type Phase = { is: 'connecting' } | { is: 'live' } | { is: 'none'; note: string } | { is: 'failed'; note: string };

const RETRY_MS = [3000, 6000, 12_000, 30_000];

export function PrinterCamera({ printerId, fit = 'contain', onLive }: {
  printerId: string;
  /** contain shows the whole picture; cover fills the box and crops. */
  fit?: 'contain' | 'cover';
  onLive?: (live: boolean) => void;
}) {
  const [kind, setKind] = useState<Kind | null>(null);
  const [phase, setPhase] = useState<Phase>({ is: 'connecting' });
  const [attempt, setAttempt] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onLiveRef = useRef(onLive);
  useEffect(() => { onLiveRef.current = onLive; }, [onLive]);

  useEffect(() => {
    let alive = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const cleanups: Array<() => void> = [];
    const id = encodeURIComponent(printerId);

    const live = () => { if (alive) { setPhase({ is: 'live' }); onLiveRef.current?.(true); } };
    const failed = (note: string) => {
      if (!alive) return;
      onLiveRef.current?.(false);
      setPhase({ is: 'failed', note });
      retryTimer = setTimeout(() => { if (alive) setAttempt((n) => n + 1); }, RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]);
    };

    const startWebRtc = async () => {
      const pc = new RTCPeerConnection({ iceServers: [] });
      cleanups.push(() => pc.close());
      // The same offer the printer's own camera page makes.
      pc.addTransceiver('video', { direction: 'sendrecv' });
      pc.ontrack = (event) => {
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = event.streams[0] ?? new MediaStream([event.track]);
        void video.play().catch(() => {});
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') failed('The camera connection dropped.');
      };
      await pc.setLocalDescription(await pc.createOffer());
      // The printer takes one offer with every address in it, so wait for them all.
      await new Promise<void>((resolve) => {
        if (pc.iceGatheringState === 'complete') return resolve();
        const timer = setTimeout(resolve, 2500);
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); }
        };
      });
      const res = await fetch('/api/printers/webrtc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: printerId, sdp: pc.localDescription?.sdp }),
      });
      const data = (await res.json()) as { sdp?: string; error?: string };
      if (!res.ok || !data.sdp) throw new Error(data.error ?? 'The printer camera did not answer.');
      if (!alive) return;
      await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
      // Connected is not the same as showing a picture; give the video a moment.
      const timer = setTimeout(() => { if ((videoRef.current?.videoWidth ?? 0) === 0) failed('The camera connected but sent no picture.'); }, 12_000);
      cleanups.push(() => clearTimeout(timer));
    };

    const startH264 = async () => {
      if (typeof VideoDecoder === 'undefined') throw new Error('This version of the app cannot decode this camera.');
      const abort = new AbortController();
      cleanups.push(() => abort.abort());
      const res = await fetch(`/api/printers/video?id=${id}`, { signal: abort.signal, cache: 'no-store' });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? 'The camera could not be opened.');
      }

      let shown = false;
      let waitForKey = true;
      let configured = false;
      const decoder = new VideoDecoder({
        output: (frame) => {
          const canvas = canvasRef.current;
          if (canvas) {
            if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
              canvas.width = frame.displayWidth;
              canvas.height = frame.displayHeight;
            }
            canvas.getContext('2d')?.drawImage(frame, 0, 0);
          }
          frame.close();
          if (!shown) { shown = true; live(); }
        },
        error: (err) => failed(`The video could not be decoded (${err.message}).`),
      });
      cleanups.push(() => { try { decoder.close(); } catch { /* already closed */ } });

      const handle = (type: number, payload: Uint8Array) => {
        if (type === 0) {
          const { codec } = JSON.parse(new TextDecoder().decode(payload)) as { codec: string };
          decoder.configure({ codec, optimizeForLatency: true });
          configured = true;
          waitForKey = true;
        } else if (type === 3) {
          throw new Error(new TextDecoder().decode(payload));
        } else if (configured && decoder.state === 'configured') {
          // Too far behind: drop everything up to the next complete picture.
          if (decoder.decodeQueueSize > 15) waitForKey = true;
          if (waitForKey && type !== 1) return;
          waitForKey = false;
          const stamp = new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0);
          decoder.decode(new EncodedVideoChunk({
            type: type === 1 ? 'key' : 'delta',
            timestamp: Math.round((stamp / 90_000) * 1_000_000),
            data: payload.subarray(4),
          }));
        }
      };

      const reader = res.body.getReader();
      let pending = new Uint8Array(0);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const joined = new Uint8Array(pending.length + value.length);
        joined.set(pending);
        joined.set(value, pending.length);
        pending = joined;
        while (pending.length >= 5) {
          const size = new DataView(pending.buffer, pending.byteOffset + 1, 4).getUint32(0);
          if (pending.length < 5 + size) break;
          handle(pending[0], pending.subarray(5, 5 + size));
          pending = pending.subarray(5 + size);
        }
      }
      throw new Error('The camera stopped.');
    };

    void (async () => {
      try {
        const res = await fetch(`/api/printers/camera?id=${id}&plan=1`, { cache: 'no-store' });
        const plan = (await res.json()) as { kind: Kind | 'none'; note?: string };
        if (!alive) return;
        if (plan.kind === 'none') {
          setKind(null);
          onLiveRef.current?.(false);
          setPhase({ is: 'none', note: plan.note ?? 'This printer has no camera Jarvis can show.' });
          // The reason may pass (the printer was still starting, a setting gets switched on),
          // so keep asking: often at first, then every half minute.
          retryTimer = setTimeout(() => { if (alive) setAttempt((n) => n + 1); }, attempt < 10 ? 4000 : 30_000);
          return;
        }
        setKind(plan.kind);
        setPhase({ is: 'connecting' });
        if (plan.kind === 'webrtc') await startWebRtc();
        if (plan.kind === 'h264') await startH264();
        // mjpeg is an <img>, started by rendering it below.
      } catch (err) {
        if (alive && !(err instanceof DOMException && err.name === 'AbortError')) {
          failed(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      alive = false;
      if (retryTimer) clearTimeout(retryTimer);
      for (const cleanup of cleanups) cleanup();
    };
    // `attempt` restarts the whole connection.
  }, [printerId, attempt]);

  const media = `absolute inset-0 h-full w-full ${fit === 'cover' ? 'object-cover' : 'object-contain'}`;
  const hidden = phase.is === 'none' || phase.is === 'failed';

  return (
    <div className="relative h-full w-full overflow-hidden bg-black">
      {kind === 'mjpeg' && !hidden && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={attempt}
          src={`/api/printers/camera?id=${encodeURIComponent(printerId)}&n=${attempt}`}
          alt=""
          className={media}
          onLoad={() => { setPhase({ is: 'live' }); onLive?.(true); }}
          onError={() => {
            onLive?.(false);
            setPhase({ is: 'failed', note: 'The camera stopped sending.' });
            setTimeout(() => setAttempt((n) => n + 1), RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]);
          }}
        />
      )}
      {kind === 'webrtc' && (
        <video ref={videoRef} muted playsInline autoPlay className={media} style={hidden ? { display: 'none' } : undefined} onPlaying={() => { setPhase({ is: 'live' }); onLive?.(true); }} />
      )}
      {kind === 'h264' && <canvas ref={canvasRef} className={media} style={hidden ? { display: 'none' } : undefined} />}

      {phase.is === 'connecting' && (
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="h-6 w-6 animate-spin rounded-full border border-cyan-400/30 border-t-cyan-400" />
        </div>
      )}
      {hidden && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-5 text-center">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="1.5" aria-hidden>
            <path d="M3 7h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zM16 10l5-3v10l-5-3M3 3l18 18" />
          </svg>
          <p className="max-w-[34ch] text-[12px] leading-snug text-white/60">{phase.note}</p>
          {phase.is === 'failed' && (
            <button
              type="button"
              onClick={() => setAttempt((n) => n + 1)}
              className="rounded-md border border-cyan-400/30 px-3 py-1 text-[11px] text-cyan-300 transition-colors hover:bg-cyan-400/10"
            >
              Try again
            </button>
          )}
        </div>
      )}
    </div>
  );
}
