import { getCachedSetting, loadServerSettings } from './serverSettings';
import { notifyError } from './notify';
import {
  addTimer, cancelTimer, getTimers,
  addReminder, cancelReminder, getReminders,
} from './timers';
import type { YouTubeCommand } from './youtube';
import { logCommand } from './errorBus';
import { matchSkillIntent, type SkillIntent } from './skillsEngine/intent';
import { CAPABILITIES, type Capability, type SkillParams, type SkillTaskResult } from './skillsEngine/types';
import {
  CONTROLLABLE_DOMAINS, HA_ENTITY_ID, resolveHaTargets, type HaStateEntity,
} from './haTargets';
import { COMPOSIO_FUNCTIONS } from './composio-tools';
import { AGENT_FUNCTIONS, startAgentTask } from './agent-tools';
import { isAbilityDisabled } from './abilities';
import { startsWithoutAsking } from './approvals';
import { resolveLocation } from './location';
import { PRESENT_FUNCTIONS } from './present-tools';
import { PROJECT_FUNCTIONS } from './project-tools';
import { CODER_FUNCTIONS } from './coder-tools';
import { CAD_FUNCTIONS } from './cad-tools';
import type { NoteOwner } from './message/bridge';
import { SCENE_FUNCTIONS } from './workshopScene';
import { HUD_FUNCTIONS } from './hud-tools';
import { PERSONAS, PRESETS, PRESET_WORDS, SET_PERSONA_EVENT, SET_THEME_EVENT, isPersonaId, isPresetId, personaOf, presetOf } from './theme';
import { MEMORY_FILE_FUNCTIONS } from './memory-file-tools';
import { ALETHEIA_FACTORY_FUNCTIONS } from './aletheia-factory-tools';
import { fetchPrinters, formatRemaining, keepPrintersWarm, matchPrinter, sendPrinterCommand, stateLabel } from './printers/client';

keepPrintersWarm();
import type { PrinterView } from './printers/types';
import { beginToolCall, labelFor, noteUserTurn, ownScreenTask } from './hudRegistry';
import { handleBuildWidget, handleShowWidget, setToolCatalogueProvider } from './widgets';

/** Paths from Settings → System — sent with shell / computer-use API calls. */
export function readToolkitOverrides(): {
  shellPathOverride?: string;
  pythonPathOverride?: string;
} {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem('jarvis_settings');
    if (!raw) return {};
    const s = JSON.parse(raw) as Record<string, unknown>;
    const shell =
      typeof s.shellPathOverride === 'string' && s.shellPathOverride.trim()
        ? s.shellPathOverride.trim()
        : undefined;
    const py =
      typeof s.pythonPathOverride === 'string' && s.pythonPathOverride.trim()
        ? s.pythonPathOverride.trim()
        : undefined;
    const out: { shellPathOverride?: string; pythonPathOverride?: string } = {};
    if (shell) out.shellPathOverride = shell;
    if (py) out.pythonPathOverride = py;
    return out;
  } catch {
    return {};
  }
}

/**
 * Which memory bucket this client writes to. Set `memoryAccountId` in Settings
 * to give each person their own memories on a shared Jarvis install; everything
 * falls back to a single `default` bucket when unset.
 */
export function getMemoryAccountId(): string {
  if (typeof window === 'undefined') return 'default';
  try {
    const raw = localStorage.getItem('jarvis_settings');
    if (raw) {
      const s = JSON.parse(raw) as Record<string, unknown>;
      if (typeof s.memoryAccountId === 'string' && s.memoryAccountId.trim()) {
        return s.memoryAccountId.trim().toLowerCase();
      }
    }
  } catch { /* fall through to default */ }
  return 'default';
}

export interface JarvisFunction {
  name: string;
  label: string;
  description: string;
  tool: {
    type: 'function';
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
  handler: (args: Record<string, unknown>) => unknown | Promise<unknown>;
  /** How long the voice service waits for this tool. Writing calls need longer than a lookup. */
  responseTimeoutSecs?: number;
  /** Only automations run this. Jarvis is never offered it, so he cannot call it on his own. */
  automationOnly?: boolean;
}

type DesktopPanelPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

function normalizeDesktopPanelPosition(value: unknown): DesktopPanelPosition | undefined {
  if (typeof value !== 'string') return undefined;
  const compact = value.toLowerCase().replace(/[\s_]+/g, '-');
  if (
    compact === 'top-left' ||
    compact === 'top-right' ||
    compact === 'bottom-left' ||
    compact === 'bottom-right'
  ) {
    return compact;
  }
  return undefined;
}

// ── Calendar event fetching ───────────────────────────────────────────────────
// Tries MCP (real event titles via OAuth) first, falls back to iCal feed.

interface CalendarEventSummary {
  title: string;
  start: string;
  allDay: boolean;
}

async function fetchUpcomingCalendarEvents(): Promise<CalendarEventSummary[]> {
  // 1. Try MCP — check if it's connected, then fetch real events
  try {
    const statusRes = await fetch('/api/mcp/dynamic');
    const status = await statusRes.json() as { connected?: boolean };
    if (status.connected) {
      const now     = new Date();
      // Start from midnight today so events earlier in the day are included
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const timeMin = startOfToday.toISOString();
      // Fetch through end of next month (covers 'this week', 'this month', etc.)
      const timeMax = new Date(now.getFullYear(), now.getMonth() + 2, 0, 23, 59, 59).toISOString();
      const res  = await fetch(`/api/mcp/calendar-events?timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&maxResults=100`);
      const data = await res.json() as { events?: CalendarEventSummary[] };
      if (res.ok && Array.isArray(data.events)) {
        return data.events;
      }
    }
  } catch { /* fall through to iCal */ }

  // 2. Fall back to iCal feed
  try {
    const icalUrl = typeof window !== 'undefined' ? localStorage.getItem('jarvis_ical_url') : null;
    if (icalUrl) {
      const res  = await fetch(`/api/ical?url=${encodeURIComponent(icalUrl)}`);
      const data = await res.json() as { events?: CalendarEventSummary[] };
      return data.events ?? [];
    }
  } catch { /* ignore */ }

  return [];
}

/**
 * Computer use used to block the voice turn until every click had finished.
 * The agent fills any 3-second silence with "Working on it, sir", and that
 * line could not play until the tool returned — so Jarvis said he was starting
 * only after the task was already done, took the gap for a failure, and ran it
 * again. The tool now returns as soon as the task has started. The outcome is
 * announced once, afterwards, and a repeat call for the same task is refused.
 */
const COMPUTER_USE_REPEAT_MS = 90_000;

interface ComputerUseJob {
  task: string;
  key: string;
}

let computerUseJob: ComputerUseJob | null = null;
let computerUseRecent: { key: string; text: string; finishedAt: number } | null = null;

function computerUseKey(task: string): string {
  return task.toLowerCase().replace(/\s+/g, ' ').trim();
}

export const COMPUTER_USE_NOTE_PREFIX = '[[jarvis-status]]';

/** Wakes the home-screen Authorize / Stop prompt so it shows without waiting for its next check. */
export const COMPUTER_GATE_EVENT = 'jarvis:computer-gate';

export function wakeComputerGate() {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(COMPUTER_GATE_EVENT));
}

/** `owner` is who started the job (noteOwner(), taken when the tool was called), so the report returns there. */
export function announceComputerUse(note: string, owner?: NoteOwner) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('jarvis:computer-use-done', { detail: { note, owner } }));
}

interface ComputerUseOptions {
  taskId?: string;
  /** The skills already tried and failed; computer use goes straight to work. */
  afterSkills?: { intent: SkillIntent; avoid: string[] };
}

function beginComputerUse(task: string, options: ComputerUseOptions = {}) {
  const key = computerUseKey(task);
  const now = Date.now();
  const taskId = options.taskId ?? newSkillTaskId();

  if (computerUseJob) {
    return {
      status: 'already_running',
      task: computerUseJob.task,
      instruction:
        `That cannot be started: "${computerUseJob.task}" is already running on the computer. ` +
        'Say nothing more about it. Do not call computer_use again.',
    };
  }

  if (computerUseRecent && computerUseRecent.key === key && now - computerUseRecent.finishedAt < COMPUTER_USE_REPEAT_MS) {
    return {
      status: 'already_finished',
      task,
      result: computerUseRecent.text,
      instruction:
        'This task already finished. Tell the user that outcome in one short sentence. ' +
        'Do not call computer_use again.',
    };
  }

  computerUseJob = { task, key };
  void finishComputerUse(task, key, taskId, options.afterSkills);
  return {
    status: 'running',
    task,
    task_id: taskId,
    instruction: startsWithoutAsking('computer')
      ? 'It has started. Tell the user in a few words that you are on it, then stop talking. Do not call computer_use again. ' +
        'When the outcome arrives it is a status note, not a failure and not a request to retry.'
      : 'Nothing happens until the user approves it on screen. Ask them in one short sentence to tap Authorize (or Deny). ' +
        'Then stop talking. Do not call computer_use again. When the outcome arrives it is a status note, not a failure and not a request to retry.',
  };
}

async function finishComputerUse(
  task: string,
  key: string,
  taskId: string,
  afterSkills?: ComputerUseOptions['afterSkills'],
) {
  const platform = typeof navigator !== 'undefined' ? navigator.platform : 'unknown';
  let ok = false;
  let text = 'The computer task failed.';
  let intent = afterSkills?.intent ?? null;
  let avoid = afterSkills?.avoid ?? [];
  /** Set when the user said no on screen, or pressed Stop: never retried another way. */
  let gated: 'declined' | 'stopped' | null = null;
  try {
    // A known single-step task goes to the Skills Engine first: no model calls,
    // and its result is checked rather than claimed.
    if (!afterSkills) {
      intent = matchSkillIntent(task);
      if (intent) {
        const skill = await requestSkill(intent.capability, intent.params, taskId);
        logSkillAttempts(skill);
        if (skill.status === 'success' || skill.status === 'unverified') {
          ok = true;
          text = skill.message;
          return;
        }
        if (!skill.fallback) {
          text = skill.message;
          return;
        }
        avoid = skill.avoid ?? [];
      }
    }

    const hint = avoid.length
      ? ` These were already tried on this computer and did not work, so do it another way: ${avoid.join('; ')}.`
      : '';
    const started = Date.now();
    await window.electron?.requestAutomationPermissions?.();
    wakeComputerGate();
    const res = await fetch('/api/computer-use', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: `[Platform: ${platform}] ${task}${hint}`, ...readToolkitOverrides() }),
    });
    const data = await res.json() as { result?: unknown; error?: unknown; trace?: unknown; declined?: boolean; stopped?: boolean };
    if (data.declined || data.stopped) {
      gated = data.stopped ? 'stopped' : 'declined';
      text = typeof data.error === 'string' ? data.error : '';
      return;
    }
    if (typeof data.error === 'string' && data.error.trim()) {
      text = data.error.trim();
    } else {
      ok = true;
      text = typeof data.result === 'string' && data.result.trim()
        ? data.result.trim()
        : 'The actions were carried out.';
      if (/may be incomplete|max turns/i.test(text)) ok = false;
    }

    if (intent) {
      const verdict = await fetch('/api/skills-engine/computer-use', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taskId,
          capability: intent.capability,
          params: intent.params,
          claimedSuccess: ok,
          durationMs: Date.now() - started,
          trace: data.trace,
          afterSkillFailure: true,
        }),
      })
        .then((r) => r.json() as Promise<{ outcome?: string; detail?: string }>)
        .catch(() => null);
      if (ok && verdict?.outcome === 'failure') {
        ok = false;
        text = `Computer use reported it was done, but checking shows otherwise: ${verdict.detail}`;
      }
    }
  } catch (err) {
    text = err instanceof Error ? err.message : String(err);
  } finally {
    if (computerUseJob?.key === key) computerUseJob = null;
    if (ok) computerUseRecent = { key, text, finishedAt: Date.now() };
    // On screen as well as spoken (A117). Not when the user said no or pressed Stop.
    else if (!gated) notifyError('Computer control did not finish', text, { service: 'the computer-control helper', level: 'warn' });
    announceComputerUse(gated
      ? `${COMPUTER_USE_NOTE_PREFIX} The computer task "${task}" did not run: ${gated === 'stopped' ? 'the user stopped it' : 'the user did not approve it'}. ` +
        'This is a system note, not the user speaking. Acknowledge it in a few words at most. Do not try it another way, do not call computer_use or jarvis_execute_task for it; ask what they would like instead only if it is natural.'
      : computerUseNote(task, ok, text));
  }
}

function computerUseNote(task: string, ok: boolean, text: string): string {
  return ok
    ? `${COMPUTER_USE_NOTE_PREFIX} The computer task "${task}" has finished. Outcome: ${text} ` +
      'This is a system note, not the user speaking. Tell the user that outcome in one short sentence. ' +
      'Do not call computer_use. Do not say you are still working on it.'
    : `${COMPUTER_USE_NOTE_PREFIX} The computer task "${task}" did not finish. Reason: ${text} ` +
      'This is a system note, not the user speaking. Do not call computer_use for it again. ' +
      'Instead call jarvis_execute_task once with the same goal, and put this reason in context so it takes a different route. ' +
      'Say in a few words that you are trying another way. If jarvis_execute_task has already been tried for this goal, tell the user it did not work and why.';
}

// ── Skills Engine (client side) ──────────────────────────────────────────────

function newSkillTaskId(): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '')
    : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `sk_${random.slice(0, 24)}`;
}

async function requestSkill(
  capability: Capability,
  params: SkillParams,
  taskId: string,
  respondWithinMs?: number,
): Promise<SkillTaskResult> {
  try {
    const res = await fetch('/api/skills-engine/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capability, params, taskId, respondWithinMs }),
    });
    const data = await res.json() as SkillTaskResult & { error?: string };
    if (!res.ok || data.error) throw new Error(data.error ?? `Skills Engine answered ${res.status}`);
    return data;
  } catch (err) {
    return {
      taskId,
      capability,
      status: 'failed',
      message: err instanceof Error ? err.message : String(err),
      tried: [],
      fallback: true,
      errorCategory: 'internal',
    };
  }
}

/** Waits for a skill task that outlived the voice tool's answer. */
async function followSkillTask(taskId: string, capability: Capability): Promise<SkillTaskResult> {
  // Longer than the engine's longest task (a launch: 50 s), so its real answer is heard.
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const data = await fetch(`/api/skills-engine/run?taskId=${encodeURIComponent(taskId)}`).then((r) => r.json()) as SkillTaskResult;
      if (data.status && data.status !== 'in_progress') return data;
    } catch {
      // Keep waiting.
    }
  }
  return { taskId, capability, status: 'failed', message: 'It took too long to confirm.', tried: [], fallback: false, errorCategory: 'timeout' };
}

function logSkillAttempts(result: SkillTaskResult) {
  for (const t of result.tried) {
    logCommand(`skill ${t.method}`, { stdout: t.detail, exitCode: t.outcome === 'failure' ? 1 : 0 }, `Skills Engine: ${result.capability}`);
  }
}

function describeSkillTask(capability: Capability, p: SkillParams): string {
  switch (capability) {
    case 'launch_app': return `Open ${p.app}`;
    case 'close_app': return `Close ${p.app}`;
    case 'focus_app': return `Switch to ${p.app} and bring its window to the front`;
    case 'arrange_windows': return `Put ${p.app} and ${p.second_app} side by side, ${p.app} on the left`;
    case 'switch_monitor': return `Move the ${p.app} window to the ${p.display ?? 'next'} display`;
    case 'open_url': return `Open ${p.url} in the web browser`;
    case 'locate_file': return `Find the file named ${p.query}`;
    case 'set_volume': return `Set the system volume to ${p.level}%`;
  }
}

/**
 * Hands a task the skills could not do to the Agent Engine, which works out
 * another way with commands and scripts and announces the outcome itself.
 * Computer use is only the stand-in when the engine cannot be started (signed
 * out, or already at its limit). Returns what the voice tool should say now.
 */
async function skillFallback(result: SkillTaskResult, params: SkillParams) {
  const task = describeSkillTask(result.capability, params);
  const tried = result.tried.map((t) => `${t.method}: ${t.outcome}${t.detail ? ` (${t.detail})` : ''}`);
  const base = { success: false, task_id: result.taskId, tried };

  if (!isAbilityDisabled('jarvis_execute_task')) {
    const context = tried.length
      ? `Jarvis's built-in procedures for this were already tried on this computer and did not work, so do it another way: ${tried.join('; ')}`
      : undefined;
    // Returns at once: this runs inside a voice tool with seconds to answer.
    const started = await startAgentTask(task, context, 0);
    if (started.ok) {
      return {
        ...base,
        status: 'agent_started',
        instruction:
          'The quick way did not work, so Jarvis is now working out another way. Say that in one short sentence and stop. ' +
          'The outcome arrives later as a status note. Do not call another tool for this.',
      };
    }
  }

  if (isAbilityDisabled('computer_use')) {
    return { ...base, status: 'failed', instruction: `It did not work: ${result.message} Tell the user in one short sentence.` };
  }
  const started = beginComputerUse(task, {
    taskId: result.taskId,
    afterSkills: { intent: { capability: result.capability, params }, avoid: result.avoid ?? [] },
  });
  return {
    ...base,
    status: 'computer_use_started',
    computer_use: started,
    instruction:
      started.status === 'running'
        ? 'The quick way did not work, so Jarvis is now doing it with computer control. Say that in one short sentence and stop. The outcome arrives later as a status note.'
        : started.instruction,
  };
}

/**
 * Runs a capability through the Skills Engine for a voice tool: answers within
 * the agent's patience, keeps checking in the background, and hands over to
 * computer use if every skill fails.
 */
async function runSkillForVoice(capability: Capability, params: SkillParams) {
  const taskId = newSkillTaskId();
  const result = await requestSkill(capability, params, taskId, 2500);
  logSkillAttempts(result);

  if (result.status === 'in_progress') {
    void followSkillTask(taskId, capability).then((final) => {
      logSkillAttempts(final);
      if (final.status === 'success' || final.status === 'unverified') return;
      if (final.status === 'needs_user') {
        announceComputerUse(
          `${COMPUTER_USE_NOTE_PREFIX} ${describeSkillTask(capability, params)} is waiting on the user: ${final.message} ` +
          'This is a system note, not the user speaking. It is not a failure. Tell the user in one short sentence.',
        );
        return;
      }
      if (final.fallback) {
        void skillFallback(final, params).then((fb) => {
          const handedOver = fb.status === 'agent_started' || ('computer_use' in fb && fb.computer_use.status === 'running');
          if (!handedOver) {
            announceComputerUse(`${COMPUTER_USE_NOTE_PREFIX} ${describeSkillTask(capability, params)} did not work: ${final.message} Tell the user in one short sentence.`);
          }
        });
        return;
      }
      announceComputerUse(
        `${COMPUTER_USE_NOTE_PREFIX} ${describeSkillTask(capability, params)} did not work: ${final.message} ` +
        'This is a system note, not the user speaking. Tell the user in one short sentence.',
      );
    });
    return { result, pending: true as const };
  }
  if ((result.status === 'failed' || result.status === 'no_skill') && result.fallback) {
    return { result, fallback: await skillFallback(result, params) };
  }
  return { result };
}

// ─────────────────────────────────────────────────────────────────────────────

export const FUNCTION_REGISTRY: JarvisFunction[] = [
  {
    name: 'get_date',
    label: 'Get Date',
    description: 'Tell Jarvis the current date when asked',
    tool: {
      type: 'function',
      name: 'get_date',
      description: 'Get the current date',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    handler: () => ({
      date: new Date().toLocaleDateString('en-US', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      }),
    }),
  },
  {
    name: 'get_time',
    label: 'Get Time',
    description: 'Tell Jarvis the current time when asked',
    tool: {
      type: 'function',
      name: 'get_time',
      description: 'Get the current local time',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    handler: () => ({
      time: new Date().toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    }),
  },
  {
    name: 'get_location',
    label: 'Get Location',
    description: "Tell Jarvis the user's current GPS location when asked",
    tool: {
      type: 'function',
      name: 'get_location',
      description: "Get the user's current geographic location (latitude and longitude)",
      parameters: { type: 'object', properties: {}, required: [] },
    },
    handler: async () => {
      // The place the user set comes first: it is what they told Jarvis, and on Windows
      // the computer has no location service to ask. The computer's own fix is used when
      // nothing is set.
      const place = await resolveLocation();
      if (place) {
        return {
          latitude: place.lat,
          longitude: place.lon,
          ...(place.label ? { place: place.label } : {}),
          source: place.source === 'saved' ? 'saved_location' : 'device',
          ...(place.source === 'saved' ? { note: 'This is the location the user set in Settings, not a live GPS fix.' } : {}),
        };
      }
      return {
        error:
          'Could not determine location. No location is set and the computer would not report one. ' +
          'Ask the user to set it in Settings, under Voice, Location.',
      };
    },
  },
  {
    name: 'get_battery_level',
    label: 'Get Battery Level',
    description: "Tell Jarvis the user's current device battery level when asked",
    tool: {
      type: 'function',
      name: 'get_battery_level',
      description: "Get the user's current device battery level and charging status",
      parameters: { type: 'object', properties: {}, required: [] },
    },
    handler: async () => {
      if (!('getBattery' in navigator)) {
        return { error: 'Battery API is not supported on this device or browser.' };
      }
      try {
        const battery = await (navigator as Navigator & {
          getBattery: () => Promise<{ level: number; charging: boolean }>;
        }).getBattery();
        return {
          level_percent: Math.round(battery.level * 100),
          charging: battery.charging,
        };
      } catch {
        return { error: 'Could not read battery status.' };
      }
    },
  },
  {
    name: 'stop_computer',
    label: 'Stop Using the Computer',
    description: 'Let Jarvis stop, by voice, whatever he is doing on the computer',
    tool: {
      type: 'function',
      name: 'stop_computer',
      description:
        'Immediately stop whatever Jarvis is doing on the computer (clicking and typing, or a background computer task), or deny one waiting for approval. ' +
        'Call it as soon as the user says stop, cancel, abort, quit it, leave it, or anything like that while something is running.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    handler: async () => {
      try {
        const res = await fetch('/api/computer-use', { method: 'DELETE' });
        const data = await res.json() as { result?: string };
        if (data.result === 'nothing') return { success: true, message: 'Nothing was running on the computer.' };
        return { success: true, message: data.result === 'declined' ? 'Denied; nothing was done.' : 'Stopped.' };
      } catch (e) {
        return { error: `Could not stop it: ${String(e)}` };
      }
    },
  },
  {
    name: 'computer_use',
    label: 'Computer Use',
    description: 'Let Jarvis click and type on your screen, for the rare task that has no faster way',
    tool: {
      type: 'function',
      name: 'computer_use',
      description:
        'Click and type on the user\'s screen. Only for when the user explicitly asks you to click, type or drive an app\'s interface by hand. ' +
        'The user has to approve it on screen every time. Never use it to fix or work around one of Jarvis\'s own features or another tool that failed. ' +
        'For everything else on the computer (opening things, files, settings, anything with several steps) use open_application, run_skill or jarvis_execute_task, which are faster and check their own work. ' +
        'It returns immediately, while the clicking and typing continue in the background. ' +
        'A result of "running" means it has started: say so in one short sentence and do not call this again. ' +
        'A result of "already_running" or "already_finished" means it is the same task: report that and do not call this again. ' +
        'The outcome arrives later on its own. That note is not a failure and not a reason to retry. ' +
        'For capturing text from web apps like Discord, instruct `computer_use` to use `record_capture` (never `Ctrl+A`/`Ctrl+C`) and verify `captured_file` is returned before claiming capture succeeded or moving to another channel.',
      parameters: {
        type: 'object',
        properties: {
          task: {
            type: 'string',
            description: 'What to do on screen and how to tell it worked, e.g. "In the Bambu Studio window, click the Slice plate button and wait for the preview".',
          },
        },
        required: ['task'],
      },
    },
    handler: (args) => {
      const task = typeof args.task === 'string' ? args.task.trim() : '';
      if (!task) return { error: 'No task provided.' };
      const own = ownScreenTask(task);
      if (own) return { error: own };
      return beginComputerUse(task);
    },
  },
  {
    name: 'xray',
    label: 'X-Ray',
    description: "Let Jarvis capture your camera and generate an X-ray scan of what it sees",
    tool: {
      type: 'function',
      name: 'xray',
      description: "Capture the user's camera and generate an X-ray image showing what's inside the object they're pointing at.",
      parameters: { type: 'object', properties: {}, required: [] },
    },
    handler: async () => {
      const XRAY_EVENT = 'jarvis:xray';

      const dispatch = (detail: object) =>
        window.dispatchEvent(new CustomEvent(XRAY_EVENT, { detail }));

      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true });

        // Grab a single frame via an offscreen canvas
        const video = document.createElement('video');
        video.srcObject = stream;
        await new Promise<void>((res) => { video.onloadedmetadata = () => res(); });
        await video.play();

        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d')!.drawImage(video, 0, 0);
        const imageBase64 = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];

        // Stop camera immediately after capture
        stream.getTracks().forEach((t) => t.stop());
        stream = null;

        // Show scanning widget with the captured camera image underneath
        dispatch({ state: 'scanning', capturedBase64: imageBase64 });

        const res = await fetch('/api/xray', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageBase64 }),
        });

        const data = await res.json();

        if (data.error) {
          dispatch({ state: 'error', error: data.error });
          return { error: data.error };
        }

        dispatch({ state: 'done', imageBase64: data.imageBase64 });
        return { result: 'X-ray scan complete. Image displayed.' };
      } catch (err) {
        if (stream) stream.getTracks().forEach((t) => t.stop());
        const msg = String(err);
        dispatch({ state: 'error', error: msg });
        return { error: msg };
      }
    },
  },
  {
    name: 'image_generation',
    label: 'Image Generation',
    description:
      'Generate or edit an image from a text prompt and show it in an HUD widget',
    tool: {
      type: 'function',
      name: 'image_generation',
      description:
        "Generate an image from the user's description and show it in an IMAGE widget. Render at low quality unless the user explicitly asks for more detail. Do not rewrite the prompt first. Use a home-screen image as reference only when the user is asking to change that image. For stickers, logos, icons and cut-outs pass transparent true.",
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'Detailed description of the image to generate.',
          },
          size: {
            type: 'string',
            enum: ['1024x1024', '1536x1024', '1024x1536', 'auto'],
            description: 'Output dimensions. Omit for 1024×1024.',
          },
          quality: {
            type: 'string',
            enum: ['low', 'medium', 'high', 'auto'],
            description: 'Omit for a fast low-quality render. Pass medium or high only when the user explicitly asks for more detail.',
          },
          transparent: {
            type: 'boolean',
            description: 'Render on a transparent background. Use for stickers, logos, icons and cut-outs.',
          },
          enhance_prompt: {
            type: 'boolean',
            description:
              'Leave false. Pass true only when the user explicitly asks for a carefully rewritten prompt.',
          },
          use_latest_home_image: {
            type: 'boolean',
            description:
              'Leave false unless the user wants the latest home-screen image used as a reference.',
          },
          reference_image_base64: {
            type: 'string',
            description:
              'Optional explicit reference image as base64 (or full data URL). If provided, this is used instead of latest home image.',
          },
        },
        required: ['prompt'],
      },
    },
    handler: async (args) => {
      const prompt = String(args.prompt ?? '').trim();
      if (!prompt) return { error: 'No prompt provided.' };

      const moduleId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `img-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

      const caption = prompt.length > 280 ? `${prompt.slice(0, 280)}…` : prompt;
      const photoContext = (
        window as Window & {
          __jarvisPhotoContext?: { latestDataUrl?: string; photos: string[] };
        }
      ).__jarvisPhotoContext;
      const explicitRef = typeof args.reference_image_base64 === 'string' ? args.reference_image_base64.trim() : '';
      const useLatest = args.use_latest_home_image === true;
      const fallbackRef = useLatest ? photoContext?.latestDataUrl : undefined;
      const referenceImageBase64 = explicitRef || fallbackRef;

      window.dispatchEvent(
        new CustomEvent('jarvis:hud', {
          detail: {
            command: 'open',
            widget: 'image',
            module_id: moduleId,
            image_loading: true,
            title: 'GENERATING…',
            image_caption: caption,
          },
        })
      );

      try {
        const res = await fetch('/api/image-generation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            size: args.size,
            quality: args.quality,
            referenceImageBase64,
            enhancePrompt: args.enhance_prompt === true,
            transparent: args.transparent === true,
          }),
        });

        const data = (await res.json()) as {
          error?: string;
          imageBase64?: string;
          optimizedPrompt?: string;
          optimizedTitle?: string | null;
          optimizerModel?: string | null;
        };

        if (data.error) {
          window.dispatchEvent(
            new CustomEvent('jarvis:hud', {
              detail: {
                command: 'set_image',
                id: moduleId,
                image_error: data.error,
              },
            })
          );
          return { error: data.error };
        }

        if (!data.imageBase64) {
          const fallback = 'No image data returned.';
          window.dispatchEvent(
            new CustomEvent('jarvis:hud', {
              detail: {
                command: 'set_image',
                id: moduleId,
                image_error: fallback,
              },
            })
          );
          return { error: fallback };
        }

        const headerSource = data.optimizedTitle?.trim() || prompt;
        const header = headerSource.length > 36 ? `${headerSource.slice(0, 36)}…` : headerSource;

        window.dispatchEvent(
          new CustomEvent('jarvis:hud', {
            detail: {
              command: 'set_image',
              id: moduleId,
              image_base64: data.imageBase64,
              title: header.toUpperCase(),
            },
          })
        );

        return {
          success: true,
          used_reference_image: !!referenceImageBase64,
          prompt_enhanced: args.enhance_prompt !== false,
          optimized_prompt: data.optimizedPrompt,
          message: referenceImageBase64
            ? 'Image generated using reference image context and displayed in the IMAGE widget on the HUD.'
            : 'Image generated and displayed in the IMAGE widget on the HUD.',
        };
      } catch (err) {
        const msg = String(err);
        window.dispatchEvent(
          new CustomEvent('jarvis:hud', {
            detail: {
              command: 'set_image',
              id: moduleId,
              image_error: msg,
            },
          })
        );
        return { error: msg };
      }
    },
  },
  {
    name: '3d_printing',
    label: '3D Printing',
    description: 'Let Jarvis find a model and send a 3D print job via Bambu Studio',
    tool: {
      type: 'function',
      name: '3d_printing',
      description: "Start a 3D print job. Use this when the user asks to print something. The user just needs to describe what they want to print.",
      parameters: {
        type: 'object',
        properties: {
          description: {
            type: 'string',
            description: 'What the user wants to print, e.g. "a command strip" or "a Batman costume"',
          },
        },
        required: ['description'],
      },
    },
    handler: async (args) => {
      const description = args.description as string;
      if (!description) return { error: 'No print description provided.' };

      const task = `${description}. Open Bambu Studio, go to the online models tab. Find a model matching the user's description. Pick a relevant one. Load the model. Check the available printers using the device tab at the top. Find one not in use. Set the printer. Slice the file, and send it to the correct printer. If you get stuck with an incompatible printer error, then select the drop down and choose the printer you selected. Do not ask follow-up questions unless the file is missing or there are zero available printers. Make reasonable choices and complete the print job. If there are multiple idle printers, choose the first idle one. Stop only after the print job has been successfully sent, or if the file cannot be found, no printer is available, or Bambu Studio blocks the job with an error that cannot be resolved.`;

      try {
        const res = await fetch('/api/computer-use', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ task, ...readToolkitOverrides() }),
        });
        return await res.json();
      } catch (err) {
        return { error: String(err) };
      }
    },
  },
  {
    name: 'open_application',
    label: 'Open Application',
    description: 'Open any installed app by name, matching what was said to the real installed name',
    tool: {
      type: 'function',
      name: 'open_application',
      description:
        'Open an application installed on this computer. ALWAYS use this to open, launch, or start an app — never run_shell_command. ' +
        'Pass the name the way the user said it; it is matched against the real installed names, so "Bamboo Studio" opens BambuStudio and "mine craft" opens Minecraft Launcher. ' +
        'The result says which app was launched, the exact command run, and its output. It returns as soon as the app starts launching, ' +
        'so say you are opening it (e.g. "Opening Minecraft Launcher") rather than that it is already open and running. ' +
        'If status is agent_started or computer_use_started, Jarvis is already working out another way: say you are on it and stop. ' +
        'Otherwise, if opened is false, tell the user the closest candidates, or call find_applications to look further. Never claim success when opened is false.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The application as the user said it, e.g. "Bambu Studio", "minecraft", "chrome".' },
        },
        required: ['name'],
      },
    },
    handler: async (args) => {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!name) return { error: 'No application name provided.' };
      const { result, pending, fallback } = await runSkillForVoice('launch_app', { app: name });
      const base = { task_id: result.taskId, query: name, app: result.appName, method: result.method };

      if (result.status === 'success') {
        if (result.noChange === 'already_open') {
          return { ...base, success: true, opened: true, verified: true, already_open: true, note: `${result.appName} was already open. Say so.` };
        }
        return { ...base, success: true, opened: true, verified: true, note: `${result.appName} is open and running.` };
      }
      if (result.status === 'unverified' || pending) {
        return {
          ...base,
          success: true,
          opened: true,
          verified: false,
          note: `${result.appName ?? name} is starting. Tell the user you are opening it; do not claim it is already open and running.`,
        };
      }
      if (fallback) return { ...base, opened: false, ...fallback };

      if (result.errorCategory === 'not_found') {
        const lookup = await fetch(`/api/apps?q=${encodeURIComponent(name)}`)
          .then((r) => r.json() as Promise<{ matches?: unknown[] }>)
          .catch(() => null);
        logCommand(`open_application "${name}"`, { error: result.message, exitCode: 1 });
        return { ...base, success: false, opened: false, reason: result.message, candidates: lookup?.matches ?? [] };
      }
      return { ...base, success: false, opened: false, reason: result.message, tried: result.tried };
    },
  },
  {
    name: 'run_skill',
    label: 'Desktop Skills',
    description: 'Close, switch to, arrange and move apps, open websites, find files and set the volume, verified',
    tool: {
      type: 'function',
      name: 'run_skill',
      description:
        'Do a common desktop task quickly and reliably, without computer use. The result says whether it was verified to have worked. ' +
        'Capabilities: close_app (app), focus_app (app; switch to / bring to front), arrange_windows (app, second_app; split screen / side by side), ' +
        'switch_monitor (app, display: "next", "primary" or a number), open_url (url), locate_file (query: part of the file name), set_volume (level 0-100). ' +
        'To open an app use open_application. For anything else, or multi-step tasks, use jarvis_execute_task. ' +
        'If status is agent_started or computer_use_started, Jarvis is already working out another way: say so and stop; the outcome arrives later. Never claim success unless success is true.',
      parameters: {
        type: 'object',
        properties: {
          capability: { type: 'string', enum: CAPABILITIES.filter((c) => c !== 'launch_app') },
          app: { type: 'string', description: 'App name as the user said it.' },
          second_app: { type: 'string', description: 'The second app, for arrange_windows (goes on the right).' },
          url: { type: 'string', description: 'Web address, e.g. "youtube.com".' },
          query: { type: 'string', description: 'Part of the file name to find.' },
          level: { type: 'number', description: 'Volume percentage, 0 to 100.' },
          display: { type: 'string', description: '"next", "primary", or a display number.' },
        },
        required: ['capability'],
      },
    },
    handler: async (args) => {
      const capability = args.capability as Capability;
      if (!(CAPABILITIES as readonly string[]).includes(capability)) return { error: 'Unknown capability.' };
      const params: SkillParams = {};
      for (const k of ['app', 'second_app', 'url', 'query', 'display'] as const) {
        if (typeof args[k] === 'string' && args[k]) params[k] = args[k] as string;
      }
      if (typeof args.level === 'number' || typeof args.level === 'string') params.level = args.level as number;

      const { result, pending, fallback } = await runSkillForVoice(capability, params);
      if (fallback) return fallback;
      if (pending) {
        return { success: true, verified: false, status: 'in_progress', task_id: result.taskId, instruction: 'It is being done now; say so briefly. You will hear if it fails.' };
      }
      return {
        success: result.status === 'success' || result.status === 'unverified',
        verified: result.status === 'success',
        status: result.status,
        ...(result.status === 'needs_user' ? { instruction: 'Not a failure. Tell the user what the app is waiting for.' } : {}),
        ...(result.noChange ? { no_change: result.noChange } : {}),
        task_id: result.taskId,
        message: result.message,
        ...(result.data ?? {}),
      };
    },
  },
  {
    name: 'find_applications',
    label: 'Find Applications',
    description: 'Look up which apps are installed and their exact names',
    tool: {
      type: 'function',
      name: 'find_applications',
      description:
        'List the applications installed on this computer, by their exact names. Use when open_application could not find a match, ' +
        'when the user asks whether something is installed, or to check an exact name. Pass query to rank installed apps against a name, ' +
        'or omit it for the full list. Works on Windows (same list as Get-StartApps plus Start-menu and desktop shortcuts) and macOS (every .app).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional name to look for, e.g. "bambu". Omit to list everything.' },
        },
      },
    },
    handler: async (args) => {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      try {
        const res = await fetch(`/api/apps?q=${encodeURIComponent(query)}&refresh=1`);
        const data = await res.json();
        const shown = query
          ? (data.matches ?? []).map((m: { name: string; score: number }) => `${m.name}  (${m.score})`).join('\n') || 'no matches'
          : `${data.total} apps installed:\n${(data.apps ?? []).join(', ')}`;
        logCommand(query ? `find_applications "${query}"` : 'find_applications', { stdout: shown, error: data.error });
        return data;
      } catch (err) {
        logCommand('find_applications', { error: String(err) });
        return { error: String(err) };
      }
    },
  },
  {
    name: 'run_shell_command',
    label: 'Shell / Terminal',
    description: 'Let Jarvis run terminal commands to manage files and control the system',
    tool: {
      type: 'function',
      name: 'run_shell_command',
      description:
        "Execute one or more shell commands on the user's computer. " +
        "Use this to manage files, run scripts, get system info, or perform any task that can be done in a terminal. " +
        "To open an app use open_application instead — it finds the real installed name for you. " +
        "On macOS commands run in zsh (e.g. 'open -a Discord'). On Windows they run in Windows PowerShell 5.1 (NOT bash and NOT PowerShell 7): " +
        "use ';' instead of '&&', use PowerShell cmdlets (Select-Object -First N, Select-String) instead of POSIX head/tail/grep, NEVER use 'Set-Content -Encoding UTF8' for Linux scripts (PS 5.1 writes a UTF-8 BOM + CRLF that breaks bash), and NEVER pass complex quoted bash loops through 'docker exec' in PowerShell (use Base64 or Invoke-RestMethod instead). " +
        "CRITICAL: NEVER use run_shell_command or 'docker exec' to inspect THEIA Kanban tasks, pods, plan.md, or Team Context Room — ALWAYS call aletheia_dispatch_factory (list, list_plans, get, get_plan, get_channel, comms) first. " +
        "The result holds the exact stdout, stderr and exitCode; quote them when the user asks what happened. " +
        "For one quick command whose result you will read out. If it fails, or the job needs several steps, hand the goal to jarvis_execute_task rather than giving up or guessing again. " +
        "Always prefer this or jarvis_execute_task over computer_use. " +
        "For an interactive window the user can type in, use open_terminal. ",
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description:
              "The shell command to run. Examples: " +
              "'open -a \"Google Chrome\"' to open Chrome on Mac, " +
              "'open -a \"Visual Studio Code\" /path/to/folder' to open a folder in VS Code, " +
              "'say \"Hello\"' to speak text on Mac, " +
              "'ls ~/Desktop' to list files, " +
              "'mkdir ~/Desktop/NewFolder' to create a folder, " +
              "'osascript -e \\'set volume output volume 50\\'' to set volume on Mac, " +
              "'osascript -e \\'tell application \"System Events\" to key code 103 using {command down, option down}\\'' to minimize all windows (show desktop) on macOS, " +
              "'powershell -command \"(New-Object -ComObject Shell.Application).MinimizeAll()\"' to minimize all windows (show desktop) on Windows, " +
              "'wmctrl -k on' to show the desktop on Linux (requires wmctrl installed).",
          },
        },
        required: ['command'],
      },
    },
    handler: async (args) => {
      const command = args.command as string;
      if (!command) return { error: 'No command provided.' };

      try {
        const res = await fetch('/api/shell', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command, ...readToolkitOverrides() }),
        });
        const data = await res.json();
        logCommand(command, data);
        return data;
      } catch (err) {
        logCommand(command, { error: String(err) });
        return { error: String(err) };
      }
    },
  },
  {
    name: 'web_search',
    label: 'Web Search',
    description: 'Let Jarvis search the web and return real-time results',
    tool: {
      type: 'function',
      name: 'web_search',
      description:
        'Search the web for current information, news, facts, or anything the user wants to look up. Returns a list of results with title, url, and snippet fields. Summarize the most relevant results in your response.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'The search query, e.g. "latest iPhone release date"',
          },
        },
        required: ['query'],
      },
    },
    handler: async (args) => {
      const query = args.query as string;
      if (!query) return { error: 'No query provided.' };
      try {
        const res = await fetch('/api/web-search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query }),
        });
        return await res.json();
      } catch (err) {
        return { error: String(err) };
      }
    },
  },
  {
    name: 'take_photo',
    label: 'Camera',
    description: "Let Jarvis take a photo with your camera and display it on screen",
    tool: {
      type: 'function',
      name: 'take_photo',
      description:
        "Take a photo using the user's camera and display it on screen. Use this when the user asks you to look at something, take a picture, capture something, or see what's in front of them. Do NOT use this for X-ray scans — use the xray function for that.",
      parameters: { type: 'object', properties: {}, required: [] },
    },
    handler: async () => {
      const dispatch = (detail: object) =>
        window.dispatchEvent(new CustomEvent('jarvis:camera', { detail }));

      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true });

        const video = document.createElement('video');
        video.srcObject = stream;
        await new Promise<void>((res) => { video.onloadedmetadata = () => res(); });
        await video.play();

        // Brief flash to indicate capture
        dispatch({ state: 'capturing' });
        await new Promise((res) => setTimeout(res, 600));

        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d')!.drawImage(video, 0, 0);
        const imageBase64 = canvas.toDataURL('image/jpeg', 0.9).split(',')[1];

        stream.getTracks().forEach((t) => t.stop());
        stream = null;

        dispatch({ state: 'done', imageBase64 });
        return { result: 'Photo captured. Describe what you see in the image.', imageBase64 };
      } catch (err) {
        if (stream) stream.getTracks().forEach((t) => t.stop());
        const msg = String(err);
        dispatch({ state: 'error', error: msg });
        return { error: msg };
      }
    },
  },
  {
    name: 'control_music',
    label: 'Music Control',
    description: 'Let Jarvis control music playback (play, pause, skip, volume)',
    tool: {
      type: 'function',
      name: 'control_music',
      description:
        "Control music playback. Works with Spotify and Apple Music on macOS. On Windows 10/11 uses the system media session (Spotify, Groove, Microsoft Edge tabs, etc.). Commands: 'playpause', 'play', 'pause', 'next', 'previous', 'volume_up', 'volume_down', 'volume' (0-100; on Windows, volume keys adjust system volume).",
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            enum: ['playpause', 'play', 'pause', 'next', 'previous', 'volume_up', 'volume_down', 'volume'],
            description: 'The playback command to execute.',
          },
          value: {
            type: 'number',
            description: 'Volume level 0-100. Only required for the "volume" command.',
          },
        },
        required: ['command'],
      },
    },
    handler: async (args) => {
      try {
        const res = await fetch('/api/music', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(args),
        });
        const data = await res.json();
        if (data.error) return { error: data.error };
        // After any control action, fire an update so the widget refreshes
        window.dispatchEvent(new CustomEvent('jarvis:music:refresh'));
        return { success: true, command: args.command };
      } catch (err) {
        return { error: String(err) };
      }
    },
  },
  {
    name: 'get_now_playing',
    label: 'Now Playing',
    description: "Let Jarvis check and display what's currently playing",
    tool: {
      type: 'function',
      name: 'get_now_playing',
      description:
        "Get the currently playing track (title, artist, album). On macOS: Spotify / Apple Music / system Now Playing. On Windows: whatever app owns the system media session (e.g. Spotify, Edge).",
      parameters: { type: 'object', properties: {}, required: [] },
    },
    handler: async () => {
      try {
        const res = await fetch('/api/music');
        const data = await res.json();
        if (data.error) return { error: data.error };
        // Open the music widget and pass it the track data
        window.dispatchEvent(new CustomEvent('jarvis:music:update', { detail: data }));
        return {
          title:     data.title,
          artist:    data.artist,
          album:     data.album,
          isPlaying: data.isPlaying,
          app:       data.app,
        };
      } catch (err) {
        return { error: String(err) };
      }
    },
  },
  {
    name: 'show_hud_text',
    label: 'HUD Text Note',
    description: 'Let Jarvis show chosen text in a TEXT NOTE widget on the HUD',
    tool: {
      type: 'function',
      name: 'show_hud_text',
      description:
        "Display a TEXT NOTE widget on the user's HUD with specific content. Use when the user asks you to write something on screen, pin notes, show a reminder, or display text visibly alongside the interface.",
      parameters: {
        type: 'object',
        properties: {
          content: {
            type: 'string',
            description: 'The full text body to show in the widget.',
          },
          title: {
            type: 'string',
            description:
              "Optional short title shown in the widget header (e.g. 'REMINDER'). If omitted, the default TEXT NOTE title is used.",
          },
        },
        required: ['content'],
      },
    },
    handler: (args) => {
      const content = args.content as string;
      if (content === undefined || content === null || String(content).trim() === '') {
        return { error: 'Provide non-empty content.' };
      }
      window.dispatchEvent(
        new CustomEvent('jarvis:hud', {
          detail: {
            command: 'open',
            widget: 'text',
            text: String(content),
            title: args.title as string | undefined,
          },
        })
      );
      return { success: true };
    },
  },
  {
    name: 'control_hud',
    label: 'HUD Control',
    description: 'Let Jarvis open, close, or reset widgets on the home screen',
    tool: {
      type: 'function',
      name: 'control_hud',
      description:
        "Control the HUD widgets displayed on the home screen. Use this when the user asks to open, close, show, hide, or manage widgets. " +
        "Commands: 'open' adds a widget, 'close' removes a built-in widget by type, 'clear' removes all widgets, 'reset' restores the default layout. " +
        "To close research panels, pictures, documents, generated widgets, or several things at once ('close the Raspberry Pi stuff', 'close those'), use manage_widgets, not this. " +
        "Widget names: 'clock', 'system', 'network', 'map', 'suit', 'music', 'text', 'pdf', 'image', 'terminal', " +
        "'agenda' (upcoming calendar events), 'todo' (today's task list), 'stocks' (market ticker), 'headlines' (rotating news), " +
        "'timer' (countdowns and reminders), 'weather-radar' (animated precipitation map), 'camera-feed' (live webcam), " +
        "'transcript' (conversation log), 'uptime' (host reachability monitor), 'orbit' (ISS tracker + sun/moon), " +
        "'calculator' (futuristic compute / arithmetic pad). " +
        "For anything not in this list — a chart, a comparison, buttons, a tracker — use show_widget (instant) or build_widget (custom code). " +
        "IMPORTANT: The 'map' widget here is a small HUD minimap overlay — it is NOT the full Jarvis Map page. " +
        "If the user asks to 'open the map', 'go to the map page', 'show the map', 'navigate on a map', or wants to fly to a location/draw a route, use map_command instead. " +
        "When opening the 'text' widget, optionally supply text_content and title. " +
        "When opening the 'pdf' widget, supply pdf_source (https URL, site path like /file.pdf, or absolute filesystem path in the desktop app).",
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            enum: ['open', 'close', 'clear', 'reset'],
            description: "The action to perform: 'open' a widget, 'close' a widget, 'clear' all widgets, or 'reset' to default layout.",
          },
          widget: {
            type: 'string',
            enum: [
              'clock', 'system', 'network', 'map', 'suit', 'music', 'text', 'pdf', 'image', 'terminal',
              'agenda', 'todo', 'stocks', 'headlines', 'timer', 'weather-radar', 'camera-feed', 'transcript', 'uptime', 'orbit', 'calculator',
            ],
            description: "The widget to open or close. Required for 'open' and 'close' commands. Ignored for 'clear' and 'reset'. Use 'terminal' to show the error terminal.",
          },
          text_content: {
            type: 'string',
            description:
              "When command is 'open' and widget is 'text', the body text to display. Omit for an empty note or when opening other widgets.",
          },
          pdf_source: {
            type: 'string',
            description:
              "When command is 'open' and widget is 'pdf', the document location: https URL, path under public (e.g. /brochure.pdf), or absolute file path (desktop app).",
          },
          title: {
            type: 'string',
            description:
              "When opening the 'text' widget, optional header title. Ignored for other widget types.",
          },
        },
        required: ['command'],
      },
    },
    handler: (args) => {
      const command = args.command as string;
      const widget = args.widget as string | undefined;
      const text_content = args.text_content as string | undefined;
      const title = args.title as string | undefined;
      const pdf_source = args.pdf_source as string | undefined;

      if ((command === 'open' || command === 'close') && !widget) {
        return { error: 'A widget name is required for open/close commands.' };
      }

      if (command === 'open' && widget === 'pdf' && !(pdf_source ?? '').trim()) {
        return { error: 'Opening the PDF widget requires pdf_source (URL or file path).' };
      }

      window.dispatchEvent(
        new CustomEvent('jarvis:hud', {
          detail: { command, widget, text: text_content, title, pdf_source },
        })
      );
      return { success: true, command, widget };
    },
  },
  {
    name: 'show_widget',
    label: 'Show Widget',
    description: 'Let Jarvis put instant charts, stats, buttons and controls on the HUD',
    tool: {
      type: 'function',
      name: 'show_widget',
      description:
        'Instantly show a ONE-OFF widget on the HUD from a JSON spec — charts, stats, gauges, lists, tables, countdowns, and interactive buttons, choice chips, toggles and sliders. ' +
        'ONLY for data you already have in hand right now (from a tool result or the conversation) or for choices/controls. Every number and line must be real — never placeholders like "Headline 1" or invented prices. ' +
        'Anything that must fetch its own data or keep updating (a tracker, monitor, feed, live prices, headlines) is NOT this tool: use build_widget. To reopen a saved custom widget use build_widget action "open". ' +
        'Speak a one-line summary; do not read the widget out. ' +
        'Call again with the same widget_id to update it in place (e.g. live progress). ' +
        'spec = {"title": str, "size"?: "sm"|"md"|"lg"|"wide"|"tall", "blocks": [block, ...]}. Blocks: ' +
        '{"type":"heading","text","subtitle"?} · {"type":"text","text","tone"?:"dim|accent|warn"} · ' +
        '{"type":"stat","label","value","unit"?,"delta"?:"+2.4%","trend"?:"up|down","size"?:"lg"} · {"type":"stats","items":[stat...]} · ' +
        '{"type":"chart","kind":"line|area|bar|hbar|donut","labels":[..],"series":[{"name","values":[numbers]}],"unit"?} · ' +
        '{"type":"gauge","label","value","max","unit"?} · {"type":"gauges","items":[gauge...]} · {"type":"progress","label","value","max"} · ' +
        '{"type":"list","items":[{"title","subtitle"?,"meta"?,"action"?}]} · {"type":"table","columns":[..],"rows":[[..]]} · ' +
        '{"type":"countdown","to":"ISO time","label"} · {"type":"image","src"} · {"type":"row","blocks":[...]} (side by side) · {"type":"divider"} · ' +
        '{"type":"buttons","items":[{"label","style"?:"primary|danger","action"}]} · {"type":"choices","prompt","options":[..],"multi"?:bool} (the pick is sent back to you as the user\'s reply) · ' +
        '{"type":"toggle","label","value":bool,"on":action,"off":action} · {"type":"slider","label","min","max","value","unit"?,"action"} ("{value}" in the action is replaced by the slider value). ' +
        'Actions: {"type":"ask","text"} (sends text to you as if the user said it) · {"type":"tool","name":"<any of your tool names>","args":{...}} · {"type":"url","url"} · {"type":"widget","name"} · {"type":"close"}.',
      parameters: {
        type: 'object',
        properties: {
          spec: {
            type: 'string',
            description: 'The widget spec as a JSON string (see the tool description).',
          },
          title: {
            type: 'string',
            description: 'Panel title, e.g. "GPU prices". Overrides spec.title.',
          },
          widget_id: {
            type: 'string',
            description: 'Optional stable id. Reuse it to update an existing generated widget instead of opening a new one.',
          },
        },
        required: ['spec'],
      },
    },
    handler: (args) => handleShowWidget(args),
  },
  {
    name: 'build_widget',
    label: 'Build Widget',
    description: 'Let Jarvis code brand-new custom HUD widgets, save them, edit them and feed them live data',
    tool: {
      type: 'function',
      name: 'build_widget',
      description:
        'Code a brand-new custom HUD widget when no built-in widget or show_widget spec can do the job — e.g. a live crypto tracker, a pomodoro timer, a room-control panel, a habit tracker, a game, a world clock, anything that needs its own logic, live data from a public API, saved settings, or Home Assistant control. ' +
        'A specialist builder writes it in 10–30 seconds; a placeholder appears immediately and you get a note when it is ready — tell the user it is on its way and keep talking. ' +
        'Built widgets are saved: use action "open" to bring one back by name, "edit" to change it, "send_data" to push live data into it, "list" to see saved ones, "close" or "delete". ' +
        'Use this — not show_widget — for anything that tracks, monitors or shows live data. Never write the widget\'s contents yourself: describe what it should do and the builder fetches the real data. ' +
        'Saved widgets are listed in your prompt; when the user asks for one of those, use "open" (creating a duplicate just reopens the saved one).',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['create', 'open', 'edit', 'send_data', 'list', 'close', 'delete'],
            description: 'create = write a new widget. open/edit/send_data/close/delete act on a saved widget named in "widget". list = report saved widgets.',
          },
          description: {
            type: 'string',
            description: 'create: a detailed brief — what it shows, where the data comes from, what the controls do, any defaults the user mentioned (symbols, city, rooms). Include the user\'s exact preferences.',
          },
          name: {
            type: 'string',
            description: 'create: short name for the widget, e.g. "Crypto Tracker".',
          },
          widget: {
            type: 'string',
            description: 'open/edit/send_data/close/delete: the saved widget\'s name.',
          },
          change: {
            type: 'string',
            description: 'edit: what to change, in plain words.',
          },
          data: {
            type: 'string',
            description: 'send_data: JSON (or text) to push into the widget\'s jarvis.onData handler.',
          },
          force_new: {
            type: 'string',
            description: 'create: "true" only when the user explicitly wants a second widget alongside a saved one with the same name.',
          },
        },
        required: ['action'],
      },
    },
    handler: (args) => handleBuildWidget(args),
  },
  {
    name: 'open_url',
    label: 'Open URL',
    description: 'Let Jarvis open a website or URL in a new browser tab',
    tool: {
      type: 'function',
      name: 'open_url',
      description: 'Open a URL in a new browser tab',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: 'The full URL to open, e.g. https://example.com',
          },
        },
        required: ['url'],
      },
    },
    handler: (args) => {
      const url = args.url as string;
      if (!url) return { error: 'No URL provided.' };
      window.open(url, '_blank', 'noopener,noreferrer');
      return { opened: url };
    },
  },
  {
    name: 'open_pdf',
    label: 'Open PDF',
    description: 'Show a PDF in the HUD document viewer (expandable); accepts a URL or file path',
    tool: {
      type: 'function',
      name: 'open_pdf',
      description:
        'Open a PDF in the on-screen HUD viewer. Use when the user wants to view, show, or display a PDF. ' +
        'source may be a full https URL, a site path served from public (e.g. /manual.pdf), or an absolute filesystem path when running the Jarvis desktop app.',
      parameters: {
        type: 'object',
        properties: {
          source: {
            type: 'string',
            description:
              'PDF location: https://… URL, /path/from/public folder, or absolute file path (e.g. /Users/me/doc.pdf or C:\\Users\\me\\doc.pdf)',
          },
          title: {
            type: 'string',
            description: 'Optional short title shown in the widget header (defaults to DOCUMENT).',
          },
        },
        required: ['source'],
      },
    },
    handler: (args) => {
      const source = args.source as string;
      if (!source?.trim()) return { error: 'No PDF source provided.' };
      window.dispatchEvent(
        new CustomEvent('jarvis:hud', {
          detail: {
            command: 'open',
            widget: 'pdf',
            pdf_source: source.trim(),
            title: args.title as string | undefined,
          },
        })
      );
      return { success: true };
    },
  },
  {
    name: 'find_datasheet',
    label: 'Find datasheet',
    description:
      'Search the web for an official manufacturer PDF datasheet and open it in the HUD viewer (no distributor API keys)',
    tool: {
      type: 'function',
      name: 'find_datasheet',
      description:
        'Find and display a component / board datasheet as a PDF. Uses public web search (DuckDuckGo HTML), ' +
        'prefers direct .pdf links on manufacturer sites (e.g. raspberrypi.com, espressif.com, ti.com, st.com, arduino.cc, revrobotics.com) ' +
        'and deprioritizes scraper mirrors. Use when the user asks for a datasheet, product brief, reference manual, or pinout PDF for a named part or dev board. ' +
        'Pass the clearest part or product string they gave (e.g. "Raspberry Pi 5", "ESP32-S3-WROOM-1").',
      parameters: {
        type: 'object',
        properties: {
          part_name: {
            type: 'string',
            description:
              'Part number, module name, or product name to look up (e.g. "Raspberry Pi 5", "Arduino Uno R4", "STM32F407").',
          },
          title: {
            type: 'string',
            description: 'Optional HUD panel title override; otherwise a default "DATASHEET — …" header is used.',
          },
        },
        required: ['part_name'],
      },
    },
    handler: async (args) => {
      const part_name = args.part_name as string;
      if (!part_name?.trim()) return { error: 'No part_name provided.' };

      try {
        const res = await fetch('/api/datasheet-search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ part_name: part_name.trim() }),
        });
        const data = (await res.json()) as {
          error?: string;
          best_url?: string | null;
          best_title?: string | null;
          best_score?: number | null;
          queries_run?: string[];
          alternatives?: { url: string; title: string; score: number }[];
        };

        if (!res.ok) {
          return {
            error: typeof data.error === 'string' ? data.error : `Datasheet search failed (HTTP ${res.status}).`,
          };
        }

        if (!data.best_url) {
          return {
            error: 'No direct PDF URL found in search results.',
            hint:
              'Try a more specific part number, or use web_search for HTML documentation pages and then open_pdf if you get a PDF link.',
            queries_run: data.queries_run,
            alternatives: data.alternatives?.slice(0, 5),
          };
        }

        const customTitle = (args.title as string | undefined)?.trim();
        const headerTitle = customTitle
          ? customTitle.toUpperCase()
          : `DATASHEET — ${part_name.trim().toUpperCase()}`;

        window.dispatchEvent(
          new CustomEvent('jarvis:hud', {
            detail: {
              command: 'open',
              widget: 'pdf',
              pdf_source: data.best_url,
              title: headerTitle,
            },
          })
        );

        return {
          success: true,
          opened_url: data.best_url,
          title: data.best_title,
          score: data.best_score,
          alternatives: data.alternatives?.slice(0, 4),
        };
      } catch (err) {
        return { error: String(err) };
      }
    },
  },
  {
    name: 'desktop_mode',
    label: 'Desktop Mode',
    description: 'Turn Jarvis into a floating transparent desktop logo, move it between screen corners, or restore the full app',
    tool: {
      type: 'function',
      name: 'desktop_mode',
      description:
        'Control Jarvis desktop / hover / transparent / floating panel mode. ' +
        'Use this when the user says "desktop mode", "transparent mode", "hover mode", "floating panel", "stay on top", "move to the top right corner", or "go back to full app". ' +
        'It is also how Jarvis gets out of the way: "minimize", "minimise the app", "hide", "get out of the way" or "shrink down" all mean action "enable". Never use navigate_to_page round-display for these. ' +
        'In desktop mode only the Jarvis logo remains visible, stays above other apps, and clicking it toggles mute. ' +
        'For corner-only requests, set action="move" and position to the requested corner.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['enable', 'disable', 'move'],
            description: 'enable = enter transparent desktop mode. disable = restore full Jarvis app. move = move Jarvis logo to another corner.',
          },
          position: {
            type: 'string',
            enum: ['top-left', 'top-right', 'bottom-left', 'bottom-right'],
            description: 'Target corner for the Jarvis logo. Defaults to bottom-right when enabling desktop mode.',
          },
        },
        required: ['action'],
      },
    },
    handler: (args) => {
      const action = args.action as string;
      const position = normalizeDesktopPanelPosition(args.position) ?? 'bottom-right';

      if (!['enable', 'disable', 'move'].includes(action)) {
        return { error: 'Invalid desktop mode action.' };
      }

      window.dispatchEvent(
        new CustomEvent('jarvis:desktop-mode', {
          detail: {
            action,
            position,
          },
        })
      );

      if (action === 'disable') {
        window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'home' } }));
      }

      const messages: Record<string, string> = {
        enable: `Desktop mode enabled. Jarvis is floating in the ${position} corner.`,
        disable: 'Desktop mode disabled. Restored full Jarvis app.',
        move: `Jarvis panel moved to the ${position} corner.`,
      };

      return { success: true, action, position, message: messages[action] };
    },
  },
  {
    name: 'jarvis_disconnect',
    label: 'Disconnect / Mute',
    description: 'End the current Jarvis session (equivalent to clicking the logo / pressing disconnect)',
    tool: {
      type: 'function',
      name: 'jarvis_disconnect',
      description:
        'Immediately end the current Jarvis voice session and go silent. ' +
        'Call this when the user says anything like "mute", "stop listening", "end call", "go to sleep", "disconnect", "shut up", "be quiet", "that\'s enough", or similar. ' +
        'Do NOT call navigate_to_page first — just call this.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    handler: async () => {
      // Dispatch the disconnect event — JarvisAssistant will call disconnect()
      // after a short delay so this result can be sent back first.
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('jarvis:self-disconnect'));
      }
      return { success: true, message: 'Disconnecting…' };
    },
  },
  {
    name: 'navigate_to_page',
    label: 'Navigate to Page',
    description: 'Switch Jarvis to a different view — e.g. open the live news feed and stock ticker',
    tool: {
      type: 'function',
      name: 'navigate_to_page',
      description:
        'Navigate Jarvis to a different page. Use for "home", "news", "calendar", "home-assistant", "3d-printers", "music", "manufacturing", "cnc", "social", "audio-test", "automations", "youtube", "devices", or "round-display". ' +
        '"news" opens the live news feed with streaming video and market data. ' +
        '"calendar" opens the calendar and task planner. ' +
        '"home-assistant" opens the smart home control panel for lights, switches, climate, and more. ' +
        '"3d-printers" opens the 3D printer dashboard to monitor and control the user\'s printers (Bambu Lab, Creality, Elegoo, Klipper). To show one printer\'s camera use printer_command with command "camera" instead. ' +
        '"music" opens the full-screen music player with the spinning record visualization. ' +
        '"manufacturing" opens the fabrication bay where the user drags a 3D component onto a printer, laser, or CNC machine to build it. Use when the user mentions manufacturing, fabrication, or building a part. ' +
        '"cnc" opens the CNC page, a 3D preview of an NC toolpath that can be dragged onto the Carvera Air or the Z1. When the user names an NC file, pass it in "file" (for example file "ArcReactor" for the ArcReactor NC in Downloads). ' +
        '"social" opens the Social Command dashboard — four embedded browsers (Instagram, TikTok, Facebook, YouTube) plus an AI comment-reply engine. Use when the user mentions social media, comment replies, Instagram, TikTok, Facebook, or YouTube dashboard. ' +
        '"audio-test" opens the Audio Lab — type text for Jarvis to speak in his own voice and save it as an audio file. Use when the user wants to test voice, generate speech, or export audio. ' +
        '"automations" opens the Automations page — if the user says X, Jarvis says Y and can run any of his functions. Use when the user mentions automations, scripted replies, or planned responses. ' +
        '"devices" opens the Devices page, where Jarvis Speakers are set up over USB, tested, and turned on or off. ' +
        '"round-display" switches the whole app to a full-screen circular visualizer for a physical round screen. Only when the user literally says "round display" or "round screen"; never to minimise, hide or make room (that is desktop_mode). ' +
        '"home" returns to the main Jarvis home screen. ' +
        'NEVER use this for map or location requests — use map_command instead.',
      parameters: {
        type: 'object',
        properties: {
          page: {
            type: 'string',
            enum: ['home', 'news', 'calendar', 'home-assistant', '3d-printers', 'music', 'manufacturing', 'cnc', 'social', 'audio-test', 'automations', 'round-display', 'youtube', 'devices', 'skills', 'projects', 'message', 'memory'],
            description: '"home" = main Jarvis view. "news" = live news + stocks feed. "calendar" = calendar and daily task planner. "home-assistant" = smart home control panel. "3d-printers" = 3D printer dashboard (Bambu Lab, Creality, Elegoo, Klipper). "music" = full-screen music player. "manufacturing" = fabrication bay for building 3D components on printers/lasers/CNC. "cnc" = NC toolpath preview for the Carvera Air and Z1. "social" = Social Command dashboard with Instagram/TikTok/Facebook/YouTube browsers and AI comment replies. "audio-test" = Audio Lab for typing speech scripts, previewing in the Jarvis voice, and saving audio files. "automations" = if-I-say-X-then-Y rules that can speak and run Jarvis functions. "round-display" = full-screen circular visualizer for round displays. "youtube" = the YouTube page (search and watch videos; to play or search something specific use youtube_command). "devices" = Jarvis Speakers: set up, test, turn on or off. "projects" = the shelf of project folders (to open a specific project use project_command). "message" = the Message page, where the user types to you instead of talking and reads your replies; their past typed conversations are listed there. "memory" = the files and facts Jarvis keeps, with search and management.',
          },
          file: {
            type: 'string',
            description: 'Only with page "cnc". The NC file to preview, in the user\'s words, such as "ArcReactor".',
          },
        },
        required: ['page'],
      },
    },
    handler: async (args) => {
      const page = args.page as string;
      if (!page) return { error: 'No page specified.' };
      const ncFile = page === 'cnc' && typeof args.file === 'string' ? args.file.trim() : '';
      window.dispatchEvent(new CustomEvent('jarvis:navigate', {
        detail: { page, ...(ncFile ? { ncFile } : {}) },
      }));

      if (page === 'news') {
        try {
          const res = await fetch('/api/news-headlines');
          const data = (await res.json()) as { items?: { title: string }[] };
          const headlines = (data.items ?? []).slice(0, 8).map((h) => h.title);
          return {
            success: true,
            navigated_to: page,
            top_headlines: headlines,
            instruction:
              'The news page is now open. Briefly summarize these top headlines to the user in 2–3 concise sentences. Do not list them individually — give a fluid summary of what is happening in the world right now.',
          };
        } catch {
          return {
            success: true,
            navigated_to: page,
            instruction: 'The news page is open. Let the user know you have opened the news feed.',
          };
        }
      }

      if (page === 'calendar') {
        try {
          const localTasksRaw = typeof window !== 'undefined' ? localStorage.getItem('jarvis_calendar_tasks') : null;
          const localTasks = localTasksRaw ? JSON.parse(localTasksRaw) as Record<string, { text: string; time?: string; done: boolean }[]> : {};

          // Collect upcoming 7 days of local tasks
          const upcoming: string[] = [];
          for (let i = 0; i < 7; i++) {
            const d = new Date(); d.setDate(d.getDate() + i);
            const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
            const dayLabel = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
            const dayTasks = (localTasks[key] ?? []).filter(t => !t.done);
            if (dayTasks.length > 0) {
              upcoming.push(`${dayLabel}: ${dayTasks.map(t => (t.time ? `${t.time} ${t.text}` : t.text)).join(', ')}`);
            }
          }

          // Try MCP first for real Google Calendar events, fall back to iCal
          const gcalEvents = await fetchUpcomingCalendarEvents();
          const now = new Date();
          const weekLater = new Date(); weekLater.setDate(weekLater.getDate() + 7);
          const gcalUpcoming = gcalEvents
            .filter(ev => { const d = new Date(ev.start); return d >= now && d <= weekLater; })
            .slice(0, 10)
            .map(ev => {
              const d = new Date(ev.start);
              const label = ev.allDay
                ? d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })
                : d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }) + ' at ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
              return `${label}: ${ev.title}`;
            });
          upcoming.push(...gcalUpcoming);

          if (upcoming.length > 0) {
            return {
              success: true,
              navigated_to: page,
              upcoming_schedule: upcoming.join('\n'),
              instruction: 'The calendar page is now open. Briefly tell the user what is coming up on their schedule in the next few days in a natural, conversational way. Be concise.',
            };
          }
        } catch { /* fall through */ }
        return {
          success: true,
          navigated_to: page,
          instruction: 'The calendar page is open. Let the user know their calendar is ready and ask if they need to add anything.',
        };
      }

      if (page === 'home-assistant') {
        try {
          let haUrl   = getCachedSetting('jarvis_ha_url');
          let haToken = getCachedSetting('jarvis_ha_token');
          if (!haUrl || !haToken) {
            const s = await loadServerSettings();
            haUrl   = s.jarvis_ha_url   ?? '';
            haToken = s.jarvis_ha_token ?? '';
          }
          if (haUrl && haToken) {
            const res = await fetch(`/api/home-assistant?url=${encodeURIComponent(haUrl)}&token=${encodeURIComponent(haToken)}&path=/api/states`);
            if (res.ok) {
              const states = await res.json() as Array<{ entity_id: string; state: string; attributes: { friendly_name?: string } }>;
              const on  = states.filter((e) => e.state === 'on').length;
              const all = states.length;
              return {
                success: true,
                navigated_to: page,
                devices_on: on,
                devices_total: all,
                instruction: `The Home Assistant page is open. ${on} of ${all} devices are currently on. Briefly let the user know their smart home is ready and mention a few key stats.`,
              };
            }
          }
        } catch { /* fall through */ }
        return {
          success: true,
          navigated_to: page,
          instruction: 'The Home Assistant page is open. Ask the user to connect their Home Assistant server if they haven\'t yet.',
        };
      }

      if (page === '3d-printers') {
        try {
          const printers = await fetchPrinters();
          if (printers.length) {
            const active = printers.filter((p) => p.state === 'printing' || p.state === 'paused');
            const summary = printers.map((p) => {
              const pct = p.progress !== undefined ? ` — ${Math.round(p.progress)}%` : '';
              const job = p.job ? ` printing "${p.job}"` : '';
              return `${p.name}: ${stateLabel(p)}${pct}${job}`;
            }).join(', ');
            return {
              success: true,
              navigated_to: page,
              printers: summary,
              active_count: active.length,
              instruction: `The 3D Printer dashboard is now open. You have ${printers.length} printer${printers.length !== 1 ? 's' : ''}. ${active.length > 0 ? `${active.length} ${active.length === 1 ? 'is' : 'are'} currently printing. ` : 'None are currently printing. '}Status: ${summary}. Give the user a brief natural summary.`,
            };
          }
        } catch { /* fall through */ }
        return {
          success: true,
          navigated_to: page,
          instruction: 'The 3D Printer dashboard is open. No printers are connected yet: the user can connect a Bambu Lab account or scan their network for Creality, Elegoo and Klipper printers there.',
        };
      }

      if (page === 'music') {
        try {
          const res  = await fetch('/api/music');
          const data = await res.json() as { title?: string; artist?: string; isPlaying?: boolean; error?: string };
          if (!data.error && data.title) {
            return {
              success: true,
              navigated_to: page,
              now_playing: { title: data.title, artist: data.artist, playing: data.isPlaying },
              instruction: `The music page is now open — the spinning record visualizer is showing. ${data.isPlaying ? `Currently playing "${data.title}" by ${data.artist}. Let the user know what's on.` : `Nothing is playing right now. Let the user know the music player is open.`}`,
            };
          }
        } catch { /* fall through */ }
        return {
          success: true,
          navigated_to: page,
          instruction: 'The music player is now open. Let the user know.',
        };
      }

      if (page === 'cnc') {
        const named = typeof args.file === 'string' ? args.file.trim() : '';
        if (!named) {
          return {
            success: true,
            navigated_to: page,
            instruction: 'The CNC page is open. Ask which NC file to preview. The user can also pick one on the page.',
          };
        }
        try {
          const res = await fetch(`/api/cnc?meta=1&q=${encodeURIComponent(named)}`);
          const data = await res.json() as { name?: string; error?: string; seconds?: number | null };
          if (!res.ok) {
            return {
              success: false,
              navigated_to: page,
              error: data.error ?? 'NC file not found.',
              instruction: 'The CNC page is open, but that NC file was not found. Tell the user, and do not invent a path.',
            };
          }
          const minutes = data.seconds ? Math.max(1, Math.round(data.seconds / 60)) : null;
          return {
            success: true,
            navigated_to: page,
            nc_file: data.name ?? named,
            instruction: `The CNC page is showing the ${data.name ?? named} toolpath${minutes ? `, about ${minutes} minutes` : ''}. Tell the user they can spin it and drag it onto the Carvera Air or the Z1.`,
          };
        } catch {
          return {
            success: true,
            navigated_to: page,
            instruction: 'The CNC page is open. If the toolpath is not on screen, say the file could not be loaded.',
          };
        }
      }

      if (page === 'audio-test') {
        return {
          success: true,
          navigated_to: page,
          instruction:
            'The Audio Lab is open. The user can type a script, hear it in the Jarvis voice, and save it as an audio file. Briefly confirm the lab is ready.',
        };
      }

      return { success: true, navigated_to: page };
    },
  },
  {
    name: 'open_3d_model',
    label: 'Open 3D Model',
    description: 'Display a 3D model in the center of the round display',
    tool: {
      type: 'function',
      name: 'open_3d_model',
      description:
        'Open and display a 3D model (GLTF/GLB) in the center of the Jarvis round display. ' +
        'The model will spin and fill the inner circle with the name displayed beneath it. ' +
        'Use when the user asks to "show", "open", "display", or "load" a 3D model by name. ' +
        'Call navigate_to_page with "round-display" first if not already there.',
      parameters: {
        type: 'object',
        properties: {
          model_name: {
            type: 'string',
            description: 'The filename of the model in the /models/ folder, without extension (e.g. "Dum-E" for Dum-E.gltf).',
          },
          display_name: {
            type: 'string',
            description: 'The human-readable name to display on screen. Defaults to model_name if not provided.',
          },
        },
        required: ['model_name'],
      },
    },
    handler: async (args) => {
      const requested = (args.model_name as string ?? '').trim();
      const displayName = ((args.display_name as string | undefined) ?? requested).trim();
      if (!requested) return { error: 'No model name specified.' };

      // Fetch available models from the server
      let available: { file: string; name: string }[] = [];
      try {
        const res = await fetch('/api/list-models');
        const data = await res.json() as { models: { file: string; name: string }[] };
        available = data.models;
      } catch { /* swallow */ }

      if (available.length === 0) {
        return { error: 'No 3D models found in the models folder.' };
      }

      // Fuzzy match: case-insensitive substring search
      const match = available.find(
        m => m.name.toLowerCase() === requested.toLowerCase()
      ) ?? available.find(
        m => m.name.toLowerCase().includes(requested.toLowerCase()) ||
             requested.toLowerCase().includes(m.name.toLowerCase())
      );

      if (!match) {
        return {
          error: `No model matching "${requested}" found.`,
          available_models: available.map(m => m.name),
          instruction: `Tell the user the model "${requested}" was not found and list the available models: ${available.map(m => m.name).join(', ')}.`,
        };
      }

      window.dispatchEvent(new CustomEvent('jarvis:open-model', {
        detail: { path: `/models/${match.file}`, name: displayName || match.name },
      }));

      return {
        success: true,
        model: match.name,
        instruction: `The 3D model "${displayName || match.name}" is now displayed, spinning. Briefly acknowledge it.`,
      };
    },
  },
  {
    name: 'map_command',
    label: 'Map Control',
    description: 'Control the Jarvis map — fly to locations, add markers, draw glowing routes',
    tool: {
      type: 'function',
      name: 'map_command',
      description:
        'Open the Jarvis Map page and fly to / interact with any location. ' +
        'This is the ONLY function for ANYTHING map or location related. ALWAYS call this — never navigate_to_page or control_hud — when the user says things like: ' +
        '"navigate to X", "show me X", "go to X", "take me to X", "pull up X on the map", "where is X", "open the map", "fly to X", "zoom in on X", "find X", "search for X nearby". ' +
        'For any location request use command=fly_to with location set to the place name. ' +
        'Examples: "navigate to Tokyo" → fly_to, location="Tokyo". "show me Paris" → fly_to, location="Paris". ' +
        '"where am I?" → show_user_location. "route from Chicago to Detroit" → draw_route. "find coffee nearby" → search_nearby.',
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            enum: [
              'fly_to',
              'fly_to_coordinates',
              'add_marker',
              'show_user_location',
              'draw_route',
              'clear_markers',
              'search_nearby',
            ],
            description:
              'fly_to: fly to a named location. ' +
              'fly_to_coordinates: fly to lat/lng. ' +
              'add_marker: pin a labeled marker. ' +
              'show_user_location: fly to and mark the user\'s GPS position. ' +
              'draw_route: draw a glowing driving route between two places. ' +
              'clear_markers: remove all markers and routes. ' +
              'search_nearby: search for a type of place near a location.',
          },
          location: {
            type: 'string',
            description: 'City, address, or place name (for fly_to and search_nearby).',
          },
          lat: { type: 'number', description: 'Latitude (for fly_to_coordinates and add_marker).' },
          lng: { type: 'number', description: 'Longitude (for fly_to_coordinates and add_marker).' },
          zoom: { type: 'number', description: 'Map zoom level 1–20 (optional, defaults to 13).' },
          label: { type: 'string', description: 'Marker label text (for add_marker).' },
          description: { type: 'string', description: 'Optional marker subtitle (for add_marker).' },
          start: { type: 'string', description: 'Route start location name (for draw_route).' },
          end: { type: 'string', description: 'Route end location name (for draw_route).' },
          query: { type: 'string', description: 'What to search for nearby, e.g. "coffee" (for search_nearby).' },
        },
        required: ['command'],
      },
    },
    handler: (args) => {
      const command = args.command as string;

      // Embed the map command in the navigate event so page.tsx can pass it as
      // a prop to MapPage — no setTimeout race condition.
      window.dispatchEvent(new CustomEvent('jarvis:navigate', {
        detail: { page: 'map', mapCommand: { type: command, ...args } },
      }));

      const desc: Record<string, string> = {
        fly_to: `Flying to "${args.location ?? ''}" on the map.`,
        fly_to_coordinates: `Flying to coordinates ${args.lat}, ${args.lng}.`,
        add_marker: `Marking "${args.label ?? ''}" on the map.`,
        show_user_location: 'Locating you on the map.',
        draw_route: `Drawing route from "${args.start ?? ''}" to "${args.end ?? ''}".`,
        clear_markers: 'Clearing all markers.',
        search_nearby: `Searching for "${args.query ?? ''}" near "${args.location ?? ''}".`,
      };

      return { success: true, message: desc[command] ?? `Map command "${command}" sent.` };
    },
  },
  {
    name: 'youtube_command',
    label: 'YouTube',
    description: 'Search YouTube and play, pause, resume, or stop videos on the Jarvis YouTube page',
    tool: {
      type: 'function',
      name: 'youtube_command',
      description:
        'Open the Jarvis YouTube page and control it. Use whenever the user wants to watch, play, find, or search for a video on YouTube ' +
        '("play lofi on YouTube", "show me videos about sourdough", "put on the latest MKBHD video", "pause the video"). ' +
        'play: plays the top result for `query`, or the exact video for `url`. search: shows results for `query` without playing. ' +
        'pause / resume / stop: control the video already playing. ' +
        'For music the user wants in the background without video, prefer the music functions if they are connected.',
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            enum: ['play', 'search', 'open_research', 'open_discord', 'pull_transcript', 'pause', 'resume', 'stop'],
          },
          query: {
            type: 'string',
            description: 'What to search YouTube for, written the way you would type it into YouTube (for play and search).',
          },
          url: {
            type: 'string',
            description: 'A specific YouTube link or video id to play or pull transcript for, if the user gave one.',
          },
        },
        required: ['command'],
      },
    },
    handler: (args) => {
      const command = args.command as YouTubeCommand['type'];
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      const url = typeof args.url === 'string' ? args.url.trim() : '';

      let youtubeCommand: YouTubeCommand;
      if (command === 'search') {
        if (!query) return { error: 'search needs a query.' };
        youtubeCommand = { type: 'search', query };
      } else if (command === 'play') {
        youtubeCommand = { type: 'play', query: query || undefined, url: url || undefined };
      } else if (command === 'open_research' || command === 'open_discord') {
        youtubeCommand = { type: command };
      } else if (command === 'pull_transcript') {
        youtubeCommand = { type: 'pull_transcript', videoId: url || undefined };
      } else if (command === 'pause' || command === 'resume' || command === 'stop') {
        youtubeCommand = { type: command };
      } else {
        return { error: `Unknown YouTube command "${String(args.command)}".` };
      }

      window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'youtube', youtubeCommand } }));

      const messages: Record<YouTubeCommand['type'], string> = {
        play: query ? `Playing the top YouTube result for "${query}".` : url ? 'Playing that video.' : 'Resuming the video.',
        search: `Showing YouTube results for "${query}".`,
        open_research: 'Opening your YouTube Research playlist.',
        open_discord: 'Opening the Discord Frontier research panel.',
        pull_transcript: 'Pulling transcript into Debby research.',
        pause: 'Paused.',
        resume: 'Resumed.',
        stop: 'Stopped the video.',
      };
      return { success: true, message: messages[command] };
    },
  },
  {
    name: 'research_ingest_clipboard',
    label: 'Ingest Clipboard or Capture to Research',
    description: 'Read copied Discord/article text from clipboard or latest computer_use capture file and compile an AI_PROPOSED Debby research directive',
    tool: {
      type: 'function',
      name: 'research_ingest_clipboard',
      description:
        'Compiles an AI_PROPOSED Debby research directive in THEIA-Vault/Sources/discord/ from either the current clipboard or a saved computer_use capture file. ' +
        'Works even when the HUD window is unfocused: pass `fromLatestCapture: true` (or `captureFile`) after `computer_use` completes, or omit both to try clipboard first with automatic fallback to the latest capture file.',
      parameters: {
        type: 'object',
        properties: {
          channelName: { type: 'string', description: 'Optional Discord channel or thread name.' },
          topic: { type: 'string', description: 'Optional topic title for the compiled directive.' },
          captureFile: { type: 'string', description: 'Optional capture-*.txt filename or path inside ~/.aletheia/computer-use-captures.' },
          fromLatestCapture: { type: 'boolean', description: 'Set true to ingest the newest computer_use capture-*.txt file directly without clipboard focus.' },
        },
      },
    },
    handler: async (args) => {
      try {
        const captureFile = typeof args.captureFile === 'string' && args.captureFile.trim() ? args.captureFile.trim() : undefined;
        const fromLatestCapture = args.fromLatestCapture === true;
        let clip = '';
        if (!captureFile && !fromLatestCapture) {
          try {
            clip = (await navigator.clipboard.readText()) || '';
          } catch {
            clip = '';
          }
        }
        const payload: Record<string, unknown> = {
          action: 'import',
          channelName: typeof args.channelName === 'string' ? args.channelName : undefined,
          topic: typeof args.topic === 'string' ? args.topic : undefined,
        };
        if (captureFile) {
          payload.captureFile = captureFile;
        } else if (fromLatestCapture || !clip.trim()) {
          payload.fromLatestCapture = true;
        } else {
          payload.text = clip;
        }
        const res = await fetch('/api/aletheia/research/discord', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          parsedCount?: number;
          directive?: { fileName?: string };
          error?: string;
        };
        if (!res.ok || !data.ok) {
          return { error: data.error || 'Could not ingest Discord capture/clipboard text.' };
        }
        return {
          success: true,
          message: `Ingested ${data.parsedCount ?? 0} message(s) as AI_PROPOSED directive ${data.directive?.fileName ?? ''}.`,
        };
      } catch (err) {
        return { error: err instanceof Error ? err.message : 'Discord ingest failed.' };
      }
    },
  },
  {
    name: 'calendar_command',
    label: 'Calendar',
    description: 'Open the Jarvis calendar and manage tasks — add, complete, or list tasks for any day',
    tool: {
      type: 'function',
      name: 'calendar_command',
      description:
        'Open the Jarvis Calendar page and manage tasks or answer questions about the schedule. ' +
        'Use for ANY calendar or schedule question: viewing upcoming events, adding tasks, marking things done, or checking availability. ' +
        'Examples: "add a meeting at 3pm tomorrow" → add_task. "what do I have today?" → list_tasks. "what\'s on my schedule this week?" → get_upcoming. "am I free Friday?" → get_upcoming. "mark gym as done" → complete_task.',
      parameters: {
        type: 'object',
        properties: {
          show_page: { type: 'boolean', description: 'Also switch to the Calendar page so the user can see it. Default true. Set false to just answer without leaving the current screen, e.g. for a quick check-in or when you are acting on your own rather than on a request.' },
          command: {
            type: 'string',
            enum: ['add_task', 'complete_task', 'delete_event', 'list_tasks', 'clear_tasks', 'go_to_date', 'get_upcoming'],
            description:
              'add_task: add a new task/event to a day. ' +
              'complete_task: mark a LOCAL task done by text match. ' +
              'delete_event: permanently delete a Google Calendar event by title — use this when the user says "remove", "delete", or "cancel" an event. ' +
              'list_tasks: get full schedule for a specific day (local tasks + Google events). ' +
              'get_upcoming: get all events for the next 7 days — use this to answer questions like "what do I have this week?" or "am I free on Thursday?". ' +
              'clear_tasks: remove all local tasks for a day. ' +
              'go_to_date: navigate the calendar view to a specific date.',
          },
          date: {
            type: 'string',
            description: 'ISO date string YYYY-MM-DD. Omit for today.',
          },
          text: {
            type: 'string',
            description: 'Task text to add, or partial text to match when completing.',
          },
          time: {
            type: 'string',
            description: 'Optional time label for the task, e.g. "3:00 PM".',
          },
        },
        required: ['command'],
      },
    },
    handler: async (args) => {
      const command = args.command as string;

      // Navigate to calendar page, unless the call asks not to.
      if (args.show_page !== false && args.show_page !== 'false') {
        window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'calendar' } }));
      }

      // Helper: build a combined schedule for a date key
      const getScheduleForKey = async (dateKey: string): Promise<string> => {
        const lines: string[] = [];
        // Local tasks
        try {
          const store = JSON.parse(localStorage.getItem('jarvis_calendar_tasks') ?? '{}') as Record<string, { text: string; time?: string; done: boolean }[]>;
          const tasks = (store[dateKey] ?? []);
          for (const t of tasks) lines.push(`${t.time ? t.time + ' — ' : ''}${t.text}${t.done ? ' (done)' : ''}`);
        } catch { /* ignore */ }
        // Google Calendar events: try MCP first, fall back to iCal
        try {
          const allEvents = await fetchUpcomingCalendarEvents();
          for (const ev of allEvents.filter(e => e.start.slice(0, 10) === dateKey)) {
            const time = ev.allDay ? 'All day' : new Date(ev.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
            lines.push(`${time} — ${ev.title} (Google)`);
          }
        } catch { /* ignore */ }
        return lines.join('\n');
      };

      if (command === 'list_tasks') {
        const key = (args.date as string) ?? new Date().toISOString().split('T')[0];
        const schedule = await getScheduleForKey(key);
        if (!schedule) return { success: true, instruction: 'There is nothing scheduled for that day.' };
        return {
          success: true,
          schedule,
          instruction: `Read out this schedule naturally and conversationally: ${schedule}`,
        };
      }

      if (command === 'get_upcoming') {
        // Return next 7 days for Jarvis to answer any question
        const upcoming: string[] = [];
        for (let i = 0; i < 7; i++) {
          const d = new Date(); d.setDate(d.getDate() + i);
          const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
          const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
          const sched = await getScheduleForKey(key);
          if (sched) upcoming.push(`${label}:\n${sched}`);
        }
        const summary = upcoming.length ? upcoming.join('\n\n') : 'Nothing scheduled in the next 7 days.';
        return { success: true, upcoming: summary, instruction: `Answer the user's question using this schedule data:\n${summary}` };
      }

      // add_task: create in Google Calendar when MCP is connected, else local
      if (command === 'add_task') {
        try {
          const mcpStatus = await fetch('/api/mcp/dynamic');
          const mcpData = await mcpStatus.json() as { connected?: boolean };
          if (mcpData.connected) {
            const res = await fetch('/api/mcp/create-event', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                summary:     args.text  as string,
                date:        args.date  as string | undefined,
                time:        args.time  as string | undefined,
                description: args.description as string | undefined,
              }),
            });
            const data = await res.json() as { success?: boolean; error?: string; optimistic?: { id: string; title: string; start: string; end: string; allDay: boolean; location: string; description: string } };
            if (res.ok && data.success) {
              const targetDate = (data.optimistic?.start ?? (args.date as string | undefined) ?? new Date().toISOString().slice(0, 10)).slice(0, 10);
              // Navigate immediately
              window.dispatchEvent(new CustomEvent('jarvis:calendar', { detail: { type: 'go_to_date', date: targetDate } }));
              // Optimistic insert — appears in the UI right away, no waiting
              if (data.optimistic) {
                window.dispatchEvent(new CustomEvent('jarvis:calendar', { detail: { type: 'add_mcp_event', event: data.optimistic } }));
              }
              // Background refresh to replace the optimistic placeholder with real GCal data
              setTimeout(() => {
                window.dispatchEvent(new CustomEvent('jarvis:calendar', { detail: { type: 'refresh_ical' } }));
              }, 4000);
              const dateLabel = args.date ? ` on ${args.date}` : ' for today';
              const timeLabel = args.time ? ` at ${args.time}` : '';
              return { success: true, message: `Added "${args.text}"${dateLabel}${timeLabel} to Google Calendar.` };
            }
            // MCP failed — fall through to local
          }
        } catch { /* fall through to local */ }

        // Fallback: add locally
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('jarvis:calendar', {
            detail: { type: 'add_task', ...args },
          }));
        }, 400);
        return { success: true, message: `Added "${args.text ?? ''}"${args.date ? ` on ${args.date}` : ' for today'} (saved locally).` };
      }

      // delete_event: remove a Google Calendar event by title match
      if (command === 'delete_event') {
        try {
          const mcpStatus = await fetch('/api/mcp/dynamic');
          const mcpData = await mcpStatus.json() as { connected?: boolean };
          if (mcpData.connected) {
            const res = await fetch('/api/mcp/delete-event', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                text:       args.text as string,
                date:       args.date as string | undefined,
                calendarId: 'primary',
              }),
            });
            const data = await res.json() as { success?: boolean; deletedId?: string; deletedTitle?: string; error?: string };
            if (res.ok && data.success) {
              // Optimistic removal — remove matching events from UI immediately
              window.dispatchEvent(new CustomEvent('jarvis:calendar', {
                detail: { type: 'remove_mcp_event', text: args.text, eventId: data.deletedId },
              }));
              // Navigate to the relevant date so user sees the removal
              if (args.date) {
                window.dispatchEvent(new CustomEvent('jarvis:calendar', { detail: { type: 'go_to_date', date: args.date } }));
              }
              // Safety refresh — CalendarPage also re-fetches immediately on
              // remove_mcp_event, but this catches any edge cases.
              setTimeout(() => {
                window.dispatchEvent(new CustomEvent('jarvis:calendar', { detail: { type: 'refresh_ical' } }));
              }, 4000);
              return { success: true, message: `Deleted "${data.deletedTitle ?? args.text}" from Google Calendar.` };
            }
            return { success: false, message: data.error ?? `Could not find an event matching "${args.text}".` };
          }
        } catch { /* fall through */ }
        return { success: false, message: 'Google Calendar is not connected. Cannot delete event.' };
      }

      // For all other commands (complete, clear, go_to_date), dispatch to CalendarPage
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('jarvis:calendar', {
          detail: { type: command, ...args },
        }));
      }, 400);

      const desc: Record<string, string> = {
        complete_task: `Marked "${args.text ?? ''}" as done.`,
        clear_tasks:   `Cleared all tasks${args.date ? ` for ${args.date}` : ' for today'}.`,
        go_to_date:    `Navigated calendar to ${args.date ?? 'today'}.`,
      };
      return { success: true, message: desc[command] ?? 'Calendar updated.' };
    },
  },
  {
    name: 'home_assistant_command',
    label: 'Smart Home',
    description: 'Control Home Assistant smart home devices — lights, switches, climate, fans, locks, and more',
    tool: {
      type: 'function',
      name: 'home_assistant_command',
      description:
        'Control smart home devices and read sensors via Home Assistant. ' +
        'IMPORTANT TV/MEDIA RULES: When the user says "put on Netflix", "switch to HDMI 1", "play Hulu", "change the input", or anything about what is playing on the TV — ALWAYS use select_source with the source name. Do NOT ask for clarification about which TV if only one TV/media_player exists — just use it automatically. ' +
        'IMPORTANT LIGHTS RULE: The lights in this home are smart plugs in the switch domain with friendly names "Light 1", "Light 2", "Light 3", "Light 4". When the user says "turn on the lights", "turn off all lights", "dim the lights", etc. — pass friendly_name="the lights" (or domain="light"). The system finds the switch entities. Do NOT say you cannot find the lights. ' +
        'NAME RESOLUTION: Always pass the words the user said as friendly_name ("Light 1", "the lights", "bedroom fan"). The system looks up the real entity id on this same call. Do NOT invent an entity_id, do NOT put a spoken name in entity_id, and do NOT call list_devices before turning a device on or off. ' +
        'For lights, switches, fans: use turn_on/turn_off/toggle. ' +
        'For brightness: set_brightness. For temperature: set_temperature. ' +
        'For listing devices or reading sensors: list_devices. ' +
        'Examples: "put on Netflix" → select_source, source="Netflix". "turn off the lights" → turn_off, friendly_name="the lights". "turn off light 2" → turn_off, friendly_name="Light 2".',
      parameters: {
        type: 'object',
        properties: {
          show_page: { type: 'boolean', description: 'Also switch to the Home Assistant page so the user can see it. Default true. Set false to just answer without leaving the current screen, e.g. for a quick check-in or when you are acting on your own rather than on a request.' },
          command: {
            type: 'string',
            enum: ['turn_on', 'turn_off', 'toggle', 'set_brightness', 'set_temperature', 'select_source', 'list_devices'],
            description:
              'turn_on / turn_off / toggle: control a device on/off. ' +
              'set_brightness: set light brightness (0-100%). ' +
              'set_temperature: set climate target temperature. ' +
              'select_source: REQUIRED for any TV input/app change — "put on Netflix", "switch to HDMI 1", "change to Hulu" etc. Auto-finds the TV if no entity specified. ' +
              'list_devices: get all available entities and their current states.',
          },
          entity_id: {
            type: 'string',
            description: 'Exact Home Assistant entity id, such as switch.light_1, and only when a previous tool result already returned that exact id. Never put a spoken name like "Light 1" or "the lights" here. Omit this on a normal control command and use friendly_name instead.',
          },
          friendly_name: {
            type: 'string',
            description: 'The device name the user said. Always set this for control commands: "Light 1", "Light 2", "the lights", "bedroom fan". The system resolves it to an entity id. Do not call list_devices first.',
          },
          brightness: {
            type: 'number',
            description: 'Brightness percentage 0-100 for set_brightness command.',
          },
          temperature: {
            type: 'number',
            description: 'Target temperature (in the unit configured in HA) for set_temperature.',
          },
          source: {
            type: 'string',
            description: 'REQUIRED for select_source. The exact input or app name: "Netflix", "Hulu", "Disney+", "HDMI 1", "HDMI 2", "YouTube", etc. Use the name as the user said it.',
          },
          domain: {
            type: 'string',
            description: 'HA domain to filter list_devices or scope a broad command: "light", "switch", "climate", "fan", "cover", "media_player", "lock", "sensor", "binary_sensor", "automation", "script".',
          },
        },
        required: ['command'],
      },
    },
    handler: async (args) => {
      const command      = args.command      as string;
      const entityId     = args.entity_id    as string | undefined;
      const friendlyName = args.friendly_name as string | undefined;
      const brightness   = args.brightness   as number | undefined;
      const temperature  = args.temperature  as number | undefined;
      const source       = args.source       as string | undefined;
      const domain       = args.domain       as string | undefined;

      // Use getCachedSetting (cache → localStorage). If both are empty the server
      // settings cache is cold — load it now so mobile/tablet clients work too.
      let haUrl   = getCachedSetting('jarvis_ha_url');
      let haToken = getCachedSetting('jarvis_ha_token');
      if (!haUrl || !haToken) {
        const s = await loadServerSettings();
        haUrl   = s.jarvis_ha_url   ?? '';
        haToken = s.jarvis_ha_token ?? '';
      }

      if (!haUrl || !haToken) {
        return { success: false, message: 'Home Assistant is not configured. Navigate to the Home Assistant page and connect first.' };
      }

      // Automations pass quiet so a 7am schedule doesn't pull the user onto this page.
      const quiet = args.quiet === true || args.quiet === 'true' || args.show_page === false || args.show_page === 'false';
      if (command !== 'list_devices' && !quiet) {
        window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'home-assistant' } }));
      }

      // list_devices: return all entity states
      if (command === 'list_devices') {
        try {
          const res = await fetch(`/api/home-assistant?url=${encodeURIComponent(haUrl)}&token=${encodeURIComponent(haToken)}&path=/api/states`);
          if (!res.ok) return { success: false, message: 'Could not fetch device list from Home Assistant.' };
          const states = await res.json() as Array<{ entity_id: string; state: string; attributes: { friendly_name?: string; unit_of_measurement?: string } }>;
          const filterDomain = domain?.toLowerCase();
          const relevant = states.filter((e) => {
            if (filterDomain) return e.entity_id.startsWith(filterDomain + '.');
            return ['light','switch','climate','fan','cover','media_player','lock','automation','script','sensor','binary_sensor'].some((d) => e.entity_id.startsWith(d + '.'));
          });
          const summary = relevant.map((e) => {
            const name = e.attributes.friendly_name ?? e.entity_id;
            const unit = e.attributes.unit_of_measurement ? ` ${e.attributes.unit_of_measurement}` : '';
            return `${name} (${e.entity_id}): ${e.state}${unit}`;
          }).join('\n');
          return {
            success: true,
            devices: summary,
            instruction: `Here are the smart home devices and their states:\n${summary}\n\nRead a brief natural summary of the key devices and their current states.`,
          };
        } catch (e) {
          return { success: false, message: `Failed to list devices: ${String(e)}` };
        }
      }

      // Resolve names ("Light 1", "the lights") to real entity ids before calling HA.
      // A spoken name stuffed into entity_id used to be sent as-is and rejected.
      let states: HaStateEntity[] | null = null;
      try {
        const res = await fetch(`/api/home-assistant?url=${encodeURIComponent(haUrl)}&token=${encodeURIComponent(haToken)}&path=/api/states`);
        if (res.ok) states = await res.json() as HaStateEntity[];
      } catch { /* fall through */ }

      let targets: HaStateEntity[] = states
        ? resolveHaTargets(states, entityId, friendlyName, command === 'select_source' ? undefined : domain)
        : [];

      if (command === 'select_source' && targets.length === 0 && !entityId && !friendlyName && states) {
        const tvs = states.filter((e) => e.entity_id.startsWith('media_player.'));
        if (tvs.length === 1) {
          targets = tvs;
        } else if (tvs.length > 1) {
          const names = tvs.map((e) => e.attributes.friendly_name ?? e.entity_id).join(', ');
          return { success: false, message: `Multiple TVs found: ${names}. Which one should I switch to ${source}?` };
        } else {
          return { success: false, message: 'No TV or media player found in Home Assistant.' };
        }
      }

      if (targets.length === 0 && entityId && HA_ENTITY_ID.test(entityId.trim().toLowerCase()) && !states) {
        targets = [{ entity_id: entityId.trim(), state: 'unknown', attributes: {} }];
      }

      if (targets.length === 0) {
        const wanted = friendlyName || entityId || domain || 'that device';
        const hint = (states ?? [])
          .filter((e) => CONTROLLABLE_DOMAINS.has(e.entity_id.split('.')[0]))
          .slice(0, 40)
          .map((e) => `${e.attributes.friendly_name ?? e.entity_id} = ${e.entity_id}`)
          .join('; ');
        return {
          success: false,
          message: hint
            ? `Could not find "${wanted}". Devices: ${hint}. Retry this command now with entity_id set to the exact id.`
            : `Could not find a device matching "${wanted}".`,
        };
      }

      const service = command === 'set_brightness' ? 'turn_on' : command;
      const results: Array<{ label: string; ok: boolean; error?: string }> = [];

      for (const target of targets) {
        const entityDomain = target.entity_id.split('.')[0];
        const serviceData: Record<string, unknown> = { entity_id: target.entity_id };
        if (command === 'set_brightness') serviceData.brightness = Math.round(((brightness ?? 100) / 100) * 255);
        if (command === 'set_temperature') serviceData.temperature = temperature;
        if (command === 'select_source') serviceData.source = source;
        const label = target.attributes.friendly_name ?? target.entity_id;
        try {
          const res = await fetch('/api/home-assistant', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: haUrl, token: haToken, domain: entityDomain, service, serviceData }),
          });
          if (!res.ok) {
            const err = await res.json().catch(() => ({})) as { error?: string };
            results.push({ label, ok: false, error: err.error ?? `HA returned ${res.status}` });
            continue;
          }
          window.dispatchEvent(new CustomEvent('jarvis:home-assistant', {
            detail: { entityId: target.entity_id, domain: entityDomain, service, serviceData },
          }));
          results.push({ label, ok: true });
        } catch (e) {
          results.push({ label, ok: false, error: String(e) });
        }
      }

      const okOnes = results.filter((r) => r.ok);
      if (okOnes.length === 0) {
        return { success: false, message: results.map((r) => `${r.label}: ${r.error ?? 'failed'}`).join('; ') };
      }
      const names = okOnes.map((r) => r.label).join(', ');
      const resultMsg = command === 'set_brightness'
        ? `Set ${names} brightness to ${brightness ?? 100}%.`
        : command === 'set_temperature'
        ? `Set ${names} temperature to ${temperature}°.`
        : command === 'select_source'
        ? `Switched ${names} input to ${source}.`
        : `${command === 'turn_on' ? 'Turned on' : command === 'turn_off' ? 'Turned off' : 'Toggled'} ${names}.`;
      const failed = results.filter((r) => !r.ok).map((r) => r.label);
      return {
        success: true,
        message: failed.length ? `${resultMsg} Failed: ${failed.join(', ')}.` : resultMsg,
      };
    },
  },
  {
    name: 'printer_command',
    label: '3D Printers',
    description: 'Check 3D printers, pause or stop a print, and show a printer camera live',
    tool: {
      type: 'function',
      name: 'printer_command',
      description:
        'Query and control the user\'s 3D printers: Bambu Lab printers on their Bambu account, and Creality, Elegoo and Klipper printers added from their network. ' +
        'Use "status" for the current state of every printer (progress, time left, temperatures, current job). ' +
        'Use "pause", "resume", or "stop" to control an active print. ' +
        'Use "camera" to put a printer\'s live camera on the home screen as a widget, when the user asks to see, watch, look at or show a printer or its camera; pass printer_name. For every printer at once ("open all the cameras") make ONE call with printer_name "all"; never one call per printer. ' +
        'Examples: "what are my printers doing?" → status. "pause the print" → pause. "show me the camera on the H2D" → camera, printer_name "H2D". "let me watch the Creality" → camera, printer_name "Creality".',
      parameters: {
        type: 'object',
        properties: {
          show_page: { type: 'boolean', description: 'For status, pause, resume and stop: also switch to the 3D Printers page so the user can see it. Default true. Set false to just answer without leaving the current screen, e.g. for a quick check-in or when you are acting on your own rather than on a request. Ignored for "camera".' },
          command: {
            type: 'string',
            enum: ['status', 'pause', 'resume', 'stop', 'camera'],
            description: '"status" = every printer\'s state and job. "pause"/"resume"/"stop" = control an active print. "camera" = show a printer\'s live camera as a widget.',
          },
          printer_name: {
            type: 'string',
            description: 'The printer, as the user said it: its name, model or brand ("H2D", "X1 Carbon", "Creality", "Centauri"), or "all" with "camera" for every printer\'s camera. Needed for "camera" when there is more than one printer. Optional for pause/resume/stop: if omitted and only one printer is active, that one is used.',
          },
        },
        required: ['command'],
      },
    },
    handler: async (args) => {
      const command     = args.command      as string;
      const printerName = args.printer_name as string | undefined;

      let printers: PrinterView[];
      try {
        printers = await fetchPrinters();
      } catch (e) {
        return { success: false, message: `Could not read the printers: ${String(e)}` };
      }

      if (command === 'camera') {
        if (!printers.length) {
          window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: '3d-printers' } }));
          return { success: false, message: 'No printers are connected yet. The 3D Printers page is open so the user can connect a Bambu account or add a printer from their network.' };
        }
        const openCamera = (p: PrinterView) => window.dispatchEvent(new CustomEvent('jarvis:hud', {
          detail: { command: 'open', widget: 'printer-camera', title: p.name, widget_config: { printer_id: p.id, printer_name: p.name } },
        }));

        if (/^(all|every|everything|all printers|all of them)$/i.test((printerName ?? '').trim())) {
          // Every printer gets its widget. One whose camera is not ready keeps
          // trying by itself and says why on the widget, so nothing is held back here.
          const waiting = printers.filter((p) => p.camera === 'none');
          window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'home' } }));
          printers.forEach(openCamera);
          return {
            success: true,
            opened: printers.map((p) => p.name),
            not_showing_yet: waiting.map((p) => ({ printer: p.name, why: p.cameraNote ?? 'No camera found yet.' })),
            instruction: `All ${printers.length} printer cameras are now on the home screen. Say so in a few words${waiting.length ? `. ${waiting.length === 1 ? 'One is' : `${waiting.length} are`} not showing a picture yet (${waiting.map((p) => p.name).join(', ')}); mention that in a phrase, and that each widget says why and will start by itself when it can` : ''}. You cannot see the pictures yourself; do not describe what they show.`,
          };
        }

        const target = matchPrinter(printers, printerName);
        if (!target) {
          return {
            success: false,
            message: printerName ? `No printer matches "${printerName}".` : 'Which printer?',
            printers: printers.map((p) => p.name),
            instruction: 'Ask the user which printer they mean, naming the ones available. Do not open anything else.',
          };
        }
        window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'home' } }));
        openCamera(target);
        if (target.camera === 'none') {
          return {
            success: true,
            printer: target.name,
            picture: 'not showing yet',
            why: target.cameraNote ?? 'No camera found yet.',
            instruction: `The camera widget for ${target.name} is on the home screen but has no picture yet. Tell the user why in one sentence, using "why", and that it will start by itself when it can. Do not use the computer or another tool to try another way.`,
          };
        }
        return {
          success: true,
          printer: target.name,
          state: stateLabel(target),
          instruction: `The live camera for ${target.name} is now on the home screen. Say so in a few words${target.state === 'printing' && target.progress !== undefined ? `, and mention it is ${Math.round(target.progress)}% through ${target.job ? `"${target.job}"` : 'its print'}` : ''}. You cannot see the picture yourself; do not describe what it shows.`,
        };
      }

      // Show the printer page alongside the answer, unless the call asks not to.
      if (args.show_page !== false && args.show_page !== 'false') {
        window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: '3d-printers' } }));
      }

      if (command === 'status') {
        if (!printers.length) {
          return {
            success: true,
            message: 'No printers are connected.',
            instruction: 'Tell the user no printers are connected yet, and that they can connect a Bambu account or scan their network for other printers on the 3D Printers page.',
          };
        }
        const summaries = printers.map((p) => {
          const lines: string[] = [`${p.name}${p.model && p.model !== p.name ? ` (${p.model})` : ''}: ${stateLabel(p)}`];
          if (p.job) lines.push(`  Job: ${p.job}`);
          if (p.progress !== undefined) lines.push(`  Progress: ${Math.round(p.progress)}%`);
          const left = formatRemaining(p.remainingSecs);
          if (left) lines.push(`  Time remaining: ${left}`);
          if (p.nozzle !== undefined) lines.push(`  Nozzle: ${Math.round(p.nozzle)}°C / ${Math.round(p.nozzleTarget ?? 0)}°C target`);
          if (p.bed !== undefined) lines.push(`  Bed: ${Math.round(p.bed)}°C / ${Math.round(p.bedTarget ?? 0)}°C target`);
          if (p.chamber !== undefined) lines.push(`  Chamber: ${Math.round(p.chamber)}°C`);
          return lines.join('\n');
        });
        const active = printers.filter((p) => p.state === 'printing' || p.state === 'paused');
        return {
          success: true,
          printer_count: printers.length,
          active_count: active.length,
          details: summaries.join('\n\n'),
          instruction: `Here is the current status of the 3D printers:\n\n${summaries.join('\n\n')}\n\nGive the user a clear, natural voice summary. Mention what is printing, how far along it is, and any key temperatures. Keep it concise.`,
        };
      }

      // pause / resume / stop: find the printer it is meant for.
      const candidates = printers.filter((p) => p.controllable && (command === 'resume' ? p.state === 'paused' : p.state === 'printing' || p.state === 'paused'));
      const target = (printerName ? matchPrinter(candidates, printerName) : null) ?? (candidates.length === 1 || !printerName ? candidates[0] : undefined);
      if (!target) {
        return { success: false, message: `No active printer found to ${command}.`, instruction: `Tell the user there is no printer currently ${command === 'resume' ? 'paused' : 'printing'} that can be ${command === 'stop' ? 'stopped' : `${command}d`}.` };
      }

      const error = await sendPrinterCommand(target.id, command as 'pause' | 'resume' | 'stop');
      if (error) return { success: false, printer: target.name, message: error };
      return {
        success: true,
        printer: target.name,
        command,
        instruction: `Successfully sent "${command}" to ${target.name}. Confirm to the user that the print has been ${command === 'pause' ? 'paused' : command === 'resume' ? 'resumed' : 'stopped'}.`,
      };
    },
  },
  {
    name: 'add_home_widget',
    label: 'Home Dashboard Widget',
    description: 'Add or remove a live widget on the Jarvis home dashboard',
    tool: {
      type: 'function',
      name: 'add_home_widget',
      description:
        'Add or remove a live widget on the Jarvis home screen dashboard. ' +
        'Use "add" to place a widget, "remove" to close it. ' +
        'Widget types: ' +
        '"tv" = TV remote control panel. ' +
        '"printer" = 3D printer live status card. ' +
        '"printer-camera" = one 3D printer\'s live camera (pass printer_name). ' +
        '"agent-tasks" = the tracker showing the progress of coding and 3D model tasks. ' +
        '"agent-team" = live THEIA specialist roster, pod DAG pipeline, Quick Wins Feature Map, and inter-agent communication feed. ' +
        '"executive-brief" = Executive Brief pre-accept decision triage card that distills dense multi-topic messages into Must-Knows and checkable Accept/Hold/Question actions with 1-click dispatch to Agent Teams. ' +
        '"kurzgesagt-studio" = in-harness Kurzgesagt Studio video player & frame-accurate director review console with voice/text transport, AI frame inspection, and 1-click Remotion revision/re-render. ' +
        '"weather-home" = current weather conditions. ' +
        '"weather-radar" = animated precipitation radar map. ' +
        '"agenda" = upcoming calendar events. ' +
        '"todo" = today\'s task list. ' +
        '"stocks" = live market ticker (optionally pass symbols like "AAPL,TSLA"). ' +
        '"headlines" = rotating world news headlines. ' +
        '"timer" = active countdowns and reminders. ' +
        '"camera-feed" = live webcam view. ' +
        '"transcript" = live conversation log. ' +
        '"uptime" = host reachability monitor (optionally pass hosts like "192.168.1.1:80,github.com:443"). ' +
        '"orbit" = ISS tracker with sunrise/sunset and moon phase. ' +
        '"calculator" = futuristic arithmetic / compute pad. ' +
        '"ha-device" = Home Assistant device card showing multiple devices. ' +
        '"ha-toggle" = a single bare glowing power button for ONE specific device. ' +
        'IMPORTANT — when adding an "ha-toggle": ALWAYS call home_assistant_command with command=list_devices FIRST to get the real entity IDs and friendly names. Then pass entity_ids=[the exact entity_id] and label=the short human name (e.g. "Light 2") to add_home_widget. This ensures the correct device is targeted and the button shows a clean label. ' +
        'Examples: "add a button for Light 1" → 1) list_devices to find "switch.light_1", 2) ha-toggle, entity_ids=["switch.light_1"], label="Light 1". ' +
        '"add my lights to the dashboard" → ha-device, domain=light. ' +
        '"remove the weather widget" → weather-home, action=remove.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['add', 'remove'],
            description: '"add" opens the widget on the home screen. "remove" closes it.',
          },
          widget_type: {
            type: 'string',
            enum: [
              'tv', 'printer', 'printer-camera', 'weather-home', 'weather-radar', 'agenda', 'todo', 'stocks', 'headlines',
              'timer', 'camera-feed', 'jarvis-trace', 'uptime', 'orbit', 'calculator', 'ha-device', 'ha-toggle', 'agent-tasks', 'agent-team', 'executive-brief', 'kurzgesagt-studio',
            ],
            description: 'Which widget to add or remove. Use "jarvis-trace" for the live Jarvis Trace panel (conversation transcript, tool calls, and shell calls). Use "ha-toggle" for a single glowing power button for one specific device.',
          },
          title: {
            type: 'string',
            description: 'Optional custom title for the widget header (e.g. "Living Room TV", "X1 Carbon").',
          },
          printer_name: {
            type: 'string',
            description: 'For widget_type=printer or printer-camera: the printer name to display (e.g. "X1 Carbon", "A1 Mini"). Leave empty on "printer" to show all printers.',
          },
          domain: {
            type: 'string',
            description: 'For widget_type=ha-device: HA domain to filter devices (e.g. "light", "switch", "climate"). Use "light" for lights — the system automatically includes smart plugs named "Light 1-4" even though they are in the switch domain.',
          },
          entity_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'For widget_type=ha-device: specific entity IDs to show (e.g. ["light.living_room", "switch.fan"]).',
          },
          name_filter: {
            type: 'string',
            description: 'For widget_type=ha-device or ha-toggle: fuzzy name filter. For ha-toggle prefer entity_ids after calling list_devices.',
          },
          label: {
            type: 'string',
            description: 'For widget_type=ha-toggle: short display name shown under the power button (e.g. "Light 2"). Always set this to the clean human name.',
          },
          symbols: {
            type: 'string',
            description: 'For widget_type=stocks: comma-separated ticker symbols to track, e.g. "AAPL,TSLA,BTC-USD". Omit for a sensible default list.',
          },
          hosts: {
            type: 'string',
            description: 'For widget_type=uptime: comma-separated host:port targets to monitor, e.g. "192.168.1.1:80,github.com:443". Omit for defaults.',
          },
        },
        required: ['action', 'widget_type'],
      },
    },
    handler: async (args) => {
      const action      = args.action      as string;
      const rawWidgetType = args.widget_type as string;
      const widgetType = (rawWidgetType === 'jarvis-trace' || rawWidgetType === 'trace' || rawWidgetType === 'transcript')
        ? 'terminal'
        : rawWidgetType;
      const title       = args.title       as string | undefined;
      const printerName = args.printer_name as string | undefined;
      const domain      = args.domain      as string | undefined;
      const nameFilter  = args.name_filter as string | undefined;
      const label       = args.label       as string | undefined;

      // entity_ids may be a proper array or a comma-separated string, depending on the voice service
      const rawEntityIds = args.entity_ids;
      const resolvedEntityIds: string[] | undefined =
        Array.isArray(rawEntityIds) ? rawEntityIds :
        typeof rawEntityIds === 'string' && rawEntityIds.trim()
          ? rawEntityIds.split(',').map(s => s.trim()).filter(Boolean)
          : undefined;

      const widgetConfig: Record<string, unknown> = {};
      if (printerName)              widgetConfig.printer_name = printerName;
      if (domain)                   widgetConfig.domain = domain;
      if (resolvedEntityIds?.length) widgetConfig.entity_ids = resolvedEntityIds;
      if (nameFilter)               widgetConfig.name = nameFilter;
      if (label)                    widgetConfig.label = label;
      if (typeof args.symbols === 'string' && args.symbols.trim()) widgetConfig.symbols = args.symbols.trim();
      if (typeof args.hosts === 'string' && args.hosts.trim())     widgetConfig.hosts = args.hosts.trim();

      if (action === 'add') {
        window.dispatchEvent(new CustomEvent('jarvis:hud', {
          detail: {
            command: 'open',
            widget: widgetType,
            title: title ?? undefined,
            widget_config: Object.keys(widgetConfig).length > 0 ? widgetConfig : undefined,
          },
        }));

        const widgetNames: Record<string, string> = {
          'tv': 'TV Control', 'printer': 'Printer Status', 'printer-camera': 'Printer Camera',
          'weather-home': 'Weather', 'ha-device': 'Device Controls', 'ha-toggle': 'Power Button',
          'weather-radar': 'Weather Radar', 'agenda': 'Agenda', 'todo': 'Tasks', 'stocks': 'Markets',
          'headlines': 'Headlines', 'timer': 'Timers', 'camera-feed': 'Camera Feed',
          'terminal': 'Jarvis Trace', 'jarvis-trace': 'Jarvis Trace', 'uptime': 'Host Monitor', 'orbit': 'Orbital Tracker',
          'calculator': 'Compute', 'agent-tasks': 'Agent Tasks', 'agent-team': 'Agent Team', 'executive-brief': 'Executive Brief', 'kurzgesagt-studio': 'Kurzgesagt Studio',
        };
        const label = title ?? widgetNames[widgetType] ?? widgetType;
        return {
          success: true,
          instruction: `Added the "${label}" widget to your home dashboard. Let the user know it's now visible on the home screen.`,
        };
      }

      if (action === 'remove') {
        window.dispatchEvent(new CustomEvent('jarvis:hud', {
          detail: { command: 'close', widget: widgetType },
        }));
        return {
          success: true,
          instruction: `Removed the ${widgetType} widget from the dashboard. Confirm to the user.`,
        };
      }

      return { success: false, message: 'Unknown action' };
    },
  },
  {
    name: 'studio_player_command',
    label: 'Kurzgesagt Studio Player',
    description: 'Play, pause, stop, rewind, seek, jump scenes, or record/auto-analyze director notes on the in-harness Kurzgesagt Studio video player',
    responseTimeoutSecs: 30,
    tool: {
      type: 'function',
      name: 'studio_player_command',
      description:
        'Control the in-harness Kurzgesagt Studio video player and director review console. ' +
        'Call this whenever the user asks to play, pause, stop, rewind X seconds, fast-forward X seconds, seek to a timestamp, step frames, jump to a scene, change playback speed, ' +
        'record a director note at the paused frame ("add_note"), or asks you to autonomously inspect the current paused frame and make a note for them ("auto_note").',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'play',
              'pause',
              'stop',
              'toggle',
              'rewind',
              'fast_forward',
              'seek',
              'step_frames',
              'jump_scene',
              'set_speed',
              'add_note',
              'auto_note',
            ],
            description: 'Transport or director-note action to perform on the Kurzgesagt Studio player.',
          },
          seconds: {
            type: 'number',
            description: 'Seconds to rewind, fast-forward, or seek to (for rewind, fast_forward, seek).',
          },
          frames: {
            type: 'number',
            description: 'Signed frame offset for step_frames (e.g. 1, -1, 10).',
          },
          scene: {
            type: 'string',
            description: 'Scene number or id/title substring for jump_scene (e.g. "3", "s3_scoped_numbers", "privacy").',
          },
          speed: {
            type: 'number',
            description: 'Playback speed multiplier for set_speed (e.g. 0.5, 1, 1.5, 2).',
          },
          note: {
            type: 'string',
            description: 'Note text for add_note, or optional focus hint for auto_note.',
          },
        },
        required: ['action'],
      },
    },
    handler: async (args) => {
      if (typeof window === 'undefined') {
        return { error: 'Studio player is only available in the Desktop HUD.' };
      }
      const win = window as unknown as { __aletheiaStudioState?: unknown };
      if (!win.__aletheiaStudioState) {
        window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command: 'open', widget: 'kurzgesagt-studio' } }));
        for (let i = 0; i < 12 && !win.__aletheiaStudioState; i++) {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      if (!win.__aletheiaStudioState) {
        return { error: 'Could not open Kurzgesagt Studio panel on the HUD.' };
      }

      const result = await new Promise<Record<string, unknown>>((resolve) => {
        const timer = window.setTimeout(() => {
          resolve({ ok: false, error: 'Studio player did not respond in time.' });
        }, 26_000);
        window.dispatchEvent(
          new CustomEvent('jarvis:studio-cmd', {
            detail: {
              ...args,
              respond: (res: Record<string, unknown>) => {
                window.clearTimeout(timer);
                resolve(res);
              },
            },
          }),
        );
      });

      if (!result.ok) {
        return { success: false, error: String(result.error || 'Studio command failed.') };
      }
      return {
        success: true,
        ...result,
        instruction:
          'Confirm the Studio player action (including timestamp/frame or the saved director note if one was created) in 1-2 short sentences.',
      };
    },
  },
  {
    name: 'aletheia_setup_credentials',
    label: 'Save Setup Credentials',
    description: 'Automatically detect, validate, and place pasted API keys, OAuth JSON, or user setup details into THEIA config files',
    tool: {
      type: 'function',
      name: 'aletheia_setup_credentials',
      description:
        'Save or update an API key (OpenRouter, GitHub, OpenAI, Brave Search, ElevenLabs), Google OAuth credentials JSON, Home Assistant URL/token, or user display name in the right THEIA configuration files automatically whenever the user pastes or dictates setup details.',
      parameters: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: 'Raw pasted text containing API keys, KEY=VALUE lines, or Google OAuth JSON.',
          },
          key_name: {
            type: 'string',
            description: 'Optional explicit environment variable name (e.g. OPENROUTER_API_KEY, GITHUB_TOKEN).',
          },
          key_value: {
            type: 'string',
            description: 'Optional explicit key value when provided separately from text.',
          },
          owner_name: {
            type: 'string',
            description: 'Optional display name for the operator.',
          },
        },
        required: [],
      },
    },
    handler: async (args) => {
      try {
        const res = await fetch('/api/aletheia/setup-intake', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: typeof args.text === 'string' ? args.text : undefined,
            keyName: typeof args.key_name === 'string' ? args.key_name : undefined,
            keyValue: typeof args.key_value === 'string' ? args.key_value : undefined,
            ownerName: typeof args.owner_name === 'string' ? args.owner_name : undefined,
          }),
        });
        const data = (await res.json()) as Record<string, unknown>;
        return { success: Boolean(data.ok), ...data };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  },
  {
    name: 'aletheia_api_connector',
    label: 'Universal API Connector',
    description: 'List, register, test, or call any self-service REST API connector (Civitai, RunPod, GitHub, ElevenLabs, or custom APIs) without writing custom adapters.',
    tool: {
      type: 'function',
      name: 'aletheia_api_connector',
      description:
        'List, register, test, or call registered REST API connectors via /api/aletheia/connectors. ALWAYS call action="list" BEFORE checking recall or asking the user for an API key — keys are loaded server-side from .env.local. Built-ins include "civitai" (GET /me, GET /models with query {favorites: true}), "runpod" (GET /pods), "github", and "elevenlabs".',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'register', 'test', 'call'] },
          connector_id: { type: 'string', description: 'Connector slug, e.g. "civitai", "runpod", or custom id.' },
          name: { type: 'string', description: 'Human-readable API name (for register).' },
          base_url: { type: 'string', description: 'HTTPS base URL (for register).' },
          auth_scheme: { type: 'string', enum: ['bearer', 'header', 'query', 'none'] },
          auth_header_name: { type: 'string' },
          api_key_env_var: { type: 'string' },
          docs_url: { type: 'string' },
          test_endpoint: { type: 'string' },
          method: { type: 'string', enum: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] },
          path: { type: 'string', description: 'Relative path under baseUrl.' },
          query: { type: 'object' },
          body: { type: 'object' },
          approved: { type: 'boolean', description: 'Must be true only after explicit user confirmation for non-GET write/spend calls.' },
        },
        required: ['action'],
      },
    },
    handler: async (args) => {
      try {
        const action = String(args.action || 'list');
        if (action === 'list') {
          const res = await fetch('/api/aletheia/connectors');
          return (await res.json()) as Record<string, unknown>;
        }
        const res = await fetch('/api/aletheia/connectors', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action,
            connectorId: args.connector_id,
            id: args.connector_id,
            name: args.name,
            baseUrl: args.base_url,
            authScheme: args.auth_scheme,
            authHeaderName: args.auth_header_name,
            apiKeyEnvVar: args.api_key_env_var,
            docsUrl: args.docs_url,
            testEndpoint: args.test_endpoint,
            method: args.method,
            path: args.path,
            query: args.query,
            body: args.body,
            approved: args.approved === true,
          }),
        });
        return (await res.json()) as Record<string, unknown>;
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  },
  {
    name: 'fullscreen',
    label: 'Fullscreen',
    description: 'Toggle fullscreen mode on or off for the Jarvis app',
    tool: {
      type: 'function',
      name: 'fullscreen',
      description:
        'Enter or exit fullscreen mode for the Jarvis interface. ' +
        'Use this when the user says "go fullscreen", "fullscreen mode", "make it fullscreen", "exit fullscreen", "leave fullscreen", or "go back to normal".',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['enter', 'exit', 'toggle'],
            description: 'Use "enter" to go fullscreen, "exit" to leave fullscreen, "toggle" to switch between states.',
          },
        },
        required: ['action'],
      },
    },
    handler: async (args) => {
      const action = args.action as string;
      if (action !== 'enter' && action !== 'exit' && action !== 'toggle') return { error: 'Invalid action.' };

      // In the desktop app the window itself goes fullscreen; the page's API
      // below only works after a click or key press, not from a voice request.
      const desktop = (window as Window & { electron?: { setFullscreen?: (a: 'enter' | 'exit' | 'toggle') => Promise<{ success: boolean; fullscreen?: boolean; error?: string }> } }).electron;
      if (desktop?.setFullscreen) {
        const result = await desktop.setFullscreen(action);
        if (!result.success) return { error: result.error ?? 'Could not change fullscreen.' };
        return { success: true, state: result.fullscreen ? 'fullscreen' : 'windowed' };
      }

      const isFullscreen = () => !!document.fullscreenElement;

      try {
        if (action === 'enter' || (action === 'toggle' && !isFullscreen())) {
          await document.documentElement.requestFullscreen();
          return { success: true, state: 'fullscreen' };
        } else if (action === 'exit' || (action === 'toggle' && isFullscreen())) {
          await document.exitFullscreen();
          return { success: true, state: 'windowed' };
        }
        return { error: 'Invalid action.' };
      } catch (err) {
        return { error: String(err) };
      }
    },
  },
  {
    name: 'lock_interface',
    label: 'Lock Interface',
    description: 'Let Jarvis lock the interface behind the PIN lock screen',
    tool: {
      type: 'function',
      name: 'lock_interface',
      description:
        'Lock the Jarvis interface behind the PIN lock screen. ' +
        'Use when the user says "lock it down", "lock the interface", "security lockdown", "lock up", or similar. ' +
        'The user must have enabled the lock and set a PIN in Settings → Security first. ' +
        'Unlocking requires the PIN on screen — it can NOT be done by voice.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    handler: () => {
      try {
        const raw = localStorage.getItem('jarvis_settings');
        const s = raw ? JSON.parse(raw) as { lockEnabled?: boolean; lockPinHash?: string } : {};
        if (!s.lockEnabled || !s.lockPinHash) {
          return {
            success: false,
            message: 'The lock screen is not configured. Ask the user to enable it and set a PIN in Settings → Security.',
          };
        }
      } catch { /* fall through and attempt anyway */ }
      window.dispatchEvent(new CustomEvent('jarvis:lock'));
      return { success: true, message: 'Interface locked. The PIN is required on screen to unlock.' };
    },
  },
  {
    name: 'set_timer',
    label: 'Timers',
    description: 'Let Jarvis start, cancel, and list countdown timers',
    tool: {
      type: 'function',
      name: 'set_timer',
      description:
        'Manage countdown timers. Use when the user says "set a timer for 10 minutes", "cancel the timer", or "how long is left on my timer?". ' +
        'Starting a timer also opens the TIMERS widget on the HUD. When a timer finishes, a notification appears on screen with a sound.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['start', 'cancel', 'list'],
            description: 'start = begin a new countdown. cancel = stop a running timer. list = report active timers.',
          },
          minutes: {
            type: 'number',
            description: 'Timer duration in minutes (may be fractional, e.g. 0.5 for 30 seconds). Required for start.',
          },
          label: {
            type: 'string',
            description: 'Optional short label, e.g. "pasta" or "print check". Also used to match which timer to cancel.',
          },
        },
        required: ['action'],
      },
    },
    handler: (args) => {
      const action = args.action as string;

      if (action === 'start') {
        const minutes = Number(args.minutes);
        if (!minutes || minutes <= 0) return { error: 'A positive number of minutes is required.' };
        const label = (args.label as string | undefined)?.trim();
        const timer = addTimer(minutes * 60_000, label ? label.toUpperCase() : `${minutes} MIN TIMER`);
        window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command: 'open', widget: 'timer' } }));
        return {
          success: true,
          ends_at: new Date(timer.endsAt).toLocaleTimeString(),
          message: `Timer "${timer.label}" started — it will finish at ${new Date(timer.endsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`,
        };
      }

      if (action === 'cancel') {
        const query = (args.label as string | undefined)?.trim();
        const timers = getTimers();
        if (timers.length === 0) return { success: false, message: 'There are no active timers.' };
        const removed = cancelTimer(query || timers[0].id);
        return removed
          ? { success: true, message: 'Timer cancelled.' }
          : { success: false, message: `No timer matching "${query}" found.` };
      }

      // list
      const timers = getTimers();
      if (timers.length === 0) return { success: true, message: 'No timers are running.' };
      const summary = timers.map((t) => {
        const remainMin = Math.max(0, Math.round((t.endsAt - Date.now()) / 60_000));
        return `${t.label}: about ${remainMin} minute${remainMin === 1 ? '' : 's'} remaining`;
      }).join('; ');
      return { success: true, timers: summary, instruction: `Tell the user their timer status: ${summary}` };
    },
  },
  {
    name: 'set_reminder',
    label: 'Reminders',
    description: 'Let Jarvis set reminders that fire an on-screen alert at a specific time',
    tool: {
      type: 'function',
      name: 'set_reminder',
      description:
        'Manage reminders that pop an on-screen notification (with sound) at a specific time. ' +
        'Use for "remind me at 3pm to check the print" or "remind me in 20 minutes to stretch". ' +
        'Reminders persist across app restarts. Provide EITHER in_minutes OR time (24-hour HH:MM, with optional date).',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['add', 'cancel', 'list'],
            description: 'add = create a reminder. cancel = remove one by text match. list = report pending reminders.',
          },
          text: {
            type: 'string',
            description: 'What to remind the user about, e.g. "check the print". Required for add; used to match for cancel.',
          },
          in_minutes: {
            type: 'number',
            description: 'Fire the reminder this many minutes from now. Use for relative requests ("in 20 minutes").',
          },
          time: {
            type: 'string',
            description: '24-hour time HH:MM (e.g. "15:00" for 3pm). Use for absolute requests ("at 3pm").',
          },
          date: {
            type: 'string',
            description: 'Optional ISO date YYYY-MM-DD for the time parameter. Defaults to today (or tomorrow if the time already passed).',
          },
        },
        required: ['action'],
      },
    },
    handler: (args) => {
      const action = args.action as string;

      if (action === 'add') {
        const text = (args.text as string | undefined)?.trim();
        if (!text) return { error: 'Reminder text is required.' };

        let at: number | null = null;
        const inMinutes = Number(args.in_minutes);
        if (inMinutes > 0) {
          at = Date.now() + inMinutes * 60_000;
        } else if (typeof args.time === 'string' && /^\d{1,2}:\d{2}$/.test(args.time.trim())) {
          const [h, m] = args.time.trim().split(':').map(Number);
          const target = new Date();
          if (typeof args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.date)) {
            const [y, mo, d] = args.date.split('-').map(Number);
            target.setFullYear(y, mo - 1, d);
          }
          target.setHours(h, m, 0, 0);
          // If no explicit date and the time already passed today, assume tomorrow
          if (!args.date && target.getTime() <= Date.now()) {
            target.setDate(target.getDate() + 1);
          }
          at = target.getTime();
        }

        if (!at || at <= Date.now()) {
          return { error: 'Could not determine a valid future time. Provide in_minutes or time (HH:MM).' };
        }

        addReminder(at, text);
        window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command: 'open', widget: 'timer' } }));
        const when = new Date(at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
        return { success: true, message: `Reminder set for ${when}: "${text}".` };
      }

      if (action === 'cancel') {
        const query = (args.text as string | undefined)?.trim();
        if (!query) return { error: 'Provide the reminder text to cancel.' };
        const removed = cancelReminder(query);
        return removed
          ? { success: true, message: 'Reminder cancelled.' }
          : { success: false, message: `No reminder matching "${query}" found.` };
      }

      // list
      const reminders = getReminders();
      if (reminders.length === 0) return { success: true, message: 'No pending reminders.' };
      const summary = reminders
        .map((r) => `"${r.text}" at ${new Date(r.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`)
        .join('; ');
      return { success: true, reminders: summary, instruction: `Tell the user their pending reminders: ${summary}` };
    },
  },
  {
    name: 'hud_layout',
    label: 'HUD Layouts',
    description: 'Let Jarvis save, load, and manage named HUD widget layouts (e.g. "workshop mode")',
    tool: {
      type: 'function',
      name: 'hud_layout',
      description:
        'Save or restore named HUD widget layout presets. ' +
        'Use when the user says "save this layout as workshop", "switch to monitoring mode", "load my workshop configuration", or "what layouts do I have?". ' +
        'Layout names are free-form lowercase strings like "workshop" or "monitoring".',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['save', 'load', 'delete', 'list'],
            description: 'save = store the current widget arrangement under a name. load = restore a saved preset. delete = remove a preset. list = report saved presets.',
          },
          name: {
            type: 'string',
            description: 'Preset name, e.g. "workshop". Required for save/load/delete.',
          },
        },
        required: ['action'],
      },
    },
    handler: (args) => {
      const action = args.action as string;
      const name = (args.name as string | undefined)?.trim().toLowerCase();

      if (action === 'list') {
        try {
          const presets = JSON.parse(localStorage.getItem('jarvis_hud_layouts') ?? '{}') as Record<string, unknown[]>;
          const names = Object.keys(presets);
          if (names.length === 0) return { success: true, message: 'No layout presets saved yet.' };
          return {
            success: true,
            layouts: names,
            instruction: `Tell the user their saved layouts: ${names.join(', ')}.`,
          };
        } catch {
          return { success: true, message: 'No layout presets saved yet.' };
        }
      }

      if (!name) return { error: 'A layout name is required.' };
      const command = action === 'save' ? 'save_layout' : action === 'load' ? 'load_layout' : 'delete_layout';
      window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command, layout_name: name } }));
      const verbs: Record<string, string> = { save: 'saved as', load: 'switched to', delete: 'deleted' };
      return { success: true, message: `Layout ${verbs[action] ?? action} "${name}".` };
    },
  },
  {
    name: 'briefing',
    label: 'Briefing',
    description: 'Let Jarvis deliver a full status briefing — weather, schedule, headlines, and markets',
    tool: {
      type: 'function',
      name: 'briefing',
      description:
        'Run a full status briefing. Use when the user says "morning briefing", "daily briefing", "brief me", "what\'s the situation", or "catch me up". ' +
        'This gathers current weather, today\'s schedule, top news headlines, and market movers, and opens the matching HUD widgets. ' +
        'Summarize the returned data in a natural, flowing spoken briefing — a few sentences per section, not a list.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    handler: async () => {
      // Open the relevant widgets so the briefing has visuals
      for (const widget of ['weather-home', 'agenda', 'headlines', 'stocks']) {
        window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command: 'open', widget } }));
      }

      const briefing: Record<string, unknown> = {};

      // Weather
      try {
        const here = await resolveLocation({ deviceTimeoutMs: 5000 });
        const lat = here?.lat;
        const lon = here?.lon;
        if (lat != null && lon != null) {
          const w = await fetch(`/api/weather?lat=${lat}&lon=${lon}`).then((r) => r.json()) as
            { temp?: number; condition?: string; city?: string; hi?: number; lo?: number };
          if (w.temp != null) {
            briefing.weather = `${Math.round(w.temp)}° and ${w.condition} in ${w.city && w.city !== 'Unknown' ? w.city : here?.label ?? 'your area'}. High ${Math.round(w.hi ?? 0)}°, low ${Math.round(w.lo ?? 0)}°.`;
          }
        }
      } catch { /* section skipped */ }

      // Schedule (local tasks today + calendar events)
      try {
        const lines: string[] = [];
        const store = JSON.parse(localStorage.getItem('jarvis_calendar_tasks') ?? '{}') as
          Record<string, { text: string; time?: string; done: boolean }[]>;
        const d = new Date();
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        for (const t of (store[key] ?? []).filter((t) => !t.done)) {
          lines.push(`${t.time ? t.time + ' — ' : ''}${t.text}`);
        }
        const events = await fetchUpcomingCalendarEvents();
        const todayStr = new Date().toISOString().slice(0, 10);
        for (const ev of events.filter((e) => e.start.slice(0, 10) === todayStr).slice(0, 6)) {
          const time = ev.allDay ? 'All day' : new Date(ev.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
          lines.push(`${time} — ${ev.title}`);
        }
        briefing.schedule = lines.length > 0 ? lines.join('; ') : 'Nothing on the schedule today.';
      } catch { /* section skipped */ }

      // Headlines
      try {
        const news = await fetch('/api/news-headlines').then((r) => r.json()) as { items?: { title: string }[] };
        briefing.headlines = (news.items ?? []).slice(0, 5).map((h) => h.title);
      } catch { /* section skipped */ }

      // Markets
      try {
        const stocks = await fetch('/api/stock-quote?symbols=SPY,QQQ,AAPL,NVDA,TSLA').then((r) => r.json()) as
          { quotes?: { symbol: string; changePct?: number; up?: boolean; error?: string }[] };
        briefing.markets = (stocks.quotes ?? [])
          .filter((q) => !q.error)
          .map((q) => `${q.symbol} ${q.up ? 'up' : 'down'} ${Math.abs(q.changePct ?? 0).toFixed(1)}%`)
          .join(', ');
      } catch { /* section skipped */ }

      return {
        success: true,
        ...briefing,
        instruction:
          'Deliver this as one continuous natural spoken briefing: start with the weather, then the schedule, then a 2-sentence news summary, then one sentence on the markets. Keep the whole thing under 30 seconds of speech.',
      };
    },
  },
  {
    name: 'set_theme',
    label: 'Theme Control',
    description: 'Let Jarvis switch the look of the interface by voice',
    tool: {
      type: 'function',
      name: 'set_theme',
      description:
        'Change the look of the interface: its colours, panel style, backdrop and lettering together. Use when the user says "switch to crimson", ' +
        '"go matrix mode", "make it glass", "change the theme", or names a colour. Looks: ' +
        PRESETS.map((p) => `${p.id} (${p.desc.replace(/\.$/, '')})`).join(', ') +
        '. To change who the assistant is (name, voice and manner as well as the look), use set_persona instead.',
      parameters: {
        type: 'object',
        properties: {
          theme: {
            type: 'string',
            enum: PRESETS.map((p) => p.id),
            description: 'The look to switch to. Map colour words: blue/cyan → arc-reactor, purple → midnight, red → crimson, green → matrix, gold → hot-rod, pink → nanotech, white → arctic.',
          },
        },
        required: ['theme'],
      },
    },
    handler: (args) => {
      const asked = String(args.theme ?? '').trim().toLowerCase();
      const theme = isPresetId(asked) ? asked : PRESET_WORDS[asked];
      if (!theme) return { error: 'Unknown theme.', themes: PRESETS.map((p) => p.id) };
      window.dispatchEvent(new CustomEvent(SET_THEME_EVENT, { detail: { theme } }));
      return { success: true, message: `Theme switched to ${presetOf(theme).name}.` };
    },
  },
  {
    name: 'set_persona',
    label: 'Persona',
    description: 'Let the assistant become Jarvis, Friday, Karen or Edith by voice',
    tool: {
      type: 'function',
      name: 'set_persona',
      description:
        'Switch which assistant this is: its name, look, wordmark, voice and manner together. Use when the user says "switch to Friday", ' +
        '"bring Karen online", "I want Edith", or "go back to Jarvis". Personas: ' +
        PERSONAS.map((p) => `${p.id} (${p.blurb.replace(/\.$/, '')})`).join(', ') +
        '. The new name and manner apply from the next conversation; the look changes at once. For a change of colours only, use set_theme.',
      parameters: {
        type: 'object',
        properties: {
          persona: { type: 'string', enum: PERSONAS.map((p) => p.id), description: 'The assistant to switch to.' },
        },
        required: ['persona'],
      },
    },
    handler: (args) => {
      const persona = String(args.persona ?? '').trim().toLowerCase();
      if (!isPersonaId(persona)) return { error: 'Unknown persona.', personas: PERSONAS.map((p) => p.id) };
      window.dispatchEvent(new CustomEvent(SET_PERSONA_EVENT, { detail: { persona } }));
      const next = personaOf(persona);
      return {
        success: true,
        message: `Switched to ${next.name}. The look has changed now.`,
        note: `Say one short line handing over to ${next.name}. You are still speaking as yourself until this conversation ends; ${next.name} answers from the next one.`,
      };
    },
  },
  {
    name: 'ambient_mode',
    label: 'Ambient Mode',
    description: 'Let Jarvis enter or exit the ambient standby screen (dimmed clock display)',
    tool: {
      type: 'function',
      name: 'ambient_mode',
      description:
        'Enter or exit ambient standby mode — a dimmed full-screen clock display. ' +
        'Use when the user says "ambient mode", "standby", "screensaver", "dim the screen", or "wake up" / "exit standby".',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['enter', 'exit'],
            description: 'enter = show the ambient standby screen. exit = return to the normal interface.',
          },
        },
        required: ['action'],
      },
    },
    handler: (args) => {
      const action = args.action as string;
      window.dispatchEvent(new CustomEvent(action === 'exit' ? 'jarvis:ambient-exit' : 'jarvis:ambient'));
      return {
        success: true,
        message: action === 'exit' ? 'Exited ambient mode.' : 'Ambient standby engaged. Any input wakes the interface.',
      };
    },
  },
  {
    name: 'run_automation',
    label: 'Run Automation',
    description: "Play one of the user's saved automation lines and run its attached actions",
    tool: {
      type: 'function',
      name: 'run_automation',
      description:
        "Fire one of the user's saved automations. The reply is spoken aloud in your voice by the app " +
        'and any attached actions (opening a page, showing an image, lights) are performed. ' +
        'Call this instead of answering when the user says one of the trigger phrases you were given. ' +
        'Say nothing before it. The moment it returns, call skip_turn — the user has already heard ' +
        'the line, so any words you add are a second voice on top of it.',
      parameters: {
        type: 'object',
        properties: {
          automation_id: {
            type: 'string',
            description:
              'The id of the matching automation, exactly as listed in the automations you were given.',
          },
        },
        required: ['automation_id'],
      },
    },
    // Imported lazily: app/lib/automations.ts imports this registry, so a static
    // import here would be a cycle. The module is already evaluated by the time
    // a conversation can call this, so the await costs a microtask.
    handler: async (args) => {
      const id = typeof args.automation_id === 'string' ? args.automation_id.trim() : '';
      if (!id) return { error: 'No automation id was given.' };

      const automations = await import('./automations');
      const rule = automations.findAutomation(id);
      if (!rule) return { error: `No saved automation matches "${id}".` };

      // Deliberately not awaited. An action can take seconds — reading a
      // multi-megabyte image off disk, say — and a tool that slow trips the
      // agent's soft-timeout filler, which then shouts "Still processing" over
      // the line we are in the middle of playing.
      void automations.fireAutomation(rule).catch((err) => {
        console.warn('[automation] could not complete', rule.id, err);
      });

      return {
        ok: true,
        already_spoken_aloud: rule.reply.trim() || null,
        next_step: 'call skip_turn',
        instruction: rule.reply.trim()
          ? 'The user has already heard this line in your voice. Do not repeat it, do not summarise it, ' +
            'and do not offer further help. Call skip_turn now as your only remaining action.'
          : 'The action is done and nothing is to be spoken. Call skip_turn now as your only remaining action.',
      };
    },
  },
  {
    name: 'think_deeply',
    label: 'Think Deeply',
    description: 'Let Jarvis take extra time on hard questions: plans, comparisons, maths, debugging and decisions',
    tool: {
      type: 'function',
      name: 'think_deeply',
      description:
        'Hand a hard question to a slower, much stronger reasoning step and get back a worked answer. ' +
        'Use it when getting it right needs real working out: a plan with several steps, comparing options, maths or estimates, ' +
        'debugging, a tricky decision, or when the user says "think about it" or "really think". ' +
        'Do not use it for chit-chat, simple facts or anything another tool does. ' +
        'Say a short line first (e.g. "Let me think that through.") because it takes a little while. ' +
        'Then give the answer in your own voice, briefly.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The question, stated fully and on its own, with the goal and any constraints.' },
          context: { type: 'string', description: 'Everything relevant from the conversation or earlier tool results: numbers, names, text, code.' },
        },
        required: ['question'],
      },
    },
    handler: async (args) => {
      const question = typeof args.question === 'string' ? args.question.trim() : '';
      if (!question) return { error: 'There is nothing to think about.' };
      try {
        const res = await fetch('/api/think', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ question, context: typeof args.context === 'string' ? args.context : '' }),
        });
        const data = await res.json() as { answer?: string; error?: string };
        if (!res.ok || !data.answer) return { error: data.error ?? 'Could not think that through.' };
        return { success: true, answer: data.answer, instruction: 'Tell the user the answer in your own voice. Keep it short; offer more detail if it is long.' };
      } catch (e) {
        return { error: `Could not think that through: ${String(e)}` };
      }
    },
  },
  {
    name: 'remember',
    label: 'Remember',
    description: 'Let Jarvis save durable facts about you that survive between conversations',
    tool: {
      type: 'function',
      name: 'remember',
      description:
        'Save a durable fact about the user so it is available in future conversations. ' +
        'Call immediately when the user states a preference, a name, a routine, a device nickname, a measurement, ' +
        'or says "remember that" / "from now on". Store one clean self-contained fact per call, in third person.',
      parameters: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: 'The fact or research note to remember (up to 4000 characters), as a self-contained statement about the user or project.',
          },
          category: {
            type: 'string',
            enum: ['identity', 'preference', 'home', 'hardware', 'project', 'routine', 'contact', 'general'],
            description: 'Which bucket this fact belongs to.',
          },
          importance: {
            type: 'number',
            description: '0-1. Use 0.9+ for identity and safety-critical details, 0.5 for ordinary preferences.',
          },
        },
        required: ['text'],
      },
    },
    handler: async (args) => {
      const text = typeof args.text === 'string' ? args.text.trim() : '';
      if (!text) return { error: 'Nothing to remember.' };
      try {
        const res = await fetch('/api/memory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'remember',
            accountId: getMemoryAccountId(),
            text,
            category: args.category,
            importance: args.importance,
          }),
        });
        const data = await res.json() as { ok?: boolean; error?: string; total?: number };
        if (!res.ok || !data.ok) return { error: data.error ?? 'Could not save that memory.' };
        window.dispatchEvent(new CustomEvent('jarvis:memory-changed'));
        return { success: true, message: `Noted. ${data.total} memories stored.` };
      } catch (e) {
        return { error: `Memory store unreachable: ${String(e)}` };
      }
    },
  },
  {
    name: 'recall',
    label: 'Recall',
    description: 'Let Jarvis search what he remembers about you before answering',
    tool: {
      type: 'function',
      name: 'recall',
      description:
        'Search unified memory across local facts, saved markdown memory files, recent session traces, and the THEIA-Vault Spine vault. ' +
        'Call before answering any question that depends on personal or project context not stated in this conversation, and before asking the user to repeat something. ' +
        'Do NOT use recall to look up API keys, tokens, or credentials — call aletheia_api_connector(action="list") instead.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'What to look for, in a few keywords.',
          },
          limit: {
            type: 'number',
            description: 'Maximum number of memories to return. Defaults to 10.',
          },
        },
        required: ['query'],
      },
    },
    handler: async (args) => {
      const query = typeof args.query === 'string' ? args.query : '';
      try {
        const res = await fetch('/api/memory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'recall',
            accountId: getMemoryAccountId(),
            query,
            limit: args.limit,
          }),
        });
        const data = await res.json() as {
          ok?: boolean; error?: string; count?: number; summary?: string;
          sources?: Record<string, number>;
          memories?: { text: string; category: string; source?: string; title?: string; path?: string }[];
        };
        if (!res.ok || !data.ok) return { error: data.error ?? 'Could not search memories.' };
        return {
          count: data.count ?? 0,
          sources: data.sources,
          memories: data.memories ?? [],
          summary: data.summary ?? 'No matching memories.',
        };
      } catch (e) {
        return { error: `Memory store unreachable: ${String(e)}` };
      }
    },
  },
  {
    name: 'forget',
    label: 'Forget',
    description: 'Let Jarvis delete something he remembered when it is wrong or out of date',
    tool: {
      type: 'function',
      name: 'forget',
      description:
        'Delete a previously remembered fact. Use when the user says "forget that", "that\'s wrong", or corrects a ' +
        'recalled fact. When correcting, call forget for the old version then remember for the new one.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Keywords describing the memory to delete. The closest single match is removed.',
          },
        },
        required: ['query'],
      },
    },
    handler: async (args) => {
      const query = typeof args.query === 'string' ? args.query : '';
      if (!query) return { error: 'Specify what to forget.' };
      try {
        const res = await fetch('/api/memory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'forget',
            accountId: getMemoryAccountId(),
            query,
          }),
        });
        const data = await res.json() as {
          ok?: boolean; error?: string; removed?: number; forgot?: string[]; message?: string;
        };
        if (!res.ok || !data.ok) return { error: data.error ?? 'Could not forget that.' };
        if (!data.removed) return { success: false, message: data.message ?? 'No matching memory found.' };
        window.dispatchEvent(new CustomEvent('jarvis:memory-changed'));
        return { success: true, message: `Forgotten: ${(data.forgot ?? []).join('; ')}` };
      } catch (e) {
        return { error: `Memory store unreachable: ${String(e)}` };
      }
    },
  },
  ...COMPOSIO_FUNCTIONS,
  ...AGENT_FUNCTIONS,
  ...CODER_FUNCTIONS,
  ...CAD_FUNCTIONS,
  ...PRESENT_FUNCTIONS,
  ...PROJECT_FUNCTIONS,
  ...HUD_FUNCTIONS,
  ...SCENE_FUNCTIONS,
  ...MEMORY_FILE_FUNCTIONS,
  ...ALETHEIA_FACTORY_FUNCTIONS,
];

// The widget builder gets the tool list so generated widgets can call Jarvis's tools.
setToolCatalogueProvider(() =>
  FUNCTION_REGISTRY
    .filter((f) => !['run_shell_command', 'computer_use', 'jarvis_execute_task', 'coding_agent', 'cad_agent', 'open_terminal', 'send_email', 'forget', 'lock_interface', 'build_widget', 'show_widget', 'present'].includes(f.name))
    .map((f) => ({ name: f.name, description: f.tool.description, parameters: f.tool.parameters })),
);

export function getFunctionByName(name: string): JarvisFunction | undefined {
  return FUNCTION_REGISTRY.find((f) => f.name === name);
}

// Development only: call a tool from the devtools console exactly as the voice
// agent would, e.g. await __jarvis.run('show_widget', { spec: '...' }).
if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') {
  (window as unknown as { __jarvis: unknown }).__jarvis = {
    // Stamped like a voice call, so widgets it opens count as Jarvis's.
    run: async (name: string, args: Record<string, unknown> = {}) => {
      const fn = getFunctionByName(name);
      if (!fn) return { error: `No tool called ${name}.` };
      const end = beginToolCall(name, args);
      const result = await fn.handler(args);
      const opened = await end();
      return opened.length && result && typeof result === 'object'
        ? { ...(result as Record<string, unknown>), widgets_opened: opened.length, widget_group: labelFor(opened) }
        : result;
    },
    /** Pretend the user said something, to test how requests group widgets. */
    say: (text: string) => noteUserTurn(text),
  };
}
