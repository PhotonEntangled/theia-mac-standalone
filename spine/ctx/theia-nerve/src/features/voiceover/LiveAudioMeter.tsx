import { useEffect, useRef } from 'react';
import { createAudioContext } from './audioUtils';

interface LiveAudioMeterProps {
  stream: MediaStream | null;
  active: boolean;
  height?: number;
  className?: string;
}

/**
 * Live scrolling level / waveform meter rendered on HTML5 <canvas>
 * in obsidian (#0b0c10) / silver (#cbd5e1) / crimson (#dc2626).
 */
export function LiveAudioMeter({
  stream,
  active,
  height = 38,
  className = '',
}: LiveAudioMeterProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !active || !stream) return;

    let ctx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let rafId = 0;
    const history: number[] = [];

    try {
      ctx = createAudioContext();
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      source = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);

      const timeData = new Uint8Array(analyser.fftSize);
      const activeAnalyser = analyser;
      const draw = () => {
        activeAnalyser.getByteTimeDomainData(timeData);
        let sumSq = 0;
        for (let i = 0; i < timeData.length; i++) {
          const norm = (timeData[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / timeData.length);
        const level = Math.min(1, rms * 3.8);
        history.push(level);

        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(120, Math.floor(rect.width));
        const h = Math.max(24, Math.floor(rect.height));
        if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
          canvas.width = w * dpr;
          canvas.height = h * dpr;
        }

        const g = canvas.getContext('2d');
        if (g) {
          g.setTransform(dpr, 0, 0, dpr, 0, 0);
          g.fillStyle = '#0b0c10';
          g.fillRect(0, 0, w, h);

          // Center guideline
          g.strokeStyle = 'rgba(203, 213, 225, 0.14)';
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(0, h / 2);
          g.lineTo(w, h / 2);
          g.stroke();

          const barW = 3;
          const gap = 2;
          const maxBars = Math.floor((w - 8) / (barW + gap));
          while (history.length > maxBars) history.shift();

          const startX = w - 4 - history.length * (barW + gap);
          for (let i = 0; i < history.length; i++) {
            const v = history[i];
            const barH = Math.max(3, v * (h - 8));
            const x = startX + i * (barW + gap);
            const y = (h - barH) / 2;
            const isRecent = i >= history.length - 4;
            g.fillStyle = v > 0.72 || isRecent ? '#dc2626' : '#cbd5e1';
            g.fillRect(x, y, barW, barH);
          }
        }

        rafId = window.requestAnimationFrame(draw);
      };

      rafId = window.requestAnimationFrame(draw);
    } catch {
      // Gracefully degrade if analyser cannot be attached
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      try {
        source?.disconnect();
        analyser?.disconnect();
      } catch {
        // ignore disconnect errors
      }
      if (ctx) void ctx.close().catch(() => {});
    };
  }, [active, stream]);

  return (
    <canvas
      ref={canvasRef}
      style={{ height }}
      className={`w-full rounded-md border border-[#dc2626]/35 bg-[#0b0c10] ${className}`}
      aria-label="Live microphone level meter"
    />
  );
}
