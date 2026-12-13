'use client';

/**
 * Skills: the fast, checked shortcuts Jarvis uses for common desktop tasks
 * (open an app, split the screen, set the volume) before falling back to
 * computer use. This page explains that, shows how reliable each shortcut has
 * been on this computer and for everyone who shares, and lets you switch
 * individual ones off or stop sharing.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { Capability, MethodStats, SkillRunRecord, SkillSource } from '@/app/lib/skillsEngine/types';
import { PageHeader } from '../PageHeader';
import { ErrorNote } from '../ErrorNote';
import { sfx } from '@/app/lib/sfx';

interface SkillRow {
  slug: string;
  version: number;
  method: string;
  name: string;
  description: string;
  capability: Capability;
  platforms: string[];
  source: SkillSource;
  compatible: boolean;
  enabled: boolean;
  local: MethodStats | null;
  community: { attempts: number; successes: number; failures: number; installations: number; confidence: number } | null;
}

interface Snapshot {
  platform: string;
  sharing: boolean;
  pendingUploads: number;
  registry: { fetchedAt: string | null; error: string | null; remoteSkills: number };
  skills: SkillRow[];
  computerUse: MethodStats | null;
  recent: SkillRunRecord[];
}

const CAPABILITY: Record<Capability, { label: string; example: string; done: string; icon: React.ReactNode }> = {
  launch_app: {
    label: 'Open apps', example: '“Open Spotify”', done: 'Opened',
    icon: <path d="M5 5h14v14H5zM9 12h6M12 9v6" />,
  },
  close_app: {
    label: 'Close apps', example: '“Quit Safari”', done: 'Closed',
    icon: <path d="M5 5h14v14H5zM9.5 9.5l5 5M14.5 9.5l-5 5" />,
  },
  focus_app: {
    label: 'Switch apps', example: '“Switch to Slack”', done: 'Switched to',
    icon: <><rect x="3" y="7" width="12" height="11" rx="1.5" /><path d="M8 7V5.5A1.5 1.5 0 0 1 9.5 4h10A1.5 1.5 0 0 1 21 5.5v8a1.5 1.5 0 0 1-1.5 1.5H15" /></>,
  },
  arrange_windows: {
    label: 'Split screen', example: '“Put Chrome and Notes side by side”', done: 'Split screen with',
    icon: <><rect x="3" y="5" width="18" height="14" rx="1.5" /><path d="M12 5v14" /></>,
  },
  switch_monitor: {
    label: 'Move between displays', example: '“Move this to my other screen”', done: 'Moved',
    icon: <><rect x="2" y="5" width="9" height="7" rx="1" /><rect x="13" y="9" width="9" height="7" rx="1" /><path d="M6.5 15v3h11" /></>,
  },
  open_url: {
    label: 'Open websites', example: '“Open youtube.com”', done: 'Opened a website',
    icon: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.5 2.6 2.5 14.4 0 17M12 3.5c-2.5 2.6-2.5 14.4 0 17" /></>,
  },
  locate_file: {
    label: 'Find files', example: '“Find my tax return PDF”', done: 'Searched files',
    icon: <><circle cx="11" cy="11" r="6" /><path d="m20 20-4.5-4.5" /></>,
  },
  set_volume: {
    label: 'Volume', example: '“Set the volume to 30%”', done: 'Set the volume',
    icon: <><path d="M4 9.5h3.5L12 5v14l-4.5-4.5H4z" /><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /></>,
  },
};

const PLATFORM_LABEL: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

const pct = (n: number) => `${Math.round(n * 100)}%`;

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}

async function post(body: unknown): Promise<Snapshot | null> {
  const res = await fetch('/api/skills-engine', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.ok ? ((await res.json()) as Snapshot) : null;
}

export function SkillsPage({ onNavigateHome }: { onNavigateHome: () => void }) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState<Capability | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch('/api/skills-engine', { cache: 'no-store' })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json() as Promise<Snapshot>;
        })
        .then((snapshot) => {
          if (!alive) return;
          setData(snapshot);
          setError(null);
        })
        .catch((err: unknown) => {
          if (alive) setError(err instanceof Error ? err.message : String(err));
        });
    void load();
    const timer = setInterval(load, 10_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const apply = async (body: unknown) => {
    const next = await post(body);
    if (next) setData(next);
  };

  const groups = useMemo(() => {
    const map = new Map<Capability, SkillRow[]>();
    for (const s of data?.skills ?? []) map.set(s.capability, [...(map.get(s.capability) ?? []), s]);
    return [...map.entries()];
  }, [data]);

  // How many tasks on this computer a skill finished, versus how many needed computer use.
  const handled = useMemo(() => {
    const bySkill = (data?.skills ?? []).reduce((n, s) => n + (s.local?.successes ?? 0), 0);
    const byComputerUse = data?.computerUse?.attempts ?? 0;
    return { bySkill, byComputerUse, total: bySkill + byComputerUse };
  }, [data]);

  const platform = data ? PLATFORM_LABEL[data.platform] ?? data.platform : '';

  return (
    <motion.div
      className="jv-page fixed inset-0 z-[50] flex flex-col"
      initial={{ opacity: 0, scale: 1.02, filter: 'blur(14px)' }}
      animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
      exit={{ opacity: 0, scale: 0.98, filter: 'blur(14px)' }}
      transition={{ duration: 0.45, ease: [0.4, 0, 0.2, 1] }}
    >
      <PageHeader
        title="Skills"
        subtitle="Shortcuts Jarvis uses to control your computer"
        onNavigateHome={onNavigateHome}
        right={
          data ? (
            <span className="jv-pill">
              <span className="jv-dot" style={{ background: 'var(--jv-ok)' }} />
              {data.skills.filter((s) => s.compatible && s.enabled).length} on for {platform}
            </span>
          ) : undefined
        }
      />

      <div className="jv-scroll flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-[1180px] gap-6 px-6 py-7 lg:grid-cols-[1fr_340px]">
          {/* ── Main column ─────────────────────────────────────────── */}
          <div className="min-w-0 space-y-8">
            <HowItWorks handled={handled} />

            {error && (
              <div className="space-y-2">
                <ErrorNote error={error} service="the skills service" />
                <p className="px-1 text-[12.5px] text-[var(--jv-faint)]">Jarvis will keep trying every few seconds.</p>
              </div>
            )}

            {!data && !error && (
              <div className="grid gap-3 sm:grid-cols-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="jv-glass h-[118px] animate-pulse" />
                ))}
              </div>
            )}

            {data && (
              <section>
                <div className="mb-3 flex items-end justify-between gap-4 px-1">
                  <div>
                    <h2 className="jv-section-title" style={{ marginBottom: 4 }}>What skills cover</h2>
                    <p className="mt-0.5 text-[13px] text-[var(--jv-faint)]">
                      Open a card to see each way Jarvis can do it and switch any of them off.
                    </p>
                  </div>
                </div>

                <div className="grid items-start gap-3 sm:grid-cols-2">
                  {groups.map(([capability, skills]) => (
                    <CapabilityCard
                      key={capability}
                      capability={capability}
                      skills={skills}
                      platform={platform}
                      open={open === capability}
                      onOpen={() => { sfx('click', 0.25); setOpen(open === capability ? null : capability); }}
                      onToggle={(slug, enabled) => {
                        sfx('click', 0.3);
                        void apply({ action: 'set_enabled', slug, enabled });
                      }}
                    />
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* ── Side column ─────────────────────────────────────────── */}
          {data && (
            <aside className="min-w-0 space-y-6">
              <section>
                <p className="jv-section-title">Learn from others</p>
                <div className="jv-group">
                  <div className="jv-row" style={{ alignItems: 'flex-start' }}>
                    <div className="min-w-0 flex-1">
                      <p className="jv-row-title">Share what works</p>
                      <p className="jv-row-desc">
                        {data.sharing
                          ? 'Sends whether each shortcut worked, the app name and your OS version. Never file names, web addresses, what you said or screenshots.'
                          : 'Off. Results stay on this computer. Turn on to share which shortcuts work and get what other computers learned.'}
                        {data.sharing && data.pendingUploads > 0 && ` ${data.pendingUploads} waiting to send.`}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={data.sharing}
                      aria-label="Share what works"
                      className="jv-toggle mt-0.5"
                      onClick={() => { sfx('select', 0.3); void apply({ action: 'set_sharing', enabled: !data.sharing }); }}
                    />
                  </div>
                  <div className="jv-row">
                    <div className="min-w-0 flex-1">
                      <p className="jv-row-title">Shortcut library</p>
                      <p className="jv-row-desc">
                        {data.registry.fetchedAt
                          ? `${data.registry.remoteSkills} from your account · updated ${ago(data.registry.fetchedAt)}`
                          : 'Using the built-in shortcuts only'}
                      </p>
                      {data.registry.error && <p className="jv-row-desc" style={{ color: 'var(--jv-warn)' }}>{data.registry.error}</p>}
                    </div>
                    <button
                      type="button"
                      className="jv-btn sm"
                      disabled={refreshing}
                      onClick={async () => {
                        setRefreshing(true);
                        await apply({ action: 'refresh' });
                        setRefreshing(false);
                      }}
                    >
                      {refreshing ? 'Checking…' : 'Check for new'}
                    </button>
                  </div>
                </div>
              </section>

              <section>
                <p className="jv-section-title">Recent activity here</p>
                <div className="jv-group">
                  {data.recent.length ? (
                    data.recent.slice(0, 12).map((r, i) => <ActivityLine key={`${r.taskId}-${r.method}-${i}`} run={r} />)
                  ) : (
                    <div className="jv-row-stack">
                      <p className="jv-row-title">Nothing yet</p>
                      <p className="jv-row-desc">Try saying “Jarvis, open Calculator”. Each attempt shows up here.</p>
                    </div>
                  )}
                </div>
              </section>
            </aside>
          )}
        </div>
      </div>
    </motion.div>
  );
}

/* ── Explainer ─────────────────────────────────────────────────────────── */

function HowItWorks({ handled }: { handled: { bySkill: number; byComputerUse: number; total: number } }) {
  const steps = [
    {
      title: 'Tries a skill',
      body: 'A known, direct method. Opening Spotify launches it straight away instead of hunting for the icon.',
      tone: 'rgb(var(--accent-rgb))',
    },
    {
      title: 'Checks it worked',
      body: 'Jarvis confirms the result: the app is running, the windows really are side by side.',
      tone: 'var(--jv-ok)',
    },
    {
      title: 'Falls back to computer use',
      body: 'Only if no skill works. Jarvis looks at your screen and clicks like a person would. Slower, but it can do anything.',
      tone: '#c4b5fd',
    },
  ];

  return (
    <section className="jv-glass overflow-hidden px-6 pb-6 pt-5">
      <Radar />
      <p className="jv-readout relative">Skills engine · how it works</p>
      <h2 className="jv-title relative mt-1.5 max-w-[30ch] text-[24px] font-semibold leading-snug tracking-[0.02em]">
        When you ask Jarvis to do something on your computer
      </h2>
      <p className="relative mt-1.5 max-w-[56ch] text-[13.5px] leading-relaxed text-[var(--jv-mist)]">
        Skills are tried first because they are fast and dependable. Each one remembers how often it worked here, so a
        shortcut that keeps failing on this computer stops being used.
      </p>

      <ol className="relative mt-5 grid gap-3 md:grid-cols-3">
        {steps.map((s, i) => (
          <li
            key={s.title}
            className="jv-chamfer-sm relative p-4"
            style={{ background: 'linear-gradient(160deg, rgba(var(--accent-rgb),0.08), rgba(0,0,0,0.35))', boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.18)' }}
          >
            <div className="flex items-center gap-2.5">
              <span
                className="jv-title jv-hex grid h-8 w-8 shrink-0 place-items-center text-[13px] font-bold"
                style={{ color: '#02121a', background: `radial-gradient(circle at 40% 30%, #fff, ${s.tone} 70%)` }}
              >
                {i + 1}
              </span>
              <span className="text-[14px] font-medium text-[var(--jv-ink)]">{s.title}</span>
            </div>
            <p className="mt-2.5 text-[12.5px] leading-relaxed text-[var(--jv-faint)]">{s.body}</p>
            {i < steps.length - 1 && (
              <svg className="absolute -right-3 top-1/2 z-10 hidden -translate-y-1/2 md:block" width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="rgb(var(--accent-rgb))" strokeWidth="1.8" strokeLinecap="round" aria-hidden style={{ filter: 'drop-shadow(0 0 4px rgba(var(--accent-rgb),0.9))' }}>
                <path d="M6 3l5 5-5 5" />
              </svg>
            )}
          </li>
        ))}
      </ol>

      {handled.total > 0 && (
        <div className="mt-5">
          <div className="flex items-baseline justify-between text-[13px]">
            <span className="text-[var(--jv-mist)]">
              Skills finished <span className="text-[var(--jv-ink)]">{handled.bySkill}</span> of {handled.total} tasks on this computer
            </span>
            <span className="jv-title jv-glow-text text-[20px] font-semibold tabular-nums">{pct(handled.bySkill / handled.total)}</span>
          </div>
          <div className="jv-meter mt-2 flex overflow-hidden" style={{ height: 10 }}>
            <div style={{ width: pct(handled.bySkill / handled.total), background: 'repeating-linear-gradient(90deg, transparent 0 5px, rgba(0,0,0,0.5) 5px 7px), rgb(var(--accent-rgb))', boxShadow: '0 0 12px rgba(var(--accent-rgb),0.7)' }} />
            <div style={{ width: pct(handled.byComputerUse / handled.total), background: 'repeating-linear-gradient(90deg, transparent 0 5px, rgba(0,0,0,0.5) 5px 7px), #c4b5fd', opacity: 0.8 }} />
          </div>
          <div className="mt-1.5 flex gap-4 text-[11.5px] text-[var(--jv-faint)]">
            <span className="flex items-center gap-1.5"><span className="jv-dot" style={{ background: 'rgb(var(--accent-rgb))' }} />Skill</span>
            <span className="flex items-center gap-1.5"><span className="jv-dot" style={{ background: '#c4b5fd' }} />Computer use</span>
          </div>
        </div>
      )}
    </section>
  );
}

/* ── Capability card ───────────────────────────────────────────────────── */

function CapabilityCard({
  capability, skills, platform, open, onOpen, onToggle,
}: {
  capability: Capability;
  skills: SkillRow[];
  platform: string;
  open: boolean;
  onOpen: () => void;
  onToggle: (slug: string, enabled: boolean) => void;
}) {
  const meta = CAPABILITY[capability];
  const usable = skills.filter((s) => s.compatible);
  const on = usable.filter((s) => s.enabled);
  const attempts = usable.reduce((n, s) => n + (s.local?.attempts ?? 0), 0);
  const successes = usable.reduce((n, s) => n + (s.local?.successes ?? 0), 0);
  const unavailable = usable.length === 0;

  let status: { text: string; color: string };
  if (unavailable) status = { text: `Not available on ${platform}`, color: 'var(--jv-ghost)' };
  else if (on.length === 0) status = { text: 'All switched off', color: 'var(--jv-warn)' };
  else if (attempts === 0) status = { text: 'Ready, not used yet', color: 'var(--jv-faint)' };
  else {
    const rate = successes / attempts;
    status = {
      text: `Worked ${successes} of ${attempts} times here`,
      color: rate >= 0.8 ? 'var(--jv-ok)' : rate >= 0.5 ? 'var(--jv-warn)' : 'var(--jv-bad)',
    };
  }

  return (
    <div className={`jv-glass ${open ? 'sm:col-span-2' : ''}`} style={{ opacity: unavailable ? 0.55 : 1 }}>
      <button
        type="button"
        onClick={onOpen}
        aria-expanded={open}
        className="flex w-full items-start gap-3.5 rounded-[inherit] p-4 text-left"
      >
        <span
          className="jv-hex grid h-11 w-12 shrink-0 place-items-center"
          style={{
            color: 'rgb(var(--accent-rgb))',
            background: 'linear-gradient(160deg, rgba(var(--accent-rgb),0.35), rgba(var(--accent-rgb),0.08))',
            filter: 'drop-shadow(0 0 6px rgba(var(--accent-rgb),0.45))',
          }}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            {meta.icon}
          </svg>
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2">
            <span className="jv-title text-[15px] font-semibold tracking-[0.04em] text-[var(--jv-ink)]">{meta.label}</span>
            <svg
              viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
              className="shrink-0 text-[var(--jv-faint)] transition-transform duration-200"
              style={{ transform: open ? 'rotate(180deg)' : 'none' }}
              aria-hidden
            >
              <path d="M4 6l4 4 4-4" />
            </svg>
          </span>
          <span className="mt-0.5 block text-[12.5px] italic text-[var(--jv-faint)]">Say {meta.example}</span>
          <span className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
            <span className="flex items-center gap-1.5" style={{ color: status.color }}>
              <span className="jv-dot" style={{ background: status.color }} />
              {status.text}
            </span>
            {!unavailable && (
              <span className="text-[var(--jv-ghost)]">
                {usable.length === 1 ? '1 way to do it' : `${usable.length} ways to do it`}
              </span>
            )}
          </span>
        </span>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
            className="overflow-hidden"
          >
            <div className="jv-chamfer-sm mx-4 mb-4 overflow-hidden" style={{ background: 'rgba(0,0,0,0.35)', boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.18)' }}>
              <p className="px-4 pb-1 pt-3 text-[12px] text-[var(--jv-faint)]">
                Jarvis tries these in order of how well they have worked, and skips any you switch off.
              </p>
              {skills.map((s) => <MethodLine key={s.slug} skill={s} onToggle={(v) => onToggle(s.slug, v)} />)}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function MethodLine({ skill, onToggle }: { skill: SkillRow; onToggle: (v: boolean) => void }) {
  const mine = skill.local;
  const crowd = skill.community;
  return (
    <div className="jv-row" style={{ opacity: skill.compatible ? 1 : 0.5, alignItems: 'flex-start' }}>
      <div className="min-w-0 flex-1">
        <p className="jv-row-title flex flex-wrap items-center gap-2">
          {skill.name}
          {skill.source !== 'builtin' && (
            <span className="jv-pill">{skill.source === 'community' ? 'From the community' : 'Yours'}</span>
          )}
        </p>
        <p className="jv-row-desc">
          {skill.description}
          {!skill.compatible && ` Only on ${skill.platforms.map((p) => PLATFORM_LABEL[p] ?? p).join(', ')}.`}
        </p>
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[12px]">
          <Reliability label="On this computer" stats={mine} />
          <Reliability
            label={crowd ? `Across ${crowd.installations} computers` : 'Everyone'}
            stats={crowd ? { attempts: crowd.attempts, successes: crowd.successes, failures: crowd.failures, confidence: crowd.confidence } : null}
          />
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={skill.enabled}
        aria-label={`Use ${skill.name}`}
        disabled={!skill.compatible}
        onClick={() => onToggle(!skill.enabled)}
        className="jv-toggle mt-0.5"
      />
    </div>
  );
}

function Reliability({ label, stats }: { label: string; stats: MethodStats | null }) {
  const has = stats && stats.attempts > 0;
  const rate = has ? stats.successes / stats.attempts : 0;
  const color = !has ? 'var(--jv-ghost)' : rate >= 0.8 ? 'var(--jv-ok)' : rate >= 0.5 ? 'var(--jv-warn)' : 'var(--jv-bad)';
  return (
    <span className="flex items-center gap-1.5 text-[var(--jv-faint)]" title={has ? `Confidence ${pct(stats.confidence)}` : undefined}>
      {label}:
      <span style={{ color }} className="tabular-nums">
        {has ? `${pct(rate)} (${stats.successes}/${stats.attempts})` : 'no runs yet'}
      </span>
    </span>
  );
}

/* ── Activity ──────────────────────────────────────────────────────────── */

function ActivityLine({ run }: { run: SkillRunRecord }) {
  const meta = CAPABILITY[run.capability];
  const viaComputerUse = run.method === 'computer_use';
  const outcome =
    run.outcome === 'success'
      ? { text: run.nothingFound ? 'Nothing found' : run.noChange === 'already_open' ? 'Already open' : run.noChange === 'not_open' ? 'Was not open' : 'Worked', color: 'var(--jv-ok)' }
      : run.outcome === 'failure'
        ? { text: 'Failed', color: 'var(--jv-bad)' }
        : run.needsUser
          ? { text: 'Needs you', color: 'var(--jv-warn)' }
          : { text: 'Not confirmed', color: 'var(--jv-warn)' };
  const what = `${meta?.done ?? run.capability}${run.appIdentity ? ` ${run.appIdentity}` : ''}`;
  return (
    <div className="jv-row" style={{ minHeight: 0, padding: '11px 16px', alignItems: 'flex-start' }}>
      <span className="jv-dot mt-1.5" style={{ background: outcome.color }} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] text-[var(--jv-ink)]">{what}</p>
        <p className="truncate text-[11.5px] text-[var(--jv-faint)]" title={run.detail ?? run.errorCategory ?? ''}>
          {outcome.text}
          {run.recovered ? ' after a retry' : ''}
          {viaComputerUse ? ' · computer use' : ''}
          {' · '}
          {(run.durationMs / 1000).toFixed(1)}s
        </p>
      </div>
      <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--jv-ghost)]">{ago(run.at)}</span>
    </div>
  );
}

/* ── Decorative radar in the explainer's corner ────────────────────────── */

function Radar() {
  return (
    <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 hidden h-[260px] w-[260px] opacity-70 md:block">
      <div className="jv-radar-sweep absolute inset-0" style={{ WebkitMaskImage: 'radial-gradient(circle, #000 60%, transparent 71%)', maskImage: 'radial-gradient(circle, #000 60%, transparent 71%)' }} />
      <svg viewBox="0 0 260 260" className="absolute inset-0">
        {[40, 75, 110, 128].map((r) => (
          <circle key={r} cx="130" cy="130" r={r} fill="none" stroke="rgba(var(--accent-rgb),0.25)" strokeWidth="1" strokeDasharray={r === 128 ? '2 6' : undefined} />
        ))}
        <path d="M130 2v256M2 130h256" stroke="rgba(var(--accent-rgb),0.15)" strokeWidth="1" />
        <circle cx="168" cy="98" r="3" fill="rgb(var(--accent-rgb))" className="jv-dot live" />
        <circle cx="92" cy="176" r="2.5" fill="var(--jv-ok)" />
      </svg>
    </div>
  );
}
