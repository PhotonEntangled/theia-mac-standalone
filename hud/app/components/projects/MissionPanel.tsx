'use client';

import { useEffect, useRef, useState } from 'react';
import { ago, PROJECT_STATUSES, type Project, type ProjectStatus, type ProjectTask } from '../../lib/projects';

const STATUS_LABEL: Record<ProjectStatus, string> = { idea: 'Idea', active: 'Active', blocked: 'Blocked', done: 'Done' };
export const STATUS_COLOR: Record<ProjectStatus, string> = {
  idea: '#b79cff',
  active: 'rgb(var(--accent-rgb))',
  blocked: 'var(--jv-warn)',
  done: 'var(--jv-ok)',
};
export { STATUS_LABEL };

export function ProgressRing({ done, total, size = 64 }: { done: number; total: number; size?: number }) {
  const r = size / 2 - 5;
  const c = 2 * Math.PI * r;
  const frac = total ? done / total : 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0" aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(var(--accent-rgb),0.16)" strokeWidth="4" />
      <circle
        cx={size / 2} cy={size / 2} r={r} fill="none"
        stroke={frac >= 1 ? 'var(--jv-ok)' : 'rgb(var(--accent-rgb))'} strokeWidth="4" strokeLinecap="butt"
        strokeDasharray={`${c * frac} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`}
        style={{ filter: 'drop-shadow(0 0 6px rgba(var(--accent-rgb),0.8))', transition: 'stroke-dasharray .5s ease' }}
      />
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" fill="var(--jv-ink)" fontSize={size * 0.24} fontWeight="600" style={{ fontFamily: 'var(--font-hud), system-ui' }}>
        {total ? `${Math.round(frac * 100)}%` : '–'}
      </text>
    </svg>
  );
}

/** One thing Jarvis can do for the project: what it is called, and what you get. */
function JarvisAction({
  title, detail, busy, onClick, icon,
}: { title: string; detail: string; busy?: string | null; onClick: () => void; icon: React.ReactNode }) {
  return (
    <button type="button" className="pj-action" onClick={onClick} disabled={!!busy}>
      <span className="pj-action-icon">{busy ? <span className="pj-loader" style={{ width: 18, height: 18 }} /> : icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px] font-medium text-[var(--jv-ink)]">{title}</span>
        <span className="block text-[12px] leading-snug text-[var(--jv-faint)]">{busy || detail}</span>
      </span>
    </button>
  );
}

const ICON = {
  width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
};

export interface MissionPanelProps {
  project: Project;
  /** What the organize pass is doing right now, or null when idle. */
  organizing: string | null;
  canUndoOrganize: boolean;
  onOrganize: () => void;
  onUndoOrganize: () => void;
  onPatch: (patch: Record<string, unknown>) => void;
  onAsk: (kind: 'next' | 'plan') => void;
  onRevealFolder: () => void;
  onTrashProject: () => void;
  onCollapse: () => void;
}

/**
 * The side panel: what Jarvis can do for this project, the checklist of steps
 * left to finish it, and notes. History and housekeeping sit folded at the
 * bottom.
 */
export function MissionPanel({
  project, organizing, canUndoOrganize, onOrganize, onUndoOrganize, onPatch, onAsk, onRevealFolder, onTrashProject, onCollapse,
}: MissionPanelProps) {
  const [draft, setDraft] = useState('');
  const [notes, setNotes] = useState(project.notes);
  const [name, setName] = useState(project.name);
  const [confirmTrash, setConfirmTrash] = useState(false);
  const notesFocused = useRef(false);
  const notesTimer = useRef<number | null>(null);

  // Notes Jarvis adds arrive from the server; don't overwrite what is being typed.
  const serverNotes = project.notes;
  useEffect(() => {
    if (notesFocused.current) return;
    const t = window.setTimeout(() => setNotes(serverNotes), 0);
    return () => window.clearTimeout(t);
  }, [serverNotes]);

  const done = project.tasks.filter((t) => t.done).length;
  const total = project.tasks.length;

  const setTasks = (tasks: ProjectTask[]) => onPatch({ tasks });
  const toggle = (task: ProjectTask) =>
    setTasks(project.tasks.map((t) => (t.id === task.id ? { ...t, done: !t.done, doneAt: !t.done ? Date.now() : undefined } : t)));
  const add = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    onPatch({ addTasks: [text] });
  };

  const stop = (e: React.KeyboardEvent) => e.stopPropagation();

  return (
    <aside className="pj-mission jv-glass-strong" onPointerDown={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-2 px-4 pt-4">
        <input
          className="pj-name-input min-w-0 flex-1"
          value={name}
          aria-label="Project name"
          spellCheck={false}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => { const n = name.trim(); if (n && n !== project.name) onPatch({ name: n }); else setName(project.name); }}
          onKeyDown={(e) => { stop(e); if (e.key === 'Enter') e.currentTarget.blur(); }}
        />
        <select
          className="pj-status"
          aria-label="Project status"
          value={project.status}
          style={{ color: STATUS_COLOR[project.status] }}
          onChange={(e) => onPatch({ status: e.target.value })}
        >
          {PROJECT_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
        <button type="button" className="jv-icon-btn shrink-0" style={{ width: 26, height: 26 }} onClick={onCollapse} aria-label="Hide panel" title="Hide panel (M)">
          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 3L5 8l5 5" /></svg>
        </button>
      </div>

      <div className="jv-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-4">
        <h3 className="jv-section-title">Jarvis can</h3>
        <div className="grid gap-1.5">
          <JarvisAction
            title="Organize this project"
            detail="Looks at files with unclear names, renames them, sorts everything into folders"
            busy={organizing}
            onClick={onOrganize}
            icon={<svg {...ICON}><path d="M3 7.500V19h18V8.500h-9l-2-2.500H3z" /><path d="M9 14l2 2 4-4" /></svg>}
          />
          {canUndoOrganize && !organizing && (
            <button type="button" className="jv-btn sm quiet justify-self-start" onClick={onUndoOrganize}>
              Undo the last organize
            </button>
          )}
          <JarvisAction
            title="Plan the build"
            detail="Writes the steps to finish as a checklist below"
            onClick={() => onAsk('plan')}
            icon={<svg {...ICON}><path d="M8 6h12M8 12h12M8 18h8" /><path d="M3.500 6h.01M3.500 12h.01M3.500 18h.01" /></svg>}
          />
          <JarvisAction
            title="Tell me what's next"
            detail="Picks the most useful thing to do now"
            onClick={() => onAsk('next')}
            icon={<svg {...ICON}><path d="M5 12h13M13 6l6 6-6 6" /></svg>}
          />
        </div>
        <p className="mt-2 text-[12px] leading-snug text-[var(--jv-ghost)]">
          Or just say it: &ldquo;Jarvis, organize this project&rdquo;, &ldquo;add a wiring table to this project&rdquo;.
        </p>

        <div className="mt-5 flex items-center gap-3">
          <h3 className="jv-section-title" style={{ flex: 1, margin: 0 }}>Steps to finish</h3>
          <span className="jv-readout shrink-0">{total ? `${done} of ${total}` : 'None yet'}</span>
        </div>
        {total > 0 && (
          <div className="jv-meter mt-2"><span style={{ width: `${(done / total) * 100}%` }} /></div>
        )}
        <ul className="mt-2 space-y-0.5">
          {project.tasks.map((task) => (
            <li key={task.id} className="pj-task group">
              <button type="button" className={`pj-check ${task.done ? 'is-done' : ''}`} onClick={() => toggle(task)} aria-label={task.done ? 'Mark not done' : 'Mark done'} />
              <span className={`min-w-0 flex-1 text-[13.5px] leading-snug ${task.done ? 'text-[var(--jv-ghost)] line-through' : 'text-[var(--jv-mist)]'}`}>{task.text}</span>
              <button
                type="button"
                className="text-[var(--jv-ghost)] opacity-0 transition-opacity hover:text-[var(--jv-bad)] group-hover:opacity-100"
                aria-label="Remove step"
                onClick={() => setTasks(project.tasks.filter((t) => t.id !== task.id))}
              >
                <svg viewBox="0 0 12 12" width="10" height="10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M2 2l8 8M10 2l-8 8" /></svg>
              </button>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex gap-2">
          <input
            className="jv-input"
            style={{ height: 34, fontSize: 13 }}
            placeholder={total ? 'Add a step' : 'First step, e.g. Print the base'}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { stop(e); if (e.key === 'Enter') add(); }}
          />
          <button type="button" className="jv-btn sm" style={{ height: 34 }} onClick={add} disabled={!draft.trim()}>Add</button>
        </div>

        <h3 className="jv-section-title mt-5">Notes</h3>
        <textarea
          className="jv-input jv-scroll"
          style={{ minHeight: 84, fontSize: 13 }}
          placeholder="Measurements, decisions, links…"
          value={notes}
          onFocus={() => { notesFocused.current = true; }}
          onBlur={() => {
            notesFocused.current = false;
            if (notesTimer.current) { window.clearTimeout(notesTimer.current); notesTimer.current = null; }
            if (notes !== project.notes) onPatch({ notes });
          }}
          onChange={(e) => {
            const value = e.target.value;
            setNotes(value);
            if (notesTimer.current) window.clearTimeout(notesTimer.current);
            notesTimer.current = window.setTimeout(() => onPatch({ notes: value }), 900);
          }}
          onKeyDown={stop}
        />

        <details className="pj-details mt-5">
          <summary>History</summary>
          {project.jobs.length > 0 && (
            <ul className="mb-3 mt-2 space-y-2">
              {project.jobs.slice(0, 5).map((job) => (
                <li key={job.id} className="text-[12.5px] leading-snug">
                  <span className="text-[var(--jv-ink)]">{job.file}</span>
                  <span className="text-[var(--jv-faint)]"> → {job.machineName} · {ago(job.createdAt)}</span>
                  <span className="block text-[var(--jv-ghost)]">
                    {[
                      job.settings.material,
                      job.settings.layerHeight !== undefined ? `${job.settings.layerHeight} mm` : null,
                      job.settings.infill !== undefined ? `${job.settings.infill}% infill` : null,
                      job.settings.walls !== undefined ? `${job.settings.walls} walls` : null,
                      job.settings.supports !== undefined ? (job.settings.supports ? 'supports' : 'no supports') : null,
                      job.settings.power !== undefined ? `${job.settings.power}% power` : null,
                      (job.settings.copies ?? 1) > 1 ? `×${job.settings.copies}` : null,
                    ].filter(Boolean).join(' · ') || job.handoff}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <ul className="mt-2 space-y-1.5">
            {project.activity.slice(0, 10).map((a, i) => (
              <li key={`${a.at}-${i}`} className="flex gap-2 text-[12.5px] leading-snug">
                <span className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: a.who === 'jarvis' ? 'rgb(var(--accent-rgb))' : 'var(--jv-ghost)', boxShadow: a.who === 'jarvis' ? '0 0 6px rgb(var(--accent-rgb))' : undefined }} />
                <span className="min-w-0 flex-1 text-[var(--jv-mist)]">{a.text}</span>
                <span className="shrink-0 text-[var(--jv-ghost)]">{ago(a.at)}</span>
              </li>
            ))}
          </ul>
        </details>

        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="jv-btn sm" onClick={onRevealFolder}>Show folder on disk</button>
          {confirmTrash ? (
            <>
              <button type="button" className="jv-btn sm danger" onClick={onTrashProject}>Yes, move to trash</button>
              <button type="button" className="jv-btn sm quiet" onClick={() => setConfirmTrash(false)}>Keep</button>
            </>
          ) : (
            <button type="button" className="jv-btn sm quiet" onClick={() => setConfirmTrash(true)}>Trash project</button>
          )}
        </div>
      </div>
    </aside>
  );
}
