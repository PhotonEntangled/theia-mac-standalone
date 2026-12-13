'use client';

/**
 * Map.
 *
 * OpenFreeMap vector tiles (free, no API key) drawn by MapLibre GL, recoloured
 * to the theme accent, with extruded 3D buildings when you zoom in. Jarvis
 * drives it through `jarvis:map` events (see map_command in lib/functions):
 * fly somewhere, drop a marker, find you, draw a route, clear.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { MapSidePanel, SidePanelData } from './MapSidePanel';
import { PageHeader } from '../PageHeader';
import { ErrorNote } from '../ErrorNote';
import { sfx } from '../../lib/sfx';
import { resolveLocation } from '../../lib/location';
import {
  MAP_STYLE_URL, addHoloBuildings, applyHudTheme, loadMapLibre,
  type LngLat, type MapLibre, type MlMap, type MlMarker,
} from '../../lib/maplibre';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface MapCommand {
  type:
    | 'fly_to'
    | 'fly_to_coordinates'
    | 'add_marker'
    | 'show_user_location'
    | 'draw_route'
    | 'clear_markers'
    | 'search_nearby';
  location?: string;
  lat?: number;
  lng?: number;
  zoom?: number;
  label?: string;
  description?: string;
  start?: string;
  end?: string;
  query?: string;
}

interface GeoResult {
  lat: string;
  lon: string;
  display_name: string;
}

interface Props {
  onNavigateHome: () => void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pendingCommand?: Record<string, any> | null;
  onPendingCommandConsumed?: () => void;
}

/** Where the map opens when the user's location is not known: the continental US, from far out. */
const HOME: LngLat = [-98.35, 39.5];
const HOME_ZOOM = 3.4;
const EMPTY_ROUTE = { type: 'FeatureCollection', features: [] };

/** Frames for the dashes that run along a route, toward the destination. */
const DASH_FRAMES: number[][] = [
  [0, 4, 3], [0.5, 4, 2.5], [1, 4, 2], [1.5, 4, 1.5], [2, 4, 1], [2.5, 4, 0.5], [3, 4, 0],
  [0, 0.5, 3, 3.5], [0, 1, 3, 3], [0, 1.5, 3, 2.5], [0, 2, 3, 2], [0, 2.5, 3, 1.5], [0, 3, 3, 1], [0, 3.5, 3, 0.5],
];

function accentRgb(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim() || '34, 211, 238';
}

/** A targeting reticle with a label, used as the marker element. */
function pinElement(label: string, kind: 'place' | 'user' | 'start' | 'end'): HTMLElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'jv-map-pin';
  el.dataset.kind = kind;
  el.setAttribute('aria-label', label);
  el.innerHTML = '<span class="jv-map-pin-ring"></span><span class="jv-map-pin-core"></span>';
  const tag = document.createElement('span');
  tag.className = 'jv-map-pin-tag';
  tag.textContent = label;
  el.appendChild(tag);
  return el;
}

export function MapPage({ onNavigateHome, pendingCommand, onPendingCommandConsumed }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const libRef = useRef<MapLibre | null>(null);
  const mapRef = useRef<MlMap | null>(null);
  const markersRef = useRef<MlMarker[]>([]);
  const dashTimer = useRef<number | null>(null);

  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [sidePanel, setSidePanel] = useState<SidePanelData | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [notFound, setNotFound] = useState<string | null>(null);
  const [routeInfo, setRouteInfo] = useState<{ distanceMi: string; durationMin: number } | null>(null);
  const [threeD, setThreeD] = useState(true);
  const [view, setView] = useState({ lat: HOME[1], lng: HOME[0], zoom: HOME_ZOOM, bearing: 0 });

  // ── Map init ──────────────────────────────────────────────────────────────

  useEffect(() => {
    let cancelled = false;
    let map: MlMap | null = null;

    // Wait for the page's slide-in to finish so the map measures its final size.
    const timer = window.setTimeout(async () => {
      try {
        // Open on the user's own area. A saved place answers at once; the computer's
        // location is given a moment, and the map does not wait longer than that.
        const [lib, here] = await Promise.all([
          loadMapLibre(),
          Promise.race([resolveLocation({ deviceTimeoutMs: 2000 }), new Promise<null>((r) => window.setTimeout(() => r(null), 2500))]).catch(() => null),
        ]);
        if (cancelled || !containerRef.current) return;
        if (lib.supported && !lib.supported()) throw new Error('This computer cannot draw the map (WebGL is turned off).');
        libRef.current = lib;
        map = new lib.Map({
          container: containerRef.current,
          style: MAP_STYLE_URL,
          center: here ? [here.lon, here.lat] : HOME,
          zoom: here ? 10 : HOME_ZOOM,
          pitch: 0,
          attributionControl: false,
          maxPitch: 70,
          fadeDuration: 200,
        });
        map.addControl(new lib.AttributionControl({ compact: true }), 'bottom-left');

        map.on('error', () => { /* a single tile failing is not worth surfacing */ });
        map.once('load', () => {
          if (cancelled || !map) return;
          const rgb = accentRgb();
          applyHudTheme(map, rgb);
          addHoloBuildings(map, rgb);

          map.addSource('jv-route', { type: 'geojson', data: EMPTY_ROUTE });
          map.addLayer({ id: 'jv-route-glow', type: 'line', source: 'jv-route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': `rgb(${rgb})`, 'line-width': 18, 'line-opacity': 0.5, 'line-blur': 9 } });
          map.addLayer({ id: 'jv-route-core', type: 'line', source: 'jv-route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 3.5, 'line-opacity': 0.95 } });
          map.addLayer({ id: 'jv-route-flow', type: 'line', source: 'jv-route', layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': `rgb(${rgb})`, 'line-width': 2, 'line-opacity': 1, 'line-dasharray': DASH_FRAMES[0] } });

          mapRef.current = map;
          setReady(true);
        });
        const track = () => {
          if (!map) return;
          const c = map.getCenter();
          setView({ lat: c.lat, lng: c.lng, zoom: map.getZoom(), bearing: map.getBearing() });
        };
        map.on('moveend', track);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      }
    }, 380);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (dashTimer.current) window.clearInterval(dashTimer.current);
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      map?.remove();
      mapRef.current = null;
    };
  }, [attempt]);

  // 3D buildings on/off
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    try { map.setLayoutProperty('jv-buildings', 'visibility', threeD ? 'visible' : 'none'); } catch { /* no building layer */ }
    map.easeTo({ pitch: threeD && map.getZoom() >= 12 ? 55 : 0, duration: 600 });
  }, [threeD, ready]);

  // ── Execute a command that arrived with the navigation, once the map is ready ──

  useEffect(() => {
    if (!ready || !pendingCommand) return;
    onPendingCommandConsumed?.();
    window.dispatchEvent(new CustomEvent('jarvis:map', { detail: pendingCommand }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, pendingCommand]);

  // ── Helpers ───────────────────────────────────────────────────────────────

  const geocode = useCallback(async (q: string): Promise<GeoResult | null> => {
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
      const data = (await res.json()) as GeoResult[];
      return data?.[0] ?? null;
    } catch {
      return null;
    }
  }, []);

  /** Flies the camera, tilting into 3D when close enough to see buildings. */
  const fly = useCallback((center: LngLat, zoom = 13) => {
    const map = mapRef.current;
    if (!map) return;
    map.flyTo({ center, zoom, pitch: threeD && zoom >= 12 ? 55 : 0, bearing: threeD && zoom >= 12 ? -17 : 0, speed: 1.3, curve: 1.5, essential: true });
  }, [threeD]);

  const addMarker = useCallback(
    (lat: number, lng: number, label: string, description?: string, kind: 'place' | 'user' | 'start' | 'end' = 'place') => {
      const map = mapRef.current;
      const lib = libRef.current;
      if (!map || !lib) return;
      const el = pinElement(label, kind);
      el.addEventListener('click', () => {
        sfx('select', 0.4);
        setSidePanel({ label, fullAddress: description, lat, lng });
      });
      const marker = new lib.Marker({ element: el, anchor: 'center' }).setLngLat([lng, lat]).addTo(map);
      markersRef.current.push(marker);
    },
    [],
  );

  const flyTo = useCallback(
    async (locationName: string, zoom = 13) => {
      if (!mapRef.current) return;
      setSearching(true);
      setNotFound(null);
      try {
        const place = await geocode(locationName);
        if (!place) {
          setNotFound(locationName);
          sfx('error', 0.4);
          return;
        }
        const lat = parseFloat(place.lat);
        const lng = parseFloat(place.lon);
        sfx('data', 0.5);
        fly([lng, lat], zoom);
        setSidePanel({ label: place.display_name.split(',')[0], fullAddress: place.display_name, lat, lng });
      } finally {
        setSearching(false);
      }
    },
    [geocode, fly],
  );

  const clearRoute = useCallback(() => {
    if (dashTimer.current) { window.clearInterval(dashTimer.current); dashTimer.current = null; }
    mapRef.current?.getSource('jv-route')?.setData(EMPTY_ROUTE);
    setRouteInfo(null);
  }, []);

  const drawRoute = useCallback(
    async (startName: string, endName: string) => {
      const map = mapRef.current;
      if (!map) return;
      const [startGeo, endGeo] = await Promise.all([geocode(startName), geocode(endName)]);
      if (!startGeo || !endGeo) {
        setNotFound(!startGeo ? startName : endName);
        return;
      }
      const res = await fetch(`/api/osrm-route?slng=${startGeo.lon}&slat=${startGeo.lat}&elng=${endGeo.lon}&elat=${endGeo.lat}`);
      const data = (await res.json()) as {
        geometry?: { type: string; coordinates: LngLat[] };
        distanceMi?: string;
        durationMin?: number;
      };
      if (!data.geometry?.coordinates?.length) return;

      clearRoute();
      map.getSource('jv-route')?.setData({ type: 'Feature', properties: {}, geometry: data.geometry });

      // Dashes run along the route toward the destination.
      let frame = 0;
      dashTimer.current = window.setInterval(() => {
        frame = (frame + 1) % DASH_FRAMES.length;
        try { mapRef.current?.setPaintProperty('jv-route-flow', 'line-dasharray', DASH_FRAMES[frame]); } catch { /* map gone */ }
      }, 60);

      if (data.distanceMi && data.durationMin) setRouteInfo({ distanceMi: data.distanceMi, durationMin: data.durationMin });

      const lngs = data.geometry.coordinates.map((c) => c[0]);
      const lats = data.geometry.coordinates.map((c) => c[1]);
      map.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 90, pitch: threeD ? 35 : 0, duration: 1400 });

      addMarker(parseFloat(startGeo.lat), parseFloat(startGeo.lon), startName.split(',')[0], 'Start', 'start');
      addMarker(parseFloat(endGeo.lat), parseFloat(endGeo.lon), endName.split(',')[0], 'Destination', 'end');
      sfx('command_done', 0.6);
    },
    [geocode, addMarker, clearRoute, threeD],
  );

  const locateMe = useCallback(() => {
    void resolveLocation().then((place) => {
      if (!place) { setNotFound('your location'); return; }
      // A place the user typed is a town, not a street corner: do not zoom in as if it were exact.
      addMarker(place.lat, place.lon, 'You', place.source === 'saved' ? place.label : undefined, 'user');
      fly([place.lon, place.lat], place.source === 'device' ? 15 : 11);
    });
  }, [addMarker, fly]);

  // ── jarvis:map events ─────────────────────────────────────────────────────

  useEffect(() => {
    const handler = async (e: Event) => {
      const cmd = (e as CustomEvent<MapCommand>).detail;
      switch (cmd.type) {
        case 'fly_to':
          if (cmd.location) await flyTo(cmd.location, cmd.zoom);
          break;
        case 'fly_to_coordinates':
          if (cmd.lat != null && cmd.lng != null) fly([cmd.lng, cmd.lat], cmd.zoom ?? 13);
          break;
        case 'add_marker':
          if (cmd.lat != null && cmd.lng != null && cmd.label) addMarker(cmd.lat, cmd.lng, cmd.label, cmd.description);
          break;
        case 'show_user_location':
          locateMe();
          break;
        case 'draw_route':
          if (cmd.start && cmd.end) await drawRoute(cmd.start, cmd.end);
          break;
        case 'clear_markers':
          markersRef.current.forEach((m) => m.remove());
          markersRef.current = [];
          clearRoute();
          setSidePanel(null);
          break;
        case 'search_nearby':
          if (cmd.location) await flyTo(cmd.location + (cmd.query ? ` ${cmd.query}` : ''));
          break;
      }
    };
    window.addEventListener('jarvis:map', handler);
    return () => window.removeEventListener('jarvis:map', handler);
  }, [flyTo, fly, addMarker, drawRoute, clearRoute, locateMe]);

  const send = (detail: MapCommand) => window.dispatchEvent(new CustomEvent('jarvis:map', { detail }));
  const fmt = (v: number, pos: string, neg: string) => `${Math.abs(v).toFixed(4)}° ${v >= 0 ? pos : neg}`;

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <motion.div
      key="map-page"
      className="jv-page fixed inset-0 z-[50] flex flex-col overflow-hidden"
      initial={{ opacity: 0, scale: 1.02, filter: 'blur(14px)' }}
      animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
      exit={{ opacity: 0, scale: 0.98, filter: 'blur(14px)' }}
      transition={{ duration: 0.36, ease: [0.3, 0, 0.1, 1] }}
    >
      <PageHeader
        title="Map"
        subtitle={ready ? `${fmt(view.lat, 'N', 'S')}  ·  ${fmt(view.lng, 'E', 'W')}` : 'Loading map'}
        onNavigateHome={onNavigateHome}
        right={
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (searchQuery.trim()) await flyTo(searchQuery.trim());
            }}
            className="relative"
          >
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--jv-faint)]" aria-hidden>
              <circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" strokeLinecap="round" />
            </svg>
            <input
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setNotFound(null); }}
              placeholder={searching ? 'Searching…' : 'Search a place or address'}
              aria-label="Search the map"
              className="jv-input"
              style={{ width: 280, height: 34, paddingLeft: 32 }}
              disabled={!ready}
            />
          </form>
        }
      />

      {/* Map */}
      <div className="relative min-h-0 flex-1">
        {/* MapLibre's stylesheet makes its container position: relative, so the
            sizing lives on a wrapper and the map just fills it. */}
        <div className="absolute inset-0">
          <div ref={containerRef} className="jv-map h-full w-full" />
        </div>

        {/* Loading / failure */}
        {!ready && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            {loadError ? (
              <div className="jv-glass pointer-events-auto max-w-sm px-6 py-5 text-center">
                <p className="jv-title text-[15px] font-semibold">Map unavailable</p>
                <ErrorNote className="mt-2" error={loadError} service="the map service" compact />
                <button type="button" className="jv-btn sm mt-4" onClick={() => { setLoadError(null); setAttempt((n) => n + 1); }}>
                  Try again
                </button>
              </div>
            ) : (
              <p className="jv-readout animate-pulse">Acquiring map</p>
            )}
          </div>
        )}

        {/* Crosshair at the centre of view */}
        {ready && <div className="jv-map-crosshair" aria-hidden />}

        {/* Not-found notice */}
        <AnimatePresence>
          {notFound && (
            <motion.div
              initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}
              className="jv-glass absolute left-1/2 top-4 z-[5] -translate-x-1/2 px-4 py-2 text-[13px]"
            >
              Couldn&apos;t find <span style={{ color: 'rgb(var(--accent-rgb))' }}>{notFound}</span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Controls — top-right, clear of the compact Jarvis core in the bottom-right corner */}
        {ready && (
          <div className="absolute top-4 z-[5] flex flex-col items-end gap-2 transition-[right] duration-300" style={{ right: sidePanel ? 328 : 16 }}>
            <div className="flex gap-2">
              <button type="button" className="jv-btn sm" aria-pressed={threeD} onClick={() => { sfx('switch_interface', 0.4); setThreeD((v) => !v); }}>
                {threeD ? '3D' : '2D'}
              </button>
              <button type="button" className="jv-btn sm" onClick={() => { sfx('click', 0.4); send({ type: 'show_user_location' }); }}>
                Find me
              </button>
              <button type="button" className="jv-btn sm quiet" onClick={() => { sfx('app_close', 0.4); send({ type: 'clear_markers' }); }}>
                Clear
              </button>
            <div className="jv-glass flex flex-col gap-1 p-1.5">
              <button type="button" className="jv-icon-btn" onClick={() => { sfx('click', 0.3); mapRef.current?.zoomIn(); }} aria-label="Zoom in">
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M8 3v10M3 8h10" /></svg>
              </button>
              <button type="button" className="jv-icon-btn" onClick={() => { sfx('click', 0.3); mapRef.current?.zoomOut(); }} aria-label="Zoom out">
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M3 8h10" /></svg>
              </button>
              <button
                type="button" className="jv-icon-btn"
                onClick={() => { sfx('click', 0.3); mapRef.current?.easeTo({ bearing: 0, pitch: 0, duration: 600 }); }}
                aria-label="Face north" title="Face north"
              >
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" style={{ transform: `rotate(${-view.bearing}deg)` }}>
                  <path d="M8 2 10.5 8H5.5Z" fill="currentColor" /><path d="M8 14 5.5 8h5Z" />
                </svg>
              </button>
            </div>
            </div>
          </div>
        )}

        {/* Route readout */}
        <AnimatePresence>
          {routeInfo && (
            <motion.div
              initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }}
              className="jv-glass absolute bottom-6 left-1/2 z-[5] flex -translate-x-1/2 items-center gap-6 px-6 py-3"
            >
              <div>
                <p className="jv-readout">Distance</p>
                <p className="jv-title jv-glow-text text-[20px] font-semibold tabular-nums">{routeInfo.distanceMi} mi</p>
              </div>
              <span className="h-8 w-px" style={{ background: 'rgba(var(--accent-rgb),0.25)' }} />
              <div>
                <p className="jv-readout">Drive time</p>
                <p className="jv-title text-[20px] font-semibold tabular-nums">{routeInfo.durationMin} min</p>
              </div>
              <button type="button" className="jv-icon-btn" onClick={clearRoute} aria-label="Clear route">
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 4l8 8M12 4l-8 8" /></svg>
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Place panel */}
        <AnimatePresence>
          {sidePanel && (
            <MapSidePanel
              key={`${sidePanel.lat}-${sidePanel.lng}`}
              data={sidePanel}
              onClose={() => setSidePanel(null)}
              onRouteHere={(from) => drawRoute(from, sidePanel.label)}
              onSearchNearby={(q) => flyTo(`${sidePanel.label} ${q}`)}
            />
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  );
}
