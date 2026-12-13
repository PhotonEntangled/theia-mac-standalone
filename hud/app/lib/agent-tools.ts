import { disabledAbilities } from './abilities';
import { ownScreenTask } from './hudRegistry';
import { notifyError } from './notify';
import { announceComputerUse, COMPUTER_USE_NOTE_PREFIX, readToolkitOverrides, type JarvisFunction } from './functions';

/**
 * The voice agent's hand-off to the Agent Engine: a request that needs real
 * work on this computer goes to an execution agent that uses the tools,
 * checks the result, and reports back. Short tasks answer in the same call;
 * longer ones are announced when they finish, like computer use.
 */

// Every task now waits for the user's OK on screen first, so there is no point
// holding the voice turn: come back at once so Jarvis can ask for it.
const FIRST_WAIT_MS = 1_500;
const FOLLOW_WAIT_MS = 25_000;
/** A little past the engine's own time limit, so the end is always heard. */
const FOLLOW_LIMIT_MS = 22 * 60_000;

/**
 * Tells the HUD a task is starting, so it watches for an approval the task
 * stops to ask for. Sent before the request: a task can reach an approval
 * while this side is still waiting for its first answer.
 */
export const AGENT_TASK_EVENT = 'jarvis:agent-task';

function watchOnHud() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(AGENT_TASK_EVENT));
}

interface TaskView {
  id: string;
  objective: string;
  status: 'running' | 'completed' | 'failed' | 'blocked' | 'cancelled';
  activity: string;
  summary?: string;
  verified: boolean;
}

function spoken(task: TaskView) {
  const summary = task.summary ?? '';
  if (task.status === 'completed') {
    return {
      status: 'completed',
      verified: task.verified,
      summary,
      note: task.verified
        ? 'Done and checked. Tell the user the summary in one short sentence.'
        : 'It ran, but Jarvis could not confirm the result. Tell the user that honestly in one short sentence.',
    };
  }
  if (task.status === 'blocked') {
    return { status: 'blocked', summary, note: 'Tell the user what is needed from them, in one short sentence.' };
  }
  return {
    status: task.status,
    summary,
    note:
      'The agent already tried several different ways before stopping. Tell the user it did not work and why, in one short sentence, ' +
      'and offer one concrete next step if the summary suggests one. If they add a detail that changes things (a name, a location, a different goal), ' +
      'call jarvis_execute_task again with that detail in context.',
  };
}

function completionNote(task: TaskView): string {
  const result = spoken(task);
  return `${COMPUTER_USE_NOTE_PREFIX} The task "${task.objective}" has ended (${result.status}). ${result.summary} ` +
`This is a system note, not the user speaking. ${result.note}` +
    (task.status === 'completed' ? ' Do not call jarvis_execute_task for it again.' : '');
}

async function follow(id: string) {
  const started = Date.now();
  while (Date.now() - started < FOLLOW_LIMIT_MS) {
    try {
      const res = await fetch(`/api/agent/tasks/${encodeURIComponent(id)}?waitMs=${FOLLOW_WAIT_MS}`, { cache: 'no-store' });
      if (!res.ok) return;
      const { task } = (await res.json()) as { task: TaskView };
      if (task.status !== 'running') {
        announceComputerUse(completionNote(task));
        return;
      }
    } catch {
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

export type AgentStart =
  | { ok: true; task: TaskView }
  | { ok: false; error: string };

/**
 * Starts a task on the Agent Engine and, if it outlives `waitMs`, follows it
 * and announces the outcome. Shared by the voice tool and by direct tools
 * that hand over when their quick way fails.
 */
export async function startAgentTask(task: string, context?: string, waitMs = FIRST_WAIT_MS): Promise<AgentStart> {
  let res: Response;
  watchOnHud();
  // The Authorize prompt should be up before the request has even been made.
  window.dispatchEvent(new CustomEvent('jarvis:computer-gate'));
  try {
    res = await fetch('/api/agent/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task,
        context,
        waitMs,
        toolkit: readToolkitOverrides(),
        disabledAbilities: disabledAbilities(),
      }),
    });
  } catch (err) {
    // On screen as well as spoken (A117): there may be no call open to say it.
    notifyError('Task did not start', err instanceof Error && err.message ? err : 'Failed to fetch', { service: 'the Jarvis agent', level: 'warn' });
    return { ok: false, error: 'Could not reach the Jarvis agent.' };
  }
  const data = (await res.json().catch(() => ({}))) as { task?: TaskView; error?: string };
  if (!res.ok || !data.task) {
    const error = data.error ?? 'The Jarvis agent could not start.';
    notifyError('Task did not start', error, { service: 'the Jarvis agent', status: res.ok ? undefined : res.status, level: 'warn' });
    return { ok: false, error };
  }
  if (data.task.status === 'running') void follow(data.task.id);
  return { ok: true, task: data.task };
}

export const AGENT_FUNCTIONS: JarvisFunction[] = [
  {
    name: 'jarvis_execute_task',
    label: 'Do It on the Computer',
    description: 'Hand a task to the Jarvis agent, which does it on this computer and checks the result',
    responseTimeoutSecs: 30,
    tool: {
      type: 'function',
      name: 'jarvis_execute_task',
      description:
        'Hand a task to the Jarvis agent, which takes over this computer to do it and confirms it worked. The user has to approve it on screen every time, so use it only when the user has asked for something done on their computer ' +
        'that takes more than one step, needs troubleshooting, or involves their files, folders, settings, scripts or installed programs. ' +
        'Never use it for Jarvis\'s own features (widgets, the HUD, memories, settings inside Jarvis, the conversation, or anything inside a project on the Projects page: use project_command for that) and never to work around another tool that failed: ' +
        'say what went wrong and ask the user instead. ' +
        'Never use it to SSH into aletheia-server or inspect /srv/aletheia/* (use aletheia_dispatch_factory instead, which executes directly on aletheia-server without SSH; if local SSH is ever explicitly requested by the user, use host alias aletheia-tailnet). ' +
        'Examples: "why is my computer slow", "organise my Downloads folder", "find the PDF I saved last week and open it", "set up a Python project on my desktop", ' +
        '"what is taking up disk space", "open the 3D printing app" when the name is unclear. It runs commands, reads and writes files, searches the web, ' +
        'tries other approaches when one fails, and asks the user on screen before anything destructive. ' +
        'Do the task this way instead of telling the user how to do it, and instead of computer_use. Writing or changing code goes to coding_agent instead. Pass the user\'s goal as task.',
      parameters: {
        type: 'object',
        properties: {
          task: { type: 'string', description: 'What the user wants done, in their words, with any names or details they gave.' },
          context: { type: 'string', description: 'Anything from the conversation the task depends on, such as what was already tried.' },
        },
        required: ['task'],
      },
    },
    handler: async (args) => {
      const task = typeof args.task === 'string' ? args.task.trim() : '';
      if (!task) return { error: 'Say what you want done.' };
      const own = ownScreenTask(task);
      if (own) return { error: own };
      const context = typeof args.context === 'string' ? args.context.trim() : undefined;
      const started = await startAgentTask(task, context);
      if (!started.ok) return { error: started.error };
      const data = { task: started.task };
      if (data.task.status !== 'running') return spoken(data.task);
      return {
        status: 'running',
        doing: data.task.activity,
        note: /waiting for your ok/i.test(data.task.activity ?? '')
          ? 'It is waiting for the user to approve it on screen. Ask them in one short sentence to tap Authorize (or Deny). The result will arrive later as a system note. Do not call any other tool for this task.'
          : 'Still working in the background; the result will arrive as a system note. Tell the user in a few words that you are on it. Do not claim it is done, and do not call any other tool for this task.',
      };
    },
  },
];
