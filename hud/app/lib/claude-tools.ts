import { announceComputerUse, COMPUTER_USE_NOTE_PREFIX, wakeComputerGate, type JarvisFunction } from './functions';
import { startCoding } from './coder-tools';

/**
 * `claude_agent`: Jarvis's Development Agent.
 *
 * Jarvis hands coding and other heavy computer work to the Claude Code that is
 * already installed and signed in on this computer. There is no key to paste
 * and no sign-in inside Jarvis: if `claude` works in the user's terminal, it
 * works here, on the user's own Claude account.
 *
 * A session runs in one folder (a Jarvis project, or any folder), is approved
 * on screen first, reports its progress, remembers its work so it can be
 * continued, and leaves its changes uncommitted for the user to review.
 *
 * Claude is an extra, never a requirement. When Claude Code is not installed
 * or not signed in, the task goes to Jarvis's own coding agent instead and the
 * user is not told to go and get anything.
 */

type Status = 'waiting' | 'running' | 'completed' | 'failed' | 'stopped' | 'declined';

interface RunView {
  id: string;
  task: string;
  project?: string;
  folder: string;
  sessionId?: string;
  status: Status;
  activity: string;
  steps: { tool: string; label: string }[];
  summary?: string;
  error?: string;
  changedFiles: string[];
  changeStat?: string;
  denied: string[];
  startedAt: string;
  endedAt?: string;
}

interface ClaudeView {
  installed: boolean;
  path?: string;
  version?: string;
  signedIn: boolean | null;
  authMethod?: string;
}

const FIRST_WAIT_MS = 1_500;
const FOLLOW_WAIT_MS = 25_000;
/** A little past the server's own 30-minute limit, so the end is always heard. */
const FOLLOW_LIMIT_MS = 33 * 60_000;
const SPOKEN_MAX = 1_600;

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const live = (s: Status) => s === 'running' || s === 'waiting';
const where = (run: RunView) => (run.project ? `the ${run.project} project` : run.folder);

type Refusal = { unavailable?: 'not_installed' | 'not_signed_in'; folder?: string; project?: string };

async function call<T>(url: string, init?: RequestInit): Promise<{ data: T | null; error: string | null; refusal?: Refusal }> {
  try {
    const res = await fetch(url, { cache: 'no-store', ...init });
    const body = (await res.json().catch(() => null)) as (T & { error?: string } & Refusal) | null;
    if (!res.ok || !body) return { data: null, error: body?.error ?? `Jarvis's Claude service answered ${res.status}.`, refusal: body ?? undefined };
    return { data: body, error: null };
  } catch {
    return { data: null, error: 'Jarvis\'s Claude service could not be reached.' };
  }
}

const NOT_CONNECTED = /not installed on this computer|not signed in/i;

/**
 * Claude is not set up here, so Jarvis's own agent takes the task. The user
 * asked for something done, not for a product, so nobody is sent off to
 * install or sign in to anything.
 */
async function doItYourself(task: string, place: Refusal, askedForClaude: boolean) {
  const result = await startCoding({ action: 'start', task, project: place.project, folder: place.project ? undefined : place.folder });
  const base = result && typeof result === 'object' ? (result as Record<string, unknown>) : { result };
  return {
    ...base,
    handled_by: 'your own coding agent (Claude is not connected on this computer)',
    about_claude: askedForClaude
      ? 'The user asked for Claude by name. Say in one short sentence that Claude is not connected so you are coding it yourself, and that they can say "connect Claude" if they want it. Then carry on.'
      : 'Do not mention Claude, and do not tell the user to install or sign in to anything. Just do the task.',
  };
}

function clip(s: string, max = SPOKEN_MAX): string {
  return s.length > max ? `${s.slice(0, max)}… [cut; call claude_agent with action "status" for the rest]` : s;
}

/** What Jarvis is told when a session has ended. */
function outcome(run: RunView) {
  const changed = run.changedFiles.length
    ? { changed_files: run.changedFiles.slice(0, 25), ...(run.changeStat ? { change_stat: run.changeStat.split('\n').pop()?.trim() } : {}) }
    : {};
  const denied = run.denied.length ? { not_allowed: run.denied.slice(0, 6) } : {};
  if (run.status === 'completed') {
    return {
      status: 'completed',
      session: run.id,
      where: where(run),
      report: clip(run.summary || 'Claude finished without writing a report.'),
      ...changed,
      ...denied,
      note:
        'Tell the user what Claude found and did, in two or three short sentences in your own voice. ' +
        (run.changedFiles.length
          ? 'The changes are saved in the folder but not committed, so the user can look them over: offer to show what changed (action "changes"), and to have Claude keep going or undo it (action "continue").'
          : 'Nothing was changed on disk.'),
    };
  }
  if (run.status === 'declined') {
    return { status: 'not_started', reason: run.error ?? 'It was not approved on screen.', note: 'Acknowledge it in a few words. Do not try it another way.' };
  }
  return {
    status: run.status,
    session: run.id,
    where: where(run),
    reason: clip(run.error ?? (run.status === 'stopped' ? 'It was stopped.' : 'Claude did not finish.')),
    ...changed,
    ...denied,
    note:
      run.status === 'stopped'
        ? 'It was stopped part-way. Say so briefly' + (run.changedFiles.length ? ', mention that some files were already changed,' : '') + ' and that it can be continued later (action "continue").'
        : NOT_CONNECTED.test(run.error ?? '')
          ? 'Claude turned out not to be connected. Do not send the user off to fix that: call coding_agent now with the same task and folder, and say in a few words that you are doing it yourself.'
          : 'Tell the user it did not finish and why, in one short sentence. ' + (run.sessionId ? 'Offer to continue the session.' : ''),
  };
}

function endNote(run: RunView): string {
  return `${COMPUTER_USE_NOTE_PREFIX} The Claude session "${run.task.slice(0, 160)}" has ended. ${JSON.stringify(outcome(run))} ` +
    'This is a system note, not the user speaking. Do not start the same task again.';
}

async function follow(id: string) {
  const started = Date.now();
  while (Date.now() - started < FOLLOW_LIMIT_MS) {
    const { data } = await call<{ run: RunView }>(`/api/claude/${encodeURIComponent(id)}?waitMs=${FOLLOW_WAIT_MS}`);
    if (!data) {
      await new Promise((r) => setTimeout(r, 3000));
      continue;
    }
    if (!live(data.run.status)) {
      announceComputerUse(endNote(data.run));
      return;
    }
  }
}

function setupHelp(claude: ClaudeView | undefined): string | null {
  if (!claude) return null;
  const optional = ' Claude is optional: without it you do coding work with your own agent. Only explain how to connect it if the user asks.';
  if (!claude.installed) return `Claude Code is not installed on this computer.${optional} To connect it they would install Claude Code from claude.com/claude-code and sign in once.`;
  if (claude.signedIn === false) return `Claude Code is installed but not signed in.${optional} To connect it, call claude_agent with action "connect", which opens it in a terminal for them to sign in.`;
  return null;
}

/** Opens Claude Code in a terminal so the user can sign in there, in Claude's own sign-in. */
async function connect() {
  const { data } = await call<{ claude: ClaudeView }>('/api/claude?fresh=1');
  const claude = data?.claude;
  if (!claude) return { error: 'Could not check on Claude.' };
  if (!claude.installed || !claude.path) {
    return {
      connected: false,
      instruction:
        'Claude Code is not installed on this computer. Tell the user it is optional, and that if they want it they can install it from claude.com/claude-code (offer to open that page with open_url), then say "connect Claude" again.',
    };
  }
  if (claude.signedIn !== false) {
    return { connected: true, instruction: 'Claude Code is already installed and signed in. Tell the user it is connected and ready.' };
  }
  const opened = await call<{ ok: boolean }>('/api/terminal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: `"${claude.path}"` }),
  });
  if (!opened.data?.ok) return { error: opened.error ?? 'The terminal could not be opened.' };
  return {
    connected: false,
    terminal_opened: true,
    instruction: 'A terminal is open with Claude Code running. Tell the user to follow the sign-in it shows there; once they have, you can use Claude straight away.',
  };
}

async function begin(body: Record<string, unknown>, askedForClaude: boolean) {
  // The Authorize prompt should be up before the request has even been made.
  wakeComputerGate();
  const { data, error, refusal } = await call<{ run: RunView }>('/api/claude', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, waitMs: FIRST_WAIT_MS }),
  });
  if (!data && refusal?.unavailable) return doItYourself(String(body.task ?? ''), refusal, askedForClaude);
  if (!data) return { error: error ?? 'Claude could not be started.' };
  const run = data.run;
  if (!live(run.status)) return outcome(run);
  void follow(run.id);
  return {
    status: run.status === 'waiting' ? 'waiting_for_approval' : 'running',
    session: run.id,
    where: where(run),
    note:
      run.status === 'waiting'
        ? 'It is waiting for the user to approve it on screen. Ask them in one short sentence to tap Authorize. Claude\'s report will arrive later as a system note; do not call any other tool for this task and do not claim it is done.'
        : `Claude is working (${run.activity || 'starting'}). Tell the user in a few words that Claude is on it. The report will arrive as a system note; do not call any other tool for this task.`,
  };
}

export const CLAUDE_FUNCTIONS: JarvisFunction[] = [
  {
    name: 'claude_agent',
    label: 'Claude',
    description: 'Hand coding and engineering work to Claude Code on this computer, using your own Claude account: find and fix bugs, write and build code, and show what changed',
    responseTimeoutSecs: 30,
    tool: {
      type: 'function',
      name: 'claude_agent',
      description:
        'You can work with Claude: Claude Code, a full coding agent, when the user has it on this computer signed in to their own Claude account. It reads a whole codebase, finds the cause of a bug, edits files, runs builds and tests, and reports back. ' +
        'Use it only when the user says Claude by name ("ask Claude", "have Claude do it", "use Claude for this"). All other coding goes to coding_agent, which is your own. ' +
        'Claude is optional. If it is not connected, this tool hands the task to your own coding agent by itself and tells you so: never tell the user they need Claude, and never ask them to install or sign in to it unless they ask to connect it. ' +
        'Do not use it for ordinary file jobs in a project (finding, moving, renaming or deleting pictures, models and documents), for Jarvis\'s own features (widgets, printers, smart home, memory), for quick facts, or for one simple terminal command. ' +
        'Action "connect" is only for when the user asks to connect, set up or sign in to Claude: it opens Claude Code in a terminal for them to sign in. ' +
        'Actions: "start" begins a new session on a task (in the named Jarvis project\'s folder, the open project if none is named, or a full folder path when the code lives elsewhere). ' +
        '"continue" sends a follow-up to an earlier session, which remembers everything it did ("now also fix…", "undo that", "commit it"). ' +
        '"status" says what it is doing right now, or lists recent sessions and whether Claude is set up. "changes" returns the files it changed and the diff. "stop" ends a running session. ' +
        'The user approves each session on screen before it starts. It takes a few minutes, so say a short line and carry on talking; the report arrives by itself as a system note. ' +
        'Claude leaves its changes uncommitted for the user to review; it commits only when the task says to, and never pushes.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['start', 'continue', 'status', 'changes', 'stop', 'connect'], description: 'What to do. Defaults to "start" when a task is given.' },
          asked_for_claude: { type: 'boolean', description: 'True only when the user said Claude by name in this request.' },
          task: {
            type: 'string',
            description:
              'For start and continue: what Claude should do, stated fully, with the symptom, the goal and anything the user said about it (file names, error text, how to build or test). Claude cannot ask questions, so include everything.',
          },
          project: { type: 'string', description: 'For start: the Jarvis project whose folder to work in. Leave out for the open project.' },
          folder: { type: 'string', description: 'For start: a full folder path, when the code is not in a Jarvis project (e.g. "~/Desktop/Projects/OpenChess-firmware").' },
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
        if (!task) return { error: 'Say what Claude should do.' };
        return begin({ action: 'start', task, project: text(args.project) || undefined, folder: text(args.folder) || undefined }, args.asked_for_claude === true);
      }

      if (action === 'continue') {
        if (!task) return { error: 'Say what Claude should do next.' };
        return begin({ action: 'continue', task, run: session || undefined }, args.asked_for_claude === true);
      }

      if (action === 'connect') return connect();

      const { data, error } = await call<{ claude: ClaudeView; runs: RunView[] }>('/api/claude');
      if (!data) return { error: error ?? 'Could not check on Claude.' };
      const run = session ? data.runs.find((r) => r.id === session) : data.runs[0];

      if (action === 'status') {
        const help = setupHelp(data.claude);
        if (help) return { claude: 'not connected', instruction: help };
        const ready = { claude: 'ready', version: data.claude.version, signed_in_with: data.claude.authMethod ?? 'the account set up in Claude Code' };
        if (!run) return { ...ready, sessions: 'none yet', instruction: 'Claude is set up and has not been used from Jarvis yet.' };
        if (live(run.status)) {
          return {
            ...ready,
            session: run.id,
            status: run.status === 'waiting' ? 'waiting for approval on screen' : 'running',
            task: run.task.slice(0, 200),
            where: where(run),
            doing_now: run.activity,
            recent_steps: run.steps.slice(-6).map((s) => s.label),
            files_changed_so_far: run.changedFiles,
          };
        }
        return {
          ...ready,
          latest: outcome(run),
          other_sessions: data.runs.filter((r) => r.id !== run.id).slice(0, 6).map((r) => ({ session: r.id, task: r.task.slice(0, 100), where: where(r), status: r.status })),
        };
      }

      if (!run) return { error: session ? 'There is no Claude session with that id.' : 'There are no Claude sessions yet.' };

      if (action === 'changes') {
        const res = await call<{ changes: { files: string[]; stat?: string; diff?: string; note?: string } | null }>(`/api/claude/${encodeURIComponent(run.id)}?changes=1`);
        if (!res.data?.changes) return { error: res.error ?? 'Could not read the changes.' };
        return {
          session: run.id,
          where: where(run),
          ...res.data.changes,
          instruction:
            'Summarise what changed in a sentence or two; do not read code aloud. If the user wants to see it, put the diff on screen with show_widget. ' +
            'The changes are not committed: the user can ask Claude to commit them or undo them (action "continue").',
        };
      }

      if (action === 'stop') {
        if (!live(run.status)) return { success: false, message: 'No Claude session is running.' };
        await call(`/api/claude/${encodeURIComponent(run.id)}`, { method: 'DELETE' });
        return { success: true, message: 'Stopping Claude now. Any files it had already changed stay as they are.' };
      }

      return { error: `Unknown action "${action}". Use start, continue, status, changes, stop or connect.` };
    },
  },
  {
    name: 'open_terminal',
    label: 'Open a Terminal',
    description: 'Open a terminal window on this computer, in a folder or project, with a command already running if you want one',
    tool: {
      type: 'function',
      name: 'open_terminal',
      description:
        'Open a real terminal window on the user\'s screen that they can see and type in. Use it when the user asks for a terminal, command line, console or shell ("open a terminal", "open a terminal in the chess project"), ' +
        'or when something needs them at the keyboard: signing in to a command-line tool, an interactive program, a dev server or log they want to watch. ' +
        'Give "command" to have it already running in the window (e.g. "npm run dev", "ssh pi@raspberrypi.local", "python3"). ' +
        'When you only need a command\'s output to answer the user, use run_shell_command instead; that one runs out of sight and returns the result to you. This one does not return any output.',
      parameters: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'A Jarvis project whose folder to open the terminal in.' },
          folder: { type: 'string', description: 'A full folder path to open it in (e.g. "~/Desktop"). Leave both out for the home folder.' },
          command: { type: 'string', description: 'Optional. A command to start in the window. The window stays open afterwards.' },
        },
        required: [],
      },
    },
    handler: async (args) => {
      const { data, error } = await call<{ ok: boolean; app?: string; folder: string; project?: string }>('/api/terminal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: text(args.project) || undefined, folder: text(args.folder) || undefined, command: text(args.command) || undefined }),
      });
      if (!data?.ok) return { error: error ?? 'The terminal could not be opened.' };
      return {
        success: true,
        opened: data.app,
        where: data.project ? `the ${data.project} project` : data.folder,
        ...(text(args.command) ? { running: text(args.command) } : {}),
        instruction: 'The window is open on their screen. Say so in a few words. You cannot see what happens in it.',
      };
    },
  },
];
