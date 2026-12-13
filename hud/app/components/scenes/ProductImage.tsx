'use client';

import { useState } from 'react';
import type { ShopItem } from '../../lib/workshopScene';

/**
 * A product's photo, filling its box. Where there is no photo at the item's
 * path yet (storage and lighting), a simple drawing stands in.
 */
export function ProductImage({ item, style }: { item: ShopItem; style?: React.CSSProperties }) {
  const [missing, setMissing] = useState(false);
  if (!missing) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={item.image}
        alt=""
        draggable={false}
        onError={() => setMissing(true)}
        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', ...style }}
      />
    );
  }
  const p = { fill: 'none', stroke: '#3a3f47', strokeWidth: 2.4, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'linear-gradient(160deg, #f6f7f9, #e3e6eb)', ...style }}>
      <svg viewBox="0 0 120 120" width="72%" height="72%" aria-hidden>
        {item.art === 'light' ? (
          <g {...p}>
            <path d="M14 34h92v12H14z" fill="#fff" />
            <path d="M22 46h76l-6 8H28z" fill="#ffe9a8" stroke="#c99a1c" />
            <path d="M34 62l-8 30M60 62v34M86 62l8 30" stroke="#e0b12e" strokeDasharray="3 7" />
            <path d="M30 34V20M90 34V20M24 20h72" />
            <rect x="12" y="100" width="96" height="8" rx="2" fill="#cfd4dc" stroke="none" />
          </g>
        ) : (
          <g {...p}>
            <rect x="18" y="14" width="84" height="94" rx="6" fill="#fff" />
            {[0, 1, 2, 3].map((row) => [0, 1, 2].map((col) => (
              <g key={`${row}-${col}`}>
                <rect x={24 + col * 25} y={20 + row * 21.5} width="22" height="18" rx="2.5" fill={['#dbeafe', '#fde8cf', '#dcf5e4'][(row + col) % 3]} />
                <path d={`M${31 + col * 25} ${30 + row * 21.5}h8`} />
              </g>
            )))}
          </g>
        )}
      </svg>
    </div>
  );
}
