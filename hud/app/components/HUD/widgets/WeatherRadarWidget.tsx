'use client';

import { useEffect, useRef, useState } from 'react';
import { ErrorNote } from '../../ErrorNote';
import { resolveLocation } from '../../../lib/location';
import { accentRgb } from '../../../lib/fx';
import { applyHudTheme, loadMapLibre, MAP_STYLE_URL, type LngLat, type MlMap, type MlMarker } from '../../../lib/maplibre';

/**
 * Animated precipitation radar.
 *
 * The basemap is the same as the Maps page: OpenFreeMap vector tiles drawn by
 * MapLibre and recoloured to the HUD accent. It's free, needs no API key and
 * has no request limits. CARTO's basemap, used before, now stamps "API KEY
 * REQUIRED" over its tiles. RainViewer's radar frames loop on top as raster
 * layers, one per frame, and the animation just changes which one is visible.
 *
 * RainViewer's free tier: the last two hours in 10-minute steps, zoom 7 at
 * most (MapLibre scales the tiles up past that), and only the Universal Blue
 * colour scheme (id 2).
 */

const ZOOM = 5.6;
const RADAR_MAX_ZOOM = 7;
const FRAMES = 8;
const FRAME_MS = 650;
const HOLD_LAST_MS = 1600;
const RADAR_OPACITY = 0.85;
const REFRESH_MS = 5 * 60_000;
const FALLBACK: LngLat = [-98.35, 39.5];   // continental US

interface Frame { path: string; time: number }
interface RadarFeed { host?: string; radar?: { past?: Frame[] } }

const layerId = (f: Frame) => `rv-${f.time}`;

/** The marker: the accent dot with a ping, as before. */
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

/** The user's location, or the continental US when it is not known. */
async function resolveCenter(): Promise<LngLat> {
  const place = await resolveLocation();
  return place ? [place.lon, place.lat] : FALLBACK;
}

export function WeatherRadarWidget() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [frames, setFrames] = useState<Frame[]>([]);
  const [frameIdx, setFrameIdx] = useState(0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const mapRef = useRef<MlMap | null>(null);
  const shownRef = useRef<Frame[]>([]);

  // ── The map ─────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    let map: MlMap | null = null;
    let marker: MlMarker | null = null;
    let observer: ResizeObserver | null = null;

    (async () => {
      try {
        const [lib, center] = await Promise.all([loadMapLibre(), resolveCenter()]);
        if (cancelled || !containerRef.current) return;
        if (lib.supported && !lib.supported()) throw new Error('Radar needs WebGL');
        map = new lib.Map({
          container: containerRef.current,
          style: MAP_STYLE_URL,
          center,
          zoom: ZOOM,
          interactive: false,
          attributionControl: false,
          fadeDuration: 0,
        });
        map.addControl(new lib.AttributionControl({ compact: true }), 'bottom-right');
        map.on('error', () => { /* a missing tile is not worth surfacing */ });
        map.once('load', () => {
          if (cancelled || !map) return;
          applyHudTheme(map, accentRgb());
          marker = new lib.Marker({ element: markerElement(), anchor: 'center' }).setLngLat(center).addTo(map);
          mapRef.current = map;
          setReady(true);
        });
        // The widget can be resized on the HUD; the map has to be told.
        observer = new ResizeObserver(() => map?.resize());
        observer.observe(containerRef.current);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Radar unavailable');
      }
    })();

    return () => {
      cancelled = true;
      observer?.disconnect();
      marker?.remove();
      map?.remove();
      mapRef.current = null;
      shownRef.current = [];
    };
  }, []);

  // ── The radar feed, refreshed every five minutes ────────────────────────
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const load = async () => {
      const map = mapRef.current;
      if (!map) return;
      try {
        const data = await fetch('https://api.rainviewer.com/public/weather-maps.json').then((r) => r.json()) as RadarFeed;
        const host = data.host || 'https://tilecache.rainviewer.com';
        const next = (data.radar?.past ?? []).slice(-FRAMES);
        if (!alive) return;
        if (next.length === 0) { setError('No radar data'); return; }

        // Drop frames that aged out, add the new ones beneath the labels.
        const keep = new Set(next.map(layerId));
        for (const old of shownRef.current) {
          if (keep.has(layerId(old))) continue;
          try { map.removeLayer(layerId(old)); map.removeSource(layerId(old)); } catch { /* already gone */ }
        }
        const beforeLabels = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
        for (const frame of next) {
          const id = layerId(frame);
          if (map.getLayer(id)) continue;
          map.addSource(id, {
            type: 'raster',
            tiles: [`${host}${frame.path}/256/{z}/{x}/{y}/2/1_1.png`],
            tileSize: 256,
            maxzoom: RADAR_MAX_ZOOM,
            attribution: '<a href="https://www.rainviewer.com" target="_blank" rel="noreferrer">RainViewer</a>',
          });
          map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': 0, 'raster-fade-duration': 0 } }, beforeLabels);
        }
        shownRef.current = next;
        setError('');
        setFrames(next);
        setFrameIdx(next.length - 1);
      } catch {
        if (alive && shownRef.current.length === 0) setError('Radar feed unreachable');
      }
    };
    void load();
    const interval = window.setInterval(load, REFRESH_MS);
    return () => { alive = false; window.clearInterval(interval); };
  }, [ready]);

  // ── Animation: step through the frames, pausing on the newest ───────────
  useEffect(() => {
    if (frames.length < 2) return;
    const atEnd = frameIdx === frames.length - 1;
    const t = window.setTimeout(() => setFrameIdx((i) => (i + 1) % frames.length), atEnd ? HOLD_LAST_MS : FRAME_MS);
    return () => window.clearTimeout(t);
  }, [frameIdx, frames.length]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    frames.forEach((f, i) => {
      try { map.setPaintProperty(layerId(f), 'raster-opacity', i === frameIdx ? RADAR_OPACITY : 0); } catch { /* layer not added yet */ }
    });
  }, [frameIdx, frames]);

  const frame = frames[frameIdx];

  return (
    <div className="relative w-full h-full overflow-hidden bg-black">
      {/* MapLibre's stylesheet makes its container position: relative, so the
          sizing lives on a wrapper and the map just fills it (as on the Maps page). */}
      <div className="absolute inset-0">
        <div ref={containerRef} className="h-full w-full" />
      </div>

      {(!ready || frames.length === 0) && !error && (
        <div className="absolute inset-0 z-10 flex items-center justify-center">
          <div className="w-5 h-5 rounded-full border border-cyan-400/40 border-t-cyan-400 animate-spin" />
        </div>
      )}
      {error && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/60 px-3">
          <ErrorNote error={error} service="the weather radar" compact />
        </div>
      )}

      {frame && (
        <div className="absolute bottom-1.5 left-2 z-10 font-mono text-[9px] text-white/60 bg-black/50 px-1.5 py-0.5 rounded backdrop-blur-[2px]">
          {new Date(frame.time * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </div>
      )}
      {frames.length > 1 && (
        <div className="absolute top-1.5 right-2 z-10 flex items-center gap-1">
          {frames.map((f, i) => (
            <span key={f.time} className="w-1 h-1 rounded-full" style={{ background: i === frameIdx ? 'var(--accent-hex, #22d3ee)' : 'rgba(255,255,255,0.2)' }} />
          ))}
        </div>
      )}
      <div
        className="absolute inset-0 z-[5] pointer-events-none"
        style={{
          backgroundImage: 'linear-gradient(rgba(6,182,212,0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(6,182,212,0.06) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }}
      />
    </div>
  );
}
