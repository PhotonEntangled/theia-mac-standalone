'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { PageHeader } from '../PageHeader';
import { notify } from '../../lib/notify';
import {
  ago,
  fileUrl,
  PROJECTS_EVENT,
  takePendingProjectOpen,
  type Project,
  type ProjectsCommand,
  type ProjectSummary,
} from '../../lib/projects';
import { sfx } from '../../lib/sfx';
import * as api from '../projects/api';
import { Blueprint } from '../projects/Blueprint';
import { BusinessSpacePanel } from '../projects/BusinessSpacePanel';
import { ProgressRing, STATUS_COLOR, STATUS_LABEL } from '../projects/MissionPanel';
import { PROJECTS_CSS } from '../projects/styles';

const DAY = 24 * 60 * 60 * 1000;

function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(t);
  }, [everyMs]);
  return now;
}

/** One project as a folder: covers peeking out the top, progress on the front. */
function FolderCard({ summary, index, now, onOpen }: { summary: ProjectSummary; index: number; now: number; onOpen: () => void }) {
  const idleDays = Math.floor((now - summary.updatedAt) / DAY);
  const stale = summary.status === 'active' && idleDays >= 7;
  const papers = [
    ...summary.covers.map((name) => ({ type: 'image' as const, name })),
    ...Array.from({ length: Math.min(3, summary.modelCount) }, () => ({ type: 'model' as const, name: '' })),
  ].slice(0, 3);

  return (
    <button
      type="button"
      className="pj-folder"
      style={{ ['--tint' as string]: STATUS_COLOR[summary.status], animationDelay: `${Math.min(index, 12) * 50}ms` }}
      onClick={onOpen}
    >
      <span className="pj-folder-back" />
      <span className="pj-folder-papers">
        {papers.map((paper, i) => (
          <span key={i} className="pj-folder-paper">
            {paper.type === 'image' ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={fileUrl(summary.id, paper.name)} alt="" loading="lazy" draggable={false} />
            ) : (
              <svg viewBox="0 0 48 48" width="40" height="40" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
                <path d="M24 5 7 14.500v19L24 43l17-9.500v-19z" /><path d="M7 14.500 24 24l17-9.500M24 24v19" />
              </svg>
            )}
          </span>
        ))}
      </span>
      <span className="pj-folder-front">
        <span className="flex flex-wrap items-center gap-2">
          <span className="jv-pill" style={{ color: STATUS_COLOR[summary.status] }}>
            <span className="jv-dot" style={{ background: STATUS_COLOR[summary.status] }} />
            {STATUS_LABEL[summary.status]}
          </span>
          {summary.business && (
            <span className="jv-pill" style={{ color: 'rgb(var(--accent-rgb))' }}>
              {summary.business.podLabel}
            </span>
          )}
          {stale && <span className="jv-pill" style={{ color: 'var(--jv-warn)' }}>Idle {idleDays}d</span>}
        </span>
        <span className="flex items-end gap-3">
          <span className="min-w-0 flex-1">
            <span className="jv-title block truncate text-[18px] font-semibold text-[var(--jv-ink)]" style={{ textShadow: '0 0 14px rgba(var(--accent-rgb),0.5)' }}>
              {summary.name}
            </span>
            <span className="block truncate text-[12.5px] text-[var(--jv-faint)]">
              {summary.nextTask ? `Next: ${summary.nextTask}` : summary.description || 'No next step set'}
            </span>
          </span>
          <ProgressRing done={summary.tasksDone} total={summary.tasksTotal} size={46} />
        </span>
        <span className="jv-readout flex justify-between">
          <span>{summary.fileCount} file{summary.fileCount === 1 ? '' : 's'}</span>
          <span>{ago(summary.updatedAt, now)}</span>
        </span>
      </span>
    </button>
  );
}

function NewFolderCard({ onCreate }: { onCreate: (name: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const value = name.trim();
    if (!value || busy) return;
    setBusy(true);
    await onCreate(value);
    setBusy(false);
  };

  return (
    <div
      className="pj-folder is-new"
      role={editing ? undefined : 'button'}
      tabIndex={editing ? undefined : 0}
      onClick={() => { if (!editing) setEditing(true); }}
      onKeyDown={(e) => { if (!editing && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setEditing(true); } }}
      style={{ cursor: editing ? 'default' : 'pointer' }}
    >
      <span className="pj-folder-back" />
      <span className="pj-folder-front" style={{ justifyContent: 'center', alignItems: editing ? 'stretch' : 'center', height: 184 }}>
        {editing ? (
          <>
            <span className="jv-readout">Name the project</span>
            <input
              autoFocus
              className="jv-input"
              placeholder="Robot arm"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') void submit();
                if (e.key === 'Escape') { setEditing(false); setName(''); }
              }}
            />
            <span className="flex gap-2">
              <button type="button" className="jv-btn sm primary flex-1" disabled={!name.trim() || busy} onClick={() => void submit()}>
                {busy ? 'Creating…' : 'Create'}
              </button>
              <button type="button" className="jv-btn sm quiet" onClick={(e) => { e.stopPropagation(); setEditing(false); setName(''); }}>Cancel</button>
            </span>
          </>
        ) : (
          <>
            <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="rgb(var(--accent-rgb))" strokeWidth="1.5" strokeLinecap="round" style={{ filter: 'drop-shadow(0 0 8px rgba(var(--accent-rgb),0.8))' }}>
              <path d="M12 5v14M5 12h14" />
            </svg>
            <span className="jv-title text-[14px] uppercase tracking-[0.16em] text-[var(--jv-mist)]">New project</span>
          </>
        )}
      </span>
    </div>
  );
}

/**
 * Projects: every project is a folder on this machine. The first screen is the
 * shelf of folders; opening one unfolds it into a blueprint of its files.
 */
export function ProjectsPage({ onNavigateHome }: { onNavigateHome: () => void }) {
  const [summaries, setSummaries] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Project | null>(null);
  const [seedingBusinesses, setSeedingBusinesses] = useState(false);
  const openRef = useRef<Project | null>(null);
  const now = useNow(30_000);

  useEffect(() => { openRef.current = open; }, [open]);

  const loadList = useCallback(async () => {
    const result = await api.listProjects();
    if (api.failed(result)) { setError(result.error); return; }
    setError(null);
    setSummaries(result.projects);
  }, []);

  const openProject = useCallback(async (id: string) => {
    const result = await api.getProject(id);
    if (api.failed(result)) { notify('Projects', result.error, 'error'); return; }
    sfx('hologram', 0.6);
    setOpen(result.project);
  }, []);

  const closeProject = useCallback(() => {
    setOpen(null);
    void loadList();
  }, [loadList]);

  useEffect(() => {
    const pending = takePendingProjectOpen();
    const first = window.setTimeout(() => {
      void loadList();
      if (pending) void openProject(pending);
    }, 0);
    // The shelf is refreshed while it is showing, so a project Jarvis makes appears by itself.
    const timer = window.setInterval(() => { if (!openRef.current) void loadList(); }, 6000);
    const onCommand = (e: Event) => {
      const detail = (e as CustomEvent<ProjectsCommand>).detail;
      if (detail?.command === 'open') {
        takePendingProjectOpen();
        if (openRef.current?.id !== detail.id) void openProject(detail.id);
      }
      if (detail?.command === 'vault') closeProject();
      if (detail?.command === 'refresh' && !openRef.current) void loadList();
    };
    window.addEventListener(PROJECTS_EVENT, onCommand);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      window.removeEventListener(PROJECTS_EVENT, onCommand);
    };
  }, [loadList, openProject, closeProject]);

  const create = async (name: string) => {
    const result = await api.createProject(name);
    if (api.failed(result)) { notify('Projects', result.error, 'error'); return; }
    sfx('hologram', 0.6);
    setOpen(result.project);
  };

  const seedBusinesses = async () => {
    if (seedingBusinesses) return;
    setSeedingBusinesses(true);
    const result = await api.seedBusinessSpaces();
    setSeedingBusinesses(false);
    if (api.failed(result)) { notify('Projects', result.error, 'error'); return; }
    sfx('hologram', 0.6);
    setSummaries(result.projects);
    notify(
      'Business Spaces',
      result.created.length > 0
        ? `Added ${result.created.length} business workspace${result.created.length === 1 ? '' : 's'}.`
        : 'All 3 business workspaces are ready.',
      'info',
    );
  };

  const boundModes = new Set((summaries ?? []).map((s) => s.business?.mode).filter(Boolean));
  const missingBusinessSpaces = ['debby', 'nz-tradies', 'kurzgesagt'].some((m) => !boundModes.has(m as 'debby' | 'nz-tradies' | 'kurzgesagt'));

  const active = summaries?.filter((s) => s.status !== 'done') ?? [];
  const finished = summaries?.filter((s) => s.status === 'done') ?? [];

  return (
    <motion.div
      className="jv-page fixed inset-0 z-[50] flex flex-col"
      initial={{ opacity: 0, scale: 1.02, filter: 'blur(14px)' }}
      animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
      exit={{ opacity: 0, scale: 0.98, filter: 'blur(14px)' }}
      transition={{ duration: 0.45, ease: [0.4, 0, 0.2, 1] }}
    >
      <style>{PROJECTS_CSS}</style>
      <PageHeader
        title="Projects"
        subtitle={open ? open.name : 'Everything you are building, one folder each'}
        onNavigateHome={onNavigateHome}
        right={
          open ? (
            <button type="button" className="jv-btn sm" onClick={closeProject}>
              <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M1.500 4.500V13h13V5.500H8L6.500 3.500h-5z" /></svg>
              All projects
            </button>
          ) : summaries ? (
            <div className="flex items-center gap-2">
              {missingBusinessSpaces && (
                <button
                  type="button"
                  className="jv-btn sm primary"
                  disabled={seedingBusinesses}
                  onClick={() => void seedBusinesses()}
                >
                  {seedingBusinesses ? 'Seeding…' : 'Seed 3 Business Spaces'}
                </button>
              )}
              <span className="jv-pill">{active.length} in progress</span>
            </div>
          ) : undefined
        }
      />

      <div className="relative min-h-0 flex-1">
        <AnimatePresence mode="wait">
          {open ? (
            // The blueprint is projected open: a line of light widens across the page and
            // unfolds, then the panels slide in and the files print onto the grid (pj-unfold in styles).
            <motion.div
              key={`open-${open.id}`}
              className="pj-unfold absolute inset-0 flex flex-col"
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.3, ease: [0.2, 0.7, 0.2, 1] }}
            >
              {open.business && <BusinessSpacePanel projectName={open.name} business={open.business} />}
              <div className="relative min-h-0 flex-1">
                <Blueprint initial={open} onGone={closeProject} />
              </div>
              <span className="pj-unfold-beam" />
            </motion.div>
          ) : (
            <motion.div
              key="vault"
              className="jv-scroll absolute inset-0 overflow-y-auto"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, scale: 1.04 }}
              transition={{ duration: 0.25 }}
            >
              <div className="mx-auto max-w-[1240px] px-7 pb-28 pt-8">
                {error && (
                  <div className="jv-glass mb-6 px-5 py-4 text-[13.5px]" style={{ color: 'var(--jv-bad)' }}>
                    {error} Jarvis will keep trying every few seconds.
                  </div>
                )}

                <h2 className="jv-section-title">In progress</h2>
                <div className="grid gap-x-6 gap-y-8" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))' }}>
                  {!summaries && !error && Array.from({ length: 3 }).map((_, i) => (
                    <div key={i} className="jv-glass h-[218px] animate-pulse" />
                  ))}
                  {active.map((summary, i) => (
                    <FolderCard key={summary.id} summary={summary} index={i} now={now} onOpen={() => void openProject(summary.id)} />
                  ))}
                  {summaries && <NewFolderCard onCreate={create} />}
                </div>

                {summaries && summaries.length === 0 && (
                  <p className="mt-8 max-w-[62ch] text-[14px] leading-relaxed text-[var(--jv-faint)]">
                    A project keeps everything for one build together: models, pictures, datasheets, notes, the task list and what you have sent to your machines.
                    Make one here, or say &ldquo;Jarvis, start a project called robot arm&rdquo;.
                  </p>
                )}

                {finished.length > 0 && (
                  <>
                    <h2 className="jv-section-title mt-12">Finished</h2>
                    <div className="grid gap-x-6 gap-y-8" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))' }}>
                      {finished.map((summary, i) => (
                        <FolderCard key={summary.id} summary={summary} index={i} now={now} onOpen={() => void openProject(summary.id)} />
                      ))}
                    </div>
                  </>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  );
}
