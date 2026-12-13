'use client';

import { useState } from 'react';

/**
 * PCBWay's own logo file, unaltered. It is looked for in two places, in order:
 *
 *   1. public/assets/workshop/pcbway-logo.svg — a copy kept with the app, if
 *      one has been saved there (works offline).
 *   2. PCBWay's published logo download, the vector they link from their own
 *      site for people to use. Needs the internet.
 *
 * Only if neither loads is the name shown as plain lettering.
 *
 * The logo is green with an orange stroke and is drawn for a white
 * background, so it always sits on a white plate here: on the dark HUD or on
 * a green button it would otherwise disappear.
 */
const SOURCES = [
  '/assets/workshop/pcbway-logo.svg',
  'https://pcbwayfile.s3.us-west-2.amazonaws.com/web/250220/PCBWayBadgeContestLOGOdownload.svg',
];

/** The green of the logo itself. */
export const PCBWAY_GREEN = '#1f833b';

export function PcbwayLogo({ height }: { height: string }) {
  const [source, setSource] = useState(0);
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        height,
        padding: `calc(${height} * 0.16) calc(${height} * 0.3)`,
        borderRadius: `calc(${height} * 0.2)`,
        background: '#fff',
        boxSizing: 'border-box',
      }}
    >
      {source < SOURCES.length ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={SOURCES[source]}
          alt="PCBWay"
          draggable={false}
          onError={() => setSource((n) => n + 1)}
          style={{ height: '100%', width: 'auto', display: 'block' }}
        />
      ) : (
        <span style={{ fontFamily: 'Arial, Helvetica, sans-serif', fontWeight: 800, fontSize: `calc(${height} * 0.5)`, lineHeight: 1, color: PCBWAY_GREEN }}>
          PCBWay
        </span>
      )}
    </span>
  );
}
