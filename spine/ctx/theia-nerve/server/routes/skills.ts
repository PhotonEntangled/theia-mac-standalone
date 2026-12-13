/**
 * Skills API Routes — Lists vetted Aletheia skills directly from /srv/aletheia/skills/.
 */

import { Hono } from 'hono';
import fs from 'node:fs/promises';
import path from 'node:path';
import { rateLimitGeneral } from '../middleware/rate-limit.js';
import { ALETHEIA_SKILLS_DIR } from '../lib/aletheia-gateway.js';

const app = new Hono();

app.get('/api/skills', rateLimitGeneral, async (c) => {
  try {
    const entries = await fs.readdir(ALETHEIA_SKILLS_DIR, { withFileTypes: true });
    const skills = [];
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const skillMdPath = path.join(ALETHEIA_SKILLS_DIR, ent.name, 'SKILL.md');
      let description = `Vetted Aletheia skill (${ent.name})`;
      try {
        const text = await fs.readFile(skillMdPath, 'utf-8');
        const descMatch = text.match(/^description:\s*(.+)$/m);
        if (descMatch) {
          description = descMatch[1].trim().replace(/^["']|["']$/g, '');
        } else {
          const firstLine = text.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('---') && !l.startsWith('#'));
          if (firstLine) description = firstLine.trim().slice(0, 180);
        }
      } catch {
        // SKILL.md optional
      }
      skills.push({
        name: ent.name,
        description,
        emoji: '◆',
        eligible: true,
        disabled: false,
        blockedByAllowlist: false,
        source: 'aletheia-vetted',
        bundled: false,
      });
    }
    skills.sort((a, b) => a.name.localeCompare(b.name));
    return c.json({ ok: true, skills, workspaceDir: ALETHEIA_SKILLS_DIR });
  } catch {
    return c.json({ ok: true, skills: [], workspaceDir: ALETHEIA_SKILLS_DIR });
  }
});

export default app;
