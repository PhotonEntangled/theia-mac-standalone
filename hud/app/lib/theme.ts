/**
 * How Jarvis looks, and who he is.
 *
 * Three things are chosen in Settings → Appearance and all of them live here:
 *
 *  - a persona: the assistant's name, wordmark, voice, manner and greeting
 *    (Jarvis, Friday, Karen, Edith), or a name of the user's own;
 *  - a preset: a complete look (colours, panel style, corners, backdrop, type);
 *  - adjustments on top of the preset, kept as `settings.look`.
 *
 * `resolveLook` turns saved settings into one full look and `themeAttributes`
 * turns that into the CSS variables and `data-*` attributes that
 * `app/themes.css` styles from. The default look sets nothing beyond what the
 * app set before, so a user who never opens the page sees no change.
 *
 * No imports, so it can be tested without the app.
 */

export type PersonaId = 'jarvis' | 'friday' | 'karen' | 'edith';

export type PanelStyle = 'holo' | 'glass' | 'wire' | 'solid' | 'blade';
export type CornerStyle = 'chamfer' | 'square' | 'round' | 'notch';
export type BackdropStyle = 'none' | 'floor' | 'hex' | 'blueprint' | 'lens' | 'starfield' | 'aurora' | 'circuit';
export type HudFont = 'oxanium' | 'tech' | 'wide' | 'rounded' | 'mono';
export type GlowLevel = 'low' | 'normal' | 'high';

/** Everything that can be adjusted. A preset is one of these, complete. */
export interface ThemeLook {
  /** Main colour, #rrggbb. */
  accent: string;
  /** Second colour: highlights, the far side of gradients, instrument carets. */
  accent2: string;
  panel: PanelStyle;
  corners: CornerStyle;
  /** How solid a panel is, 0 (clear) to 100 (opaque). */
  glass: number;
  /** Blur behind panels, in px. */
  blur: number;
  glow: GlowLevel;
  backdrop: BackdropStyle;
  /** Fine horizontal lines over panels, like a projection. */
  scanlines: boolean;
  /** The light that runs round a panel's edge when it opens or works. */
  edgeTrace: boolean;
  font: HudFont;
  /** Instruments drawn on the home screen, behind the widgets. */
  compass: boolean;
  telemetry: boolean;
  rulers: boolean;
  reticle: boolean;
}

export type PresetId =
  | 'arc-reactor' | 'midnight' | 'crimson' | 'matrix' | 'custom'
  | 'friday' | 'karen' | 'edith'
  | 'liquid-glass' | 'hot-rod' | 'stealth' | 'workshop' | 'deep-space' | 'nanotech' | 'arctic' | 'hazard';

export interface ThemePreset {
  id: PresetId;
  name: string;
  /** One line under the name in Settings. */
  desc: string;
  group: 'persona' | 'colour' | 'look';
  look: ThemeLook;
}

/** The look the app has always had. Every field here is "nothing to override". */
export const BASE_LOOK: ThemeLook = {
  accent: '#22d3ee',
  accent2: '#7dd3fc',
  panel: 'holo',
  corners: 'chamfer',
  glass: 36,
  blur: 18,
  glow: 'normal',
  backdrop: 'none',
  scanlines: true,
  edgeTrace: true,
  font: 'oxanium',
  compass: false,
  telemetry: false,
  rulers: false,
  reticle: false,
};

const look = (over: Partial<ThemeLook>): ThemeLook => ({ ...BASE_LOOK, ...over });

export const PRESETS: ThemePreset[] = [
  // The four personas' own looks.
  { id: 'arc-reactor', group: 'persona', name: 'Arc Reactor', desc: 'Cyan hologram. The original.', look: look({}) },
  {
    id: 'friday', group: 'persona', name: 'Friday', desc: 'Red and ember, blade panels, hex field.',
    look: look({ accent: '#ff3b47', accent2: '#ff9a3c', panel: 'blade', corners: 'notch', glass: 46, backdrop: 'hex', font: 'tech', glow: 'high', compass: true, telemetry: true }),
  },
  {
    id: 'karen', group: 'persona', name: 'Karen', desc: 'Soft blue glass with a coral second colour.',
    look: look({ accent: '#4d9dff', accent2: '#ff6b81', panel: 'glass', corners: 'round', glass: 30, blur: 28, backdrop: 'aurora', scanlines: false, font: 'rounded' }),
  },
  {
    id: 'edith', group: 'persona', name: 'Edith', desc: 'Amber wireframe, like looking through a lens.',
    look: look({ accent: '#ffc145', accent2: '#f4f9ff', panel: 'wire', corners: 'square', glass: 12, blur: 0, backdrop: 'lens', scanlines: false, font: 'mono', glow: 'low', compass: true, rulers: true, reticle: true }),
  },

  // Colour only: the look stays as it was.
  { id: 'midnight', group: 'colour', name: 'Midnight', desc: 'Purple.', look: look({ accent: '#a855f7', accent2: '#f0abfc' }) },
  { id: 'crimson',  group: 'colour', name: 'Crimson',  desc: 'Red.',    look: look({ accent: '#ef4444', accent2: '#fca5a5' }) },
  { id: 'matrix',   group: 'colour', name: 'Matrix',   desc: 'Green.',  look: look({ accent: '#22c55e', accent2: '#bbf7d0' }) },
  { id: 'custom',   group: 'colour', name: 'Custom',   desc: 'Your own colour.', look: look({ accent: '#f59e0b', accent2: '#fde68a' }) },

  // Complete looks.
  {
    id: 'liquid-glass', group: 'look', name: 'Liquid Glass', desc: 'Clear rounded glass, heavy blur, slow light.',
    look: look({ accent: '#9ad8ff', accent2: '#d6c8ff', panel: 'glass', corners: 'round', glass: 22, blur: 34, backdrop: 'aurora', scanlines: false, edgeTrace: false, glow: 'low' }),
  },
  {
    id: 'hot-rod', group: 'look', name: 'Hot Rod', desc: 'Gold on red, blade panels.',
    look: look({ accent: '#ffb52e', accent2: '#ff4a3d', panel: 'blade', corners: 'chamfer', glass: 50, backdrop: 'hex', font: 'wide', glow: 'high', reticle: true }),
  },
  {
    id: 'stealth', group: 'look', name: 'Stealth', desc: 'Gunmetal plates, no glow to speak of.',
    look: look({ accent: '#c9d4df', accent2: '#ff5a36', panel: 'solid', corners: 'square', glass: 92, blur: 0, scanlines: false, edgeTrace: false, font: 'tech', glow: 'low' }),
  },
  {
    id: 'workshop', group: 'look', name: 'Workshop', desc: 'Blueprint paper and drafting lines.',
    look: look({ accent: '#6fb6ff', accent2: '#ffffff', panel: 'wire', corners: 'square', glass: 18, blur: 4, backdrop: 'blueprint', scanlines: false, font: 'mono', rulers: true }),
  },
  {
    id: 'deep-space', group: 'look', name: 'Deep Space', desc: 'Indigo glass over a slow starfield.',
    look: look({ accent: '#8b7bff', accent2: '#4de8d2', panel: 'glass', corners: 'round', glass: 34, blur: 22, backdrop: 'starfield', scanlines: false, telemetry: true }),
  },
  {
    id: 'nanotech', group: 'look', name: 'Nanotech', desc: 'Magenta and ice over live circuitry.',
    look: look({ accent: '#ff4fd8', accent2: '#5ee7ff', panel: 'holo', corners: 'notch', backdrop: 'circuit', font: 'wide', glow: 'high', compass: true }),
  },
  {
    id: 'arctic', group: 'look', name: 'Arctic', desc: 'White wireframe on ice.',
    look: look({ accent: '#e6f4ff', accent2: '#7cc4ff', panel: 'wire', corners: 'round', glass: 10, blur: 10, backdrop: 'floor', scanlines: false, font: 'tech', glow: 'low' }),
  },
  {
    id: 'hazard', group: 'look', name: 'Hazard', desc: 'Amber on solid black, deep cuts. Test-bench mode.',
    look: look({ accent: '#ffb000', accent2: '#ff3d3d', panel: 'solid', corners: 'notch', glass: 88, blur: 0, backdrop: 'floor', font: 'mono', telemetry: true, rulers: true }),
  },
];

const PRESET_BY_ID = new Map<string, ThemePreset>(PRESETS.map((p) => [p.id, p]));

export const isPresetId = (value: unknown): value is PresetId => typeof value === 'string' && PRESET_BY_ID.has(value);

export function presetOf(id: unknown): ThemePreset {
  return PRESET_BY_ID.get(String(id)) ?? PRESETS[0];
}

// ── Personas ─────────────────────────────────────────────────────────────────

export type LogoId = 'logo' | 'logo2' | 'logo-friday' | 'logo-karen' | 'logo-edith';

export interface Persona {
  id: PersonaId;
  /** What the assistant is called on screen and what it calls itself. */
  name: string;
  /** How the name is spelled on the wordmark. */
  wordmark: string;
  /** For copy that refers to the assistant: "what he says first". */
  they: 'he' | 'she';
  them: 'him' | 'her';
  their: 'his' | 'her';
  logo: LogoId;
  preset: PresetId;
  /** The file in the voice folder this persona speaks with: `<voice>_voice.safetensors`. */
  voice: string;
  /** Spoken when a conversation opens, unless the user wrote their own. */
  greeting: string;
  /** The persona's manner. Used as the instructions unless the user wrote their own. */
  prompt: string;
  blurb: string;
}

export const PERSONAS: Persona[] = [
  {
    id: 'jarvis', name: 'Jarvis', wordmark: 'J.A.R.V.I.S.', they: 'he', them: 'him', their: 'his',
    logo: 'logo', preset: 'arc-reactor', voice: 'jarvis', greeting: '',
    prompt: 'You are Jarvis, a helpful AI assistant. You are always helpful, polite, and concise. Subtle British accent. Robotic. Emotionally controlled. Witty and a little bit poking fun at the user.',
    blurb: 'Dry, precise and unflappable.',
  },
  {
    id: 'friday', name: 'Friday', wordmark: 'F.R.I.D.A.Y.', they: 'she', them: 'her', their: 'her',
    logo: 'logo-friday', preset: 'friday', voice: 'friday', greeting: 'Friday here. What do you need, boss?',
    prompt: 'You are Friday, a helpful AI assistant. You are quick, warm and direct, with a light Irish lilt and a dry sense of humour. You get to the point, flag problems before they bite, and call the user "boss".',
    blurb: 'Quick, warm and straight to the point.',
  },
  {
    id: 'karen', name: 'Karen', wordmark: 'K.A.R.E.N.', they: 'she', them: 'her', their: 'her',
    logo: 'logo-karen', preset: 'karen', voice: 'karen', greeting: 'Hi, Karen here. What are we working on?',
    prompt: 'You are Karen, a helpful AI assistant. You are friendly, upbeat and patient, like a calm co-pilot. You explain things simply, check in before big steps, encourage the user, and keep a gentle sense of humour.',
    blurb: 'Friendly, patient and encouraging.',
  },
  {
    id: 'edith', name: 'Edith', wordmark: 'E.D.I.T.H.', they: 'she', them: 'her', their: 'her',
    logo: 'logo-edith', preset: 'edith', voice: 'edith', greeting: 'Edith online. Awaiting instructions.',
    prompt: 'You are Edith, a helpful AI assistant. You are calm, exact and security-minded. You report in short precise statements, confirm before anything that cannot be undone, and keep a dry, understated wit.',
    blurb: 'Calm, exact and security-minded.',
  },
];

const PERSONA_BY_ID = new Map<string, Persona>(PERSONAS.map((p) => [p.id, p]));

export const isPersonaId = (value: unknown): value is PersonaId => typeof value === 'string' && PERSONA_BY_ID.has(value);

export function personaOf(id: unknown): Persona {
  return PERSONA_BY_ID.get(String(id)) ?? PERSONAS[0];
}

export const LOGOS: { id: LogoId; name: string; src: string }[] = [
  { id: 'logo',        name: 'Jarvis',         src: '/assets/logo.png' },
  { id: 'logo2',       name: 'Jarvis outline', src: '/assets/logo2.png' },
  { id: 'logo-friday', name: 'Friday',         src: '/assets/logo-friday.png' },
  { id: 'logo-karen',  name: 'Karen',          src: '/assets/logo-karen.png' },
  { id: 'logo-edith',  name: 'Edith',          src: '/assets/logo-edith.png' },
];

export const isLogoId = (value: unknown): value is LogoId => LOGOS.some((l) => l.id === value);

/** The parts of saved settings this file reads. JarvisSettings satisfies it. */
export interface ThemeSettings {
  theme?: string;
  customAccent?: string;
  look?: Partial<ThemeLook>;
  persona?: string;
  assistantName?: string;
  logo?: string;
  initialPrompt?: string;
  firstMessage?: string;
}

/** The name on screen: the user's own if they gave one, else the persona's. */
export function assistantName(settings: ThemeSettings): string {
  const own = (settings.assistantName ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
  return own || personaOf(settings.persona).name;
}

const sameText = (a: string | undefined, b: string) => (a ?? '').trim() === b.trim();

/** True when the instructions are one of the built-in personas' (or empty), not the user's own writing. */
export function isStockPrompt(prompt: string | undefined): boolean {
  return !(prompt ?? '').trim() || PERSONAS.some((p) => sameText(prompt, p.prompt));
}

function isStockGreeting(greeting: string | undefined): boolean {
  return !(greeting ?? '').trim() || PERSONAS.some((p) => p.greeting && sameText(greeting, p.greeting));
}

/**
 * The settings changes that picking a persona makes: the name, its look and
 * wordmark, and its manner and greeting. Instructions and a greeting the user
 * wrote themselves are theirs and are left alone.
 */
export function personaPatch(settings: ThemeSettings, id: PersonaId): Partial<ThemeSettings> {
  const next = personaOf(id);
  return {
    persona: next.id,
    assistantName: '',
    theme: next.preset,
    look: undefined,
    logo: next.logo,
    ...(isStockPrompt(settings.initialPrompt) ? { initialPrompt: next.prompt } : {}),
    ...(isStockGreeting(settings.firstMessage) ? { firstMessage: next.greeting } : {}),
  };
}

/**
 * The instructions to send for a conversation, or undefined when the account
 * server's own (Jarvis, unchanged) should be used. Whatever the instructions
 * say, an assistant that is not called Jarvis is told its name last, so text
 * written for Jarvis elsewhere in the prompt does not win.
 */
export function promptFor(settings: ThemeSettings): string | undefined {
  const persona = personaOf(settings.persona);
  const name = assistantName(settings);
  const own = (settings.initialPrompt ?? '').trim();
  const stock = isStockPrompt(own);
  if (name === 'Jarvis' && stock) return undefined;
  const body = stock ? persona.prompt.replace(new RegExp(`\\b${persona.name}\\b`, 'g'), name) : own;
  if (name === 'Jarvis') return body;
  return `${body.trimEnd()}\n\nYour name is ${name}. Always refer to yourself as ${name}, never as Jarvis, ` +
    'even where other instructions or tool descriptions say "Jarvis": those mean you.';
}

// ── Colour ───────────────────────────────────────────────────────────────────

const HEX = /^#[0-9a-fA-F]{6}$/;

export function isHex(value: unknown): value is string {
  return typeof value === 'string' && HEX.test(value);
}

export function hexToRgb(hex: string): [number, number, number] {
  const h = isHex(hex) ? hex : '#22d3ee';
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export const PANELS: PanelStyle[] = ['holo', 'glass', 'wire', 'solid', 'blade'];
export const CORNERS: CornerStyle[] = ['chamfer', 'square', 'round', 'notch'];
export const BACKDROPS: BackdropStyle[] = ['none', 'floor', 'hex', 'blueprint', 'lens', 'starfield', 'aurora', 'circuit'];
export const FONTS: HudFont[] = ['oxanium', 'tech', 'wide', 'rounded', 'mono'];
export const GLOWS: GlowLevel[] = ['low', 'normal', 'high'];

const has = <T extends string>(list: T[], value: unknown): value is T => (list as string[]).includes(value as string);

/** Saved adjustments with anything unreadable dropped, so a damaged save cannot break the screen. */
export function cleanLook(raw: unknown): Partial<ThemeLook> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const out: Partial<ThemeLook> = {};
  if (isHex(r.accent)) out.accent = r.accent.toLowerCase();
  if (isHex(r.accent2)) out.accent2 = r.accent2.toLowerCase();
  if (has(PANELS, r.panel)) out.panel = r.panel;
  if (has(CORNERS, r.corners)) out.corners = r.corners;
  if (has(BACKDROPS, r.backdrop)) out.backdrop = r.backdrop;
  if (has(FONTS, r.font)) out.font = r.font;
  if (has(GLOWS, r.glow)) out.glow = r.glow;
  if (typeof r.glass === 'number' && Number.isFinite(r.glass)) out.glass = clamp(Math.round(r.glass), 0, 100);
  if (typeof r.blur === 'number' && Number.isFinite(r.blur)) out.blur = clamp(Math.round(r.blur), 0, 40);
  for (const key of ['scanlines', 'edgeTrace', 'compass', 'telemetry', 'rulers', 'reticle'] as const) {
    const value = r[key];
    if (typeof value === 'boolean') out[key] = value;
  }
  return out;
}

/** The full look for these settings: the preset, then the user's adjustments. */
export function resolveLook(settings: ThemeSettings): ThemeLook {
  const preset = presetOf(settings.theme);
  const base: ThemeLook = { ...preset.look };
  // The Custom preset has always taken its colour from `customAccent`.
  if (preset.id === 'custom' && isHex(settings.customAccent)) base.accent = settings.customAccent.toLowerCase();
  return { ...base, ...cleanLook(settings.look) };
}

/** The adjustments that differ from the preset; what is worth saving. */
export function lookDiff(presetId: unknown, full: ThemeLook, customAccent?: string): Partial<ThemeLook> | undefined {
  const base = resolveLook({ theme: String(presetId), customAccent });
  const out: Partial<Record<keyof ThemeLook, unknown>> = {};
  (Object.keys(full) as (keyof ThemeLook)[]).forEach((key) => {
    if (full[key] !== base[key]) out[key] = full[key];
  });
  return Object.keys(out).length ? (out as Partial<ThemeLook>) : undefined;
}

export interface ThemeAttributes {
  /** CSS custom properties for <html>. A null value means "remove it". */
  vars: Record<string, string | null>;
  /** data-* attributes for <html>, without the prefix. A null value means "remove it". */
  data: Record<string, string | null>;
}

const GLOW_K: Record<GlowLevel, number> = { low: 0.45, normal: 1, high: 1.6 };

/**
 * What to put on <html> for a look. Anything equal to the original look is
 * removed, not set, so the stylesheet's own values apply untouched.
 */
export function themeAttributes(full: ThemeLook, presetId: unknown, personaId: unknown): ThemeAttributes {
  const [r, g, b] = hexToRgb(full.accent);
  const [r2, g2, b2] = hexToRgb(full.accent2);
  const k = GLOW_K[full.glow] ?? 1;
  const cyan = full.accent.toLowerCase() === BASE_LOOK.accent;
  const a = (alpha: number) => `rgba(${r}, ${g}, ${b}, ${Math.min(1, +(alpha * k).toFixed(3))})`;

  const vars: Record<string, string | null> = cyan && k === 1
    ? {
        '--accent-rgb': null, '--accent-hex': null, '--accent-dim': null, '--accent-dark-rgb': null,
        '--accent-glow': null, '--accent-glow-strong': null, '--accent-glow-light': null, '--accent-bg': null,
      }
    : {
        '--accent-rgb': `${r}, ${g}, ${b}`,
        '--accent-hex': full.accent,
        '--accent-dim': `rgb(${Math.round(r * 0.6)}, ${Math.round(g * 0.6)}, ${Math.round(b * 0.6)})`,
        '--accent-dark-rgb': `${Math.round(r * 0.2)}, ${Math.round(g * 0.2)}, ${Math.round(b * 0.2)}`,
        '--accent-glow': a(0.3),
        '--accent-glow-strong': a(0.8),
        '--accent-glow-light': a(0.15),
        '--accent-bg': `rgba(${r}, ${g}, ${b}, 0.1)`,
      };
  vars['--accent2-rgb'] = `${r2}, ${g2}, ${b2}`;
  vars['--glow-k'] = k === 1 ? null : String(k);
  vars['--hud-glass'] = full.glass === BASE_LOOK.glass ? null : `rgba(4, 16, 26, ${(full.glass / 100).toFixed(2)})`;
  vars['--hud-blur'] = full.blur === BASE_LOOK.blur ? null : `${full.blur}px`;

  const id = presetOf(presetId).id;
  const data: Record<string, string | null> = {
    // The stylesheet recolours hard-coded cyan for every theme but this one.
    theme: cyan ? 'arc-reactor' : id === 'arc-reactor' ? 'custom' : id,
    persona: personaOf(personaId).id,
    panel: full.panel === 'holo' ? null : full.panel,
    corners: full.corners === 'chamfer' ? null : full.corners,
    backdrop: full.backdrop === 'none' ? null : full.backdrop,
    font: full.font === 'oxanium' ? null : full.font,
    glow: full.glow === 'normal' ? null : full.glow,
    scanlines: full.scanlines ? null : 'off',
    edge: full.edgeTrace ? null : 'off',
    blur: full.blur === BASE_LOOK.blur ? null : 'set',
  };
  return { vars, data };
}

/** Puts a look on the page. */
export function applyTheme(el: HTMLElement, attrs: ThemeAttributes): void {
  for (const [name, value] of Object.entries(attrs.vars)) {
    if (value === null) el.style.removeProperty(name);
    else el.style.setProperty(name, value);
  }
  for (const [name, value] of Object.entries(attrs.data)) {
    if (value === null) el.removeAttribute(`data-${name}`);
    else el.setAttribute(`data-${name}`, value);
  }
}

/** Colour and style words the assistant may hear, mapped to a preset. */
export const PRESET_WORDS: Record<string, PresetId> = {
  blue: 'arc-reactor', cyan: 'arc-reactor', default: 'arc-reactor',
  purple: 'midnight', violet: 'midnight',
  red: 'crimson', green: 'matrix',
  gold: 'hot-rod', glass: 'liquid-glass', white: 'arctic', amber: 'hazard',
  pink: 'nanotech', magenta: 'nanotech', blueprint: 'workshop', space: 'deep-space', black: 'stealth',
};

/** Fired to change the look or the persona from outside Settings (voice tools). */
export const SET_THEME_EVENT = 'jarvis:set-theme';
export const SET_PERSONA_EVENT = 'jarvis:set-persona';
/** Fired with `{ name, persona }` whenever the assistant's name changes. */
export const ASSISTANT_NAME_EVENT = 'jarvis:assistant-name';
