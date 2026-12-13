import type { JarvisFunction } from './functions';
import {
  createMemoryText, formatBytes, listMemoryFiles, patchMemoryFile, readMemoryFile, readWholeText, removeMemoryFiles, searchMemoryFiles,
  type MemoryFile,
} from './memoryFiles';

/**
 * `memory_files`: the files the user has given Jarvis to keep.
 *
 * They live in his memory whether or not a card for them is on the home
 * screen, and they can be anything: code, notes, spreadsheets, documents,
 * slides, PDFs, archives, pictures, models. He can list them, search inside
 * all of them at once, read any of them a stretch at a time, rewrite and edit
 * the text ones, make new ones, rename, describe and remove them, put one on
 * the dashboard or take it off, look at a picture, and hand any of them to
 * the agents that work on files.
 */

const ACTIONS = ['list', 'search', 'read', 'write', 'edit', 'rename', 'describe', 'delete', 'show', 'hide', 'look', 'locate'] as const;

/** How much of a file is handed over in one read. Long files are read on from where the last read stopped. */
const READ_CHARS = 30_000;
type Action = (typeof ACTIONS)[number];

const brief = (f: MemoryFile) => ({
  id: f.id,
  name: f.name,
  kind: f.kind,
  size: formatBytes(f.size),
  ...(f.note ? { note: f.note } : {}),
  ...(f.onDashboard ? { on_dashboard: true } : {}),
});

async function find(ref: string): Promise<MemoryFile | null> {
  const res = await fetch(`/api/memory/files?id=${encodeURIComponent(ref)}&find=1&where=1`, { cache: 'no-store' });
  if (!res.ok) return null;
  const data = await res.json() as { file?: MemoryFile };
  return data.file ?? null;
}

/** One line for the start of a conversation: what is in memory, without what is inside. */
export async function memoryFilesDigest(limit = 24): Promise<string> {
  try {
    const { files } = await listMemoryFiles();
    if (!files.length) return '';
    const shown = files.slice(0, limit).map((f) => `${f.name}${f.note ? ` (${f.note.slice(0, 60)})` : ''}`);
    const more = files.length > shown.length ? `, and ${files.length - shown.length} more` : '';
    return `Files the user has given you to keep (${files.length}; open, change or list them with memory_files): ${shown.join('; ')}${more}.`;
  } catch {
    return '';
  }
}

export const MEMORY_FILE_FUNCTIONS: JarvisFunction[] = [
  {
    name: 'memory_files',
    label: 'Memory files',
    description: 'Let Jarvis open, change and organise the files you have given him to keep',
    tool: {
      type: 'function',
      name: 'memory_files',
      description:
        'The files the user has given you to keep, of any type: code, notes, spreadsheets (Excel, CSV, OpenDocument), Word and PDF documents, slides, e-books, archives, pictures, 3D models. ' +
        'They are in your memory whether or not they are on the dashboard. ' +
        'list: what is there. search: find a word or phrase inside every file at once (or inside one file), with the lines it is on; use this first when a name does not match what the user asked about, and to find a place in a long file. ' +
        'read: what is in a file. Long files come a stretch at a time: pass from_line to read on, lines for how many. A workbook lists its sheets; pass sheet for one. An archive lists what it holds; pass entry to read a file inside it. ' +
        'write: make a new text file, or replace all of an existing text file. edit: change one passage of a text file (find and replace) without rewriting the rest. ' +
        'rename, describe (a one-line note on what it is), delete, show / hide (its card on the dashboard; it stays in memory), look (bring a picture, or a page of a scanned PDF, into view so you can see it), ' +
        'locate (its path on disk, to hand to coding_agent or jarvis_execute_task when a file that is not plain text must be changed). ' +
        'Name a file by its name or id; a close name is enough. Read before you edit. Never delete unless asked. Never say a file is missing before searching.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: [...ACTIONS] },
          file: { type: 'string', description: 'The file\'s name or id. Not needed for list, for search across all files, or for write when making a new file.' },
          query: { type: 'string', description: 'search: the word or phrase to find. list: only files whose name or note contains this.' },
          from_line: { type: 'number', description: 'read: the first line wanted, when reading on through a long file.' },
          lines: { type: 'number', description: 'read: how many lines at most.' },
          sheet: { type: 'string', description: 'read: one sheet of a workbook, by name or number.' },
          entry: { type: 'string', description: 'read: the name of a file inside an archive.' },
          formulas: { type: 'boolean', description: 'read: show each spreadsheet formula beside its result.' },
          view: { type: 'string', enum: ['words'], description: 'read: for a web page, its visible words instead of its source.' },
          page: { type: 'number', description: 'look: which page of a scanned PDF to see, from 1.' },
          name: { type: 'string', description: 'write: the name for a new file, with its extension. rename: the new name.' },
          text: { type: 'string', description: 'write: the whole new contents. describe: the note.' },
          find: { type: 'string', description: 'edit: the exact passage to replace, copied from what you read.' },
          replace: { type: 'string', description: 'edit: what to put in its place. Empty removes the passage.' },
          all: { type: 'boolean', description: 'edit: replace every occurrence, not only the first.' },
        },
        required: ['action'],
      },
    },
    handler: async (args) => {
      const action = (typeof args.action === 'string' ? args.action : '') as Action;
      const ref = typeof args.file === 'string' ? args.file.trim() : '';
      const text = typeof args.text === 'string' ? args.text : '';
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!ACTIONS.includes(action)) return { error: `action must be one of: ${ACTIONS.join(', ')}` };

      try {
        if (action === 'list') {
          const { files, totalBytes } = await listMemoryFiles();
          const q = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
          const matched = q ? files.filter((f) => `${f.name} ${f.note} ${f.kind}`.toLowerCase().includes(q)) : files;
          // Nothing by that name is not the same as nothing there: show what is there.
          const hits = matched.length ? matched : files;
          const notes = [
            q && !matched.length && files.length
              ? `No file is named or described with "${q}". These are all the files in memory; the one meant may be under another name, so search inside them or read the likely ones.`
              : '',
            hits.length > 60 ? `Showing 60 of ${hits.length}. Pass query to narrow it, or search for what is inside.` : '',
          ].filter(Boolean);
          return {
            count: hits.length,
            total_size: formatBytes(totalBytes),
            files: hits.slice(0, 60).map(brief),
            ...(notes.length ? { note: notes.join(' ') } : {}),
          };
        }

        if (action === 'search') {
          const query = typeof args.query === 'string' ? args.query.trim() : '';
          if (!query) return { error: 'search needs query: the word or phrase to find.' };
          const { results, skipped } = await searchMemoryFiles(query, ref || undefined);
          if (!results.length) {
            const { files } = await listMemoryFiles();
            return {
              matches: 0,
              note: `Nothing in ${ref ? 'that file' : 'memory'} mentions "${query}".`,
              ...(ref ? {} : { files_in_memory: files.slice(0, 40).map(brief) }),
              ...(skipped.length ? { not_searched: skipped.slice(0, 20) } : {}),
              instruction: 'Try a different word for the same thing, or read the likeliest file. Pictures, recordings and scans hold no words to search.',
            };
          }
          let budget = 9000;
          const found = results.slice(0, 12).map((r) => {
            const lines: string[] = [];
            for (const h of r.lines) {
              const line = `${h.line}: ${h.text}`;
              if (budget - line.length < 0) break;
              budget -= line.length;
              lines.push(line);
            }
            return {
              ...brief(r.file),
              format: r.format,
              ...(r.in_name ? { matched_in_name: true } : {}),
              matches: r.matches,
              ...(lines.length ? { lines } : {}),
            };
          });
          return {
            found,
            ...(results.length > found.length ? { more_files: results.length - found.length } : {}),
            ...(skipped.length ? { not_searched: skipped.slice(0, 20) } : {}),
            instruction: 'To see more around a line, read that file with from_line a little before it.',
          };
        }

        if (action === 'write' && !ref) {
          if (!name) return { error: 'Give the new file a name, with its extension.' };
          const made = await createMemoryText(name, text);
          return { success: true, created: brief(made) };
        }

        if (!ref) return { error: 'Say which file: its name or id.' };
        const file = await find(ref);
        if (!file) {
          const { files } = await listMemoryFiles().catch(() => ({ files: [] as MemoryFile[] }));
          return {
            error: `No file in memory is named like "${ref}".`,
            files_in_memory: files.slice(0, 30).map(brief),
            instruction: files.length
              ? 'The one meant may be under another name. Pick from these by name or id, reading the likely ones if unsure, before telling the user it is not there.'
              : 'Memory holds no files yet.',
          };
        }

        switch (action) {
          case 'read': {
            const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined);
            const got = await readMemoryFile(file.id, {
              from: num(args.from_line),
              lines: num(args.lines),
              max: READ_CHARS,
              ...(typeof args.sheet === 'string' && args.sheet.trim() ? { sheet: args.sheet.trim() } : {}),
              ...(typeof args.entry === 'string' && args.entry.trim() ? { entry: args.entry.trim() } : {}),
              ...(args.formulas === true ? { formulas: true } : {}),
              ...(args.view === 'words' ? { view: 'words' as const } : {}),
            });
            const empty = !got.text.trim();
            return {
              file: brief(got.file),
              read_as: got.format,
              ...(got.note ? { about: got.note } : {}),
              ...(got.sheets && got.sheets.length > 1 ? { sheets: got.sheets } : {}),
              ...(got.entries ? { files_inside: got.entries.slice(0, 200) } : {}),
              ...(empty ? {} : { lines: `${got.from} to ${got.to} of ${got.totalLines.toLocaleString('en-US')}`, text: got.text }),
              ...(got.truncated
                ? { more: `There is more. Read on with from_line ${got.to + 1}, or use search to go straight to what is wanted.` }
                : {}),
              ...(got.how === 'text' ? {} : { can_be_rewritten: false }),
              ...(empty
                ? {
                    instruction: file.kind === 'image' || /picture/i.test(got.format)
                      ? 'This is a picture, so there are no words to read. Use look to see it.'
                      : 'There are no words to read in this file. Tell the user what it is from the facts above. Its contents can only be worked on by an agent at its path (locate); do not start one unless asked.',
                  }
                : got.how === 'strings'
                  ? { instruction: 'These are fragments, not a faithful reading. Say so if you rely on them.' }
                  : {}),
            };
          }
          case 'write': {
            // The store refuses anything that is not plain text, whatever its name says.
            const saved = await patchMemoryFile(file.id, { text });
            return { success: true, saved: brief(saved) };
          }
          case 'edit': {
            const needle = typeof args.find === 'string' ? args.find : '';
            if (!needle) return { error: 'edit needs find: the exact passage to replace.' };
            let whole: string;
            try {
              whole = await readWholeText(file.id);
            } catch {
              return { error: `${file.name} is not plain text, or is too long to edit this way. Use locate and hand its path to coding_agent or jarvis_execute_task.` };
            }
            const count = whole.split(needle).length - 1;
            if (!count) return { error: 'That passage is not in the file. Read it again and copy the passage exactly.' };
            if (count > 1 && args.all !== true) return { error: `That passage appears ${count} times. Include more of the surrounding text, or pass all: true.` };
            const replacement = typeof args.replace === 'string' ? args.replace : '';
            const next = args.all === true ? whole.split(needle).join(replacement) : whole.replace(needle, () => replacement);
            const saved = await patchMemoryFile(file.id, { text: next });
            return { success: true, replaced: args.all === true ? count : 1, saved: brief(saved) };
          }
          case 'rename': {
            if (!name) return { error: 'rename needs name: the new name.' };
            return { success: true, file: brief(await patchMemoryFile(file.id, { name })) };
          }
          case 'describe':
            return { success: true, file: brief(await patchMemoryFile(file.id, { note: text })) };
          case 'delete':
            await removeMemoryFiles([file.id]);
            return { success: true, deleted: file.name };
          case 'show':
            return { success: true, file: brief(await patchMemoryFile(file.id, { onDashboard: true })) };
          case 'hide':
            return { success: true, file: brief(await patchMemoryFile(file.id, { onDashboard: false })), note: 'It is still in memory.' };
          case 'look': {
            if (file.kind === 'pdf') {
              // A scan has no words, only pictures of its pages: he looks at a page as he would at a photo.
              const page = typeof args.page === 'number' && args.page >= 1 ? Math.floor(args.page) : 1;
              const url = `/api/memory/files?id=${encodeURIComponent(file.id)}&page=${page}`;
              const probe = await fetch(url, { cache: 'no-store' });
              if (!probe.ok) return { error: `Page ${page} of ${file.name} cannot be shown as a picture. Read it instead; if it has no text, only an agent can open it.` };
              const pages = Number(probe.headers.get('X-Pages')) || page;
              window.dispatchEvent(new CustomEvent('jarvis:memory-look', { detail: { id: `${file.id}-p${page}`, name: `${file.name} (page ${page})`, url } }));
              return {
                success: true,
                page: `${page} of ${pages}`,
                instruction: `Page ${page} of ${file.name} is being put in front of you. It arrives with the user's next words; say you have it up, then read from it once you can see it.${page < pages ? ` Look at page ${page + 1} for the next one.` : ''}`,
              };
            }
            if (file.kind !== 'image' && !/\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|tiff?)$/i.test(file.name)) return { error: `${file.name} is not a picture. Use read for what is in it.` };
            window.dispatchEvent(new CustomEvent('jarvis:memory-look', { detail: { id: file.id, name: file.name } }));
            return { success: true, instruction: `${file.name} is being put in front of you. It arrives with the user's next words; say you have it up and ask what they would like to know, or answer once you can see it.` };
          }
          case 'locate': {
            const res = await fetch(`/api/memory/files?id=${encodeURIComponent(file.id)}&where=1`, { cache: 'no-store' });
            const data = await res.json() as { path?: string; error?: string };
            if (!res.ok || !data.path) return { error: data.error ?? 'That file could not be found on disk.' };
            return { file: brief(file), path: data.path, note: 'Changes made to this path are changes to the file in memory.' };
          }
          default:
            return { error: 'Nothing to do.' };
        }
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    },
  },
];
