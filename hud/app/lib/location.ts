import { getCachedSetting, saveServerSettings } from './serverSettings';

/**
 * Where the user is, worked out one way for everything that needs it: the
 * weather, the radar, the map, the location panel on the home screen, the
 * briefing and Jarvis's "where am I".
 *
 * In order:
 *  1. The place the user typed (first run, or Settings), found once and kept
 *     with its coordinates, so it keeps working when the look-up service is slow
 *     or unreachable.
 *  2. Coordinates saved on their own (older versions kept only those).
 *  3. What the computer reports. On Windows and Linux this usually fails: the
 *     app has no location service of its own to ask.
 *  4. Nothing. Callers say that no location is set; none of them guess a city.
 */

export interface Place {
  lat: number;
  lon: number;
  /** A short name, e.g. "Chicago, Illinois". Absent when only coordinates are known. */
  label?: string;
  source: 'saved' | 'device';
}

export const LOCATION_CHANGED = 'jarvis:location-changed';

const CACHE_KEY = 'jarvis_location_found';
const DEVICE_TTL_MS = 30 * 60_000;

interface Found { q: string; lat: number; lon: number; label: string }

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const valid = (lat: number, lon: number) =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);

function shortLabel(displayName: string): string {
  const parts = displayName.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length <= 2) return parts.join(', ');
  // "Chicago, Cook County, Illinois, United States" reads best as city and state.
  const region = parts.length >= 4 ? parts[parts.length - 2] : parts[1];
  return `${parts[0]}, ${region}`;
}

/**
 * Looks a place name up. `found: false` means the service answered and knows no
 * such place; null means it could not be reached, which is not the user's mistake.
 */
export async function findPlace(query: string): Promise<{ found: true; lat: number; lon: number; label: string } | { found: false } | null> {
  const q = query.trim();
  if (!q) return { found: false };
  try {
    const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
    if (!res.ok) return null;
    // The look-up answers with a list, best match first.
    const data = (await res.json()) as unknown;
    const first = (Array.isArray(data) ? data[0] : data) as { lat?: string | number; lon?: string | number; display_name?: string } | undefined;
    if (!first || first.lat == null || first.lon == null) return Array.isArray(data) ? { found: false } : null;
    const lat = Number(first.lat);
    const lon = Number(first.lon);
    if (!valid(lat, lon)) return { found: false };
    return { found: true, lat, lon, label: first.display_name ? shortLabel(first.display_name) : q };
  } catch {
    return null;
  }
}

function readFound(): Found | null {
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as Found | null;
    return raw && typeof raw.q === 'string' && valid(raw.lat, raw.lon) ? raw : null;
  } catch {
    return null;
  }
}

function keepFound(found: Found): void {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(found)); } catch { /* private window; found again next time */ }
}

function savedCoords(): { lat: number; lon: number } | null {
  const lat = parseFloat(getCachedSetting('jarvis_weather_lat'));
  const lon = parseFloat(getCachedSetting('jarvis_weather_lon'));
  return valid(lat, lon) ? { lat, lon } : null;
}

let device: { at: number; place: Place | null } | null = null;
let deviceAsk: Promise<Place | null> | null = null;

function fromDevice(timeoutMs: number): Promise<Place | null> {
  if (device && Date.now() - device.at < DEVICE_TTL_MS) return Promise.resolve(device.place);
  if (deviceAsk) return deviceAsk;
  deviceAsk = new Promise<Place | null>((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) { resolve(null); return; }
    // The browser's own timeout does not cover a permission prompt left unanswered.
    const giveUp = setTimeout(() => resolve(null), timeoutMs + 500);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        clearTimeout(giveUp);
        resolve(valid(p.coords.latitude, p.coords.longitude) ? { lat: p.coords.latitude, lon: p.coords.longitude, source: 'device' } : null);
      },
      () => { clearTimeout(giveUp); resolve(null); },
      { timeout: timeoutMs, maximumAge: DEVICE_TTL_MS },
    );
  }).then((place) => {
    // A failure is remembered for a shorter time, so a permission granted later is picked up.
    device = { at: place ? Date.now() : Date.now() - DEVICE_TTL_MS + 60_000, place };
    deviceAsk = null;
    return place;
  });
  return deviceAsk;
}

/** The place the user typed, as typed. Empty when they never set one. */
export function savedPlaceName(): string {
  return getCachedSetting('jarvis_weather_location').trim();
}

/** Where the user is, or null when it cannot be told. Never a made-up default. */
export async function resolveLocation(options: { deviceTimeoutMs?: number } = {}): Promise<Place | null> {
  if (typeof window === 'undefined') return null;
  const name = savedPlaceName();
  if (name) {
    const kept = readFound();
    if (kept && kept.q === norm(name)) return { lat: kept.lat, lon: kept.lon, label: kept.label, source: 'saved' };
    const hit = await findPlace(name);
    if (hit?.found) {
      keepFound({ q: norm(name), lat: hit.lat, lon: hit.lon, label: hit.label });
      return { lat: hit.lat, lon: hit.lon, label: hit.label, source: 'saved' };
    }
  }
  const coords = savedCoords();
  if (coords) return { ...coords, label: name || undefined, source: 'saved' };
  return fromDevice(options.deviceTimeoutMs ?? 8000);
}

export type SaveResult = { ok: true; place: Place } | { ok: false; reason: 'not_found' | 'unreachable' };

/**
 * Sets the user's location from a typed place. It is looked up first, so a
 * name nothing can find is reported here instead of failing quietly later.
 */
export async function saveLocation(query: string): Promise<SaveResult> {
  const q = query.trim();
  const hit = await findPlace(q);
  if (!hit) return { ok: false, reason: 'unreachable' };
  if (!hit.found) return { ok: false, reason: 'not_found' };
  keepFound({ q: norm(q), lat: hit.lat, lon: hit.lon, label: hit.label });
  const patch = { jarvis_weather_location: q, jarvis_weather_lat: String(hit.lat), jarvis_weather_lon: String(hit.lon) };
  try { for (const [k, v] of Object.entries(patch)) localStorage.setItem(k, v); } catch { /* the server copy is enough */ }
  await saveServerSettings(patch);
  const place: Place = { lat: hit.lat, lon: hit.lon, label: hit.label, source: 'saved' };
  window.dispatchEvent(new CustomEvent(LOCATION_CHANGED, { detail: place }));
  return { ok: true, place };
}

/** Forgets the saved place, so the computer's own location is used when it has one. */
export async function clearLocation(): Promise<void> {
  try {
    for (const k of ['jarvis_weather_location', 'jarvis_weather_lat', 'jarvis_weather_lon', CACHE_KEY]) localStorage.removeItem(k);
  } catch { /* nothing kept locally */ }
  await saveServerSettings({ jarvis_weather_location: '', jarvis_weather_lat: '', jarvis_weather_lon: '' });
  window.dispatchEvent(new CustomEvent(LOCATION_CHANGED, { detail: null }));
}

/** "41.8781 N" */
export function formatCoord(value: number, positive: string, negative: string, digits = 4): string {
  return `${Math.abs(value).toFixed(digits)} ${value >= 0 ? positive : negative}`;
}
