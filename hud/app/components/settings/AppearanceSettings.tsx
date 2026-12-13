'use client';

/**
 * Settings → Appearance: who the assistant is and how everything looks.
 *
 * A persona sets the name, wordmark, manner and a matching look in one tap.
 * A look is a preset; every control under it adjusts that preset, and only
 * the differences are saved (`settings.look`). While the sheet is open the
 * screen behind it shows the look being edited; Cancel puts the saved one back.
 */

import { useEffect } from 'react';
import { sfx } from '../../lib/sfx';
import {
  PERSONAS, PRESETS, applyTheme, assistantName, lookDiff, personaOf, personaPatch, presetOf, resolveLook, themeAttributes,
  type BackdropStyle, type CornerStyle, type GlowLevel, type HudFont, type PanelStyle, type PersonaId, type PresetId, type ThemeLook, type ThemePreset,
} from '../../lib/theme';
import type { JarvisSettings } from '../SettingsModal';

/** Asks whoever owns the saved settings to put their look back on the page. */
export const THEME_REAPPLY_EVENT = 'jarvis:theme-reapply';

/** Shows the look being edited on the live screen for as long as it is mounted. */
export function ThemePreview({ settings }: { settings: JarvisSettings }) {
  const { theme, customAccent, look, persona } = settings;
  useEffect(() => {
    const full = resolveLook({ theme, customAccent, look });
    applyTheme(document.documentElement, themeAttributes(full, theme, persona));
  }, [theme, customAccent, look, persona]);
  // After the sheet has gone and any save has landed, the saved look is the one on screen.
  useEffect(() => () => { window.setTimeout(() => window.dispatchEvent(new Event(THEME_REAPPLY_EVENT)), 0); }, []);
  return null;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <p className="jv-section-title">{title}</p>
      {children}
    </section>
  );
}

function Row({ title, desc, children }: { title: React.ReactNode; desc?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="jv-row">
      <div className="min-w-0 flex-1">
        <p className="jv-row-title">{title}</p>
        {desc && <p className="jv-row-desc">{desc}</p>}
      </div>
      {children}
    </div>
  );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: () => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onChange} className="jv-toggle" />;
}

function Segmented<T extends string>({ options, value, onChange, label }: { options: { id: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="jv-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>{o.label}</button>
      ))}
    </div>
  );
}

const PANEL_OPTIONS: { id: PanelStyle; label: string }[] = [
  { id: 'holo', label: 'Holo' }, { id: 'glass', label: 'Glass' }, { id: 'wire', label: 'Wire' }, { id: 'solid', label: 'Solid' }, { id: 'blade', label: 'Blade' },
];
const CORNER_OPTIONS: { id: CornerStyle; label: string }[] = [
  { id: 'chamfer', label: 'Cut' }, { id: 'notch', label: 'Deep cut' }, { id: 'square', label: 'Sharp' }, { id: 'round', label: 'Round' },
];
const GLOW_OPTIONS: { id: GlowLevel; label: string }[] = [{ id: 'low', label: 'Low' }, { id: 'normal', label: 'Normal' }, { id: 'high', label: 'High' }];
const FONT_OPTIONS: { id: HudFont; label: string }[] = [
  { id: 'oxanium', label: 'Classic' }, { id: 'tech', label: 'Tech' }, { id: 'wide', label: 'Wide' }, { id: 'rounded', label: 'Round' }, { id: 'mono', label: 'Mono' },
];
const BACKDROP_OPTIONS: { id: BackdropStyle; name: string; desc: string }[] = [
  { id: 'none',      name: 'None',      desc: 'Plain black' },
  { id: 'floor',     name: 'Grid floor', desc: 'A lit grid running to a horizon' },
  { id: 'hex',       name: 'Hex cells', desc: 'A cell field, clear round the core' },
  { id: 'blueprint', name: 'Blueprint', desc: 'Drafting paper' },
  { id: 'lens',      name: 'Lens',      desc: 'The rim of a glass you look through' },
  { id: 'starfield', name: 'Starfield', desc: 'Slow drifting stars' },
  { id: 'aurora',    name: 'Aurora',    desc: 'Soft moving light, best under glass' },
  { id: 'circuit',   name: 'Circuit',   desc: 'Board traces with a signal passing' },
];
const QUICK_COLOURS = ['#22d3ee', '#4d9dff', '#8b7bff', '#ff4fd8', '#ff3b47', '#ff9a3c', '#ffc145', '#22c55e', '#e6f4ff'];

type Instruments = Pick<ThemeLook, 'compass' | 'telemetry' | 'rulers' | 'reticle'>;
const INSTRUMENT_SETS: { id: string; label: string; set: Instruments }[] = [
  { id: 'off',      label: 'Training wheels', set: { compass: false, telemetry: false, rulers: false, reticle: false } },
  { id: 'standard', label: 'Standard',        set: { compass: true,  telemetry: true,  rulers: false, reticle: false } },
  { id: 'full',     label: 'Full diagnostic', set: { compass: true,  telemetry: true,  rulers: true,  reticle: true  } },
];

/** A preset in miniature: its colours, and a panel cut the way it cuts them. */
function LookThumb({ preset, accent }: { preset: ThemePreset; accent?: string }) {
  const l = preset.look;
  const a = accent ?? l.accent;
  const radius = l.panel === 'glass' || l.corners === 'round' ? 7 : 0;
  const cut = radius || l.corners === 'square' ? undefined
    : l.panel === 'blade' ? 'polygon(0 0, calc(100% - 9px) 0, 100% 9px, 100% 100%, 0 100%)'
    : 'polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 6px 100%, 0 calc(100% - 6px))';
  const fill = l.panel === 'solid' ? '#10151c' : l.panel === 'wire' ? 'transparent' : `${a}26`;
  return (
    <span className="thumb" style={{ background: `radial-gradient(70% 90% at 0% 0%, ${a}55, transparent 70%), radial-gradient(60% 80% at 100% 100%, ${l.accent2}40, transparent 70%), #03070d` }}>
      <i style={{ left: 12, top: 12, width: 58, height: 38, borderRadius: radius, clipPath: cut, background: fill, boxShadow: `inset 0 0 0 1.5px ${a}`, ...(l.panel === 'blade' ? { borderLeft: `3px solid ${l.accent2}` } : {}) }} />
      <i style={{ left: 78, top: 14, width: 20, height: 3, background: a }} />
      <i style={{ left: 78, top: 22, width: 13, height: 3, background: l.accent2, opacity: 0.8 }} />
      <i style={{ right: 10, top: 17, width: 26, height: 26, borderRadius: '50%', boxShadow: `inset 0 0 0 2px ${a}, 0 0 12px ${a}` }} />
    </span>
  );
}

export function AppearanceTheme({ settings, set }: { settings: JarvisSettings; set: (patch: Partial<JarvisSettings>) => void }) {
  const persona = personaOf(settings.persona);
  const preset = presetOf(settings.theme);
  const full = resolveLook(settings);
  const name = assistantName(settings);
  const adjusted = !!lookDiff(preset.id, full, settings.customAccent);

  /** Changes one or more parts of the look, saving only what differs from the preset. */
  const tune = (patch: Partial<ThemeLook>) => {
    // The Custom preset's colour has always lived in its own field.
    const customAccent = preset.id === 'custom' && patch.accent ? patch.accent : settings.customAccent;
    set({ customAccent, look: lookDiff(preset.id, { ...full, ...patch }, customAccent) });
  };

  const pickPersona = (id: PersonaId) => {
    sfx('select', 0.5);
    set(personaPatch(settings, id) as Partial<JarvisSettings>);
  };

  const pickPreset = (id: PresetId) => {
    sfx('select', 0.5);
    set({ theme: id, look: undefined });
  };

  const instruments = INSTRUMENT_SETS.find((s) => (Object.keys(s.set) as (keyof Instruments)[]).every((k) => s.set[k] === full[k]))?.id ?? 'mixed';
  const agentView = settings.agentTaskView ?? 'both';

  return (
    <>
      <Section title="Assistant">
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {PERSONAS.map((p) => (
            <button key={p.id} type="button" aria-pressed={persona.id === p.id} onClick={() => pickPersona(p.id)} className="jv-tile jv-persona">
              <span className="name">{p.name.toUpperCase()}</span>
              <span className="blurb">{p.blurb}</span>
            </button>
          ))}
        </div>
        <div className="jv-group mt-3">
          <div className="jv-row-stack">
            <label className="jv-row-title" htmlFor="jv-assistant-name">Name</label>
            <p className="jv-row-desc">
              What {persona.they} is called on screen and what {persona.they} calls {persona.them}self. Leave empty for {persona.name}.
              The wake word is still &ldquo;Jarvis&rdquo;.
            </p>
            <input
              id="jv-assistant-name"
              type="text"
              maxLength={24}
              value={settings.assistantName ?? ''}
              onChange={(e) => set({ assistantName: e.target.value })}
              placeholder={persona.name}
              className="jv-input mt-3"
            />
          </div>
        </div>
      </Section>

      <Section title="Look">
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-4">
          {PRESETS.map((p) => (
            <button key={p.id} type="button" aria-pressed={preset.id === p.id} onClick={() => pickPreset(p.id)} className="jv-tile jv-look">
              <LookThumb preset={p} accent={p.id === 'custom' ? settings.customAccent : undefined} />
              <span className="meta">
                <b>{p.name}</b>
                <span>{p.desc}</span>
              </span>
            </button>
          ))}
        </div>
        {adjusted && (
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="jv-row-desc">{preset.name}, with your changes.</span>
            <button type="button" className="jv-btn sm quiet" onClick={() => { sfx('click_sfx', 0.4); set({ look: undefined }); }}>
              Back to {preset.name}
            </button>
          </div>
        )}
      </Section>

      <Section title="Colours">
        <div className="jv-group">
          <Row title="Main colour" desc={full.accent.toUpperCase()}>
            <div className="flex items-center gap-1.5">
              {QUICK_COLOURS.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Use ${c}`}
                  aria-pressed={full.accent === c}
                  onClick={() => { sfx('click_sfx', 0.4); tune({ accent: c }); }}
                  className="h-5 w-5 rounded-full"
                  style={{ background: c, boxShadow: full.accent === c ? `0 0 0 2px #03070d, 0 0 0 3.5px ${c}` : 'inset 0 0 0 1px rgba(255,255,255,0.25)' }}
                />
              ))}
              <input type="color" value={full.accent} onChange={(e) => tune({ accent: e.target.value.toLowerCase() })} className="jv-swatch ml-2" aria-label="Main colour" />
            </div>
          </Row>
          <Row title="Second colour" desc="Highlights, carets and the far side of gradients.">
            <input type="color" value={full.accent2} onChange={(e) => tune({ accent2: e.target.value.toLowerCase() })} className="jv-swatch" aria-label="Second colour" />
          </Row>
          <Row title="Glow">
            <Segmented label="Glow" options={GLOW_OPTIONS} value={full.glow} onChange={(glow) => { sfx('click_sfx', 0.4); tune({ glow }); }} />
          </Row>
        </div>
      </Section>

      <Section title="Panels">
        <div className="jv-group">
          <Row title="Style" desc="How widgets and sheets are drawn.">
            <Segmented label="Panel style" options={PANEL_OPTIONS} value={full.panel} onChange={(panel) => { sfx('click_sfx', 0.4); tune({ panel }); }} />
          </Row>
          <Row title="Corners">
            <Segmented label="Corners" options={CORNER_OPTIONS} value={full.corners} onChange={(corners) => { sfx('click_sfx', 0.4); tune({ corners }); }} />
          </Row>
          <div className="jv-row-stack">
            <div className="flex items-baseline justify-between">
              <span className="jv-row-title">Solidity</span>
              <span className="text-[13px] tabular-nums text-[var(--jv-mist)]">{full.glass}%</span>
            </div>
            <input type="range" min="0" max="100" step="2" value={full.glass} onChange={(e) => tune({ glass: Number(e.target.value) })} className="jv-range mt-3" aria-label="Panel solidity" />
            <div className="mt-1 flex justify-between text-[11.5px] text-[var(--jv-faint)]"><span>Clear</span><span>Opaque</span></div>
          </div>
          <div className="jv-row-stack">
            <div className="flex items-baseline justify-between">
              <span className="jv-row-title">Blur behind panels</span>
              <span className="text-[13px] tabular-nums text-[var(--jv-mist)]">{full.blur}px</span>
            </div>
            <input type="range" min="0" max="40" step="1" value={full.blur} onChange={(e) => tune({ blur: Number(e.target.value) })} className="jv-range mt-3" aria-label="Blur behind panels" />
            <div className="mt-1 flex justify-between text-[11.5px] text-[var(--jv-faint)]"><span>None. Lightest on slower computers</span><span>Heavy</span></div>
          </div>
          <Row title="Projection lines" desc="Fine lines across panels.">
            <Toggle on={full.scanlines} label="Projection lines" onChange={() => { sfx('click_sfx', 0.4); tune({ scanlines: !full.scanlines }); }} />
          </Row>
          <Row title="Edge light" desc="A light runs round a panel when it opens or is working.">
            <Toggle on={full.edgeTrace} label="Edge light" onChange={() => { sfx('click_sfx', 0.4); tune({ edgeTrace: !full.edgeTrace }); }} />
          </Row>
          <Row title="Lettering">
            <Segmented label="Lettering" options={FONT_OPTIONS} value={full.font} onChange={(font) => { sfx('click_sfx', 0.4); tune({ font }); }} />
          </Row>
        </div>
      </Section>

      <Section title="Backdrop">
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {BACKDROP_OPTIONS.map((b) => (
            <button key={b.id} type="button" aria-pressed={full.backdrop === b.id} onClick={() => { sfx('select', 0.5); tune({ backdrop: b.id }); }} className="jv-tile">
              <span className="block text-[13.5px] text-[var(--jv-ink)]">{b.name}</span>
              <span className="mt-1 block text-[12px] leading-snug text-[var(--jv-faint)]">{b.desc}</span>
            </button>
          ))}
        </div>
      </Section>

      <Section title="Home instruments">
        <div className="jv-group">
          <Row title="How much" desc="Instruments sit behind your widgets. Every reading on them is real.">
            <Segmented
              label="Home instruments"
              options={INSTRUMENT_SETS.map((s) => ({ id: s.id, label: s.label }))}
              value={instruments}
              onChange={(id) => { sfx('click_sfx', 0.4); tune(INSTRUMENT_SETS.find((s) => s.id === id)?.set ?? {}); }}
            />
          </Row>
          <Row title="Time tape" desc="The hours slide under a marker at the top.">
            <Toggle on={full.compass} label="Time tape" onChange={() => { sfx('click_sfx', 0.4); tune({ compass: !full.compass }); }} />
          </Row>
          <Row title="Corner readouts" desc={`The clock, how long ${name} has been up, the window size and the network.`}>
            <Toggle on={full.telemetry} label="Corner readouts" onChange={() => { sfx('click_sfx', 0.4); tune({ telemetry: !full.telemetry }); }} />
          </Row>
          <Row title="Side scales" desc="Memory in use on the left, battery on the right.">
            <Toggle on={full.rulers} label="Side scales" onChange={() => { sfx('click_sfx', 0.4); tune({ rulers: !full.rulers }); }} />
          </Row>
          <Row title="Core reticle" desc={`Brackets and a slow ring locked on ${name}'s core.`}>
            <Toggle on={full.reticle} label="Core reticle" onChange={() => { sfx('click_sfx', 0.4); tune({ reticle: !full.reticle }); }} />
          </Row>
        </div>
      </Section>

      <Section title="Agents at work">
        <div className="jv-group">
          <Row title="When a coding or 3D model task starts" desc="The tracker is a small widget that stays on the home screen and shows each task's progress.">
            <Segmented
              label="Agent task view"
              options={[{ id: 'both', label: 'Tracker + window' }, { id: 'tracker', label: 'Tracker only' }, { id: 'window', label: 'Window only' }]}
              value={agentView}
              onChange={(agentTaskView) => { sfx('click_sfx', 0.4); set({ agentTaskView }); }}
            />
          </Row>
        </div>
      </Section>
    </>
  );
}
