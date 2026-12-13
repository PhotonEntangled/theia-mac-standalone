import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// The deployed fork serves fixed prompt/team aliases, not upstream's arbitrary
// agent workspace or remote gateway file API. Test only fixture directories.
describe('deployed workspace routes', () => {
  let root: string;
  let prompts: string;
  let teams: string;
  let app: Hono;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-routes-test-'));
    prompts = path.join(root, 'prompts');
    teams = path.join(root, 'teams');
    await Promise.all([fs.mkdir(prompts), fs.mkdir(teams)]);
    vi.resetModules();
    vi.stubEnv('ALETHEIA_TEST_WORKSPACE_ROOT', root);
    vi.stubEnv('ALETHEIA_PROMPTS_DIR', prompts);
    vi.stubEnv('ALETHEIA_TEAMS_DIR', teams);
    vi.doMock('../lib/aletheia-gateway.js', () => ({ ALETHEIA_PROMPTS_DIR: prompts, ALETHEIA_TEAMS_DIR: teams }));
    vi.doMock('../middleware/rate-limit.js', () => ({ rateLimitGeneral: (_c: unknown, next: () => Promise<void>) => next() }));
    app = new Hono();
    app.route('/', (await import('./workspace.js')).default);
  });
  afterEach(async () => {
    vi.doUnmock('../lib/aletheia-gateway.js');
    vi.doUnmock('../middleware/rate-limit.js');
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });
  function put(key: string, value: unknown) {
    return app.request(`/api/workspace/${key}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  }
  it('lists only known aliases from the configured prompt and team directories', async () => {
    await fs.writeFile(path.join(prompts, 'SOUL.md'), 'fixture soul');
    await fs.writeFile(path.join(prompts, 'other.md'), 'unlisted');
    const result = await (await app.request('/api/workspace')).json();
    expect(result).toMatchObject({ ok: true, workspaceRoot: prompts, files: expect.arrayContaining([expect.objectContaining({ key: 'soul', exists: true, size: 12 })]) });
    expect(JSON.stringify(result.files)).not.toContain('other.md');
  });
  it('reads and writes a scoped SOUL fixture, without consulting an agent ID', async () => {
    await put('soul', { agentId: 'research', content: 'fixture only' });
    const r = await app.request('/api/workspace/soul?agentId=research');
    expect(await r.json()).toMatchObject({ ok: true, content: 'fixture only', path: path.join(prompts, 'SOUL.md') });
    expect(await fs.readFile(path.join(prompts, 'SOUL.md'), 'utf8')).toBe('fixture only');
  });
  it('rejects unknown aliases, absent files, and invalid or oversized writes', async () => {
    expect((await app.request('/api/workspace/unknown')).status).toBe(400);
    expect((await app.request('/api/workspace/soul')).status).toBe(404);
    expect((await put('soul', { content: 3 })).status).toBe(400);
    expect((await put('soul', { content: 'x'.repeat(100001) })).status).toBe(400);
    expect((await put('soul', { content: 'safe' })).status).toBe(200);
  });
  it('checks team JSON before writing and returns it from the pinned location', async () => {
    expect((await put('teamDebbyOtr', { content: 'invalid' })).status).toBe(400);
    expect((await put('teamDebbyOtr', { content: '{"id":"fixture"}' })).status).toBe(200);
    expect(await fs.readFile(path.join(teams, 'debby-otr-pod.json'), 'utf8')).toBe('{"id":"fixture"}');
  });
  it('serves a default chat path config without writing guessed paths', async () => {
    const response = await app.request('/api/workspace/chatPathLinks');
    expect(JSON.parse((await response.json()).content)).toMatchObject({ version: 1 });
    await expect(fs.stat(path.join(prompts, 'CHAT_PATH_LINKS.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('fails closed without an explicit fixture, including a deployed SOUL destination', async () => {
    vi.stubEnv('ALETHEIA_TEST_WORKSPACE_ROOT', '');
    expect((await put('soul', { content: 'must not write' })).status).toBe(403);
  });
  it.skipIf(process.platform === 'win32')('does not follow a test destination symlink beyond the fixture', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'protected-workspace-'));
    try {
      const file = path.join(outside, 'SOUL.md');
      await fs.writeFile(file, 'original');
      await fs.symlink(file, path.join(prompts, 'SOUL.md'));
      expect((await put('soul', { content: 'must not write' })).status).toBe(403);
      expect(await fs.readFile(file, 'utf8')).toBe('original');
    } finally { await fs.rm(outside, { recursive: true, force: true }); }
  });
});
