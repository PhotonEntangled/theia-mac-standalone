/**
 * Workspace file API Routes — Wired to /srv/aletheia/prompts and /srv/aletheia/teams
 */

import { Hono } from 'hono';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readText } from '../lib/files.js';
import { rateLimitGeneral } from '../middleware/rate-limit.js';
import { ALETHEIA_PROMPTS_DIR, ALETHEIA_TEAMS_DIR } from '../lib/aletheia-gateway.js';

const app = new Hono();

const FILE_PATHS: Record<string, { label: string; group: 'prompts' | 'teams'; filePath: string }> = {
  talkPersona: { label: 'talk-persona.md', group: 'prompts', filePath: path.join(ALETHEIA_PROMPTS_DIR, 'talk-persona.md') },
  soul: { label: 'SOUL.md', group: 'prompts', filePath: path.join(ALETHEIA_PROMPTS_DIR, 'SOUL.md') },
  memory: { label: 'MEMORY.md', group: 'prompts', filePath: path.join(ALETHEIA_PROMPTS_DIR, 'MEMORY.md') },
  coordinator: { label: 'coordinator-persona.md', group: 'prompts', filePath: path.join(ALETHEIA_PROMPTS_DIR, 'coordinator-persona.md') },
  metaCompiler: { label: 'meta-prompt-compiler.md', group: 'prompts', filePath: path.join(ALETHEIA_PROMPTS_DIR, 'meta-prompt-compiler.md') },
  inboxSynthesizer: { label: 'inbox-synthesizer.md', group: 'prompts', filePath: path.join(ALETHEIA_PROMPTS_DIR, 'inbox-synthesizer.md') },
  teamResearchMarketing: { label: 'teams/research-to-marketing.json', group: 'teams', filePath: path.join(ALETHEIA_TEAMS_DIR, 'research-to-marketing.json') },
  teamDeepResearch: { label: 'teams/deep-research-pod.json', group: 'teams', filePath: path.join(ALETHEIA_TEAMS_DIR, 'deep-research-pod.json') },
  teamSoftwareFeature: { label: 'teams/software-feature-pod.json', group: 'teams', filePath: path.join(ALETHEIA_TEAMS_DIR, 'software-feature-pod.json') },
  teamDebbyOtr: { label: 'teams/debby-otr-pod.json', group: 'teams', filePath: path.join(ALETHEIA_TEAMS_DIR, 'debby-otr-pod.json') },
  // Compatibility keys for Nerve UI defaults
  tools: { label: 'meta-prompt-compiler.md', group: 'prompts', filePath: path.join(ALETHEIA_PROMPTS_DIR, 'meta-prompt-compiler.md') },
  identity: { label: 'coordinator-persona.md', group: 'prompts', filePath: path.join(ALETHEIA_PROMPTS_DIR, 'coordinator-persona.md') },
  chatPathLinks: { label: 'CHAT_PATH_LINKS.json', group: 'prompts', filePath: path.join(ALETHEIA_PROMPTS_DIR, 'CHAT_PATH_LINKS.json') },
};

app.get('/api/workspace', rateLimitGeneral, async (c) => {
  const files = await Promise.all(
    Object.entries(FILE_PATHS)
      .filter(([key]) => !['tools', 'identity', 'chatPathLinks'].includes(key))
      .map(async ([key, meta]) => {
        try {
          const st = await fs.stat(meta.filePath);
          return { key, filename: meta.label, group: meta.group, exists: true, size: st.size, updatedAtMs: st.mtimeMs };
        } catch {
          return { key, filename: meta.label, group: meta.group, exists: false, size: 0, updatedAtMs: 0 };
        }
      }),
  );
  return c.json({ ok: true, files, workspaceRoot: ALETHEIA_PROMPTS_DIR });
});

app.get('/api/workspace/:key', rateLimitGeneral, async (c) => {
  const key = c.req.param('key');
  const entry = FILE_PATHS[key];
  if (!entry) return c.json({ ok: false, error: 'Unknown file key' }, 400);

  try {
    await fs.access(entry.filePath);
    const content = await readText(entry.filePath);
    return c.json({ ok: true, content, path: entry.filePath, filename: entry.label, group: entry.group });
  } catch {
    if (key === 'chatPathLinks') {
      return c.json({ ok: true, content: JSON.stringify({ version: 1, prefixes: ['/srv/aletheia'] }, null, 2) });
    }
    return c.json({ ok: false, error: 'File not found' }, 404);
  }
});

app.put('/api/workspace/:key', rateLimitGeneral, async (c) => {
  const key = c.req.param('key');
  const entry = FILE_PATHS[key];
  if (!entry) return c.json({ ok: false, error: 'Unknown file key' }, 400);

  let body: { content?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
  }
  if (typeof body.content !== 'string') {
    return c.json({ ok: false, error: 'Missing content field' }, 400);
  }
  if (body.content.length > 100_000) {
    return c.json({ ok: false, error: 'Content too large (max 100KB)' }, 400);
  }
  if (entry.filePath.endsWith('.json')) {
    try {
      JSON.parse(body.content);
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON content for team blueprint' }, 400);
    }
  }

  try {
    if (process.env.VITEST) {
      // Fail closed on missing test setup. Resolve existing canonical targets so
      // even a fixture containing a symlink cannot overwrite deployed prompts.
      const testRoot = await fs.realpath(process.env.ALETHEIA_TEST_WORKSPACE_ROOT || '').catch(() => '');
      const tmp = await fs.realpath(os.tmpdir());
      const parent = await fs.realpath(path.dirname(entry.filePath)).catch(() => '');
      const target = parent && await fs.realpath(entry.filePath).catch(() => path.join(parent, path.basename(entry.filePath)));
      if (!testRoot.startsWith(tmp + path.sep) || !(parent === testRoot || parent.startsWith(testRoot + path.sep)) || !target.startsWith(testRoot + path.sep)) {
        return c.json({ ok: false, error: 'Test workspace cannot write outside its temporary fixture' }, 403);
      }
    }
    await fs.mkdir(path.dirname(entry.filePath), { recursive: true });
    await fs.writeFile(entry.filePath, body.content, 'utf-8');
    return c.json({ ok: true, path: entry.filePath, filename: entry.label });
  } catch (err) {
    return c.json({ ok: false, error: (err as Error).message }, 500);
  }
});

export default app;
