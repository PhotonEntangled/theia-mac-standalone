'use client';

import { useEffect, useRef } from 'react';
import { pacedLoop } from '../../lib/windowActivity';
import { THEIA_WORDMARK } from '../../lib/theiaBranding';

export interface TheiaWaveCoreProps {
  fftData: number[];
  status: 'idle' | 'listening' | 'active' | 'error';
  phase?: 'listening' | 'thinking' | 'speaking';
  muted?: boolean;
  compact?: boolean;
  onClick?: () => void;
  ariaLabel?: string;
}

function readAccentTriplet(): { rgb: string; accent2Rgb: string } {
  if (typeof document === 'undefined') {
    return { rgb: '220, 38, 38', accent2Rgb: '203, 213, 225' };
  }
  const style = getComputedStyle(document.documentElement);
  const raw = style.getPropertyValue('--accent-rgb').trim();
  const raw2 = style.getPropertyValue('--accent2-rgb').trim();
  return {
    rgb: /^\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}$/.test(raw) ? raw : '220, 38, 38',
    accent2Rgb: /^\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}$/.test(raw2) ? raw2 : '203, 213, 225',
  };
}

/**
 * Pure Circular Holographic THEIA Core Orb.
 * Renders counter-rotating orbital arcs, perimeter FFT telemetry ticks, and
 * flowing harmonic voice waves inside a true circle synced to Jarvis theme accents.
 */
export function TheiaWaveCore({
  fftData,
  status,
  phase = 'listening',
  muted = false,
  compact = false,
  onClick,
  ariaLabel = 'Open Aletheia pages',
}: TheiaWaveCoreProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fftRef = useRef(fftData);
  const statusRef = useRef(status);
  const phaseRef = useRef(phase);
  const mutedRef = useRef(muted);

  useEffect(() => { fftRef.current = fftData; }, [fftData]);
  useEffect(() => { statusRef.current = status; }, [status]);
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  useEffect(() => { mutedRef.current = muted; }, [muted]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let size = compact ? 124 : 242;
    let smoothedEnergy = 0.08;
    let phaseTime = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      size = Math.max(110, Math.round(Math.min(rect.width || size, rect.height || size)));
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);

    let prevNow = performance.now();
    const stop = pacedLoop(
      (now) => {
        const dt = Math.min(Math.max(now - prevNow, 1), 50) / 1000;
        prevNow = now;
        const st = statusRef.current;
        const ph = phaseRef.current;
        const isMuted = mutedRef.current;
        const bins = fftRef.current;
        const { rgb, accent2Rgb } = readAccentTriplet();

        let rawEnergy = 0;
        if (bins.length > 0 && st === 'active' && !isMuted) {
          for (let i = 0; i < bins.length; i++) rawEnergy += bins[i] || 0;
          rawEnergy /= bins.length;
        }

        const targetEnergy =
          isMuted
            ? 0.03
            : st === 'active'
              ? Math.max(ph === 'speaking' ? 0.28 : 0.16, Math.min(1, rawEnergy * 2.2))
              : st === 'listening'
                ? 0.2
                : st === 'error'
                  ? 0.06
                  : 0.08;

        smoothedEnergy += (targetEnergy - smoothedEnergy) * Math.min(1, dt * 10);
        const speed = st === 'active' ? (ph === 'speaking' ? 4.4 : 2.8) : st === 'listening' ? 2.1 : 1.05;
        phaseTime += dt * speed;

        ctx.clearRect(0, 0, size, size);

        const cx = size * 0.5;
        const cy = size * 0.5;
        const outerR = size * 0.46;

        // 1. Segmented outer holographic arcs rotating gently around the orb perimeter
        ctx.save();
        ctx.strokeStyle = isMuted ? 'rgba(148, 163, 184, 0.35)' : `rgba(${rgb}, 0.55)`;
        ctx.lineWidth = compact ? 1.4 : 1.8;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, phaseTime * 0.22, phaseTime * 0.22 + Math.PI * 1.45);
        ctx.stroke();

        ctx.strokeStyle = isMuted ? 'rgba(148, 163, 184, 0.22)' : `rgba(${accent2Rgb}, 0.48)`;
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 8]);
        ctx.beginPath();
        ctx.arc(cx, cy, outerR * 0.91, -phaseTime * 0.3, -phaseTime * 0.3 + Math.PI * 1.3);
        ctx.stroke();
        ctx.restore();

        // 2. Perimeter circular FFT spokes
        const radialBars = compact ? 32 : 48;
        ctx.save();
        for (let i = 0; i < radialBars; i++) {
          const ang = (i / radialBars) * Math.PI * 2 + phaseTime * 0.06;
          const bVal = !isMuted && st === 'active' && bins.length ? (bins[i % bins.length] || 0) : 0;
          const len = (compact ? 2.5 : 4) + (smoothedEnergy * 6 + bVal * 14);
          const r1 = outerR * 0.78;
          const r2 = Math.min(outerR * 0.89, r1 + len);
          ctx.strokeStyle = i % 4 === 0 && !isMuted
            ? `rgba(${rgb}, ${st === 'active' ? 0.78 : 0.42})`
            : `rgba(${accent2Rgb}, 0.22)`;
          ctx.lineWidth = compact ? 1.2 : 1.5;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
          ctx.lineTo(cx + Math.cos(ang) * r2, cy + Math.sin(ang) * r2);
          ctx.stroke();
        }
        ctx.restore();

        // 3. Soft circular harmonic pulse ring framing (never bisecting) THEIA text
        ctx.save();
        const innerPulseR = outerR * (0.44 + smoothedEnergy * 0.10 + Math.sin(phaseTime * 1.4) * 0.02);
        const coreGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, outerR * 0.72);
        coreGrad.addColorStop(0, isMuted ? 'rgba(148, 163, 184, 0.08)' : `rgba(${rgb}, ${0.14 + smoothedEnergy * 0.16})`);
        coreGrad.addColorStop(0.65, `rgba(${accent2Rgb}, 0.04)`);
        coreGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = coreGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, outerR * 0.72, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = isMuted ? 'rgba(148, 163, 184, 0.25)' : `rgba(${rgb}, ${0.32 + smoothedEnergy * 0.42})`;
        ctx.lineWidth = compact ? 1.1 : 1.4;
        ctx.beginPath();
        ctx.arc(cx, cy, innerPulseR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      },
      () => statusRef.current !== 'active',
    );

    return () => {
      stop();
      ro?.disconnect();
    };
  }, [compact]);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      aria-pressed={compact ? muted : undefined}
      className={`group relative z-10 flex aspect-square cursor-pointer flex-col items-center justify-center rounded-full border p-3 text-center transition-transform duration-300 hover:scale-[1.02] focus:outline-none ${
        compact ? 'h-[124px] w-[124px]' : 'h-[218px] w-[218px] sm:h-[242px] sm:w-[242px]'
      }`}
      style={{
        background:
          'radial-gradient(circle at center, rgba(var(--accent-rgb, 220, 38, 38), 0.14) 0%, rgba(10, 14, 22, 0.90) 64%, rgba(6, 9, 15, 0.96) 100%)',
        borderColor: muted ? 'rgba(148, 163, 184, 0.2)' : 'rgba(var(--accent-rgb, 220, 38, 38), 0.42)',
        boxShadow: muted
          ? '0 0 28px rgba(0, 0, 0, 0.75)'
          : '0 0 54px rgba(var(--accent-rgb, 220, 38, 38), 0.22), inset 0 0 32px rgba(var(--accent-rgb, 220, 38, 38), 0.10)',
      }}
    >
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute inset-0 h-full w-full rounded-full"
        aria-hidden
      />

      {/* Minimal Center Identity Overlay inside the Circular Orb */}
      <div className="pointer-events-none relative z-10 flex flex-col items-center justify-center">
        <span
          className="mb-1 inline-block h-1.5 w-1.5 rounded-full"
          style={{
            background: muted ? 'rgba(148,163,184,0.5)' : 'rgb(var(--accent-rgb, 220, 38, 38))',
            boxShadow: muted ? 'none' : '0 0 10px rgba(var(--accent-rgb, 220, 38, 38), 0.95)',
          }}
        />
        <span
          className={`jv-title font-semibold leading-none ${
            compact ? 'text-[14px] tracking-[0.28em] pl-[0.28em]' : 'text-[22px] tracking-[0.38em] pl-[0.38em]'
          }`}
          style={{
            color: 'var(--jv-ink)',
            textShadow: '0 0 16px rgba(var(--accent-rgb, 220, 38, 38), 0.45)',
          }}
        >
          {THEIA_WORDMARK}
        </span>
      </div>
    </button>
  );
}
