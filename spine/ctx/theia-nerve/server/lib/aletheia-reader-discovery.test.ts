import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveReaderDocument } from './aletheia-reader.js';
import { executeTheiaTool, getAdvertisedTheiaTools } from './aletheia-tools.js';

let root: string;
let docs: string;
let vault: string;
const emitReaderDirective = vi.fn();
const ctx = {
  sessionKey: 'agent:main:reader-discovery-test',
  runId: 'live-voice-turn',
  dispatchWorker: vi.fn(),
  emitReaderDirective,
};
const call = (name: string, args: Record<string, unknown>) => executeTheiaTool(name, JSON.stringify(args), ctx);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'aletheia-reader-discovery-'));
  vault = path.join(root, 'vault');
  docs = path.join(root, 'uploads');
  vi.stubEnv('ALETHEIA_READER_DOCS_DIR', docs);
  vi.stubEnv('ALETHEIA_VAULT_DIR', vault);
  await mkdir(path.join(vault, 'Papers'), { recursive: true });
  emitReaderDirective.mockClear();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('interactive Reader source discovery', () => {
  it('advertises discovery tools and can open the first uploaded paper from actual catalog results', async () => {
    expect(getAdvertisedTheiaTools({ securityLevel: 'L5_NO_BASH' }).map((t) => t.function.name))
      .toEqual(expect.arrayContaining(['list_sources', 'search_vault', 'open_source']));
    const now = vi.spyOn(Date, 'now').mockReturnValue(100);
    const first = await saveReaderDocument({ originalName: 'My first paper.md', buffer: Buffer.from('# First'), docsDir: docs });
    now.mockReturnValue(200);
    const second = await saveReaderDocument({ originalName: 'Another paper.md', buffer: Buffer.from('# Second'), docsDir: docs });
    now.mockRestore();
    const ordered = JSON.parse((await call('list_sources', { order: 'oldest' })).output);
    expect(ordered.sources.map((file: { file_id: string }) => file.file_id)).toEqual([first.id, second.id]);
    const filtered = JSON.parse((await call('list_sources', { query: 'first paper' })).output);
    expect(filtered.sources).toMatchObject([{ file_id: first.id, source_type: 'markdown' }]);
    const result = await call('open_source', { file_id: filtered.sources[0].file_id });
    expect(result.ok).toBe(true);
    expect(emitReaderDirective).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: 'reader.open_source', turnId: ctx.runId, sourceId: first.id, sourceType: 'markdown',
    }));
  });

  it('finds vault paths and never emits a directive for missing or escaping documents', async () => {
    await writeFile(path.join(vault, 'Papers', 'First Paper.MD'), '# First Paper');
    await writeFile(path.join(root, 'Private Paper.md'), '# Outside Vault');
    await symlink(path.join(root, 'Private Paper.md'), path.join(vault, 'Papers', 'Private Paper.md'));
    const notes = JSON.parse((await call('search_vault', { query: 'first paper' })).output).notes;
    expect(notes).toEqual([{ source_type: 'obsidian_note', title: 'First Paper', vault_path: 'Papers/First Paper.MD' }]);
    expect((await call('open_source', { file_id: 'invented-id' })).ok).toBe(false);
    expect((await call('open_source', { vault_path: 'Papers/Private Paper.md' })).ok).toBe(false);
    expect(emitReaderDirective).not.toHaveBeenCalled();
    const opened = await call('open_source', { vault_path: notes[0].vault_path });
    expect(opened.ok).toBe(true);
    const openedPayload = JSON.parse(opened.output);
    expect(openedPayload.note).toMatchObject({
      title: 'First Paper',
      vault_path: 'Papers/First Paper.MD',
      headings: [{ level: 1, text: 'First Paper' }],
    });
    expect(emitReaderDirective).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: 'reader.open_source', turnId: ctx.runId, vaultPath: 'Papers/First Paper.MD',
    }));
  });

  it('advertises read_vault_note, tightens ask_jev_file guidance, and returns outline + excerpt from open_source', async () => {
    const tools = getAdvertisedTheiaTools({ securityLevel: 'L5_NO_BASH' });
    expect(tools.map((t) => t.function.name)).toContain('read_vault_note');
    const jevTool = tools.find((t) => t.function.name === 'ask_jev_file');
    expect(jevTool?.function.description).toMatch(/never for listing folders or reading\/summarizing prose \(use read_vault_note instead\)/i);

    const longBody = [
      '---',
      'doNotProject: true',
      '---',
      '# Finean-Palamite Energies',
      '## Abstract',
      'A'.repeat(900),
      '## 1. Introduction',
      'B'.repeat(1200),
      '## 2. Conclusion',
      'Final synthesis paragraph.',
    ].join('\n\n');
    await writeFile(path.join(vault, 'Papers', 'paper-1.md'), longBody);

    const opened = await call('open_source', { vault_path: 'Papers/paper-1.md' });
    expect(opened.ok).toBe(true);
    const openData = JSON.parse(opened.output);
    expect(openData.note.headings).toEqual([
      { level: 1, text: 'Finean-Palamite Energies' },
      { level: 2, text: 'Abstract' },
      { level: 2, text: '1. Introduction' },
      { level: 2, text: '2. Conclusion' },
    ]);
    expect(openData.note.excerpt.length).toBeLessThanOrEqual(1500);
    expect(openData.note.has_more).toBe(true);
    expect(openData.note.next_offset).toBe(1500);
  });

  it('reads vault notes with section lookup, offset pagination, path-traversal guards, and Project Mode readRoots/doNotProject blocks', async () => {
    const noteContent = [
      '---',
      'doNotProject: true',
      '---',
      '# Paper One',
      '## Abstract',
      'This abstract discusses hyperintensional grounding in detail.',
      '## Section Two',
      'X'.repeat(600) + ' TAIL-MARKER',
    ].join('\n\n');
    await writeFile(path.join(vault, 'Papers', 'paper-one.md'), noteContent);
    await writeFile(path.join(root, 'Outside.md'), '# Secret Outside');
    await symlink(path.join(root, 'Outside.md'), path.join(vault, 'Papers', 'escape.md'));

    // Normal read in legacy operator mode (allowed even with doNotProject: true)
    const full = JSON.parse((await call('read_vault_note', { vault_path: 'Papers/paper-one.md' })).output);
    expect(full.ok).toBe(true);
    expect(full.title).toBe('Paper One');
    expect(full.headings).toEqual([
      { level: 1, text: 'Paper One' },
      { level: 2, text: 'Abstract' },
      { level: 2, text: 'Section Two' },
    ]);
    expect(full.excerpt).toContain('hyperintensional grounding');
    expect(full.excerpt).not.toContain('doNotProject');

    // Section lookup
    const sec = JSON.parse((await call('read_vault_note', { vault_path: 'Papers/paper-one.md', section: 'Abstract' })).output);
    expect(sec.ok).toBe(true);
    expect(sec.section_matched).toBe(true);
    expect(sec.matched_heading).toBe('Abstract');
    expect(sec.excerpt).toContain('hyperintensional grounding');
    expect(sec.excerpt).not.toContain('TAIL-MARKER');

    // Offset + max_chars pagination
    const page1 = JSON.parse((await call('read_vault_note', { vault_path: 'Papers/paper-one.md', offset: 0, max_chars: 300 })).output);
    expect(page1.has_more).toBe(true);
    expect(page1.next_offset).toBe(300);
    const page2 = JSON.parse((await call('read_vault_note', { vault_path: 'Papers/paper-one.md', offset: page1.next_offset, max_chars: 1000 })).output);
    expect(page2.excerpt).toContain('TAIL-MARKER');
    expect(page2.has_more).toBe(false);

    // Path-traversal and symlink escape blocks
    expect((await call('read_vault_note', { vault_path: '../Outside.md' })).ok).toBe(false);
    expect((await call('read_vault_note', { vault_path: '/etc/passwd' })).ok).toBe(false);
    expect((await call('read_vault_note', { vault_path: 'Papers/escape.md' })).ok).toBe(false);

    // Project Mode doNotProject & readRoots blocks
    const blockedDoNotProject = await executeTheiaTool(
      'read_vault_note',
      JSON.stringify({ vault_path: 'Papers/paper-one.md' }),
      { ...ctx, publicOnly: true },
    );
    expect(blockedDoNotProject.ok).toBe(false);
    expect(blockedDoNotProject.output).toMatch(/doNotProject/i);

    const blockedReadRoots = await executeTheiaTool(
      'read_vault_note',
      JSON.stringify({ vault_path: 'Papers/paper-one.md' }),
      { ...ctx, vaultReadRoots: ['Public'] },
    );
    expect(blockedReadRoots.ok).toBe(false);
    expect(blockedReadRoots.output).toMatch(/readRoots/i);

    const blockedScopedMode = await executeTheiaTool(
      'read_vault_note',
      JSON.stringify({ vault_path: 'Papers/paper-one.md' }),
      { ...ctx, projectMode: 'nz-tradies' },
    );
    expect(blockedScopedMode.ok).toBe(false);
  });
});
