'use client';

/**
 * A quiet sign of what Jarvis is reaching into. While a tool runs, a small
 * tag docks beside the core naming the source ("Gmail — searching mail"),
 * and a trickle of particles runs from it into the core. It confirms or
 * flags the result, then leaves. Purely decorative for assistive tech: the
 * spoken reply already carries the outcome.
 */

import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { coreCenter, corePulse, fxBurst, fxFlow, type ToolEvent } from '../../lib/fx';
import { subscribeAgentActivity } from '../../lib/agentActivity';

export type ToolIcon = IconName;
type IconName =
  | 'mail' | 'calendar' | 'code' | 'chat' | 'globe' | 'doc' | 'folder' | 'home' | 'printer'
  | 'music' | 'terminal' | 'screen' | 'memory' | 'image' | 'plug' | 'pin' | 'bolt' | 'app';

export const TOOL_ICONS: Record<IconName, React.ReactNode> = {
  mail: <><rect x="3" y="5.5" width="18" height="13" rx="1.5" /><path d="m3.5 7 8.5 6.5L20.5 7" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15" rx="1.5" /><path d="M3.5 9.5h17M8 3v4M16 3v4" /></>,
  code: <><circle cx="7" cy="6" r="2.2" /><circle cx="7" cy="18" r="2.2" /><circle cx="17" cy="8.5" r="2.2" /><path d="M7 8.2v7.6M17 10.7c0 3.3-4 2.8-7.6 4.6" /></>,
  chat: <path d="M4 5.5h16v10.5H11l-4.5 3.5V16H4z" />,
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.6 2.6 2.6 14.4 0 17M12 3.5c-2.6 2.6-2.6 14.4 0 17" /></>,
  doc: <><path d="M6.5 3.5h7.5l4 4v13h-11.5z" /><path d="M14 3.5v4h4M9 12.5h6M9 16h6" /></>,
  folder: <path d="M3.5 6.5h6l2 2.5h9v9.5h-17z" />,
  home: <><path d="M3.5 11 12 4l8.5 7" /><path d="M5.5 9.8V20h13V9.8" /></>,
  printer: <><path d="M12 3.5 4.5 7.8v8.4L12 20.5l7.5-4.3V7.8z" /><path d="M4.5 7.8 12 12l7.5-4.2M12 12v8.5" /></>,
  music: <><circle cx="7" cy="17.5" r="2.5" /><circle cx="17" cy="15.5" r="2.5" /><path d="M9.5 17.5V6.5l10-2.2v11.2" /></>,
  terminal: <><rect x="3" y="4.5" width="18" height="15" rx="1.5" /><path d="m7 9.5 3 2.5-3 2.5M12.5 15h4.5" /></>,
  screen: <><rect x="3" y="4.5" width="18" height="12" rx="1.5" /><path d="M8.5 20h7M12 16.5V20M10 8.5l4.5 2.2-2 .7-.7 2z" /></>,
  memory: <><rect x="6.5" y="6.5" width="11" height="11" rx="1" /><path d="M9.5 3.5v3M14.5 3.5v3M9.5 17.5v3M14.5 17.5v3M3.5 9.5h3M3.5 14.5h3M17.5 9.5h3M17.5 14.5h3" /></>,
  image: <><rect x="3.5" y="5" width="17" height="14" rx="1.5" /><circle cx="9" cy="10" r="1.6" /><path d="m4 17 5-4.5 3.5 3 3-2.5L20 16.5" /></>,
  plug: <><path d="M9 3.5v5M15 3.5v5M6.5 8.5h11v3a5.5 5.5 0 0 1-11 0zM12 17v3.5" /></>,
  pin: <><path d="M12 20.5s-6-5.2-6-9.5a6 6 0 0 1 12 0c0 4.3-6 9.5-6 9.5z" /><circle cx="12" cy="11" r="2" /></>,
  bolt: <path d="M13 3 5 13.5h6l-1 7.5 8-10.5h-6z" />,
  app: <><rect x="4" y="4" width="7" height="7" rx="1" /><rect x="13" y="4" width="7" height="7" rx="1" /><rect x="4" y="13" width="7" height="7" rx="1" /><rect x="13" y="13" width="7" height="7" rx="1" /></>,
};

interface Source { title: string; verb: string; icon: IconName }

/** Tools that only move the interface around: the screen already shows what happened. */
const QUIET = new Set([
  'navigate_to_page', 'fullscreen', 'desktop_mode', 'ambient_mode', 'set_theme', 'set_persona', 'hud_layout',
  'show_widget', 'control_hud', 'add_home_widget', 'show_hud_text', 'lock_interface',
  'jarvis_disconnect', 'get_time', 'get_date', 'get_battery_level', 'set_timer', 'set_reminder',
  'open_pdf', 'open_3d_model', 'xray', 'youtube_command', 'list_app_skills',
  // A scripted line is its own announcement; a card saying "Automations" only gets in the shot.
  'run_automation',
]);

const BY_TOOL: Record<string, Source> = {
  search_email: { title: 'Gmail', verb: 'Searching mail', icon: 'mail' },
  read_email: { title: 'Gmail', verb: 'Reading mail', icon: 'mail' },
  create_email_draft: { title: 'Gmail', verb: 'Drafting', icon: 'mail' },
  send_email: { title: 'Gmail', verb: 'Sending', icon: 'mail' },
  list_calendar_events: { title: 'Calendar', verb: 'Reading events', icon: 'calendar' },
  create_calendar_event: { title: 'Calendar', verb: 'Adding event', icon: 'calendar' },
  calendar_command: { title: 'Calendar', verb: 'Checking', icon: 'calendar' },
  web_search: { title: 'Web', verb: 'Searching', icon: 'globe' },
  present: { title: 'Research', verb: 'Gathering', icon: 'globe' },
  open_url: { title: 'Web', verb: 'Opening page', icon: 'globe' },
  find_datasheet: { title: 'Web', verb: 'Finding datasheet', icon: 'doc' },
  briefing: { title: 'Briefing', verb: 'Gathering', icon: 'doc' },
  compose_writing: { title: 'Writer', verb: 'Composing', icon: 'doc' },
  get_location: { title: 'Location', verb: 'Locating', icon: 'pin' },
  map_command: { title: 'Maps', verb: 'Plotting', icon: 'pin' },
  home_assistant_command: { title: 'Smart home', verb: 'Sending command', icon: 'home' },
  printer_command: { title: 'Printers', verb: 'Sending command', icon: 'printer' },
  '3d_printing': { title: 'Printers', verb: 'Preparing print', icon: 'printer' },
  control_music: { title: 'Music', verb: 'Controlling', icon: 'music' },
  get_now_playing: { title: 'Music', verb: 'Reading', icon: 'music' },
  run_shell_command: { title: 'Terminal', verb: 'Running command', icon: 'terminal' },
  computer_use: { title: 'Computer', verb: 'Working on screen', icon: 'screen' },
  jarvis_execute_task: { title: 'Computer', verb: 'Working', icon: 'screen' },
  claude_agent: { title: 'Claude', verb: 'Handing over', icon: 'code' },
  coding_agent: { title: 'Coding', verb: 'Starting', icon: 'code' },
  cad_agent: { title: '3D Model', verb: 'Designing', icon: 'printer' },
  open_terminal: { title: 'Terminal', verb: 'Opening', icon: 'terminal' },
  open_application: { title: 'Apps', verb: 'Opening', icon: 'app' },
  find_applications: { title: 'Apps', verb: 'Looking', icon: 'app' },
  run_skill: { title: 'Skills', verb: 'Running', icon: 'bolt' },
  run_automation: { title: 'Automations', verb: 'Running', icon: 'bolt' },
  remember: { title: 'Memory', verb: 'Storing', icon: 'memory' },
  recall: { title: 'Memory', verb: 'Recalling', icon: 'memory' },
  forget: { title: 'Memory', verb: 'Clearing', icon: 'memory' },
  image_generation: { title: 'Imaging', verb: 'Rendering', icon: 'image' },
  take_photo: { title: 'Camera', verb: 'Capturing', icon: 'image' },
  build_widget: { title: 'Fabricator', verb: 'Building widget', icon: 'bolt' },
};

const BY_TOOLKIT: Record<string, { title: string; icon: IconName }> = {
  gmail: { title: 'Gmail', icon: 'mail' },
  outlook: { title: 'Outlook', icon: 'mail' },
  googlecalendar: { title: 'Calendar', icon: 'calendar' },
  googledrive: { title: 'Drive', icon: 'folder' },
  googledocs: { title: 'Docs', icon: 'doc' },
  googlesheets: { title: 'Sheets', icon: 'doc' },
  notion: { title: 'Notion', icon: 'doc' },
  github: { title: 'GitHub', icon: 'code' },
  gitlab: { title: 'GitLab', icon: 'code' },
  linear: { title: 'Linear', icon: 'bolt' },
  slack: { title: 'Slack', icon: 'chat' },
  discord: { title: 'Discord', icon: 'chat' },
};

/** Same naming as the tags beside the core, for the steps shown in a typed conversation (which also lists the quiet ones). */
export function resolveToolSource(ev: ToolEvent, includeQuiet: true): Source;
export function resolveToolSource(ev: ToolEvent, includeQuiet?: boolean): Source | null;
export function resolveToolSource(ev: ToolEvent, includeQuiet = false): Source | null {
  if (QUIET.has(ev.name)) {
    return includeQuiet ? { title: ev.label || ev.name.replace(/[_-]+/g, ' '), verb: 'Updating', icon: 'bolt' } : null;
  }
  if (ev.toolkit) {
    const slug = ev.toolkit.toLowerCase().replace(/[^a-z0-9]/g, '');
    const known = BY_TOOLKIT[slug];
    return {
      title: known?.title ?? ev.toolkit.replace(/[_-]+/g, ' '),
      icon: known?.icon ?? 'plug',
      verb: 'Working',
    };
  }
  const known = BY_TOOL[ev.name];
  if (known) return known;
  // MCP tools, custom skills and anything new: name it as plainly as we can.
  return { title: ev.label || ev.name.replace(/[_-]+/g, ' '), verb: 'Running', icon: 'plug' };
}

interface Chip extends Source {
  id: string;
  startedAt: number;
  state: 'running' | 'ok' | 'failed';
}

const MIN_VISIBLE_MS = 750;

function ChipView({ chip, side, compact }: { chip: Chip; side: 'left' | 'right'; compact: boolean }) {
  const iconRef = useRef<HTMLSpanElement>(null);

  // A trickle of particles from the tag into the core while the tool runs.
  useEffect(() => {
    if (chip.state !== 'running') return;
    return fxFlow(
      () => {
        const b = iconRef.current?.getBoundingClientRect();
        return b ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : null;
      },
      () => coreCenter(),
    );
  }, [chip.state]);

  useEffect(() => {
    if (chip.state !== 'ok') return;
    const b = iconRef.current?.getBoundingClientRect();
    if (b) fxBurst({ x: b.left + b.width / 2, y: b.top + b.height / 2 }, 10, 0.7);
  }, [chip.state]);

  const tone = chip.state === 'failed' ? 'var(--jv-bad)' : chip.state === 'ok' ? 'var(--jv-ok)' : 'rgb(var(--accent-rgb))';

  return (
    <motion.div
      layout
      initial={{ opacity: 0, x: side === 'right' ? -18 : 18, scaleX: 0.6 }}
      animate={{ opacity: 1, x: 0, scaleX: 1 }}
      exit={{ opacity: 0, x: side === 'right' ? -12 : 12, transition: { duration: 0.18 } }}
      transition={{ type: 'spring', stiffness: 520, damping: 34 }}
      className={`flex items-center gap-2 ${side === 'left' ? 'flex-row-reverse' : ''}`}
      style={{ transformOrigin: side === 'right' ? 'left center' : 'right center' }}
    >
      {/* Link back to the core */}
      <span
        className="jv-tool-link"
        data-dir={side === 'right' ? 'in-left' : 'in-right'}
        data-state={chip.state}
        style={{ width: compact ? 14 : 30 }}
      />
      <span
        ref={iconRef}
        className="jv-hex grid h-8 w-9 shrink-0 place-items-center"
        style={{
          color: tone,
          background: 'linear-gradient(160deg, rgba(var(--accent-rgb),0.34), rgba(var(--accent-rgb),0.08))',
          filter: `drop-shadow(0 0 6px ${chip.state === 'running' ? 'rgba(var(--accent-rgb),0.6)' : tone})`,
        }}
      >
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          {chip.state === 'ok' ? <path d="m5 12.5 4.5 4.5L19 7.5" /> : chip.state === 'failed' ? <path d="M6 6l12 12M18 6 6 18" /> : TOOL_ICONS[chip.icon]}
        </svg>
      </span>
      <span className={`min-w-0 ${side === 'left' ? 'text-right' : ''}`}>
        <span className="jv-title block truncate text-[11.5px] font-semibold uppercase tracking-[0.16em]" style={{ color: 'var(--jv-ink)', maxWidth: 150 }}>
          {chip.title}
        </span>
        <span className="jv-readout block truncate text-[9px]" style={{ color: tone, maxWidth: compact ? 150 : 180 }}>
          {chip.state === 'running' ? chip.verb : chip.state === 'ok' ? 'Done' : 'Failed'}
        </span>
      </span>
    </motion.div>
  );
}

export function ToolActivity({ compact = false }: { compact?: boolean }) {
  const [chips, setChips] = useState<Chip[]>([]);
  const [side, setSide] = useState<'left' | 'right'>('right');
  const timers = useRef<number[]>([]);
  const staleTimers = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const later = (fn: () => void, ms: number) => { timers.current.push(window.setTimeout(fn, ms)); };
    const clearStaleTimer = (chipId: string) => {
      const existing = staleTimers.current.get(chipId);
      if (existing !== undefined) {
        window.clearTimeout(existing);
        staleTimers.current.delete(chipId);
      }
    };
    const armStaleTimer = (chipId: string) => {
      clearStaleTimer(chipId);
      const handle = window.setTimeout(() => {
        staleTimers.current.delete(chipId);
        setChips((cur) => cur.filter((c) => c.id !== chipId));
      }, 45_000);
      staleTimers.current.set(chipId, handle);
    };

    const onTool = (ev: ToolEvent) => {
      if (ev.phase === 'start') {
        const source = resolveToolSource(ev);
        if (!source) return;
        // Dock on whichever side of the core has room.
        setSide(coreCenter().x > window.innerWidth * 0.62 ? 'left' : 'right');
        corePulse(0.7);
        setChips((prev) => [...prev.slice(-2), { ...source, id: ev.id, startedAt: performance.now(), state: 'running' }]);
        return;
      }
      setChips((prev) => {
        const chip = prev.find((c) => c.id === ev.id);
        if (!chip) return prev;
        // Even an instant lookup stays long enough to be read.
        const wait = Math.max(0, MIN_VISIBLE_MS - (performance.now() - chip.startedAt));
        later(() => {
          setChips((cur) => cur.map((c) => (c.id === ev.id ? { ...c, state: ev.ok === false ? 'failed' : 'ok' } : c)));
          later(() => setChips((cur) => cur.filter((c) => c.id !== ev.id)), ev.ok === false ? 1900 : 900);
        }, wait);
        return prev;
      });
    };

    const unsubscribe = subscribeAgentActivity((event) => {
      if (event.kind === 'tool') {
        if (!event.name) return;
        onTool({
          id: event.id,
          phase: event.phase === 'end' ? 'end' : 'start',
          name: event.name,
          label: event.label,
          toolkit: event.toolkit,
          ok: event.ok,
        });
        return;
      }

      const kindMap: Record<string, { title: string; icon: IconName; verb: string }> = {
        'factory-task': { title: event.label || 'Factory', icon: 'bolt', verb: event.title || 'Running task' },
        'factory-lease': { title: 'Worker Lease', icon: 'plug', verb: event.title || 'Updated' },
        'stop-briefing': { title: 'Briefing', icon: 'doc', verb: event.title || 'Decision needed' },
        'coding-session': { title: 'Coder', icon: 'code', verb: event.title || 'Coding' },
        'server-agent': { title: event.label || 'Aletheia', icon: 'bolt', verb: event.title || 'Active' },
        'thread-update': { title: event.label || 'Thread', icon: 'chat', verb: event.title || 'New reply' },
        'todo-sync': { title: 'To-Do Sync', icon: 'doc', verb: event.title || 'Updated' },
        'memory-sync': { title: 'Obsidian', icon: 'memory', verb: event.title || 'Memory synced' },
        'cron-run': { title: 'Cron', icon: 'bolt', verb: event.title || 'Scheduled run' },
      };

      const mapped = kindMap[event.kind] ?? { title: event.label || 'Agent', icon: 'bolt' as IconName, verb: event.title || 'Working' };
      const isTerminal = event.phase === 'finished' || event.phase === 'failed' || event.phase === 'end';
      const isTransient = event.phase === 'raised' || event.phase === 'changed' || event.phase === 'step' || event.phase === 'file-changed' || event.phase === 'dispatched';
      const chipId = event.taskId ? `${event.kind}:${event.taskId}` : event.id;

      if (event.kind === 'thread-update') {
        clearStaleTimer('server-agent:spine-live');
        setChips((cur) => cur.map((c) => (c.id === 'server-agent:spine-live' ? { ...c, state: 'ok' } : c)));
        later(() => setChips((cur) => cur.filter((c) => c.id !== 'server-agent:spine-live')), 900);
      }

      setSide(coreCenter().x > window.innerWidth * 0.62 ? 'left' : 'right');
      corePulse(isTerminal ? 0.85 : 0.7);
      setChips((prev) => {
        const exists = prev.some((c) => c.id === chipId);
        if (exists) {
          return prev.map((c) => (c.id === chipId ? { ...c, verb: mapped.verb, state: isTerminal ? (event.phase === 'failed' || event.ok === false ? 'failed' : 'ok') : 'running' } : c));
        }
        return [...prev.slice(-2), { ...mapped, id: chipId, startedAt: performance.now(), state: isTerminal ? (event.phase === 'failed' || event.ok === false ? 'failed' : 'ok') : 'running' }];
      });

      if (isTerminal || isTransient) {
        clearStaleTimer(chipId);
        const ok = event.phase !== 'failed' && event.ok !== false;
        later(() => {
          setChips((cur) => cur.map((c) => (c.id === chipId ? { ...c, state: ok ? 'ok' : 'failed' } : c)));
          later(() => setChips((cur) => cur.filter((c) => c.id !== chipId)), ok ? 1100 : 2100);
        }, MIN_VISIBLE_MS);
      } else if (event.kind === 'server-agent') {
        armStaleTimer(chipId);
      }
    });
    const pending = timers.current;
    const pendingStale = staleTimers.current;
    return () => {
      unsubscribe();
      pending.forEach((t) => window.clearTimeout(t));
      pendingStale.forEach((t) => window.clearTimeout(t));
      pendingStale.clear();
    };
  }, []);

  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute z-20 flex flex-col gap-2 ${side === 'left' ? 'items-end' : 'items-start'}`}
      style={{
        top: compact ? '4%' : '16%',
        ...(side === 'right' ? { left: compact ? '92%' : '96%' } : { right: compact ? '92%' : '96%' }),
      }}
    >
      <AnimatePresence>
        {chips.map((chip) => <ChipView key={chip.id} chip={chip} side={side} compact={compact} />)}
      </AnimatePresence>
    </div>
  );
}
