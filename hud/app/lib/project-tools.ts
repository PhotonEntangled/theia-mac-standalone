import type { JarvisFunction } from './functions';
import { projectImage } from './imagePrep';
import { ORGANIZED_EVENT, sendProjectsCommand, type OrganizedDetail, type Project, type ProjectSummary } from './projects';

/**
 * `project_command`: one tool for everything Jarvis does with projects, so the
 * voice agent carries a single description instead of a dozen. A project is a
 * real folder on this machine; the result always includes that folder so
 * Jarvis can also put files there with his shell or file tools.
 */

type Json = Record<string, unknown>;

async function request<T>(url: string, init?: RequestInit): Promise<{ data: T | null; error: string | null; extra?: Json }> {
  try {
    const res = await fetch(url, { cache: 'no-store', ...init });
    const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!res.ok || !body) return { data: null, error: body?.error ?? `The projects service answered ${res.status}.`, extra: (body ?? undefined) as Json | undefined };
    return { data: body, error: null };
  } catch {
    return { data: null, error: 'The projects service could not be reached.' };
  }
}

const post = (body: Json): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const patch = (body: Json): RequestInit => ({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** What Jarvis is told about a project: enough to talk about it, not the whole record. */
function brief(p: Project) {
  const open = p.tasks.filter((t) => !t.done).map((t) => t.text);
  return {
    project: p.name,
    status: p.status,
    folder: p.folder,
    folders: p.folders.filter((f) => f.dir === '').map((f) => `${f.name} (${f.count} files)`),
    files: p.files.slice(0, 60).map((f) => f.path),
    tasks_done: p.tasks.length - open.length,
    tasks_open: open.slice(0, 15),
    next_task: open[0] ?? null,
    ...(p.notes.trim() ? { notes: p.notes.trim().slice(0, 600) } : {}),
    ...(p.jobs.length ? { last_sent: `${p.jobs[0].file} to the ${p.jobs[0].machineName}` } : {}),
  };
}

/** The named project, or the one that is open when no name is given. */
async function find(name: unknown): Promise<{ project: Project } | { error: string }> {
  const { data, error, extra } = await request<{ project: Project }>(`/api/projects?find=${encodeURIComponent(text(name))}`);
  if (data) return { project: data.project };
  const names = Array.isArray(extra?.projects) ? (extra.projects as string[]) : [];
  return {
    error:
      `${error ?? 'No project found.'} ` +
      (names.length ? `The projects are: ${names.join(', ')}.` : 'There are no projects yet; use action "create" to start one.'),
  };
}

// ── Looking inside a project and moving things about ────────────────────────

/** A folder path as the project stores it: forward slashes, no slash at either end; "" is the top. */
const folderPath = (v: unknown): string => {
  const p = text(v).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return /^(\.|root|top|home|the top|project root)?$/i.test(p) ? '' : p;
};

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

const sizeOf = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;

/** What is directly inside one folder. */
function listing(p: Project, dir: string) {
  return {
    viewing: dir || '(top of the project)',
    folders: p.folders.filter((f) => f.dir === dir).map((f) => ({ path: f.path, files_inside: f.count })),
    files: p.files.filter((f) => f.dir === dir).map((f) => ({ path: f.path, kind: f.kind, size: sizeOf(f.size) })),
  };
}

/** The whole project as an indented outline, so the nesting can be seen at once. */
function outline(p: Project, limit = 220): string {
  const lines: string[] = [];
  const walk = (dir: string, depth: number) => {
    const pad = '  '.repeat(depth);
    for (const folder of p.folders.filter((f) => f.dir === dir).sort((a, b) => a.name.localeCompare(b.name))) {
      lines.push(`${pad}${folder.name}/  (${folder.count} files)`);
      walk(folder.path, depth + 1);
    }
    for (const file of p.files.filter((f) => f.dir === dir).sort((a, b) => a.name.localeCompare(b.name))) lines.push(`${pad}${file.name}`);
  };
  walk('', 0);
  return lines.length > limit ? `${lines.slice(0, limit).join('\n')}\n… and ${lines.length - limit} more lines; look inside a folder to see the rest.` : lines.join('\n');
}

/** Finds a file or folder from what was said: its exact path, or its name when only one thing has that name. */
function resolvePath(p: Project, raw: string): { path: string } | { error: string } {
  const want = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
  if (!want) return { error: 'No path was given.' };
  const all = [...p.folders.map((f) => f.path), ...p.files.map((f) => f.path)];
  const exact = all.find((x) => x === want) ?? all.find((x) => x.toLowerCase() === want.toLowerCase());
  if (exact) return { path: exact };
  const byName = all.filter((x) => baseName(x).toLowerCase() === baseName(want).toLowerCase());
  if (byName.length === 1) return { path: byName[0] };
  if (byName.length > 1) return { error: `"${raw}" matches more than one thing: ${byName.join(', ')}. Use the full path.` };
  // Without the ending: "bracket" for "bracket.stl".
  const loose = all.filter((x) => baseName(x).toLowerCase().replace(/\.[a-z0-9]{1,8}$/, '') === baseName(want).toLowerCase());
  if (loose.length === 1) return { path: loose[0] };
  return { error: `Nothing in the project is called "${raw}". Use action "look" to see what is there.` };
}

/** Makes sure a folder exists, creating each missing level. Returns the project as it then is. */
async function ensureFolder(project: Project, dir: string): Promise<{ project: Project } | { error: string }> {
  let current = project;
  let built = '';
  for (const part of dir.split('/').filter(Boolean)) {
    const next = built ? `${built}/${part}` : part;
    const existing = current.folders.find((f) => f.path.toLowerCase() === next.toLowerCase());
    if (existing) { built = existing.path; continue; }
    const { data, error } = await request<{ path: string; project: Project }>('/api/projects/files', patch({ id: project.id, mkdir: part, dir: built }));
    if (!data) return { error: error ?? 'The folder could not be made.' };
    current = data.project;
    built = data.path;
  }
  return { project: current };
}

/**
 * Moves files and folders into `dest`, then takes away any folder the move
 * left empty. Says exactly what moved and what did not, from the project as
 * it is afterwards, never from what was asked.
 */
async function moveItems(project: Project, paths: string[], dest: string): Promise<Json> {
  const made = await ensureFolder(project, dest);
  if ('error' in made) return made;
  const target = dest ? made.project.folders.find((f) => f.path.toLowerCase() === dest.toLowerCase())?.path ?? dest : '';
  const before = new Set([...made.project.files.map((f) => f.path), ...made.project.folders.map((f) => f.path)]);
  const { data, error } = await request<{ project: Project }>('/api/projects/files', patch({ id: project.id, move: paths, dir: target }));
  if (!data) return { error };

  const after = new Set([...data.project.files.map((f) => f.path), ...data.project.folders.map((f) => f.path)]);
  const moved = paths.filter((p) => before.has(p) && !after.has(p));
  const stayed = paths.filter((p) => after.has(p));

  // Folders the things came out of, and their parents, go if they are now empty.
  const emptied = new Set<string>();
  for (const p of moved) {
    for (let d = parentOf(p); d && d !== target && !target.startsWith(`${d}/`); d = parentOf(d)) emptied.add(d);
  }
  let finalProject = data.project;
  let removedFolders: string[] = [];
  if (emptied.size) {
    const pruned = await request<{ removed: string[]; project: Project }>('/api/projects/files', patch({ id: project.id, prune: [...emptied] }));
    if (pruned.data) { finalProject = pruned.data.project; removedFolders = pruned.data.removed; }
  }
  refresh();
  sendProjectsCommand({ command: 'enter', id: project.id, dir: target });
  return {
    success: moved.length > 0,
    moved: moved.length,
    ...(stayed.length ? { not_moved: stayed, why: 'Already in that folder, or the move would nest folders more than six deep.' } : {}),
    ...(removedFolders.length ? { empty_folders_removed: removedFolders } : {}),
    now: listing(finalProject, target),
    note: moved.length ? 'Say what moved in one short sentence. If something did not move, say so.' : 'Nothing moved. Say so, and why.',
  };
}

function show(project: Project): void {
  window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'projects' } }));
  sendProjectsCommand({ command: 'open', id: project.id });
}

const refresh = () => sendProjectsCommand({ command: 'refresh' });

/**
 * Has the Projects page organize a project and waits for it to finish. The
 * page does the work because it is the one that can draw the pictures Jarvis
 * looks at. It may still be opening, so the request is repeated until the page
 * says it has started.
 */
function organizeOnPage(project: Project): Promise<OrganizedDetail> {
  return new Promise((resolve) => {
    let started = false;
    const timers: number[] = [];
    const finish = (detail: OrganizedDetail) => {
      timers.forEach((t) => window.clearTimeout(t));
      window.removeEventListener(ORGANIZED_EVENT, onEvent);
      resolve(detail);
    };
    const onEvent = (e: Event) => {
      const detail = (e as CustomEvent<OrganizedDetail>).detail;
      if (detail?.id !== project.id) return;
      if (detail.started) { started = true; return; }
      finish(detail);
    };
    window.addEventListener(ORGANIZED_EVENT, onEvent);
    for (const delay of [900, 2500, 5000, 9000]) {
      timers.push(window.setTimeout(() => {
        if (!started) sendProjectsCommand({ command: 'organize', id: project.id });
      }, delay));
    }
    timers.push(window.setTimeout(() => {
      finish(started
        ? { id: project.id, summary: 'It is taking a while and is still working on screen.' }
        : { id: project.id, error: 'The Projects page did not respond.' });
    }, 105_000));
  });
}

function safeFileName(raw: string, fallbackExt: string): string {
  // Forward slashes are kept: "docs/wiring.md" puts the file in a subfolder.
  let name = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
  if (!name) name = `file-${Date.now()}`;
  if (!/\.[A-Za-z0-9]{1,8}$/.test(name)) name = `${name}.${fallbackExt}`;
  return name;
}

export const PROJECT_FUNCTIONS: JarvisFunction[] = [
  {
    name: 'project_command',
    label: 'Projects',
    description: 'Create and open projects, add files, notes, tasks and generated images to a project folder, and report what is left to do',
    responseTimeoutSecs: 115,
    tool: {
      type: 'function',
      name: 'project_command',
      description:
        'Work with the user\'s projects: one folder per thing they are building, shown on the Projects page as a blueprint of files with a task list. ' +
        'Use it whenever the user mentions a project, asks what is left or what is next on one, or asks to add, save, write or put something in a project. ' +
        '"project" is the project\'s name; leave it out to mean the one that is open. ' +
        'Actions: "list" all projects. "create" a project (name, optional description) and open it. "open" shows a project on screen. "status" reports files, open tasks and the next task. ' +
        'To work inside a project folder yourself, use these, never jarvis_execute_task or the computer: ' +
        '"look" lists what is in the project: the whole folder outline, and the files and folders directly inside one folder (path; leave it out for the top). It also opens that folder on screen. Look before you move anything, and look again inside a folder to go down a level. ' +
        '"move" puts files or folders (paths, one per line) into a folder (to; leave out for the top of the project). The folder is made if it does not exist, and folders left empty are removed. ' +
        '"flatten" brings everything inside a folder (path) up one level, or into "to", and removes the emptied folder: use it when things are buried too deep. ' +
        '"rename" gives a file or folder (path) a new name (name). "make_folder" makes a folder (path, e.g. "Print files/Lids"). ' +
        '"view" is how you see pictures: it looks at one or more image files in the project (paths, one per line; text = anything in particular you want to know) and tells you what they show. Use it whenever the user asks you to look at, check, describe or work from a picture, and before describing or passing on any image you have not viewed. Never say you cannot see an image, and never describe one from its file name. ' +
        'When the user asks to reorganise, bring things to the top, un-nest or sort a project a particular way, look first, then do it with move, flatten and rename, and say what changed. ' +
        '"organize" is only for a general clean-up with no instructions: it tidies a messy project by yourself: it looks at pictures and 3D models whose file names say nothing, gives them proper names, sorts files into subfolders and rearranges the blueprint. Use it when asked to organize, clean up, sort or rename the files. It takes up to a minute; say the summary it returns. "tidy" only straightens the layout. ' +
        '"add_file" writes a text file into the project (filename with extension, content): notes, code, wiring tables, BOMs as .md or .csv, G-code. Put it in a subfolder with a path like "docs/wiring.md". ' +
        '"generate_image" makes a picture from a prompt and saves it in the project. "import_file" copies a file already on this computer into the project (path). ' +
        '"add_tasks" adds tasks (tasks: one per line). "complete_task" ticks off the task matching text. "add_note" appends text to the project notes. "set_status" sets idea, active, blocked or done. ' +
        '"tools" shows or hides the machines dock. ' +
        'Every result includes the project folder path; anything else you write there with run_shell_command also appears on the blueprint. Say what you did in one short sentence.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'create', 'open', 'status', 'look', 'view', 'move', 'flatten', 'rename', 'make_folder', 'organize', 'tidy', 'add_file', 'generate_image', 'import_file', 'add_tasks', 'complete_task', 'add_note', 'set_status', 'tools'],
            description: 'What to do.',
          },
          project: { type: 'string', description: 'Project name. Omit for the project that is open.' },
          name: { type: 'string', description: 'create: the new project\'s name. rename: the new name for the file or folder.' },
          paths: { type: 'string', description: 'move: the files and folders to move, one path per line, as "look" lists them. view: the pictures to look at, one path per line; leave out to look at every picture in the folder given by path.' },
          to: { type: 'string', description: 'move, flatten: the folder to put things in. Leave out for the top of the project.' },
          description: { type: 'string', description: 'create: one line on what is being built.' },
          filename: { type: 'string', description: 'add_file or generate_image: file name with extension, e.g. "wiring.md" or "concept.png".' },
          content: { type: 'string', description: 'add_file: the full text of the file.' },
          prompt: { type: 'string', description: 'generate_image: what the picture should show.' },
          path: { type: 'string', description: 'look, flatten, make_folder: a folder inside the project, e.g. "Models/Printable". rename: the file or folder to rename. import_file: path of a file on this computer, e.g. "~/Downloads/bracket.stl".' },
          tasks: { type: 'string', description: 'add_tasks: the tasks, one per line.' },
          text: { type: 'string', description: 'complete_task: words from the task. add_note: the note. view: what you want to know about the pictures.' },
          status: { type: 'string', enum: ['idea', 'active', 'blocked', 'done'], description: 'set_status: the new status.' },
          show: { type: 'boolean', description: 'tools: true to show the machines dock, false to hide it.' },
        },
        required: ['action'],
      },
    },
    handler: async (args) => {
      const action = text(args.action) || 'status';

      if (action === 'list') {
        const { data, error } = await request<{ projects: ProjectSummary[]; activeId: string | null }>('/api/projects');
        if (!data) return { error };
        return {
          open_project: data.projects.find((p) => p.id === data.activeId)?.name ?? null,
          projects: data.projects.map((p) => ({
            name: p.name,
            status: p.status,
            files: p.fileCount,
            tasks: `${p.tasksDone}/${p.tasksTotal} done`,
            next_task: p.nextTask,
          })),
        };
      }

      if (action === 'create') {
        const name = text(args.name) || text(args.project);
        if (!name) return { error: 'Say what to call the project.' };
        const { data, error } = await request<{ project: Project }>('/api/projects', post({ name, description: text(args.description), who: 'jarvis' }));
        if (!data) return { error };
        show(data.project);
        return { success: true, created: data.project.name, folder: data.project.folder, note: 'The empty blueprint is on screen.' };
      }

      if (action === 'tools') {
        window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'projects' } }));
        sendProjectsCommand({ command: 'tools', show: args.show !== false });
        return { success: true };
      }

      const found = await find(args.project);
      if ('error' in found) return found;
      const { project } = found;

      switch (action) {
        case 'open': {
          show(project);
          return { success: true, ...brief(project) };
        }
        case 'status':
          return brief(project);

        case 'look': {
          const dir = folderPath(args.path);
          let folder = dir ? project.folders.find((f) => f.path.toLowerCase() === dir.toLowerCase()) ?? null : null;
          if (dir && !folder) {
            const found = resolvePath(project, dir);
            folder = 'path' in found ? project.folders.find((f) => f.path === found.path) ?? null : null;
            if (!folder) return { error: `There is no folder "${dir}" in this project.`, outline: outline(project) };
          }
          show(project);
          sendProjectsCommand({ command: 'enter', id: project.id, dir: folder?.path ?? '' });
          return {
            project: project.name,
            ...listing(project, folder?.path ?? ''),
            outline: outline(project),
            note: 'Paths are written from the top of the project. Use them exactly in move, flatten and rename.' +
              (project.files.some((f) => f.kind === 'image') ? ' You have not seen any of the pictures yet: use action "view" with their paths to see what they show.' : ''),
          };
        }

        case 'view': {
          const asked = (text(args.paths) || (/\.[a-z0-9]{2,5}$/i.test(text(args.path)) ? text(args.path) : '')).split(/\r?\n|;\s*/).map((p) => p.trim()).filter(Boolean);
          const images = project.files.filter((f) => f.kind === 'image');
          let chosen: string[] = [];
          const problems: string[] = [];
          if (asked.length) {
            for (const item of asked) {
              const found = resolvePath(project, item);
              if ('error' in found) { problems.push(found.error); continue; }
              if (images.some((f) => f.path === found.path)) chosen.push(found.path);
              else problems.push(`${found.path} is not a picture.`);
            }
          } else {
            // No paths: every picture in the folder named, or in the whole project when there are only a few.
            const dir = folderPath(/\.[a-z0-9]{2,5}$/i.test(text(args.path)) ? '' : args.path);
            const here = images.filter((f) => (dir ? f.path.startsWith(`${dir}/`) : true));
            chosen = here.sort((a, b) => b.mtime - a.mtime).map((f) => f.path);
          }
          chosen = [...new Set(chosen)];
          if (!chosen.length) {
            return { error: problems.join(' ') || 'There are no pictures in this project to look at.', pictures: images.slice(0, 40).map((f) => f.path) };
          }
          const looking = chosen.slice(0, 6);
          const prepared: Array<{ path: string; dataUrl: string }> = [];
          for (const path of looking) {
            try {
              prepared.push({ path, dataUrl: (await projectImage(project.id, path, { maxSide: 1280, as: 'jpeg' })).dataUrl });
            } catch (err) {
              problems.push(`${path}: ${err instanceof Error ? err.message : 'could not be opened'}`);
            }
          }
          if (!prepared.length) return { error: problems.join(' ') };
          const { data, error } = await request<{ seen: string }>('/api/projects/view', post({ id: project.id, images: prepared, question: text(args.text) }));
          if (!data) return { error: error ?? 'The pictures could not be looked at.' };
          return {
            project: project.name,
            viewed: prepared.map((p) => p.path),
            seen: data.seen,
            ...(chosen.length > looking.length ? { not_viewed_yet: chosen.slice(6), why: 'Six at a time. Call view again with these paths to see the rest.' } : {}),
            ...(problems.length ? { problems } : {}),
            note: 'This is what the pictures show. Use it as if you had looked at them yourself; do not say you were told.',
          };
        }

        case 'move': {
          const raw = text(args.paths) || text(args.path);
          const wanted = raw.split(/\r?\n|;\s*/).map((p) => p.trim()).filter(Boolean);
          if (!wanted.length) return { error: 'Say which files or folders to move, one path per line in paths.' };
          const paths: string[] = [];
          const missing: string[] = [];
          for (const item of wanted) {
            const found = resolvePath(project, item);
            if ('path' in found) paths.push(found.path);
            else missing.push(found.error);
          }
          if (!paths.length) return { error: missing.join(' '), outline: outline(project) };
          show(project);
          const result = await moveItems(project, [...new Set(paths)], folderPath(args.to));
          return { ...result, ...(missing.length ? { not_found: missing } : {}) };
        }

        case 'flatten': {
          const found = resolvePath(project, folderPath(args.path));
          const folder = 'path' in found ? project.folders.find((f) => f.path === found.path) : null;
          if (!folder) return { error: 'Say which folder to flatten, in path. Use "look" to see the folders.', outline: outline(project) };
          const inside = [
            ...project.folders.filter((f) => f.dir === folder.path).map((f) => f.path),
            ...project.files.filter((f) => f.dir === folder.path).map((f) => f.path),
          ];
          if (!inside.length) return { error: `${folder.path} is already empty.` };
          show(project);
          return moveItems(project, inside, args.to === undefined || args.to === null ? folder.dir : folderPath(args.to));
        }

        case 'rename': {
          const found = resolvePath(project, text(args.path));
          if ('error' in found) return { error: found.error, outline: outline(project) };
          const name = text(args.name) || text(args.to);
          if (!name) return { error: 'Say the new name, in name.' };
          const { data, error } = await request<{ path: string; project: Project }>('/api/projects/files', patch({ id: project.id, name: found.path, to: name }));
          if (!data) return { error };
          refresh();
          return { success: true, renamed: found.path, to: data.path, now: listing(data.project, parentOf(data.path)) };
        }

        case 'make_folder': {
          const dir = folderPath(args.path) || folderPath(args.name);
          if (!dir) return { error: 'Say what to call the folder, in path.' };
          const made = await ensureFolder(project, dir);
          if ('error' in made) return made;
          refresh();
          return { success: true, folder: dir, now: listing(made.project, parentOf(dir)) };
        }

        case 'organize': {
          show(project);
          const result = await organizeOnPage(project);
          if (result.error) return { error: result.error };
          const after = await find(project.id);
          return {
            success: true,
            summary: result.summary,
            ...('project' in after ? brief(after.project) : {}),
            note: 'Say the summary in one or two sentences. The user can undo it from the side panel.',
          };
        }

        case 'tidy': {
          show(project);
          window.setTimeout(() => sendProjectsCommand({ command: 'tidy', id: project.id }), 1500);
          return { success: true, project: project.name, note: 'The cards are being arranged in rows.' };
        }

        case 'add_file': {
          const content = typeof args.content === 'string' ? args.content : '';
          if (!content.trim()) return { error: 'There is nothing to write. Pass the file text in content.' };
          const name = safeFileName(text(args.filename), 'md');
          const { data, error } = await request<{ file: { name: string; path: string }; project: Project }>(
            '/api/projects/files',
            post({ id: project.id, name, content, who: 'jarvis' }),
          );
          if (!data) return { error };
          refresh();
          return { success: true, saved: data.file.path, project: project.name, folder: project.folder };
        }

        case 'generate_image': {
          const prompt = text(args.prompt);
          if (!prompt) return { error: 'Say what the picture should show.' };
          let image: { imageBase64?: string; error?: string } | null = null;
          try {
            const res = await fetch('/api/image-generation', {
              ...post({ prompt, size: '1024x1024', quality: 'low' }),
              signal: AbortSignal.timeout(80_000),
            });
            image = (await res.json()) as { imageBase64?: string; error?: string };
          } catch {
            image = null;
          }
          if (!image?.imageBase64) return { error: image?.error ?? 'The image could not be made in time.' };
          const fallback = prompt.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'image';
          const name = safeFileName(text(args.filename) || fallback, 'png').replace(/\.(jpe?g|webp|gif)$/i, '.png');
          const { data, error } = await request<{ file: { name: string; path: string }; project: Project }>(
            '/api/projects/files',
            post({ id: project.id, name, base64: image.imageBase64, who: 'jarvis' }),
          );
          if (!data) return { error };
          refresh();
          return { success: true, saved: data.file.path, project: project.name, note: 'The picture is on the blueprint.' };
        }

        case 'import_file': {
          const source = text(args.path);
          if (!source) return { error: 'Give the path of the file to add.' };
          const { data, error } = await request<{ file: { name: string; path: string }; project: Project }>(
            '/api/projects/files',
            post({ id: project.id, sourcePath: source, who: 'jarvis' }),
          );
          if (!data) return { error };
          refresh();
          return { success: true, added: data.file.name, project: project.name };
        }

        case 'add_tasks': {
          const raw = text(args.tasks) || text(args.text);
          const tasks = raw.split(/\r?\n|;\s+/).map((t) => t.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean);
          if (!tasks.length) return { error: 'Pass the tasks, one per line.' };
          const { data, error } = await request<{ project: Project }>('/api/projects', patch({ id: project.id, addTasks: tasks, who: 'jarvis' }));
          if (!data) return { error };
          refresh();
          return { success: true, added: tasks.length, ...brief(data.project) };
        }

        case 'complete_task': {
          const words = text(args.text);
          if (!words) return { error: 'Say which task is done.' };
          const { data, error } = await request<{ project: Project }>('/api/projects', patch({ id: project.id, completeTask: words, who: 'jarvis' }));
          if (!data) return { error: `${error} Open tasks: ${project.tasks.filter((t) => !t.done).map((t) => t.text).join('; ') || 'none'}.` };
          refresh();
          return { success: true, ...brief(data.project) };
        }

        case 'add_note': {
          const note = text(args.text) || text(args.content);
          if (!note) return { error: 'There is no note to add.' };
          const { data, error } = await request<{ project: Project }>('/api/projects', patch({ id: project.id, appendNote: note, who: 'jarvis' }));
          if (!data) return { error };
          refresh();
          return { success: true, project: project.name };
        }

        case 'set_status': {
          const status = text(args.status);
          if (!['idea', 'active', 'blocked', 'done'].includes(status)) return { error: 'Status must be idea, active, blocked or done.' };
          const { data, error } = await request<{ project: Project }>('/api/projects', patch({ id: project.id, status, who: 'jarvis' }));
          if (!data) return { error };
          refresh();
          return { success: true, project: project.name, status };
        }

        default:
          return { error: `Unknown action "${action}".` };
      }
    },
  },
];
