'use client';

import { useState } from 'react';

/**
 * Store logos, each the company's own artwork, unaltered. A logo is looked for
 * in two places, in order:
 *
 *   1. public/assets/workshop/apps/<brand>.svg — a copy kept with the app, if
 *      one has been saved there (works offline).
 *   2. The file on Wikimedia Commons. Needs the internet.
 *
 * Only if neither loads is the name shown as plain lettering.
 *
 * Several of these are dark lettering made for a white background, so a logo
 * always sits on a white plate here.
 */
export type Brand = 'temu' | 'amazon' | 'walmart' | 'bestbuy';

const BRANDS: Record<Brand, { name: string; remote: string; color: string }> = {
  temu: { name: 'Temu', remote: 'https://upload.wikimedia.org/wikipedia/commons/a/a6/Temu_logo.svg', color: '#fb7701' },
  amazon: { name: 'Amazon', remote: 'https://upload.wikimedia.org/wikipedia/commons/0/06/Amazon_2024.svg', color: '#111' },
  walmart: { name: 'Walmart', remote: 'https://upload.wikimedia.org/wikipedia/commons/0/0b/Walmart_logo_%282025%3B_Alt%29.svg', color: '#0053e2' },
  bestbuy: { name: 'Best Buy', remote: 'https://upload.wikimedia.org/wikipedia/commons/c/c4/Best_Buy_logo_2018.svg', color: '#1d252c' },
};

export const brandName = (brand: Brand): string => BRANDS[brand].name;

/** The bare logo, sized by its box. Put it on something white. */
export function BrandMark({ brand, style }: { brand: Brand; style?: React.CSSProperties }) {
  const info = BRANDS[brand];
  const sources = [`/assets/workshop/apps/${brand}.svg`, info.remote];
  const [source, setSource] = useState(0);
  if (source < sources.length) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={sources[source]}
        alt={info.name}
        draggable={false}
        onError={() => setSource((n) => n + 1)}
        style={{ display: 'block', objectFit: 'contain', ...style }}
      />
    );
  }
  return (
    <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'Arial, Helvetica, sans-serif', fontWeight: 800, color: info.color, whiteSpace: 'nowrap', ...style }}>
      {info.name}
    </span>
  );
}

/** A logo on its white plate, `height` tall. */
export function BrandLogo({ brand, height }: { brand: Brand; height: string }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        height,
        padding: `calc(${height} * 0.2) calc(${height} * 0.32)`,
        borderRadius: `calc(${height} * 0.22)`,
        background: '#fff',
        boxSizing: 'border-box',
      }}
    >
      <BrandMark brand={brand} style={{ height: '100%', width: 'auto', fontSize: `calc(${height} * 0.44)` }} />
    </span>
  );
}
