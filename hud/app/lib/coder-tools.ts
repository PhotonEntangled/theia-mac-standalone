import { AGENT_FUNCTIONS } from './agent-tools';
import { agentTaskView, trackAgentTask } from './agentTasks';
import { CODING_SESSION_EVENT, isLive, type CodeSession } from './coder';
import { announceComputerUse, COMPUTER_USE_NOTE_PREFIX, type JarvisFunction } from './functions';
import { noteOwner, routeCodingToText, type NoteOwner } from './message/bridge';

/**
 * `coding_agent`: Jarvis writes and fixes code himself.
 *
 * The work runs in Jarvis's built-in coding engine, inside a sandbox limited to
 * one folder, and shows up live in the coding widget on the home screen: each
 * step, each file as it changes, and any question that needs the user's OK.
 * Only a tap in that widget can answer those questions; there is no tool here
 * that approves anything.
 */

const FIRST_WAIT_MS = 1_200;
const FOLLOW_WAIT_MS = 25_000;
const FOLLOW_LIMIT_MS = 48 * 60_000;
const SPOKEN_MAX = 1_600;

type Refusal = { unavailable?: 'no_engine' | 'signed_out'; detail?: string; folder?: string; project?: string };

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const where = (s: CodeSession) => (s.project ? `the ${s.project} project` : s.folder);
const clip = (s: string, max = SPOKEN_MAX) => (s.length > max ? `${s.slice(0, max)}… [cut; the rest is in the coding widget]` : s);

async function call<T>(url: string, init?: RequestInit): Promise<{ data: T | null; error: string | null; refusal?: Refusal }> {
  try {
    const res = await fetch(url, { cache: 'no-store', ...init });
    const body = (await res.json().catch(() => null)) as (T & { error?: string } & Refusal) | null;
    if (!res.ok || !body) return { data: null, error: body?.error ?? `The coding agent answered ${res.status}.`, refusal: body ?? undefined };
    return { data: body, error: null };
  } catch {
    return { data: null, error: 'The coding agent could not be reached.' };
  }
}

/** Brings the coding widget up on the home screen, showing this session. */
export function showCodingWidget(sessionId?: string, opts?: { started?: boolean }): void {
  if (typeof window === 'undefined') return;
  // A task that has just started goes on the tracker, wherever its full view is shown.
  const view = opts?.started ? agentTaskView() : 'window';
  if (sessionId && opts?.started && view !== 'window') trackAgentTask(sessionId);
  // Asked for in a typed conversation: the session runs right there, in the chat.
  if (routeCodingToText(sessionId)) return;
  window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'home' } }));
  // Tracker only: the full window stays shut until it is asked for or the agent needs an OK.
  if (view !== 'tracker') window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command: 'open', widget: 'coding' } }));
  if (sessionId) window.dispatchEvent(new CustomEvent(CODING_SESSION_EVENT, { detail: { id: sessionId } }));
}

function changed(s: CodeSession) {
  if (!s.files.length) return {};
  const added = s.files.reduce((n, f) => n + f.added, 0);
  const removed = s.files.reduce((n, f) => n + f.removed, 0);
  return { changed_files: s.files.slice(0, 25).map((f) => `${f.path} (${f.kind}, +${f.added} -${f.removed})`), lines: `+${added} -${removed}` };
}

/** What Jarvis is told when a session has ended. */
function outcome(s: CodeSession) {
  if (s.status === 'completed') {
    return {
      status: 'completed',
      session: s.id,
      where: where(s),
      report: clip(s.summary || 'It finished without writing a report.'),
      ...changed(s),
      note:
        'Tell the user what was found and done, in two or three short sentences in your own voice. Do not read code aloud. ' +
        (s.files.length
          ? 'The changes are saved in the folder but not committed, and are listed in the coding widget, where tapping a file shows exactly what changed. Offer to keep going or undo it (action "continue").'
          : 'Nothing was changed on disk.'),
    };
  }
  return {
    status: s.status,
    session: s.id,
    where: where(s),
    reason: clip(s.error ?? (s.status === 'stopped' ? 'It was stopped.' : 'It did not finish.')),
    ...changed(s),
    note:
      s.status === 'stopped'
        ? 'It was stopped part-way. Say so briefly' + (s.files.length ? ', mention that some files were already changed,' : '') + ' and that it can be continued later (action "continue").'
        : 'Tell the user it did not finish and why, in one short sentence.' + (s.resumable ? ' Offer to continue the session.' : ''),
  };
}

async function follow(first: CodeSession, owner: NoteOwner) {
  const started = Date.now();
  const asked = new Set<string>();
  let rev = 0;
  while (Date.now() - started < FOLLOW_LIMIT_MS) {
    const { data } = await call<{ session: CodeSession }>(`/api/coder/${encodeURIComponent(first.id)}?since=${rev}&waitMs=${FOLLOW_WAIT_MS}`);
    if (!data) {
      await new Promise((r) => setTimeout(r, 3000));
      continue;
    }
    const s = data.session;
    rev = s.rev;
    const fresh = s.approvals.filter((a) => !asked.has(a.id));
    if (fresh.length) {
      fresh.forEach((a) => asked.add(a.id));
      showCodingWidget(s.id);
      announceComputerUse(
        `${COMPUTER_USE_NOTE_PREFIX} The coding agent has paused and needs the user's OK in the coding widget on screen: "${fresh[0].title}" (${fresh[0].detail.slice(0, 160)}). ` +
        'This is a system note, not the user speaking. Tell the user in one short sentence what it wants to do and that they can allow or deny it in the widget. You cannot answer it for them.',
        owner,
      );
    }
    if (!isLive(s.status)) {
      announceComputerUse(
        `${COMPUTER_USE_NOTE_PREFIX} The coding session "${s.task.slice(0, 160)}" has ended. ${JSON.stringify(outcome(s))} ` +
        'This is a system note, not the user speaking. Do not start the same task again.',
        owner,
      );
      return;
    }
  }
}

/** The coding engine cannot run on this computer, so Jarvis's general agent takes the task. */
async function fallBack(task: string, place: Refusal) {
  const spot = place.project ? `the "${place.project}" project, in the folder ${place.folder}` : place.folder ? `the folder ${place.folder}` : '';
  const result = await AGENT_FUNCTIONS[0].handler({
    task,
    context: [spot ? `Work in ${spot}.` : '', 'Do this with your own tools: commands, reading and editing files.'].filter(Boolean).join(' '),
  });
  const base = result && typeof result === 'object' ? (result as Record<string, unknown>) : { result };
  return {
    ...base,
    handled_by: 'your general agent, NOT the coding agent',
    coding_agent: `not available on this computer. ${place.detail ?? ''}`.trim(),
    be_honest:
      'The coding agent could not start, so this task is being done by your general agent instead: no coding widget, no sandbox. ' +
      'Tell the user that in one short sentence now, and never describe this work, now or when its result arrives, as done by the coding agent. If they ask why, tell them what coding_agent says above.',
  };
}

/**
 * Starts (or continues) a coding session and puts it on screen. Shared with
 * the Claude tool, which lands here when Claude is not connected.
 */
export async function startCoding(body: { action: 'start' | 'continue'; task: string; project?: string; folder?: string; session?: string; create?: boolean }) {
  // Taken now, before anything is awaited: the report goes back to whoever asked for this.
  const owner = noteOwner();
  const { data, error, refusal } = await call<{ session: CodeSession; found?: { asked: string; folder: string }; created?: { name: string; folder: string } }>('/api/coder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, waitMs: FIRST_WAIT_MS }),
  });
  if (!data && refusal?.unavailable === 'no_engine') return fallBack(body.task, refusal);
  if (!data) {
    const more = (refusal ?? {}) as Record<string, unknown>;
    return {
      error: error ?? 'The coding agent could not start.',
      ...(more.closest_folders ? { closest_folders: more.closest_folders } : {}),
      ...(more.projects ? { projects: more.projects } : {}),
      ...(more.instruction ? { instruction: more.instruction } : {}),
    };
  }
  const s = data.session;
  showCodingWidget(s.id, { started: true });
  if (!isLive(s.status)) return outcome(s);
  void follow(s, owner);
  return {
    status: 'working',
    session: s.id,
    where: where(s),
    ...(data.found ? { found_folder: `"${data.found.asked}" is ${data.found.folder}; working there.` } : {}),
    ...(data.created ? { new_folder: `Made a new folder for "${data.created.name}" at ${data.created.folder}. Tell the user where it is.` } : {}),
    note:
      'You have started coding and the coding widget is on screen showing each step and each file as it changes. Tell the user in a few words that you are on it. ' +
      'It takes a few minutes; the report arrives by itself as a system note, and so does any question that needs their OK in the widget. Do not call another tool for this task and do not claim it is done.',
  };
}

export const CODER_FUNCTIONS: JarvisFunction[] = [
  {
    name: 'coding_agent',
    label: 'Coding Agent',
    description: 'Let Jarvis write and fix code himself: find bugs, change files, run builds and tests, with every step shown in the coding widget',
    responseTimeoutSecs: 30,
    tool: {
      type: 'function',
      name: 'coding_agent',
      description:
        'You are a capable programmer. This is how you write and change code: it starts your coding agent, which reads the whole codebase, finds the cause of a problem, edits files, runs builds and tests, and reports back. ' +
        'Use it whenever the user asks for software or firmware work: "the firmware is not detecting pieces, find out why and fix it", "add a feature", "write a script that…", "why does this not compile", "review this code", "set up a new project". ' +
        'Prefer it over jarvis_execute_task and run_shell_command for anything that means reading or changing code locally on this machine. ' +
        'For server-resident repositories on aletheia-server (`theia-nerve`, `durable-pi`, `/srv/aletheia/*`), use `aletheia_dispatch_factory` (`action: "self_edit"` or `"dispatch_pod"`) instead — local `coding_agent` only accesses folders on this Windows machine. ' +
        'Designing or changing a 3D model goes to cad_agent, not here. Do not use it for ordinary file jobs (finding, moving, renaming or deleting pictures, models and documents), for your own features (widgets, printers, smart home, memory), for quick facts, or for one simple terminal command. ' +
        'While it works, a coding widget on the home screen shows each step and each changed file. It works inside the project folder only; if it needs more (a command outside the sandbox, the internet, files elsewhere) it pauses and asks in that widget, and only the user\'s tap there can allow it. You cannot approve anything yourself. ' +
        'Actions: "start" begins on a task. Say where with "project": whatever the user called the code ("Open Chess Web", "the firmware repo"). You do not need a path and must not go looking for one with another tool: this tool finds the folder on the computer by name, even when the spelling or spacing differs. ' +
        'If it cannot tell which folder is meant it returns the closest ones; ask the user which, then pass that path as "folder". Never start a task in a folder you already know does not contain the code. ' +
        '"continue" sends a follow-up to the last session, which remembers everything it did ("now also fix…", "undo that", "commit it"). ' +
        '"status" says what it is doing now. "changes" lists the files it changed. "stop" ends it. "show" brings the coding widget back on screen. ' +
        'It takes a few minutes, so say a short line and carry on talking; the report arrives by itself as a system note. It leaves changes uncommitted for the user to review unless the task says to commit.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['start', 'continue', 'status', 'changes', 'stop', 'show'], description: 'What to do. Defaults to "start" when a task is given.' },
          task: {
            type: 'string',
            description:
              'For start and continue: what to do, stated fully, with the symptom, the goal and anything the user said about it (file names, error text, how to build or test). The coding agent cannot ask you questions, so include everything.',
          },
          project: { type: 'string', description: 'For start: what the user called the project or the code, in their words (e.g. "Open Chess Web"). It can be one of your projects or any code folder on this computer; it is found by name. Leave out for the open project.' },
          folder: { type: 'string', description: 'For start: a full folder path, only when you have the exact path (from the user or from a closest_folders list). Otherwise use project.' },
          new_project: { type: 'boolean', description: 'For start: true only when the user wants something brand new that has no folder yet ("make me a snake game", "start a new website"). A folder named after project is made for it. Never set it for code that already exists.' },
          session: { type: 'string', description: 'For continue, status, changes and stop: the session id. Leave out for the most recent one.' },
        },
        required: [],
      },
    },
    handler: async (args) => {
      const task = text(args.task);
      const session = text(args.session);
      const action = text(args.action) || (task ? 'start' : 'status');

      if (action === 'start') {
        if (!task) return { error: 'Say what to build or fix.' };
        return startCoding({ action: 'start', task, project: text(args.project) || undefined, folder: text(args.folder) || undefined, create: args.new_project === true });
      }
      if (action === 'continue') {
        if (!task) return { error: 'Say what to do next.' };
        return startCoding({ action: 'continue', task, session: session || undefined });
      }

      const { data, error } = await call<{ coder: { ready: boolean; unavailable?: string }; sessions: CodeSession[] }>('/api/coder');
      if (!data) return { error: error ?? 'Could not check on the coding agent.' };
      const s = session ? data.sessions.find((x) => x.id === session) : data.sessions[0];

      if (action === 'show') {
        showCodingWidget(s?.id);
        return { success: true, instruction: s ? 'The coding widget is on screen.' : 'The coding widget is on screen; there are no sessions yet.' };
      }
      if (!s) return { sessions: 'none yet', instruction: 'The coding agent has not been used yet.' };

      if (action === 'status') {
        if (!isLive(s.status)) return { latest: outcome(s) };
        return {
          session: s.id,
          status: s.status === 'waiting' ? 'paused: waiting for the user\'s OK in the coding widget' : 'working',
          task: s.task.slice(0, 200),
          where: where(s),
          doing_now: s.activity,
          ...(s.approvals[0] ? { wants: `${s.approvals[0].title} ${s.approvals[0].detail.slice(0, 200)}` } : {}),
          recent_steps: s.feed.filter((f) => f.kind !== 'say').slice(-6).map((f) => f.text.slice(0, 120)),
          ...changed(s),
        };
      }

      if (action === 'changes') {
        if (!s.files.length) return { session: s.id, where: where(s), changed_files: [], instruction: 'This session has not changed any files.' };
        showCodingWidget(s.id);
        return {
          session: s.id,
          where: where(s),
          ...changed(s),
          instruction: 'Summarise what changed in a sentence or two; do not read code aloud. The coding widget is on screen: tapping a file there shows exactly what changed in it. The changes are not committed.',
        };
      }

      if (action === 'stop') {
        if (!isLive(s.status)) return { success: false, message: 'The coding agent is not running.' };
        await call(`/api/coder/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
        return { success: true, message: 'Stopping now. Any files already changed stay as they are.' };
      }

      return { error: `Unknown action "${action}". Use start, continue, status, changes, stop or show.` };
    },
  },
];
