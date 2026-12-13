'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import worldMap from '@/elements/world_map.png';
import { accentRgb } from '../../../lib/fx';
import { formatCoord, LOCATION_CHANGED, resolveLocation, type Place } from '../../../lib/location';
import { applyHudTheme, loadMapLibre, MAP_STYLE_URL, type MlMap, type MlMarker } from '../../../lib/maplibre';

/**
 * The location panel on the home screen: a small map of where the user is,
 * with the coordinates and the place name.
 *
 * It shows the user's own location (the place they set, or what the computer
 * reports). When that is not known it says so and shows the world with no pin;
 * it never points at a city of its own choosing. If the map cannot be drawn
 * (no WebGL, or offline) the world picture stays, with the same read-out.
 */

const ZOOM = 8.5;

function markerElement(): HTMLElement {
  const el = document.createElement('div');
  el.style.pointerEvents = 'none';
  el.innerHTML =
    '<div style="position:relative">' +
    '<div class="animate-ping" style="position:absolute;inset:-4px;border-radius:9999px;background:rgba(var(--accent-rgb, 34, 211, 238),0.4)"></div>' +
    '<div style="width:8px;height:8px;border-radius:9999px;background:var(--accent-hex,#22d3ee);box-shadow:0 0 8px var(--accent-hex,#22d3ee)"></div>' +
    '</div>';
  return el;
}

export function MapWidget() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  // undefined: still finding out. null: not known.
  const [place, setPlace] = useState<Place | null | undefined>(undefined);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    let alive = true;
    const find = () => void resolveLocation().then((p) => { if (alive) setPlace(p); });
    find();
    window.addEventListener(LOCATION_CHANGED, find);
    return () => { alive = false; window.removeEventListener(LOCATION_CHANGED, find); };
  }, []);

  const lat = place?.lat;
  const lon = place?.lon;

  useEffect(() => {
    if (lat == null || lon == null) { setDrawn(false); return; }
    let cancelled = false;
    let map: MlMap | null = null;
    let marker: MlMarker | null = null;
    let observer: ResizeObserver | null = null;

    (async () => {
      try {
        const lib = await loadMapLibre();
        if (cancelled || !containerRef.current) return;
        if (lib.supported && !lib.supported()) return;
        map = new lib.Map({
          container: containerRef.current,
          style: MAP_STYLE_URL,
          center: [lon, lat],
          zoom: ZOOM,
          interactive: false,
          attributionControl: false,
          fadeDuration: 0,
        });
        // Top right, and folded to its (i): the read-out sits along the bottom of a small panel.
        map.addControl(new lib.AttributionControl({ compact: true }), 'top-right');
        // The library opens the credit again once the style arrives, so it is folded then too.
        const host = containerRef.current;
        const fold = () => {
          const credit = host.querySelector('.maplibregl-ctrl-attrib');
          credit?.classList.remove('maplibregl-compact-show');
          credit?.removeAttribute('open');
        };
        fold();
        map.once('idle', fold);
        map.on('error', () => { /* a missing tile is not worth surfacing */ });
        map.once('load', () => {
          if (cancelled || !map) return;
          applyHudTheme(map, accentRgb());
          fold();
          marker = new lib.Marker({ element: markerElement(), anchor: 'center' }).setLngLat([lon, lat]).addTo(map);
          setDrawn(true);
        });
        observer = new ResizeObserver(() => map?.resize());
        observer.observe(containerRef.current);
      } catch {
        /* the world picture stays */
      }
    })();

    return () => {
      cancelled = true;
      observer?.disconnect();
      marker?.remove();
      map?.remove();
      setDrawn(false);
    };
  }, [lat, lon]);

  return (
    <div className="relative w-full h-full overflow-hidden flex items-center justify-center group">
      {/* The world, until (or instead of) the local map */}
      <div
        className="absolute inset-0 flex items-center justify-center mix-blend-screen overflow-hidden transition-opacity duration-700"
        style={{ opacity: drawn ? 0 : 0.4 }}
      >
        <div className="relative w-full h-full scale-125">
          <Image src={worldMap} alt="" fill className="object-contain drop-shadow-[0_0_4px_rgba(34,211,238,0.3)]" priority />
        </div>
      </div>

      {/* The local map */}
      {/* The map library makes its own element position: relative, so that element is sized by a wrapper, not by inset. */}
      <div className="absolute inset-0 transition-opacity duration-700" style={{ opacity: drawn ? 1 : 0 }}>
        <div ref={containerRef} className="h-full w-full" />
      </div>

      {/* Grid */}
      <div
        className="absolute inset-0 z-10 pointer-events-none"
        style={{
          backgroundImage: 'linear-gradient(rgba(6,182,212,0.1) 1px, transparent 1px), linear-gradient(90deg, rgba(6,182,212,0.1) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }}
      />

      {/* Scan line */}
      <div className="absolute inset-0 z-20 w-full h-[20%] animate-[scan_4s_linear_infinite] bg-gradient-to-b from-transparent via-cyan-400/20 to-transparent pointer-events-none" />

      {/* Read-out */}
      <div className="absolute bottom-2 left-2 z-30 max-w-[calc(100%-16px)] font-mono text-[10px] text-cyan-400 flex flex-col gap-0.5 bg-black/55 p-1.5 backdrop-blur-[2px] rounded border border-cyan-900/50">
        {place ? (
          <>
            <div className="flex justify-between gap-3"><span>LAT:</span> <span>{formatCoord(place.lat, 'N', 'S')}</span></div>
            <div className="flex justify-between gap-3"><span>LNG:</span> <span>{formatCoord(place.lon, 'E', 'W')}</span></div>
            <div className="flex justify-between gap-3 text-cyan-300/80">
              <span>LOC:</span>
              <span className="truncate">{place.label ?? (place.source === 'device' ? 'This computer' : 'Saved')}</span>
            </div>
          </>
        ) : place === null ? (
          <>
            <div className="text-cyan-300/90">LOCATION NOT SET</div>
            <div className="text-cyan-500/70 normal-case">Add yours in Settings, under Voice.</div>
          </>
        ) : (
          <div className="text-cyan-500/70">LOCATING…</div>
        )}
      </div>

      <style jsx>{`
        @keyframes scan {
          0% { top: -20%; opacity: 0; }
          10% { opacity: 1; }
          90% { opacity: 1; }
          100% { top: 100%; opacity: 0; }
        }
      `}</style>
    </div>
  );
}
