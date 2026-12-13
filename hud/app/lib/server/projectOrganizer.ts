import fs from 'fs';
import path from 'path';
import OpenAI from 'openai';
import { requireAiProxy } from '../aiProxy';
import { respond, type RoleName } from './models';
import { formatBytes, isTextual, type OrganizePlan, type Project } from '../projects';

/**
 * Decides how to organize a project: which files have names that say nothing
 * and what to call them instead, and which files belong together in folders.
 *
 * It runs in two steps so pictures are only sent when they are needed. First a
 * small model is shown the file names alone and asked which pictures and 3D
 * models it cannot identify. The page then makes small previews of just those
 * (a shrunken copy of an image, or a four-view render of a 3D model, both
 * drawn in the browser at no cost) and a vision model writes the plan with
 * them attached. A file it was never shown is never renamed.
 */

// The file-name pass is cheap triage; the pass with pictures needs eyes.
const LIST_MODEL = 'quick' as const;
const VISION_MODEL = 'vision' as const;
const MAX_INSPECT = 12;
const MAX_FILES = 150;

const TRIAGE = `You are looking at the file list of a maker's project (3D printing, electronics, CNC, product design). Reply with JSON only.

Decide which picture and 3D model files have names that do not say what the file is: camera or export defaults ("IMG_4032", "Untitled design-34", "Part Studio 1 - Part 15", "ChatGPT Image Oct 23, 2026 at 06_17_18 PM", "download (3)", "model (2)", "image", "final2", "Left", "Back"), or names too vague to tell one file from another. A name that describes the thing, even loosely ("Bishop-10x2", "Open Chess LED Board Render"), is fine and must not be listed.

Return {"inspect": ["path", ...]} with up to ${MAX_INSPECT} such files, images and models only, the vaguest first. Return {"inspect": []} if every name is clear.`;

const RULES = `You organize the folder of a maker's project (3D printing, electronics, CNC, product design). Reply with JSON only.

You are given the project's name and the files at its top level, each with its path, kind, size, and for 3D models the bounding box in millimetres. Text files may come with a "peek" at their first lines. Files marked "seen": true are shown to you as pictures after the list. You are also given the names of folders that already exist.

Renaming:
- You may only rename a file you can actually identify: one marked "seen", or one with a "peek". Never rename anything else, however vague its name; you would be guessing.
- Rename a file only when its name does not say what it is: camera or export defaults ("IMG_4032", "Untitled design-34", "Part Studio 1 - Part 15", "download (3)", "image", "final2"), or a name that is plainly wrong for what you can see.
- Leave a name alone if it already describes the thing, even loosely. Do not restyle good names.
- A new name is two to five plain words describing what the picture or model actually shows, in Title Case with spaces, no extension. Describe the thing itself ("Bambu X1 Carbon Printer", "Humanoid Armor Figure", "Robot Arm On Base"); do not just repeat the project name. If two files would get the same name, tell them apart ("Front", "Back", "v2").

Folders:
- Only group when the top level has more than about eight files and grouping would make things easier to find. Otherwise return no folders.
- Two to six folders, named by what is in them ("Printed Parts", "Renders", "Packaging Art", "Docs", "Firmware", "Toolpaths"). Each must hold at least two files. Reuse an existing folder's exact name to add to it.
- Files that fit nowhere stay where they are. Refer to files by their original path, never by a new name.

Return {"renames": [{"path": "...", "name": "..."}], "folders": [{"name": "...", "files": ["path", ...]}], "summary": "..."}.
"summary" is one short spoken sentence saying what you did, e.g. "I named the four loose parts and sorted the renders and packaging art into folders." If nothing needed changing, both lists are empty and the summary says so.`;

const FILLER = new Set([
  'img', 'dsc', 'dscn', 'pxl', 'mvimg', 'image', 'images', 'photo', 'pic', 'picture', 'screenshot', 'screen', 'shot',
  'untitled', 'download', 'model', 'mesh', 'object', 'part', 'body', 'file', 'new', 'copy', 'of', 'final', 'export',
  'output', 'scan', 'capture', 'design', 'studio', 'chatgpt', 'dalle', 'generated', 'at', 'am', 'pm', 'the', 'v',
  'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);

/** True when a file name is made of nothing but export defaults, numbers and dates. */
export function looksGeneric(name: string): boolean {
  const stem = name.replace(/\.[A-Za-z0-9]{1,8}$/, '').toLowerCase();
  const words = stem.split(/[^a-z]+/).filter((w) => w && !FILLER.has(w));
  return words.join('').length < 3;
}

export interface OrganizeRequest {
  /** Model sizes the page has measured, by path, e.g. "14.7 × 14.7 × 35.4 mm". */
  dims?: Record<string, string>;
  /** Small pictures of files the model asked to see, by path, as data URLs. */
  previews?: Record<string, string>;
}

export type OrganizeAnswer =
  | { inspect: string[] }
  | { plan: OrganizePlan }
  | { error: string; status: number };

function isDataImage(value: unknown): value is string {
  return typeof value === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value) && value.length < 1_500_000;
}

export async function planOrganize(project: Project, request: OrganizeRequest): Promise<OrganizeAnswer> {
  const bridge = requireAiProxy();
  if (!bridge.ok) return { error: bridge.error, status: bridge.status };

  const top = project.files.filter((f) => f.dir === '');
  if (!top.length) return { plan: { renames: [], folders: [], summary: 'There is nothing at the top of the project to organize.' } };
  const paths = new Set(top.map((f) => f.path));

  const ask = async (role: RoleName, system: string, content: OpenAI.Chat.Completions.ChatCompletionContentPart[]) => {
    const parts = content.map((part) =>
      part.type === 'image_url'
        ? { type: 'input_image' as const, image_url: part.image_url.url, detail: 'auto' as const }
        : { type: 'input_text' as const, text: part.type === 'text' ? part.text : '' },
    );
    const { text } = await respond(bridge.proxy, role, {
      instructions: system,
      input: [{ role: 'user', content: parts }],
      json: true,
      maxOutputTokens: 4000,
    });
    return JSON.parse(text) as Record<string, unknown>;
  };
  const describe = (f: (typeof top)[number]) => ({
    path: f.path,
    kind: f.kind,
    size: formatBytes(f.size),
    ...(request.dims?.[f.path] ? { model_size: String(request.dims[f.path]).slice(0, 60) } : {}),
  });

  // Step one, when no pictures have been sent yet: which files need a look?
  // Kept as its own question so the model cannot skip looking and guess.
  if (request.previews === undefined) {
    const lookable = top.filter((f) => f.kind === 'image' || f.kind === 'model');
    if (lookable.length) {
      // Names that are nothing but export defaults are looked at whatever the model says.
      const generic = lookable.filter((f) => looksGeneric(f.name)).map((f) => f.path);
      let picked: string[] = [];
      try {
        const parsed = await ask(LIST_MODEL, TRIAGE, [
          { type: 'text', text: JSON.stringify({ project: project.name, files: lookable.slice(0, MAX_FILES).map(describe) }) },
        ]);
        const allowed = new Set(lookable.map((f) => f.path));
        picked = (Array.isArray(parsed.inspect) ? parsed.inspect : []).filter((p): p is string => typeof p === 'string' && allowed.has(p));
      } catch {
        // Not being able to triage is no reason to stop; the obvious ones still get looked at.
      }
      const inspect = [...new Set([...generic, ...picked])].slice(0, MAX_INSPECT);
      if (inspect.length) return { inspect };
    }
  }

  const previews = Object.entries(request.previews ?? {}).filter(([p, url]) => paths.has(p) && isDataImage(url)).slice(0, MAX_INSPECT);
  const seen = new Set(previews.map(([p]) => p));

  // The first lines of small text files, so a "notes (2).txt" can be named for what it says.
  const peeks = new Map<string, string>();
  for (const f of top) {
    if (peeks.size >= 40 || f.size === 0 || f.size > 200_000 || !isTextual(f)) continue;
    try {
      const fd = fs.openSync(path.join(project.folder, f.path), 'r');
      const buf = Buffer.alloc(Math.min(f.size, 240));
      try { fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
      peeks.set(f.path, buf.toString('utf-8').replace(/\s+/g, ' ').trim());
    } catch { /* unreadable: it simply gets no peek */ }
  }

  const listing = {
    project: project.name,
    ...(project.description ? { about: project.description } : {}),
    existing_folders: project.folders.filter((f) => f.dir === '').map((f) => f.name),
    files: top.slice(0, MAX_FILES).map((f) => ({
      ...describe(f),
      ...(seen.has(f.path) ? { seen: true } : {}),
      ...(peeks.get(f.path) ? { peek: peeks.get(f.path) } : {}),
    })),
  };

  const content: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
    { type: 'text', text: JSON.stringify(listing) },
  ];
  for (const [filePath, url] of previews) {
    const isModel = top.find((f) => f.path === filePath)?.kind === 'model';
    content.push({
      type: 'text',
      text: isModel
        ? `"${filePath}" is a 3D model. The next picture shows it from four sides (front-left, back-right, top, side):`
        : `"${filePath}" is this picture:`,
    });
    content.push({ type: 'image_url', image_url: { url, detail: isModel ? 'auto' : 'low' } });
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = await ask(previews.length ? VISION_MODEL : LIST_MODEL, RULES, content);
  } catch (err) {
    const message = err instanceof SyntaxError ? 'The model did not return a usable plan. Try again.' : err instanceof Error ? err.message : 'The model could not be reached.';
    return { error: message, status: 502 };
  }

  const renames = (Array.isArray(parsed.renames) ? parsed.renames : [])
    .filter((r): r is { path: string; name: string } => !!r && typeof r === 'object' && typeof (r as { path?: unknown }).path === 'string' && typeof (r as { name?: unknown }).name === 'string')
    // Only files it was shown, or given the first lines of, may be renamed. Anything else is a guess.
    .filter((r) => paths.has(r.path) && (seen.has(r.path) || peeks.has(r.path)))
    .map((r) => ({ path: r.path, name: r.name.slice(0, 80) }));
  const folders = (Array.isArray(parsed.folders) ? parsed.folders : [])
    .filter((f): f is { name: string; files: unknown[] } => !!f && typeof f === 'object' && typeof (f as { name?: unknown }).name === 'string' && Array.isArray((f as { files?: unknown }).files))
    .map((f) => ({ name: f.name.slice(0, 60), files: f.files.filter((p): p is string => typeof p === 'string' && paths.has(p)) }))
    .filter((f) => f.files.length > 0);
  const summary = typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 300) : '';
  return { plan: { renames, folders, summary } };
}
