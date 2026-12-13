/**
 * MapLibre GL, loaded on demand.
 *
 * The map tiles come from OpenFreeMap (https://openfreemap.org): free, no API
 * key, no account, no request limits. They are vector tiles, so they need a
 * vector renderer — MapLibre GL, the open-source fork of Mapbox GL. It is
 * loaded from a pinned CDN build the first time the map opens rather than
 * bundled, which keeps it out of the main bundle and needs no install.
 *
 * Only the small part of the MapLibre API the app uses is typed here.
 */

const VERSION = '4.7.1';
const BASE = `https://unpkg.com/maplibre-gl@${VERSION}/dist`;

/** OpenFreeMap's dark style; recoloured to the theme accent once loaded. */
export const MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';

export type LngLat = [number, number];

export interface MlLayer {
  id: string;
  type: string;
  source?: string;
  'source-layer'?: string;
  minzoom?: number;
  paint?: Record<string, unknown>;
  layout?: Record<string, unknown>;
  filter?: unknown;
}

export interface MlGeoJSONSource {
  setData(data: unknown): void;
}

export interface MlMap {
  on(type: string, fn: (...args: unknown[]) => void): void;
  once(type: string, fn: (...args: unknown[]) => void): void;
  remove(): void;
  resize(): void;
  flyTo(opts: { center: LngLat; zoom?: number; pitch?: number; bearing?: number; speed?: number; curve?: number; essential?: boolean }): void;
  easeTo(opts: { center?: LngLat; zoom?: number; pitch?: number; bearing?: number; duration?: number }): void;
  fitBounds(bounds: [LngLat, LngLat], opts?: { padding?: number | Record<string, number>; pitch?: number; duration?: number }): void;
  zoomIn(): void;
  zoomOut(): void;
  getZoom(): number;
  getPitch(): number;
  getBearing(): number;
  getCenter(): { lng: number; lat: number };
  getStyle(): { layers: MlLayer[] };
  getLayer(id: string): MlLayer | undefined;
  getSource(id: string): MlGeoJSONSource | undefined;
  addSource(id: string, source: Record<string, unknown>): void;
  addLayer(layer: Record<string, unknown>, before?: string): void;
  removeLayer(id: string): void;
  removeSource(id: string): void;
  setPaintProperty(layer: string, prop: string, value: unknown): void;
  setLayoutProperty(layer: string, prop: string, value: unknown): void;
  addControl(control: unknown, position?: string): void;
}

export interface MlMarker {
  setLngLat(ll: LngLat): MlMarker;
  addTo(map: MlMap): MlMarker;
  remove(): void;
  getElement(): HTMLElement;
}

export interface MapLibre {
  Map: new (opts: Record<string, unknown>) => MlMap;
  Marker: new (opts: { element: HTMLElement; anchor?: string }) => MlMarker;
  AttributionControl: new (opts?: { compact?: boolean }) => unknown;
  supported?: (opts?: Record<string, unknown>) => boolean;
}

let loading: Promise<MapLibre> | null = null;

/** Loads MapLibre (script and stylesheet) once; later calls share the same promise. */
export function loadMapLibre(): Promise<MapLibre> {
  const w = window as unknown as { maplibregl?: MapLibre };
  if (w.maplibregl) return Promise.resolve(w.maplibregl);
  if (loading) return loading;

  loading = new Promise<MapLibre>((resolve, reject) => {
    if (!document.querySelector('link[data-maplibre]')) {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = `${BASE}/maplibre-gl.css`;
      css.dataset.maplibre = VERSION;
      document.head.appendChild(css);
    }
    const script = document.createElement('script');
    script.src = `${BASE}/maplibre-gl.js`;
    script.async = true;
    script.dataset.maplibre = VERSION;
    script.onload = () => (w.maplibregl ? resolve(w.maplibregl) : reject(new Error('Map engine loaded but did not start.')));
    script.onerror = () => reject(new Error('Could not download the map engine. Check the internet connection.'));
    document.head.appendChild(script);
  }).catch((err) => {
    // Let a later attempt try again instead of replaying the failure.
    loading = null;
    document.querySelectorAll('script[data-maplibre]').forEach((s) => s.remove());
    throw err;
  });
  return loading;
}

/**
 * Recolours the dark style into the HUD look: near-black land, water and
 * roads in the theme accent, quiet labels. Works by layer type and name, so it
 * survives small changes to the upstream style.
 */
export function applyHudTheme(map: MlMap, rgb: string): void {
  const c = (a: number) => `rgba(${rgb},${a})`;
  const set = (id: string, prop: string, value: unknown) => {
    try { map.setPaintProperty(id, prop, value); } catch { /* property not on this layer */ }
  };

  for (const layer of map.getStyle().layers) {
    const id = layer.id.toLowerCase();
    switch (layer.type) {
      case 'background':
        set(layer.id, 'background-color', '#02060b');
        break;
      case 'fill':
        if (id.includes('water')) set(layer.id, 'fill-color', c(0.13));
        else if (id.includes('building')) { set(layer.id, 'fill-color', c(0.08)); set(layer.id, 'fill-outline-color', c(0.22)); }
        else if (id.includes('park') || id.includes('landcover') || id.includes('landuse') || id.includes('wood') || id.includes('grass')) set(layer.id, 'fill-color', c(0.03));
        else set(layer.id, 'fill-color', '#03080e');
        break;
      case 'line': {
        const major = /motorway|trunk|primary/.test(id);
        const mid = /secondary|tertiary/.test(id);
        if (id.includes('water')) set(layer.id, 'line-color', c(0.2));
        else if (id.includes('boundary') || id.includes('admin')) set(layer.id, 'line-color', c(0.38));
        else if (id.includes('rail') || id.includes('transit')) set(layer.id, 'line-color', c(0.16));
        else if (/road|highway|street|path|tunnel|bridge|minor|service/.test(id)) set(layer.id, 'line-color', c(major ? 0.42 : mid ? 0.26 : 0.13));
        else set(layer.id, 'line-color', c(0.2));
        break;
      }
      case 'symbol':
        set(layer.id, 'text-color', /place|city|town|country|state|continent/.test(id) ? 'rgba(220,242,255,0.86)' : 'rgba(190,226,245,0.55)');
        set(layer.id, 'text-halo-color', 'rgba(2,6,11,0.92)');
        set(layer.id, 'text-halo-width', 1.4);
        set(layer.id, 'icon-opacity', 0.55);
        break;
    }
  }
}

/** Adds extruded 3D buildings, tinted to the accent, from zoom 14 in. */
export function addHoloBuildings(map: MlMap, rgb: string): void {
  if (map.getLayer('jv-buildings')) return;
  const firstSymbol = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
  try {
    map.addLayer({
      id: 'jv-buildings',
      type: 'fill-extrusion',
      source: 'openmaptiles',
      'source-layer': 'building',
      minzoom: 14,
      paint: {
        'fill-extrusion-color': `rgb(${rgb})`,
        'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.5, ['coalesce', ['get', 'render_height'], 10]],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': 0.32,
      },
    }, firstSymbol);
  } catch { /* style without the openmaptiles building layer */ }
}
