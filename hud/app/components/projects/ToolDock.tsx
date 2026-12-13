'use client';

import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { MACHINES, type Machine } from '../../lib/machines';
import { APP_LABEL, DEFAULT_SLICERS, fileUrl, MACHINE_APPS, type JobSettings, type ProjectFile } from '../../lib/projects';
import { estimatePrint, formatDuration, MATERIALS, type ModelStats } from './holo';
import { HoloCanvas } from './ItemCard';

export type MachineClass = 'fdm' | 'resin' | 'laser' | 'cnc';

export function machineClass(machine: Machine): MachineClass {
  if (machine.type.includes('CNC')) return 'cnc';
  if (machine.type.includes('Laser')) return 'laser';
  if (machine.type.includes('Resin')) return 'resin';
  return 'fdm';
}

const STEP = new Set(['step', 'stp']);
const VECTOR = new Set(['svg', 'dxf']);

/** Whether a machine can do anything with a file. */
export function machineAccepts(machine: Machine, file: ProjectFile): boolean {
  switch (machineClass(machine)) {
    case 'fdm':
    case 'resin':
      return file.kind === 'model' || STEP.has(file.ext);
    case 'laser':
      return file.kind === 'image' || VECTOR.has(file.ext);
    case 'cnc':
      return (file.kind === 'toolpath' && file.ext !== 'bgcode') || file.kind === 'model' || STEP.has(file.ext) || file.ext === 'dxf';
  }
}

export function anyMachineAccepts(file: ProjectFile): boolean {
  return MACHINES.some((m) => machineAccepts(m, file));
}

const VERB: Record<MachineClass, string> = { fdm: 'Print', resin: 'Print', laser: 'Engrave', cnc: 'Mill' };

// ── Dock ────────────────────────────────────────────────────────────────────

export interface ToolDockProps {
  open: boolean;
  /** The file being dragged, or picked with "Send to a machine". */
  candidate: ProjectFile | null;
  /** True when the candidate was picked rather than dragged: a click chooses the machine. */
  armed: boolean;
  hoverId: string | null;
  /** Extra room on the left so the dock clears the mission panel. */
  leftInset: number;
  onToggle: () => void;
  onPick: (machine: Machine) => void;
  onCancelArmed: () => void;
}

/**
 * The shop's machines, tucked under the bottom edge until they are wanted.
 * Each machine is a drop target (`data-machine-id`) the blueprint hit-tests
 * against while a file is being dragged.
 */
export function ToolDock({ open, candidate, armed, hoverId, leftInset, onToggle, onPick, onCancelArmed }: ToolDockProps) {
  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            key="dock"
            className="pj-dock"
            style={{ left: leftInset }}
            initial={{ y: 180, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 180, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 320, damping: 32 }}
          >
            <div className="pj-dock-bar jv-glass">
              <div className="flex items-center justify-between gap-4 px-4 pt-2.5">
                <span className="jv-readout" style={{ color: candidate ? 'rgb(var(--accent-rgb))' : undefined }}>
                  {candidate
                    ? armed
                      ? `Pick a machine for ${candidate.name}`
                      : `Drop ${candidate.name} on a machine`
                    : 'Drag a file onto a machine'}
                </span>
                <span className="flex items-center gap-2">
                  {armed && (
                    <button type="button" className="jv-btn sm quiet" onClick={onCancelArmed}>Cancel</button>
                  )}
                  <button type="button" className="jv-icon-btn" style={{ width: 26, height: 26 }} onClick={onToggle} aria-label="Hide machines" title="Hide (T)">
                    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6l5 5 5-5" /></svg>
                  </button>
                </span>
              </div>
              <div className="pj-dock-row jv-scroll">
                {MACHINES.map((machine) => {
                  const fits = candidate ? machineAccepts(machine, candidate) : true;
                  const hot = hoverId === machine.id && fits;
                  return (
                    <button
                      key={machine.id}
                      type="button"
                      data-machine-id={machine.id}
                      className={`pj-machine ${candidate && fits ? 'is-ready' : ''} ${candidate && !fits ? 'is-off' : ''} ${hot ? 'is-hot' : ''}`}
                      onClick={() => { if (armed && fits) onPick(machine); }}
                      title={candidate && !fits ? `The ${machine.name} can't take .${candidate.ext} files` : machine.type}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={machine.img} alt="" draggable={false} />
                      <span className="pj-machine-name">{machine.name}</span>
                      <span className="pj-machine-type">{machine.type.split(' · ')[0]}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

// ── Quick settings ──────────────────────────────────────────────────────────

const DEFAULTS: Record<MachineClass, JobSettings> = {
  fdm: { material: 'PLA', layerHeight: 0.2, infill: 15, walls: 2, supports: false, copies: 1 },
  resin: { layerHeight: 0.05, supports: true, copies: 1 },
  laser: { power: 60, speed: 200, passes: 1 },
  cnc: {},
};

function loadPreset(machine: Machine): JobSettings {
  const base = DEFAULTS[machineClass(machine)];
  try {
    const raw = localStorage.getItem(`jarvis_job_preset_${machine.id}`);
    return raw ? { ...base, ...(JSON.parse(raw) as JobSettings) } : base;
  } catch {
    return base;
  }
}

function Slider({
  label, value, min, max, step, unit, onChange,
}: { label: string; value: number; min: number; max: number; step: number; unit: string; onChange: (v: number) => void }) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between">
        <span className="text-[13px] text-[var(--jv-mist)]">{label}</span>
        <span className="jv-title jv-glow-text text-[15px] font-semibold tabular-nums">{value}{unit}</span>
      </span>
      <input
        type="range"
        className="jv-range mt-1.5"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

function Chips<T extends string | number>({
  label, value, options, format, onChange,
}: { label: string; value: T; options: readonly T[]; format?: (v: T) => string; onChange: (v: T) => void }) {
  return (
    <div>
      <span className="mb-1.5 block text-[13px] text-[var(--jv-mist)]">{label}</span>
      <div className="jv-seg" role="group" aria-label={label}>
        {options.map((o) => (
          <button key={String(o)} type="button" aria-pressed={o === value} onClick={() => onChange(o)}>
            {format ? format(o) : String(o)}
          </button>
        ))}
      </div>
    </div>
  );
}

export interface QuickSettingsProps {
  projectId: string;
  file: ProjectFile;
  machine: Machine;
  stats: ModelStats | null;
  busy: boolean;
  onSend: (settings: JobSettings) => void;
  onCancel: () => void;
}

/** The panel that rises when a file lands on a machine: the few settings worth changing per job. */
export function QuickSettings({ projectId, file, machine, stats, busy, onSend, onCancel }: QuickSettingsProps) {
  const kind = machineClass(machine);
  const [s, setS] = useState<JobSettings>(() => loadPreset(machine));
  const set = (patch: JobSettings) => setS((prev) => ({ ...prev, ...patch }));
  const toolpath = file.kind === 'toolpath';

  const estimate = useMemo(() => {
    if (kind !== 'fdm' || !stats) return null;
    return estimatePrint(stats, {
      infill: s.infill ?? 15,
      walls: s.walls ?? 2,
      supports: s.supports ?? false,
      layerHeight: s.layerHeight ?? 0.2,
      material: s.material ?? 'PLA',
      copies: s.copies ?? 1,
    });
  }, [kind, stats, s]);

  const send = () => {
    try { localStorage.setItem(`jarvis_job_preset_${machine.id}`, JSON.stringify(s)); } catch { /* private mode */ }
    onSend(s);
  };

  // The app the job is handed to, by the name the user knows it by.
  const appId = (MACHINE_APPS[machine.id] ?? (kind === 'fdm' ? DEFAULT_SLICERS : []))[0];
  const app = appId ? APP_LABEL[appId] ?? appId : null;
  const where = app ? (kind === 'fdm' ? 'your slicer' : app) : 'the app your computer uses for this file';
  const note =
    kind === 'cnc' && toolpath
      ? 'Opens the toolpath on the CNC page, ready to run on the mill.'
      : kind === 'cnc'
        ? `Opens the model in ${where} to make a toolpath.`
        : `Opens the file in ${where}. These settings are saved on the job so you can match them there; Jarvis does not set them in ${app ?? 'that app'} yet.`;

  return (
    <motion.div
      className="pj-settings jv-glass-strong"
      initial={{ opacity: 0, y: 30, scale: 0.94 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 20, scale: 0.96 }}
      transition={{ type: 'spring', stiffness: 380, damping: 30 }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation(); }}
    >
      <div className="flex items-center gap-4 px-5 pt-4">
        <div className="pj-settings-preview">
          {file.kind === 'model' ? (
            <HoloCanvas url={fileUrl(projectId, file.path, file.mtime)} ext={file.ext} />
          ) : file.kind === 'image' ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={fileUrl(projectId, file.path, file.mtime)} alt="" className="h-full w-full object-contain" />
          ) : (
            <span className="jv-title text-[13px] uppercase tracking-[0.16em] text-[var(--jv-mist)]">.{file.ext}</span>
          )}
        </div>
        <svg viewBox="0 0 40 12" width="40" height="12" className="shrink-0 text-[rgb(var(--accent-rgb))]" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path className="pj-flow" d="M1 6h34" strokeDasharray="3 5" /><path d="M32 2l5 4-5 4" />
        </svg>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={machine.img} alt="" className="h-[72px] w-[72px] shrink-0 object-contain" style={{ filter: 'drop-shadow(0 0 14px rgba(var(--accent-rgb),0.5))' }} />
        <div className="min-w-0 flex-1">
          <p className="jv-readout">{VERB[kind]} on</p>
          <p className="jv-title truncate text-[19px] font-semibold text-[var(--jv-ink)]">{machine.name}</p>
          <p className="truncate text-[12.5px] text-[var(--jv-faint)]">{file.name}</p>
        </div>
      </div>

      <div className="grid gap-4 px-5 py-4">
        {kind === 'fdm' && (
          <>
            <div className="flex flex-wrap gap-x-5 gap-y-3">
              <Chips label="Material" value={s.material ?? 'PLA'} options={Object.keys(MATERIALS)} onChange={(material) => set({ material })} />
              <Chips label="Layer height" value={s.layerHeight ?? 0.2} options={[0.12, 0.16, 0.2, 0.28] as const} format={(v) => `${v}`} onChange={(layerHeight) => set({ layerHeight })} />
            </div>
            <Slider label="Infill" value={s.infill ?? 15} min={0} max={100} step={5} unit="%" onChange={(infill) => set({ infill })} />
            <Slider label="Wall loops" value={s.walls ?? 2} min={1} max={8} step={1} unit="" onChange={(walls) => set({ walls })} />
          </>
        )}
        {kind === 'resin' && (
          <Chips label="Layer height" value={s.layerHeight ?? 0.05} options={[0.025, 0.05, 0.1] as const} format={(v) => `${v}`} onChange={(layerHeight) => set({ layerHeight })} />
        )}
        {(kind === 'fdm' || kind === 'resin') && (
          <div className="flex items-center justify-between gap-6">
            <label className="flex items-center gap-3 text-[13px] text-[var(--jv-mist)]">
              <button
                type="button"
                role="switch"
                aria-checked={s.supports ?? false}
                aria-label="Supports"
                className="jv-toggle"
                onClick={() => set({ supports: !(s.supports ?? false) })}
              />
              Supports
            </label>
            <div className="flex items-center gap-2 text-[13px] text-[var(--jv-mist)]">
              Copies
              <button type="button" className="jv-icon-btn" style={{ width: 26, height: 26 }} aria-label="Fewer copies" onClick={() => set({ copies: Math.max(1, (s.copies ?? 1) - 1) })}>−</button>
              <span className="jv-title w-6 text-center text-[15px] tabular-nums text-[var(--jv-ink)]">{s.copies ?? 1}</span>
              <button type="button" className="jv-icon-btn" style={{ width: 26, height: 26 }} aria-label="More copies" onClick={() => set({ copies: Math.min(99, (s.copies ?? 1) + 1) })}>+</button>
            </div>
          </div>
        )}
        {kind === 'laser' && (
          <>
            <Slider label="Power" value={s.power ?? 60} min={1} max={100} step={1} unit="%" onChange={(power) => set({ power })} />
            <Slider label="Speed" value={s.speed ?? 200} min={5} max={600} step={5} unit=" mm/s" onChange={(speed) => set({ speed })} />
            <Slider label="Passes" value={s.passes ?? 1} min={1} max={10} step={1} unit="" onChange={(passes) => set({ passes })} />
          </>
        )}

        {estimate && (
          <div className="flex gap-6" style={{ borderTop: '1px solid var(--jv-rim-soft)', paddingTop: 12 }}>
            <div>
              <p className="jv-readout">Filament, roughly</p>
              <p className="jv-title text-[17px] font-semibold tabular-nums text-[var(--jv-ink)]">{estimate.grams < 10 ? estimate.grams.toFixed(1) : Math.round(estimate.grams)} g</p>
            </div>
            <div>
              <p className="jv-readout">Time, roughly</p>
              <p className="jv-title text-[17px] font-semibold tabular-nums text-[var(--jv-ink)]">{formatDuration(estimate.minutes)}</p>
            </div>
          </div>
        )}

        <p className="text-[12px] leading-snug text-[var(--jv-faint)]">{note}</p>
      </div>

      <div className="flex justify-end gap-2 px-5 pb-4">
        <button type="button" className="jv-btn quiet" onClick={onCancel}>Cancel</button>
        <button type="button" className="jv-btn primary" disabled={busy} onClick={send}>
          {busy ? 'Sending…' : app && kind !== 'fdm' && !(kind === 'cnc' && toolpath) ? `Open in ${app}` : `Send to ${machine.name}`}
        </button>
      </div>
    </motion.div>
  );
}
