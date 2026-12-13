'use client';

import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { sfx } from '../../lib/sfx';
import {
  HOME_COLORS,
  automationName,
  blankHomeAutomation,
  describeTrigger,
  fetchAutomations,
  fireAutomation,
  homeAutomationColor,
  isHomeAutomation,
  saveAutomations,
  triggerKindOf,
  type Automation,
  type AutomationDevice,
} from '../../lib/automations';

interface LightEntity {
  entity_id: string;
  attributes: { friendly_name?: string };
}

const CELL_W = 210;
const CELL_H = 148;
const WEEKDAYS = [
  { id: 0, label: 'S', title: 'Sunday' },
  { id: 1, label: 'M', title: 'Monday' },
  { id: 2, label: 'T', title: 'Tuesday' },
  { id: 3, label: 'W', title: 'Wednesday' },
  { id: 4, label: 'T', title: 'Thursday' },
  { id: 5, label: 'F', title: 'Friday' },
  { id: 6, label: 'S', title: 'Saturday' },
];

const CLIP = 'polygon(12px 0%, calc(100% - 12px) 0%, 100% 12px, 100% calc(100% - 12px), calc(100% - 12px) 100%, 12px 100%, 0% calc(100% - 12px), 0% 12px)';

function lightOptions(entities: LightEntity[]): Array<{ entityId: string; name: string }> {
  return entities
    .filter((entity) => {
      if (entity.entity_id.startsWith('light.')) return true;
      if (!entity.entity_id.startsWith('switch.')) return false;
      const blob = `${entity.attributes.friendly_name ?? ''} ${entity.entity_id}`.toLowerCase();
      return blob.includes('light');
    })
    .map((entity) => ({
      entityId: entity.entity_id,
      name: entity.attributes.friendly_name?.trim() || entity.entity_id,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

function findFree(taken: Set<string>, cols: number, rows: number): { x: number; y: number } {
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      if (!taken.has(`${x},${y}`)) return { x, y };
    }
  }
  return { x: 0, y: 0 };
}

function nearestFree(
  x: number,
  y: number,
  taken: Set<string>,
  cols: number,
  rows: number,
): { x: number; y: number } {
  const clamp = (value: number, max: number) => Math.max(0, Math.min(max - 1, value));
  const cx = clamp(x, cols);
  const cy = clamp(y, rows);
  if (!taken.has(`${cx},${cy}`)) return { x: cx, y: cy };
  for (let radius = 1; radius < Math.max(cols, rows); radius += 1) {
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        if (!taken.has(`${nx},${ny}`)) return { x: nx, y: ny };
      }
    }
  }
  return { x: cx, y: cy };
}

function arranged(rules: Automation[], cols: number, rows: number): Array<{ rule: Automation; x: number; y: number }> {
  const taken = new Set<string>();
  return rules.map((rule) => {
    const storedX = rule.boardX;
    const storedY = rule.boardY;
    const key = `${storedX},${storedY}`;
    const valid = storedX != null && storedY != null
      && storedX >= 0 && storedY >= 0
      && storedX < cols && storedY < rows
      && !taken.has(key);
    const spot = valid ? { x: storedX, y: storedY } : findFree(taken, cols, rows);
    taken.add(`${spot.x},${spot.y}`);
    return { rule, x: spot.x, y: spot.y };
  });
}

function SceneMark({ name, color }: { name: string; color: string }) {
  const label = name.toLowerCase();
  const common = { viewBox: '0 0 24 24', width: 22, height: 22, fill: 'none', stroke: color, strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  if (/\boff\b|dark/.test(label)) {
    return <svg {...common}><path d="M12 3v9" /><path d="M8.5 5.5A8 8 0 1 0 15.5 5.5" /></svg>;
  }
  if (/movie|cinema|film|tv/.test(label)) {
    return <svg {...common}><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 8.5h20M7 5v3.5M12 5v3.5M17 5v3.5" /></svg>;
  }
  if (/night|sleep|bed/.test(label)) {
    return <svg {...common}><path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z" /></svg>;
  }
  if (/morning|sunrise|wake|day/.test(label)) {
    return <svg {...common}><circle cx="12" cy="12" r="4" /><path d="M12 2v2.5M12 19.5V22M4.2 4.2l1.8 1.8M18 18l1.8 1.8M2 12h2.5M19.5 12H22" /></svg>;
  }
  return <svg {...common}><path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" /></svg>;
}

export function HomeAutomations({ entities }: { entities: LightEntity[] }) {
  const boardRef = useRef<HTMLDivElement>(null);
  const rulesRef = useRef<Automation[]>([]);
  const dragging = useRef(false);
  const dragRef = useRef<{ id: string; dx: number; dy: number; x: number; y: number; cellX: number; cellY: number } | null>(null);
  const [rules, setRules] = useState<Automation[]>([]);
  const [board, setBoard] = useState({ w: 900, h: 640 });
  const [draft, setDraft] = useState<Automation | null>(null);
  const [creating, setCreating] = useState(false);
  const [step, setStep] = useState<'kind' | 'details'>('kind');
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const lights = lightOptions(entities);

  const cols = Math.max(2, Math.floor(board.w / CELL_W));
  const rows = Math.max(2, Math.floor(board.h / CELL_H));
  const placed = arranged(rules, cols, rows);
  rulesRef.current = rules;

  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    const measure = () => setBoard({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () => {
      if (dragging.current) return;
      void fetchAutomations().then((account) => {
        if (!alive || dragging.current) return;
        setRules(account.automations.filter(isHomeAutomation));
      });
    };
    load();
    window.addEventListener('jarvis:automations-changed', load);
    return () => {
      alive = false;
      window.removeEventListener('jarvis:automations-changed', load);
    };
  }, []);

  const persist = async (next: Automation[]) => {
    const current = await fetchAutomations();
    const voice = current.automations.filter((rule) => !isHomeAutomation(rule));
    const saved = await saveAutomations([...voice, ...next], current.appliedSeeds);
    if (!dragging.current) setRules(saved.automations.filter(isHomeAutomation));
    window.dispatchEvent(new Event('jarvis:automations-changed'));
  };

  const openCreate = () => {
    const taken = new Set(placed.map((item) => `${item.x},${item.y}`));
    const spot = findFree(taken, cols, rows);
    const color = HOME_COLORS[rules.length % HOME_COLORS.length].hex;
    setDraft(blankHomeAutomation('quick', { ...spot, color }));
    setCreating(true);
    setStep('kind');
    sfx('click', 0.45);
  };

  const openEdit = (rule: Automation) => {
    setDraft({ ...rule, devices: [...(rule.devices ?? [])] });
    setCreating(false);
    setStep('details');
    sfx('select', 0.3);
  };

  const closeDraft = () => {
    setDraft(null);
    sfx('app_close', 0.35);
  };

  const commitDraft = () => {
    if (!draft) return;
    const next = creating
      ? [...rules, { ...draft, updatedAt: new Date().toISOString() }]
      : rules.map((rule) => (rule.id === draft.id ? { ...draft, updatedAt: new Date().toISOString() } : rule));
    setRules(next);
    setDraft(null);
    void persist(next);
    sfx('select_confirm', 0.55);
  };

  const deleteDraft = () => {
    if (!draft || creating) {
      closeDraft();
      return;
    }
    const next = rules.filter((rule) => rule.id !== draft.id);
    setRules(next);
    setDraft(null);
    void persist(next);
    sfx('app_close', 0.45);
  };

  const onWidgetDown = (event: React.PointerEvent<HTMLElement>, rule: Automation, x: number, y: number) => {
    if ((event.target as HTMLElement).closest('[data-nodrag]')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = true;
    dragRef.current = { id: rule.id, dx: 0, dy: 0, x: event.clientX, y: event.clientY, cellX: x, cellY: y };
    setDrag({ id: rule.id, dx: 0, dy: 0 });
  };

  const onWidgetMove = (event: React.PointerEvent<HTMLElement>, id: string) => {
    const current = dragRef.current;
    if (!current || current.id !== id) return;
    current.dx = event.clientX - current.x;
    current.dy = event.clientY - current.y;
    setDrag({ id, dx: current.dx, dy: current.dy });
  };

  const onWidgetUp = (event: React.PointerEvent<HTMLElement>, id: string) => {
    const current = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    dragging.current = false;
    if ((event.target as HTMLElement).closest('[data-nodrag]')) return;
    if (!current || current.id !== id) return;
    const moved = Math.hypot(current.dx, current.dy) > 6;
    if (!moved) {
      const rule = rulesRef.current.find((item) => item.id === id);
      if (rule) openEdit(rule);
      return;
    }
    const taken = new Set(
      arranged(rulesRef.current, cols, rows)
        .filter((item) => item.rule.id !== id)
        .map((item) => `${item.x},${item.y}`),
    );
    const spot = nearestFree(
      current.cellX + Math.round(current.dx / CELL_W),
      current.cellY + Math.round(current.dy / CELL_H),
      taken,
      cols,
      rows,
    );
    const next = rulesRef.current.map((rule) =>
      rule.id === id ? { ...rule, boardX: spot.x, boardY: spot.y, updatedAt: new Date().toISOString() } : rule,
    );
    setRules(next);
    void persist(next);
    sfx('slide1', 0.25);
  };

  return (
    <div ref={boardRef} className="relative h-full min-h-0 overflow-hidden">
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage: 'linear-gradient(rgba(34,211,238,0.09) 1px, transparent 1px), linear-gradient(90deg, rgba(34,211,238,0.09) 1px, transparent 1px)',
          backgroundSize: `${CELL_W}px ${CELL_H}px`,
        }}
      />

      {drag && dragRef.current && (() => {
        const origin = dragRef.current;
        const taken = new Set(placed.filter((item) => item.rule.id !== origin.id).map((item) => `${item.x},${item.y}`));
        const spot = nearestFree(
          origin.cellX + Math.round(drag.dx / CELL_W),
          origin.cellY + Math.round(drag.dy / CELL_H),
          taken,
          cols,
          rows,
        );
        return (
          <div
            className="pointer-events-none absolute"
            style={{
              left: spot.x * CELL_W + 12,
              top: spot.y * CELL_H + 12,
              width: CELL_W - 24,
              height: CELL_H - 24,
              border: '1px dashed rgba(249,115,22,0.55)',
              boxShadow: 'inset 0 0 24px rgba(249,115,22,0.08)',
            }}
          />
        );
      })()}

      {rules.length === 0 && !draft && (
        <p className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-center font-mono text-[11px] uppercase tracking-[0.28em] text-white/25">
          Add a scene
        </p>
      )}

      {placed.map(({ rule, x, y }) => {
        const color = homeAutomationColor(rule);
        const active = drag?.id === rule.id;
        const dx = active ? drag.dx : 0;
        const dy = active ? drag.dy : 0;
        const kind = triggerKindOf(rule);
        const badge = kind === 'quick' ? 'Button' : kind === 'camera' ? 'Camera' : 'Schedule';
        return (
          <article
            key={rule.id}
            onPointerDown={(event) => onWidgetDown(event, rule, x, y)}
            onPointerMove={(event) => onWidgetMove(event, rule.id)}
            onPointerUp={(event) => onWidgetUp(event, rule.id)}
            className="absolute flex cursor-grab flex-col justify-between p-3.5 select-none active:cursor-grabbing"
            style={{
              left: x * CELL_W + 12 + dx,
              top: y * CELL_H + 12 + dy,
              width: CELL_W - 24,
              height: CELL_H - 24,
              zIndex: active ? 20 : 10,
              opacity: rule.enabled ? 1 : 0.4,
              clipPath: CLIP,
              background: `linear-gradient(160deg, rgba(${color.rgb},0.2), rgba(2,6,12,0.72))`,
              border: `1px solid rgba(${color.rgb},${active ? 0.9 : 0.45})`,
              boxShadow: active
                ? `0 16px 40px rgba(0,0,0,0.45), 0 0 28px rgba(${color.rgb},0.45)`
                : `0 0 18px rgba(${color.rgb},0.18), inset 0 0 18px rgba(${color.rgb},0.06)`,
              touchAction: 'none',
            }}
          >
            <div className="flex items-start justify-between gap-2">
              <SceneMark name={automationName(rule)} color={color.hex} />
              <span className="font-mono text-[8px] uppercase tracking-[0.18em]" style={{ color: color.hex }}>
                {badge}
                {rule.jarvisPrompt?.trim() ? ' · Jarvis' : ''}
              </span>
            </div>
            <div>
              <p className="truncate text-[15px] font-medium text-white/90">{automationName(rule)}</p>
              <p className="mt-0.5 truncate font-mono text-[9px] uppercase tracking-widest text-white/40">
                {kind === 'quick'
                  ? `${rule.devices?.length ?? 0} light${(rule.devices?.length ?? 0) === 1 ? '' : 's'}`
                  : describeTrigger(rule)}
              </p>
            </div>
            {kind === 'quick' && (
              <button
                type="button"
                data-nodrag
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  sfx('select', 0.4);
                  void fireAutomation(rule, 'quick');
                }}
                className="absolute bottom-3 right-3 font-mono text-[8px] uppercase tracking-widest"
                style={{ color: color.hex }}
              >
                Run
              </button>
            )}
          </article>
        );
      })}

      <motion.button
        type="button"
        onClick={openCreate}
        aria-label="Add automation"
        className="absolute bottom-5 left-5 z-30 flex h-16 w-16 items-center justify-center"
        animate={{
          boxShadow: [
            '0 0 12px rgba(249,115,22,0.35), inset 0 0 12px rgba(249,115,22,0.15)',
            '0 0 28px rgba(249,115,22,0.75), inset 0 0 18px rgba(249,115,22,0.28)',
            '0 0 12px rgba(249,115,22,0.35), inset 0 0 12px rgba(249,115,22,0.15)',
          ],
        }}
        transition={{ duration: 2.6, repeat: Infinity, ease: 'easeInOut' }}
        style={{
          background: 'rgba(249,115,22,0.12)',
          border: '1px solid rgba(249,115,22,0.75)',
          clipPath: 'polygon(14px 0%, calc(100% - 14px) 0%, 100% 14px, 100% calc(100% - 14px), calc(100% - 14px) 100%, 14px 100%, 0% calc(100% - 14px), 0% 14px)',
        }}
      >
        <span
          className="pointer-events-none absolute inset-1.5 border border-orange-300/40"
          style={{ clipPath: 'polygon(10px 0%, calc(100% - 10px) 0%, 100% 10px, 100% calc(100% - 10px), calc(100% - 10px) 100%, 10px 100%, 0% calc(100% - 10px), 0% 10px)' }}
        />
        <span className="relative text-4xl font-light leading-none text-orange-200" style={{ textShadow: '0 0 14px rgba(249,115,22,0.95)' }}>
          +
        </span>
      </motion.button>

      <AnimatePresence>
        {draft && (
          <SceneDialog
            draft={draft}
            creating={creating}
            step={step}
            lights={lights}
            onChange={(patch) => setDraft({ ...draft, ...patch })}
            onStep={setStep}
            onClose={closeDraft}
            onCommit={commitDraft}
            onDelete={deleteDraft}
            onRun={() => {
              sfx('select', 0.4);
              void fireAutomation(draft, 'test');
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function SceneDialog({
  draft,
  creating,
  step,
  lights,
  onChange,
  onStep,
  onClose,
  onCommit,
  onDelete,
  onRun,
}: {
  draft: Automation;
  creating: boolean;
  step: 'kind' | 'details';
  lights: Array<{ entityId: string; name: string }>;
  onChange: (patch: Partial<Automation>) => void;
  onStep: (step: 'kind' | 'details') => void;
  onClose: () => void;
  onCommit: () => void;
  onDelete: () => void;
  onRun: () => void;
}) {
  const color = homeAutomationColor(draft);
  const rawKind = triggerKindOf(draft);
  const kind = rawKind === 'schedule' || rawKind === 'camera' ? rawKind : 'quick';
  const devices = draft.devices ?? [];
  const days = draft.scheduleDays ?? [0, 1, 2, 3, 4, 5, 6];
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const cycleLight = (light: { entityId: string; name: string }) => {
    const current = devices.find((device) => device.entityId === light.entityId);
    if (!current) {
      onChange({ devices: [...devices, { entityId: light.entityId, name: light.name, command: 'turn_on' }] });
      return;
    }
    if (current.command === 'turn_on') {
      onChange({
        devices: devices.map((device) =>
          device.entityId === light.entityId ? { ...device, command: 'turn_off' as const } : device,
        ),
      });
      return;
    }
    onChange({ devices: devices.filter((device) => device.entityId !== light.entityId) });
  };

  return (
    <motion.div
      className="absolute inset-0 z-40 flex items-center justify-center p-8"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      style={{ background: 'rgba(2,6,12,0.62)', backdropFilter: 'blur(8px)' }}
      onPointerDown={onClose}
    >
      <motion.div
        role="dialog"
        aria-label={creating ? 'New automation' : 'Edit automation'}
        onPointerDown={(event) => event.stopPropagation()}
        initial={{ y: 16, scale: 0.97, opacity: 0 }}
        animate={{ y: 0, scale: 1, opacity: 1 }}
        exit={{ y: 10, opacity: 0 }}
        className="max-h-full w-full max-w-xl overflow-y-auto p-6"
        style={{
          clipPath: CLIP,
          background: 'rgba(4,8,16,0.94)',
          border: `1px solid rgba(${color.rgb},0.55)`,
          boxShadow: `0 0 40px rgba(${color.rgb},0.2)`,
        }}
      >
        {step === 'kind' ? (
          <div>
            <p className="text-center font-mono text-[10px] uppercase tracking-[0.32em] text-white/40">New automation</p>
            <h2 className="mt-2 text-center text-2xl text-white/90">What should this do?</h2>
            <div className="mt-6 grid grid-cols-3 gap-3">
              <KindCard
                title="Quick action"
                detail="A button on the dashboard. Press it, and the lights change."
                active={kind === 'quick'}
                color={color}
                onClick={() => {
                  onChange({ triggerKind: 'quick' });
                  onStep('details');
                  sfx('select', 0.4);
                }}
              />
              <KindCard
                title="Schedule"
                detail="Turns lights on or off at an hour, on the days you pick."
                active={kind === 'schedule'}
                color={color}
                onClick={() => {
                  onChange({ triggerKind: 'schedule' });
                  onStep('details');
                  sfx('select', 0.4);
                }}
              />
              <KindCard
                title="Camera"
                detail="Runs when a security camera sees motion. Hold it until after a time of day."
                active={kind === 'camera'}
                color={color}
                onClick={() => {
                  onChange({
                    triggerKind: 'camera',
                    motionAfter: draft.motionAfter || '10:00',
                    scheduleDays: draft.scheduleDays ?? [0, 1, 2, 3, 4, 5, 6],
                  });
                  onStep('details');
                  sfx('select', 0.4);
                }}
              />
            </div>
          </div>
        ) : (
          <div>
            <div className="mb-4 flex items-center justify-between">
              <button
                type="button"
                onClick={() => creating ? onStep('kind') : onClose()}
                className="font-mono text-[9px] uppercase tracking-widest text-white/40 hover:text-white"
              >
                {creating ? 'Back' : 'Close'}
              </button>
              <span className="font-mono text-[9px] uppercase tracking-[0.22em]" style={{ color: color.hex }}>
                {kind === 'quick' ? 'Quick action' : kind === 'camera' ? 'Camera' : 'Schedule'}
              </span>
            </div>

            <input
              autoFocus
              value={draft.name ?? ''}
              onChange={(event) => onChange({ name: event.target.value })}
              placeholder="Good Morning"
              className="w-full bg-transparent text-center text-3xl text-white outline-none placeholder:text-white/20"
            />

            <div className="mt-5 flex items-center justify-center gap-2.5">
              {HOME_COLORS.map((swatch) => {
                const selected = color.hex === swatch.hex;
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    aria-label={swatch.id}
                    onClick={() => onChange({ color: swatch.hex })}
                    className="h-6 w-6 rounded-full"
                    style={{
                      background: swatch.hex,
                      boxShadow: selected ? `0 0 0 2px #02060c, 0 0 0 4px ${swatch.hex}, 0 0 16px ${swatch.hex}` : `0 0 10px rgba(${swatch.rgb},0.45)`,
                      transform: selected ? 'scale(1.12)' : undefined,
                    }}
                  />
                );
              })}
            </div>

            {!creating && (
              <div className="mt-4 flex justify-center gap-2">
                <button
                  type="button"
                  onClick={() => onChange({ triggerKind: 'quick' })}
                  className="px-3 py-1 font-mono text-[9px] uppercase tracking-widest"
                  style={{
                    color: kind === 'quick' ? color.hex : 'rgba(255,255,255,0.4)',
                    border: `1px solid ${kind === 'quick' ? color.hex : 'rgba(255,255,255,0.12)'}`,
                  }}
                >
                  Button
                </button>
                <button
                  type="button"
                  onClick={() => onChange({ triggerKind: 'schedule' })}
                  className="px-3 py-1 font-mono text-[9px] uppercase tracking-widest"
                  style={{
                    color: kind === 'schedule' ? color.hex : 'rgba(255,255,255,0.4)',
                    border: `1px solid ${kind === 'schedule' ? color.hex : 'rgba(255,255,255,0.12)'}`,
                  }}
                >
                  Schedule
                </button>
                <button
                  type="button"
                  onClick={() => onChange({
                    triggerKind: 'camera',
                    motionAfter: draft.motionAfter || '10:00',
                    scheduleDays: draft.scheduleDays ?? [0, 1, 2, 3, 4, 5, 6],
                  })}
                  className="px-3 py-1 font-mono text-[9px] uppercase tracking-widest"
                  style={{
                    color: kind === 'camera' ? color.hex : 'rgba(255,255,255,0.4)',
                    border: `1px solid ${kind === 'camera' ? color.hex : 'rgba(255,255,255,0.12)'}`,
                  }}
                >
                  Camera
                </button>
              </div>
            )}

            {kind === 'schedule' && (
              <div className="mt-5">
                <div className="flex items-center justify-center gap-3">
                  <span className="font-mono text-[10px] uppercase tracking-widest text-white/35">At</span>
                  <input
                    type="time"
                    value={draft.scheduleTime || '07:00'}
                    onChange={(event) => onChange({ scheduleTime: event.target.value })}
                    className="bg-transparent text-2xl text-white outline-none [color-scheme:dark]"
                  />
                </div>
                <div className="mt-3 flex justify-center gap-1.5">
                  {WEEKDAYS.map((day) => {
                    const on = days.includes(day.id);
                    return (
                      <button
                        key={day.id}
                        type="button"
                        title={day.title}
                        onClick={() => {
                          const next = on ? days.filter((value) => value !== day.id) : [...days, day.id].sort((a, b) => a - b);
                          onChange({ scheduleDays: next });
                        }}
                        className="h-8 w-8 rounded-full font-mono text-[11px]"
                        style={{
                          color: on ? '#041018' : 'rgba(255,255,255,0.4)',
                          background: on ? color.hex : 'transparent',
                          border: `1px solid ${on ? color.hex : 'rgba(255,255,255,0.15)'}`,
                        }}
                      >
                        {day.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {kind === 'camera' && (
              <CameraMotionFields draft={draft} color={color} days={days} onChange={onChange} />
            )}

            {kind === 'quick' && (
              <p className="mt-4 text-center font-mono text-[10px] uppercase tracking-widest text-white/35">
                Shows up on the dashboard as {automationName(draft)}
              </p>
            )}

            <div className="mt-5">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-mono text-[9px] uppercase tracking-[0.2em] text-white/35">Lights</span>
                <span className="font-mono text-[9px] text-white/25">Tap for on, again for off</span>
              </div>
              {lights.length === 0 ? (
                <p className="font-mono text-[11px] text-white/35">Connect Home Assistant to choose lights.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {lights.map((light) => {
                    const picked = devices.find((device) => device.entityId === light.entityId);
                    const on = picked?.command === 'turn_on';
                    const off = picked?.command === 'turn_off';
                    return (
                      <button
                        key={light.entityId}
                        type="button"
                        onClick={() => cycleLight(light)}
                        className="px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest"
                        style={{
                          color: picked ? (on ? '#041018' : color.hex) : 'rgba(255,255,255,0.55)',
                          background: on ? color.hex : off ? `rgba(${color.rgb},0.12)` : 'transparent',
                          border: `1px solid ${picked ? color.hex : 'rgba(255,255,255,0.14)'}`,
                        }}
                      >
                        {light.name}{off ? ' · off' : ''}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="mt-5">
              {draft.jarvisPrompt == null ? (
                <button
                  type="button"
                  onClick={() => {
                    onChange({ jarvisPrompt: '' });
                    sfx('click', 0.35);
                  }}
                  className="flex w-full items-center justify-center gap-2 py-3 font-mono text-[10px] uppercase tracking-[0.22em]"
                  style={{
                    color: color.hex,
                    border: `1px dashed rgba(${color.rgb},0.45)`,
                    background: `rgba(${color.rgb},0.06)`,
                  }}
                >
                  <span className="text-base leading-none">+</span>
                  Jarvis
                </button>
              ) : (
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="font-mono text-[9px] uppercase tracking-[0.2em]" style={{ color: color.hex }}>
                      Jarvis
                    </span>
                    <button
                      type="button"
                      onClick={() => onChange({ jarvisPrompt: undefined })}
                      className="font-mono text-[9px] uppercase tracking-widest text-white/30 hover:text-white"
                    >
                      Remove
                    </button>
                  </div>
                  <textarea
                    value={draft.jarvisPrompt}
                    onChange={(event) => onChange({ jarvisPrompt: event.target.value })}
                    rows={3}
                    placeholder="Give me a good morning briefing on the day, weather, and news. Or say goodnight and remind me of tomorrow’s tasks."
                    className="w-full resize-none bg-white/[0.04] px-3 py-2 text-[13px] leading-relaxed text-white/90 outline-none placeholder:text-white/25"
                    style={{ border: `1px solid rgba(${color.rgb},0.35)` }}
                  />
                  <p className="mt-1.5 font-mono text-[9px] leading-relaxed text-white/30">
                    He answers this out loud when the scene runs.
                  </p>
                </div>
              )}
            </div>

            <div className="mt-6 flex items-center justify-between gap-3">
              {!creating ? (
                <button
                  type="button"
                  onClick={() => confirmDelete ? onDelete() : setConfirmDelete(true)}
                  className="font-mono text-[9px] uppercase tracking-widest text-red-300/70 hover:text-red-200"
                >
                  {confirmDelete ? 'Remove it?' : 'Delete'}
                </button>
              ) : <span />}
              <div className="flex gap-2">
                {!creating && (
                  <button type="button" onClick={onRun} className="px-3 py-2 font-mono text-[9px] uppercase tracking-widest text-white/50">
                    Run now
                  </button>
                )}
                <button
                  type="button"
                  onClick={onCommit}
                  className="px-4 py-2 font-mono text-[10px] uppercase tracking-widest"
                  style={{ color: '#041018', background: color.hex, boxShadow: `0 0 16px rgba(${color.rgb},0.45)` }}
                >
                  {creating ? 'Place' : 'Done'}
                </button>
              </div>
            </div>
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}

function CameraMotionFields({
  draft,
  color,
  days,
  onChange,
}: {
  draft: Automation;
  color: { hex: string; rgb: string };
  days: number[];
  onChange: (patch: Partial<Automation>) => void;
}) {
  const [cameras, setCameras] = useState<Array<{ id: string; name: string }>>([]);

  useEffect(() => {
    let alive = true;
    void fetch('/api/security/cameras', { cache: 'no-store' })
      .then((res) => res.ok ? res.json() : null)
      .then((data: { cameras?: Array<{ id: string; name: string }> } | null) => {
        if (alive) setCameras(data?.cameras ?? []);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  return (
    <div className="mt-5">
      <span className="mb-2 block text-center font-mono text-[10px] uppercase tracking-widest text-white/35">
        When this camera sees motion
      </span>
      {cameras.length === 0 ? (
        <p className="text-center font-mono text-[11px] text-white/35">
          {draft.cameraName ? draft.cameraName : 'Add a camera on the Security tab first.'}
        </p>
      ) : (
        <div className="flex flex-wrap justify-center gap-2">
          {cameras.map((cam) => {
            const selected = draft.cameraId === cam.id;
            return (
              <button
                key={cam.id}
                type="button"
                onClick={() => onChange({ cameraId: cam.id, cameraName: cam.name })}
                className="px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest"
                style={{
                  color: selected ? '#041018' : 'rgba(255,255,255,0.7)',
                  background: selected ? color.hex : 'transparent',
                  border: `1px solid ${selected ? color.hex : 'rgba(255,255,255,0.16)'}`,
                }}
              >
                {cam.name}
              </button>
            );
          })}
        </div>
      )}
      <div className="mt-4 flex items-center justify-center gap-4">
        <label className="flex items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-widest text-white/35">After</span>
          <input
            type="time"
            value={draft.motionAfter || ''}
            onChange={(event) => onChange({ motionAfter: event.target.value })}
            className="bg-transparent text-xl text-white outline-none [color-scheme:dark]"
          />
        </label>
        <label className="flex items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-widest text-white/35">Until</span>
          <input
            type="time"
            value={draft.motionBefore || ''}
            onChange={(event) => onChange({ motionBefore: event.target.value })}
            className="bg-transparent text-xl text-white outline-none [color-scheme:dark]"
          />
        </label>
      </div>
      <div className="mt-2 flex justify-center">
        <button
          type="button"
          onClick={() => onChange({ motionAfter: '', motionBefore: '' })}
          className="font-mono text-[9px] uppercase tracking-widest text-white/35 hover:text-white"
        >
          Any time of day
        </button>
      </div>
      <div className="mt-3 flex justify-center gap-1.5">
        {WEEKDAYS.map((day) => {
          const on = days.includes(day.id);
          return (
            <button
              key={day.id}
              type="button"
              title={day.title}
              onClick={() => {
                const next = on ? days.filter((value) => value !== day.id) : [...days, day.id].sort((a, b) => a - b);
                onChange({ scheduleDays: next });
              }}
              className="h-8 w-8 rounded-full font-mono text-[11px]"
              style={{
                color: on ? '#041018' : 'rgba(255,255,255,0.4)',
                background: on ? color.hex : 'transparent',
                border: `1px solid ${on ? color.hex : 'rgba(255,255,255,0.15)'}`,
              }}
            >
              {day.label}
            </button>
          );
        })}
      </div>
      <p className="mt-3 text-center font-mono text-[9px] uppercase tracking-widest text-white/30">
        Runs once a day, the first time this camera sees motion in that window.
      </p>
    </div>
  );
}

function KindCard({
  title,
  detail,
  active,
  color,
  onClick,
}: {
  title: string;
  detail: string;
  active: boolean;
  color: { hex: string; rgb: string };
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="px-4 py-6 text-left"
      style={{
        background: active ? `rgba(${color.rgb},0.14)` : 'rgba(255,255,255,0.03)',
        border: `1px solid ${active ? color.hex : 'rgba(255,255,255,0.1)'}`,
        boxShadow: active ? `0 0 18px rgba(${color.rgb},0.2)` : undefined,
      }}
    >
      <span className="block text-[15px] text-white/90">{title}</span>
      <span className="mt-2 block font-mono text-[10px] leading-relaxed text-white/40">{detail}</span>
    </button>
  );
}
