'use client';

import { useState } from 'react';
import { fallbackForm, knownPrinter, type PrinterForm } from '../../lib/printers/catalog';

/**
 * What a printer looks like on its card: its photo when the app has one for
 * that model, otherwise a drawing of that kind of machine in the card's own
 * colour.
 */

function Drawing({ form, rgb }: { form: PrinterForm; rgb: string }) {
  const line = `rgba(${rgb},0.85)`;
  const soft = `rgba(${rgb},0.35)`;
  const fill = `rgba(${rgb},0.1)`;
  const common = { fill: 'none', stroke: line, strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <svg viewBox="0 0 96 96" width="100%" height="100%" aria-hidden>
      {form === 'enclosed' && (
        <g {...common}>
          <rect x="16" y="12" width="64" height="72" rx="5" fill={fill} />
          <rect x="24" y="26" width="48" height="42" rx="3" stroke={soft} />
          <path d="M16 20h64" stroke={soft} />
          <path d="M28 36h40" />
          <path d="M44 36v6h8v-6M48 42v4" />
          <path d="M30 60h36" strokeWidth="2.4" />
          <path d="M40 60v-8h16v8" stroke={soft} fill={fill} />
          <path d="M24 76h14M62 76h10" stroke={soft} />
          <circle cx="72" cy="76" r="1.6" fill={line} stroke="none" />
        </g>
      )}
      {form === 'bedslinger' && (
        <g {...common}>
          <path d="M22 80V18a4 4 0 0 1 4-4h44a4 4 0 0 1 4 4v62" />
          <path d="M22 40h52" strokeWidth="2.2" />
          <rect x="40" y="34" width="16" height="13" rx="2" fill={fill} />
          <path d="M48 47v5" />
          <path d="M12 72h72l-4 10H16z" fill={fill} />
          <path d="M26 66h44" strokeWidth="2.4" />
          <path d="M38 66v-7h20v7" stroke={soft} fill={fill} />
          <path d="M22 26h52" stroke={soft} />
        </g>
      )}
      {form === 'resin' && (
        <g {...common}>
          <path d="M26 58V20a6 6 0 0 1 6-6h32a6 6 0 0 1 6 6v38" fill={fill} />
          <rect x="18" y="58" width="60" height="24" rx="4" fill={fill} />
          <path d="M48 20v20" />
          <rect x="38" y="40" width="20" height="5" rx="1" />
          <path d="M34 52h28" stroke={soft} />
          <rect x="38" y="66" width="20" height="9" rx="1.5" stroke={soft} />
          <circle cx="68" cy="70" r="1.6" fill={line} stroke="none" />
        </g>
      )}
      {form === 'delta' && (
        <g {...common}>
          <path d="M26 84V14M70 84V14M48 80V10" />
          <path d="M22 14h52M20 84h56" strokeWidth="2.2" />
          <path d="M26 34l18 22M70 34L52 56M48 30v22" stroke={soft} />
          <rect x="42" y="54" width="12" height="8" rx="2" fill={fill} />
          <path d="M48 62v4" />
          <ellipse cx="48" cy="76" rx="18" ry="3.5" stroke={soft} fill={fill} />
        </g>
      )}
    </svg>
  );
}

export function PrinterArt({ printer, rgb, size = 96 }: {
  printer: { name: string; model?: string; brand?: string };
  /** r,g,b of the card's colour. */
  rgb: string;
  size?: number;
}) {
  const known = knownPrinter(printer);
  // The photo that failed to load, so a different printer in the same slot gets its own try.
  const [missing, setMissing] = useState<string | null>(null);
  const photo = known ? `/assets/Printers/${known.image}.png` : null;

  return (
    <div className="flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      {photo && missing !== photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={photo}
          alt=""
          className="h-full w-full object-contain"
          style={{ filter: `drop-shadow(0 0 14px rgba(${rgb},0.5))` }}
          onError={() => setMissing(photo)}
        />
      ) : (
        <div style={{ width: size * 0.78, height: size * 0.78 }}>
          <Drawing form={known?.form ?? fallbackForm(printer.brand)} rgb={rgb} />
        </div>
      )}
    </div>
  );
}
