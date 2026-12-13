import { CODING_SESSION_EVENT, isLive, type CodeSession } from './coder';
import { CODER_FUNCTIONS, showCodingWidget } from './coder-tools';
import { announceComputerUse, COMPUTER_USE_NOTE_PREFIX, type JarvisFunction } from './functions';
import { noteOwner, type NoteOwner } from './message/bridge';
import { projectImage, type PreparedImage } from './imagePrep';
import type { Project } from './projects';

/**
 * `cad_agent`: Jarvis designs 3D models.
 *
 * A model is parametric source code plus everything built from it (STEP, STL,
 * a viewer file, pictures), kept in a project so it can be changed later. The
 * designing is done by Jarvis's modeler: the same sandboxed engine as the
 * coding agent, working in the model's folder with the modeling tools, and
 * shown live in the same widget. Every build is measured and checked (parts
 * that collide, clearances, whether each part fits the printer) before
 * anything is called done.
 */

const FIRST_WAIT_MS = 1_200;
const FOLLOW_WAIT_MS = 25_000;
const FOLLOW_LIMIT_MS = 95 * 60_000;
const SPOKEN_MAX = 1_800;

interface CadStatus { ready: boolean; reason?: string; versions?: string; setup: { running: boolean; step: string; startedAt?: number; error?: string; failedAt?: number } }
interface CadModel {
  name: string; project: string; projectId: string; rel: string; hasSource: boolean;
  /** The model's folder, and where its model.py is (inside it for current models). Only in the list from /api/cad. */
  home?: string; folder?: string;
  status?: 'passed' | 'failed'; size?: number[]; parts?: number; problems?: number; glb?: string; picture?: string;
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * Sorts out the reference files before the modeler starts. A picture that is
 * in the project is opened here and sent on as a PNG, because the window can
 * read formats (AVIF, WebP, SVG) that the modeler's viewer cannot. Everything
 * else goes by path for the server to find: inside the project, by name, or
 * under the home folder.
 */
async function prepareReferences(projectName: string, references: string[]): Promise<{ paths: string[]; pictures: PreparedImage[] }> {
  const paths: string[] = [];
  const pictures: PreparedImage[] = [];
  let project: Project | null = null;
  try {
    const res = await fetch(`/api/projects?find=${encodeURIComponent(projectName)}`, { cache: 'no-store' });
    if (res.ok) project = ((await res.json()) as { project?: Project }).project ?? null;
  } catch { /* the server looks for them by path instead */ }

  for (const raw of references) {
    const given = raw.replace(/\\/g, '/').replace(/^\.?\/+/, '').trim();
    if (!given) continue;
    const base = given.slice(given.lastIndexOf('/') + 1).toLowerCase();
    const matches = project
      ? project.files.filter((f) => f.path.toLowerCase() === given.toLowerCase()).concat(project.files.filter((f) => f.name.toLowerCase() === base))
      : [];
    const file = matches[0] && (matches.length === 1 || matches[0].path.toLowerCase() === given.toLowerCase() || new Set(matches.map((m) => m.path)).size === 1) ? matches[0] : null;
    if (project && file && file.kind === 'image' && !/^(png|jpe?g)$/.test(file.ext)) {
      try {
        pictures.push(await projectImage(project.id, file.path, { maxSide: 2000, as: 'png' }));
        continue;
      } catch { /* fall through: the server may be able to convert it */ }
    }
    paths.push(file ? file.path : raw);
  }
  return { paths, pictures };
}
const clip = (s: string, max = SPOKEN_MAX) => (s.length > max ? `${s.slice(0, max)}… [cut; the rest is in the widget]` : s);
const sizeOf = (m: CadModel) => (m.size ? `${m.size.map((n) => Math.round(n)).join(' x ')} mm` : undefined);

async function call<T>(url: string, init?: RequestInit): Promise<{ data: T | null; error: string | null; body: Record<string, unknown> | null }> {
  try {
    const res = await fetch(url, { cache: 'no-store', ...init });
    const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!res.ok || !body) return { data: null, error: body?.error ?? `The modeler answered ${res.status}.`, body: body as Record<string, unknown> | null };
    return { data: body, error: null, body: body as Record<string, unknown> };
  } catch {
    return { data: null, error: 'The modeler could not be reached.', body: null };
  }
}

const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Puts the finished model on the home screen as a turning 3D view. */
function showModel(model: CadModel): boolean {
  if (typeof window === 'undefined' || !model.glb) return false;
  const url = `/api/projects/files?id=${encodeURIComponent(model.projectId)}&name=${encodeURIComponent(model.glb)}&upright=1&t=${Date.now()}`;
  window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'home' } }));
  window.dispatchEvent(new CustomEvent('jarvis:open-model', { detail: { path: url, name: model.name } }));
  return true;
}

async function modelOf(session: CodeSession): Promise<CadModel | null> {
  const { data } = await call<{ models: CadModel[] }>('/api/cad');
  const tidy = (p?: string) => (p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
  const at = tidy(session.folder);
  return data?.models.find((m) => tidy(m.home) === at || tidy(m.folder) === at) ?? null;
}

/** What Jarvis is told when a modeling session has ended: the modeler's report, and what the last build actually said. */
async function outcome(s: CodeSession) {
  const model = await modelOf(s);
  const built = model?.status
    ? { last_build: model.status, overall_size: model ? sizeOf(model) : undefined, parts: model.parts, ...(model.problems ? { unresolved_problems: model.problems } : {}) }
    : { last_build: 'never built' };
  const shown = s.status === 'completed' && model?.status === 'passed' ? showModel(model) : false;
  const where = model ? (model.rel ? `the "${model.project}" project, in its "${model.rel}" folder` : `the "${model.project}" project`) : s.folder;
  if (s.status === 'completed') {
    return {
      status: 'completed',
      session: s.id,
      model: model?.name,
      where,
      ...built,
      report: clip(s.summary || 'It finished without writing a report.'),
      note:
        (model?.status === 'passed'
          ? `The last build passed its checks${shown ? ' and the model is now turning on the home screen' : ''}. `
          : 'The last build did NOT pass its checks, so the model is not finished: say so first, and say what is still wrong. ') +
        'Tell the user what was made in two or three short sentences in your own voice: what it is, how many parts, its size, and anything they must measure or decide before printing. No code, no file paths read aloud. ' +
        `The files are in ${where}: the assembly (STEP for CAD programs) at the top, a print folder with an STL per part, and a renders folder with the pictures. Offer to change it (action "design" with the same name) or to send a part to a printer.`,
    };
  }
  return {
    status: s.status,
    session: s.id,
    model: model?.name,
    where,
    ...built,
    reason: clip(s.error ?? (s.status === 'stopped' ? 'It was stopped.' : 'It did not finish.')),
    note:
      'The modeling did not finish. Say so in one short sentence and why. What exists so far is saved; it can be picked up again with action "design" and the same name' +
      (model?.status === 'failed' ? ', and the last build was failing its checks, so nothing should be printed from it.' : '.'),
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
        `${COMPUTER_USE_NOTE_PREFIX} The modeler has paused and needs the user's OK in the widget on screen: "${fresh[0].title}" (${fresh[0].detail.slice(0, 160)}). ` +
        'This is a system note, not the user speaking. Tell the user in one short sentence what it wants to do and that they can allow or deny it in the widget. You cannot answer it for them.',
        owner,
      );
    }
    if (!isLive(s.status)) {
      announceComputerUse(
        `${COMPUTER_USE_NOTE_PREFIX} The modeling session "${s.task.slice(0, 160)}" has ended. ${JSON.stringify(await outcome(s))} ` +
        'This is a system note, not the user speaking. Do not start the same task again.',
        owner,
      );
      return;
    }
  }
}

/** Watches the one-time download and tells Jarvis when it is over, either way. */
let watchingSetup = false;
async function followSetup(owner: NoteOwner) {
  if (watchingSetup) return;
  watchingSetup = true;
  try {
    await watchSetup(owner);
  } finally {
    watchingSetup = false;
  }
}

async function watchSetup(owner: NoteOwner) {
  const started = Date.now();
  while (Date.now() - started < 45 * 60_000) {
    await new Promise((r) => setTimeout(r, 3000));
    const { data } = await call<{ cad: CadStatus }>('/api/cad');
    if (!data || data.cad.setup.running) continue;
    announceComputerUse(
      data.cad.ready
        ? `${COMPUTER_USE_NOTE_PREFIX} The modeling tools have finished setting up and built a test model successfully. This is a system note, not the user speaking. Tell the user in one short sentence, and if they had asked for a model, start it now with cad_agent.`
        : `${COMPUTER_USE_NOTE_PREFIX} Setting up the modeling tools failed: ${data.cad.setup.error ?? 'no reason was given'}. This is a system note, not the user speaking. Tell the user plainly that it did not work and why, in one or two short sentences. Do not claim modeling is available.`,
      owner,
    );
    return;
  }
}

const ago = (at?: number) => {
  if (!at) return '';
  const mins = Math.round((Date.now() - at) / 60_000);
  return mins < 1 ? 'under a minute ago' : mins === 1 ? 'a minute ago' : mins < 90 ? `${mins} minutes ago` : `${Math.round(mins / 60)} hours ago`;
};

/** Where the modeling tools stand on this computer, as something Jarvis can say. Read fresh every time: never answered from memory. */
function setupReport(cad: CadStatus) {
  if (cad.ready) return { modeling_tools: 'ready', instruction: 'The modeling tools are set up and working on this computer.' };
  if (cad.setup.running) {
    return {
      modeling_tools: 'setting up',
      doing_now: cad.setup.step,
      started: ago(cad.setup.startedAt),
      instruction: 'Setup is still running. Tell the user what it is doing now and that it is not ready yet. A system note arrives when it ends.',
    };
  }
  if (cad.setup.error) {
    return {
      modeling_tools: 'setup FAILED',
      failed: ago(cad.setup.failedAt),
      reason: cad.setup.error,
      instruction: 'Setup has finished and it failed. Say so plainly, with the reason in one sentence, and that modeling is not available. Do not say it is still downloading. Offer to try again (action "setup") only once; if it has already failed twice for the same reason, say it needs fixing rather than retrying.',
    };
  }
  return {
    modeling_tools: 'not set up',
    instruction: 'The modeling tools have not been downloaded on this computer, and nothing is downloading now.',
  };
}

const needsSetup = (cad?: CadStatus) => ({
  needs_setup: true,
  ...(cad ? setupReport(cad) : {}),
  instruction: cad?.setup.running
    ? 'The modeling tools are still being set up. Tell the user it is not ready yet and that you will start as soon as it is. Do not call this tool again until the system note arrives.'
    : cad?.setup.error
      ? 'The model was NOT started: the last setup of the modeling tools failed, for the reason above. Tell the user that plainly. Do not offer the download as if it were new; offer to try the setup again only if they want.'
      : 'Modeling needs a one-time download of a few hundred megabytes of tools onto this computer, and it takes a few minutes. Tell the user that in one sentence and ask if you should go ahead. Only if they say yes, call cad_agent with action "setup". Do not try to model another way in the meantime.',
});

export const CAD_FUNCTIONS: JarvisFunction[] = [
  {
    name: 'cad_agent',
    label: '3D Modeler',
    description: 'Let Jarvis design 3D models himself: parametric parts and whole assemblies, checked for fit and printability, with STEP and STL files and pictures',
    responseTimeoutSecs: 30,
    tool: {
      type: 'function',
      name: 'cad_agent',
      description:
        'You are a capable mechanical designer. This is how you make and change 3D models: it starts your modeler, which writes the model as parametric source, builds it, measures it, checks that parts do not collide and fit together and fit the printer, looks at pictures of the result, and fixes what is wrong before reporting back. ' +
        'Use it whenever the user wants something designed, modeled or CADed, or an existing model changed, resized, parameterized, split into parts or remade: "design a vending machine that holds four cans and runs off a standard servo", "make me a bracket for…", "make the lid 5 mm taller", "make it hold six cans instead", "turn this STL into something I can edit", "add a cable slot to the base". ' +
        'It makes real geometry with real dimensions (STEP, plus an STL for each printed part). Never use an image tool for this, and never describe a design in words when the user asked for a model. ' +
        'Do not use it to slice or print a model that already exists (that is the printer tools), to find a model on the internet, or for electronics and circuit boards. ' +
        'Actions: "design" starts work. Give "name": a short name for the model ("vending machine", "servo bracket"). If a model with that name already exists its source is opened and changed; otherwise a new one is started. ' +
        'Give "task": the user\'s request in their own words, then everything else they said about it: what it is for, every size, count and part they named, which printer, which bought parts (which servo, which screws), how it should work, how it should look. The modeler cannot ask questions, so include it all. Do not add requirements of your own or turn it into an engineering brief: the modeler is the designer and chooses whatever the user left open, and tells you what it chose. ' +
        'To copy or change a model file the user already has (an STL, 3MF or STEP), pass its path as "reference"; photos, sketches and datasheets are passed the same way, and the modeler looks at them itself. ' +
        'When the user says to work from the pictures or files in a project, pass every one of them in "reference" by its path inside the project, exactly as project_command "look" lists it (e.g. "images.jpeg", "photos/front.png"); a file name alone is enough when it is unique. A full path on the computer also works. ' +
        'If a reference cannot be found, look at the project again and retry with the right path; do not ask the user for a folder path. ' +
        '"measure" answers a question about a model without changing it (how big, how many parts, hole sizes, wall thickness, best way up to print): give "name" for one of your models or "file" for any model file. ' +
        '"list" names the models you have made. "show" puts a model on screen as a turning 3D view. "stop" ends the modeler; "setup" downloads the modeling tools the first time (only after the user agrees). ' +
        '"status" says where things stand right now: whether the modeling tools are ready, still setting up or failed to set up, and what the modeler is doing. Whenever the user asks how a model or the setup is going ("are they ready?", "is it done?", "how is it going?"), call status and answer from what it returns; never answer that from what you remember of the conversation, because setup and modeling finish or fail on their own. ' +
        'Designing takes from a few minutes to over half an hour for an assembly. Say a short line and carry on; a widget shows each step, and the report arrives by itself as a system note. Do not claim it is done before that note, and when it arrives say honestly whether the checks passed.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['design', 'measure', 'list', 'show', 'status', 'stop', 'setup'], description: 'What to do. Defaults to "design" when a task is given.' },
          name: { type: 'string', description: 'The model\'s name, in a few words. For design: an existing model with this name is changed; otherwise a new one is made. For measure and show: which model.' },
          task: { type: 'string', description: 'For design: the request in the user\'s own words, with every number and requirement they gave and nothing they did not; for a change, exactly what should be different.' },
          project: { type: 'string', description: 'For design: the project to keep the model in, by name. Leave out to use the open project (or a new one named after the model).' },
          reference: { type: 'array', items: { type: 'string' }, description: 'For design: files to work from. A path inside the project as "look" lists it ("images.jpeg", "photos/front.png"), or a path on the computer ("~/Downloads/bracket.stl").' },
          file: { type: 'string', description: 'For measure: the path of any model file (.stl, .3mf, .obj, .step) on this computer.' },
          part: { type: 'string', description: 'For measure: one part of the model, by its name. Leave out for the whole thing.' },
        },
        required: [],
      },
    },
    handler: async (args) => {
      const task = text(args.task);
      const name = text(args.name);
      const action = text(args.action) || (task ? 'design' : 'list');

      const owner = noteOwner();

      if (action === 'stop') return CODER_FUNCTIONS[0].handler({ action });

      if (action === 'status') {
        const { data, error } = await call<{ cad: CadStatus; models: CadModel[] }>('/api/cad');
        if (!data) return { error: error ?? 'Could not check on the modeling tools.' };
        const tools = setupReport(data.cad);
        if (!data.cad.ready) return tools;
        const sessions = await call<{ sessions: CodeSession[] }>('/api/coder');
        const latest = sessions.data?.sessions.find((x) => x.kind === 'cad');
        if (!latest) return { modeling_tools: 'ready', modeler: 'idle', models_made: data.models.length, instruction: 'The tools are ready and no model is being worked on.' };
        if (!isLive(latest.status)) return { modeling_tools: 'ready', modeler: 'idle', latest: await outcome(latest) };
        return {
          modeling_tools: 'ready',
          modeler: latest.status === 'waiting' ? 'paused: waiting for the user\'s OK in the widget' : 'working',
          model: latest.title,
          doing_now: latest.activity,
          started: ago(latest.startedAt),
          ...(latest.approvals[0] ? { wants: `${latest.approvals[0].title} ${latest.approvals[0].detail.slice(0, 200)}` } : {}),
          recent_steps: latest.feed.filter((f) => f.kind !== 'say').slice(-6).map((f) => f.text.slice(0, 120)),
        };
      }

      if (action === 'setup') {
        const { data, error } = await call<{ cad: CadStatus }>('/api/cad', post({ action: 'setup' }));
        if (!data) return { error: error ?? 'Setup could not start.' };
        if (data.cad.ready) return { ready: true, instruction: 'The modeling tools are already set up. Go ahead with the design.' };
        void followSetup(owner);
        return {
          started: true,
          doing: data.cad.setup.step,
          instruction: 'The download has started and takes a few minutes. Tell the user in one short sentence; a system note arrives when it is ready or if it fails. Do not call this tool again until then.',
        };
      }

      if (action === 'list' || action === 'show') {
        const { data, error } = await call<{ cad: CadStatus; models: CadModel[] }>('/api/cad');
        if (!data) return { error: error ?? 'Could not look up the models.' };
        if (action === 'list') {
          if (!data.models.length) return { models: [], instruction: data.cad.ready ? 'You have not designed any models yet.' : 'You have not designed any models yet, and the modeling tools are not set up on this computer.' };
          return {
            models: data.models.slice(0, 30).map((m) => ({ name: m.name, project: m.project, size: sizeOf(m), parts: m.parts, last_build: m.status ?? 'never built' })),
            instruction: 'Name them briefly; do not read every number.',
          };
        }
        const want = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
        const model = (want ? data.models.find((m) => m.name.replace(/[^a-z0-9]+/g, '') === want) ?? data.models.find((m) => m.name.replace(/[^a-z0-9]+/g, '').includes(want)) : data.models[0]) ?? null;
        if (!model) return { error: `No model called "${name}".`, models: data.models.slice(0, 20).map((m) => m.name) };
        if (!showModel(model)) return { error: `"${model.name}" has not been built yet, so there is nothing to show.` };
        return { success: true, model: model.name, last_build: model.status, instruction: model.status === 'passed' ? 'It is on screen.' : 'It is on screen, but its last build did not pass its checks: say so.' };
      }

      if (action === 'measure') {
        const file = text(args.file);
        if (!name && !file) return { error: 'Say which model or which file to measure.' };
        const { data, error, body } = await call<{ measured: Record<string, unknown> | null }>('/api/cad', post({ action: 'measure', name, file, part: text(args.part) }));
        if (body?.needs_setup) return needsSetup(body.cad as CadStatus | undefined);
        if (!data) return { error: error ?? 'It could not be measured.', ...(body?.models ? { models: body.models } : {}) };
        return {
          measured: data.measured,
          instruction: 'All lengths are millimetres. Answer what was asked with the two or three numbers that matter; do not read the whole report. If the user asked for something that is not in it, say so rather than estimating.',
        };
      }

      if (action !== 'design') return { error: `Unknown action "${action}". Use design, measure, list, show, status, stop or setup.` };
      if (!task) return { error: 'Say what to design or what to change.' };
      if (!name) return { error: 'Give the model a short name, so it can be found again later.' };

      const given = Array.isArray(args.reference) ? args.reference.filter((r): r is string => typeof r === 'string') : typeof args.reference === 'string' ? [args.reference] : [];
      const refs = await prepareReferences(text(args.project), given);
      const { data, error, body } = await call<{ session: CodeSession; model: CadModel; created: boolean; createdProject: boolean }>(
        '/api/cad',
        post({ action: 'start', task, name, project: text(args.project), reference: refs.paths, referencePictures: refs.pictures, waitMs: FIRST_WAIT_MS }),
      );
      if (body?.needs_setup) return needsSetup(body.cad as CadStatus | undefined);
      if (!data) {
        return {
          error: error ?? 'The modeler could not start.',
          ...(body?.models ? { models: body.models, instruction: 'Ask the user which of these they mean, then call again with that exact name.' } : {}),
          ...(body?.unavailable ? { instruction: 'The engine that does the modeling is not available on this computer. Tell the user plainly; do not attempt the model another way.' } : {}),
        };
      }
      const s = data.session;
      showCodingWidget(s.id, { started: true });
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CODING_SESSION_EVENT, { detail: { id: s.id } }));
      if (!isLive(s.status)) return outcome(s);
      void follow(s, owner);
      return {
        status: 'working',
        session: s.id,
        model: data.model.name,
        project: data.model.project,
        ...(data.created ? { new_model: true } : { changing_existing_model: true }),
        ...(data.createdProject ? { new_project: `A project called "${data.model.project}" was made to keep it in.` } : {}),
        note:
          'Your modeler has started and a widget on the home screen shows each step. Tell the user in a few words that you are on it. ' +
          'A single part takes a few minutes; an assembly can take half an hour or more. The report arrives by itself as a system note, with whether the checks passed. Do not call another tool for this model and do not claim it is done.',
      };
    },
  },
];
