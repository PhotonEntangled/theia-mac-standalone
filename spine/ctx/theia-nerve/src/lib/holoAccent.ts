export type HoloAccentId = 'cyan' | 'crimson' | 'emerald' | 'gold' | 'violet';

export interface HoloAccentSpec {
  id: HoloAccentId;
  label: string;
  hex: string;
  rgb: string;
  accent2Rgb: string;
}

export const HOLO_ACCENT_KEY = 'theia-holo-accent';

export const HOLO_ACCENTS: HoloAccentSpec[] = [
  { id: 'cyan', label: 'Arc Cyan', hex: '#22d3ee', rgb: '34, 211, 238', accent2Rgb: '125, 211, 252' },
  { id: 'crimson', label: 'Theia Crimson', hex: '#dc2626', rgb: '220, 38, 38', accent2Rgb: '248, 113, 113' },
  { id: 'emerald', label: 'Matrix Emerald', hex: '#10b981', rgb: '16, 185, 129', accent2Rgb: '110, 231, 183' },
  { id: 'gold', label: 'Solar Gold', hex: '#f59e0b', rgb: '245, 158, 11', accent2Rgb: '252, 211, 77' },
  { id: 'violet', label: 'Quantum Violet', hex: '#a78bfa', rgb: '167, 139, 250', accent2Rgb: '196, 181, 253' },
];

export function resolveHoloAccent(id: string | null | undefined): HoloAccentSpec {
  return HOLO_ACCENTS.find((a) => a.id === id) ?? HOLO_ACCENTS[0]!;
}

export function getActiveHoloAccentId(): HoloAccentId {
  if (typeof window === 'undefined') return 'cyan';
  try {
    const saved = window.localStorage.getItem(HOLO_ACCENT_KEY);
    return resolveHoloAccent(saved).id;
  } catch {
    return 'cyan';
  }
}

export function applyHoloAccent(spec: { hex?: string; rgb?: string; accent2Rgb?: string; id?: HoloAccentId }): void {
  if (typeof document === 'undefined') return;
  const matched = spec.id ? resolveHoloAccent(spec.id) : undefined;
  const rgb = spec.rgb?.trim() || matched?.rgb || '34, 211, 238';
  const hex = spec.hex?.trim() || matched?.hex || '#22d3ee';
  const accent2 = spec.accent2Rgb?.trim() || matched?.accent2Rgb || rgb;
  const root = document.documentElement;
  root.dataset.holoTheme = 'jarvis';
  root.style.setProperty('--accent-rgb', rgb);
  root.style.setProperty('--accent-hex', hex);
  root.style.setProperty('--accent2-rgb', accent2);
  if (root.dataset.theme !== 'light') {
    root.style.setProperty('--color-background', '#040811');
    root.style.setProperty('--color-card', 'rgba(7, 13, 25, 0.82)');
    root.style.setProperty('--color-plate', 'rgba(10, 18, 34, 0.86)');
    root.style.setProperty('--color-popover', 'rgba(6, 11, 22, 0.96)');
    root.style.setProperty('--color-raised', 'rgba(14, 24, 44, 0.78)');
    root.style.setProperty('--color-primary', hex);
    root.style.setProperty('--color-live', hex);
    root.style.setProperty('--color-accent', hex);
    root.style.setProperty('--color-border', `rgba(${rgb}, 0.22)`);
    root.style.setProperty('--color-ring', hex);
  }
  if (spec.id) {
    try {
      window.localStorage.setItem(HOLO_ACCENT_KEY, spec.id);
    } catch {
      // ignore storage failure
    }
  }
  try {
    window.dispatchEvent(new CustomEvent('theia:accent-changed', { detail: { id: spec.id ?? null, hex, rgb } }));
  } catch {
    // ignore in jsdom
  }
}

export function initHoloAccent(): HoloAccentId {
  if (typeof window === 'undefined') return 'cyan';
  try {
    const params = new URLSearchParams(window.location.search);
    const qRgb = params.get('accentRgb')?.trim();
    const qHex = params.get('accentHex')?.trim();
    if (qRgb && /^\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}$/.test(qRgb)) {
      applyHoloAccent({ rgb: qRgb, hex: qHex || '#22d3ee' });
    } else {
      const saved = window.localStorage.getItem(HOLO_ACCENT_KEY) as HoloAccentId | null;
      const spec = resolveHoloAccent(saved);
      applyHoloAccent(spec);
      return spec.id;
    }
  } catch {
    applyHoloAccent(HOLO_ACCENTS[0]!);
  }
  return 'cyan';
}
