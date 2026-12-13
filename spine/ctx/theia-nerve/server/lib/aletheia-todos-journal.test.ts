import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addTodo,
  completeTodoByIdOrTitle,
  deleteTodo,
  listTodos,
  updateTodo,
} from './aletheia-todos.js';
import {
  JOURNAL_STRUCTURING_MODEL,
  createJournalEntry,
  formatAucklandDateParts,
  listJournalEntries,
} from './aletheia-journal.js';
import { normalizeToolArguments } from './aletheia-tool-middleware.js';
import { getAdvertisedTheiaTools } from './aletheia-tools.js';

describe('Aletheia Shared To-Do List & Voice Journal', () => {
  let tmpDir: string;
  let todosPath: string;
  let journalIndexPath: string;
  let vaultDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-todo-journal-'));
    todosPath = path.join(tmpDir, 'todos.json');
    journalIndexPath = path.join(tmpDir, 'journal-index.json');
    vaultDir = path.join(tmpDir, 'ALETHEIORAMA');
    fs.mkdirSync(vaultDir, { recursive: true });
    // Seed an existing unrelated vault note to verify strictly additive invariant
    fs.writeFileSync(path.join(vaultDir, 'Existing Note.md'), 'DO NOT TOUCH\n', 'utf8');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('supports full To-Do CRUD, priority sorting, and voice title completion', () => {
    const low = addTodo({ title: 'Buy coffee beans', priority: 'low' }, todosPath);
    const high = addTodo(
      { title: 'Review Phase 3 telemetry', priority: 'high', dueDate: '2026-12-06', notes: 'Check spend' },
      todosPath,
    );

    const listed = listTodos({ filePath: todosPath });
    expect(listed.total).toBe(2);
    expect(listed.pendingCount).toBe(2);
    expect(listed.items[0].id).toBe(high.id);
    expect(listed.items[1].id).toBe(low.id);

    const completed = completeTodoByIdOrTitle('coffee', true, todosPath);
    expect(completed?.id).toBe(low.id);
    expect(completed?.completed).toBe(true);
    expect(completed?.completedAt).toBeTruthy();

    const updated = updateTodo(high.id, { title: 'Review Phase 3 live telemetry', priority: 'medium' }, todosPath);
    expect(updated?.title).toBe('Review Phase 3 live telemetry');
    expect(updated?.priority).toBe('medium');

    const openOnly = listTodos({ includeCompleted: false, filePath: todosPath });
    expect(openOnly.items).toHaveLength(1);
    expect(openOnly.completedCount).toBe(1);

    const removed = deleteTodo(low.id, todosPath);
    expect(removed?.id).toBe(low.id);
    expect(listTodos({ filePath: todosPath }).total).toBe(1);
  });

  it('formats Pacific/Auckland date & time and writes strictly additive Obsidian journal notes', async () => {
    // 2026-12-05T08:35:00Z -> 2026-12-05 9:35 PM NZDT (UTC+13)
    const fixedNow = new Date('2026-12-05T08:35:00.000Z');
    const parts = formatAucklandDateParts(fixedNow);
    expect(parts.dateKey).toBe('2026-12-05');
    expect(parts.timeLabel).toContain('9:35 PM');
    expect(parts.timeLabel).toContain('NZDT');

    const mockFetch = (async () =>
      ({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: 'Late Night Architecture Clarity',
                  content: 'Worked through the shared to-do and voice journal design.\n\n- Keep Obsidian writes strictly additive.',
                  tags: ['architecture', 'aletheia'],
                  mood: 'focused',
                  actionItems: ['Verify live mobile HUD cards'],
                }),
              },
            },
          ],
        }),
      }) as unknown as Response) as typeof fetch;

    const first = await createJournalEntry(
      { rawText: 'um yeah just finished designing the shared todo and journal system, make sure obsidian is additive' },
      {
        now: fixedNow,
        indexPath: journalIndexPath,
        vaultDir,
        fetchImpl: mockFetch,
        apiKey: 'test-key',
      },
    );

    expect(first.dateKey).toBe('2026-12-05');
    expect(first.structuredByModel).toBe(JOURNAL_STRUCTURING_MODEL);
    expect(first.vaultRelativePath).toBe('Journal/2026-12-05.md');
    expect(fs.existsSync(first.vaultAbsolutePath)).toBe(true);

    const second = await createJournalEntry(
      {
        title: 'Quick Follow-up',
        content: 'Second entry appended to the same daily file.',
        tags: ['followup'],
      },
      {
        now: new Date('2026-12-05T09:10:00.000Z'),
        indexPath: journalIndexPath,
        vaultDir,
      },
    );

    const md = fs.readFileSync(first.vaultAbsolutePath, 'utf8');
    expect(md).toContain('## 9:35 PM NZDT - Late Night Architecture Clarity');
    expect(md).toContain('### Action Items');
    expect(md).toContain('- [ ] Verify live mobile HUD cards');
    expect(md).toContain('## 10:10 PM NZDT - Quick Follow-up');

    // Strictly additive check: unrelated existing note untouched
    expect(fs.readFileSync(path.join(vaultDir, 'Existing Note.md'), 'utf8')).toBe('DO NOT TOUCH\n');

    const recent = listJournalEntries({ limit: 5, indexPath: journalIndexPath });
    expect(recent.total).toBe(2);
    expect(recent.entries[0].id).toBe(second.id);
    expect(recent.entries[1].id).toBe(first.id);
  });

  it('advertises all 5 Talk tools and normalizes tool aliases', () => {
    const toolNames = new Set(getAdvertisedTheiaTools().map((t) => t.function.name));
    expect(toolNames.has('todo_list')).toBe(true);
    expect(toolNames.has('todo_add')).toBe(true);
    expect(toolNames.has('todo_complete')).toBe(true);
    expect(toolNames.has('journal_log')).toBe(true);
    expect(toolNames.has('journal_recent')).toBe(true);

    const repairedJournal = normalizeToolArguments('journal_log', { transcript: 'Long day, good progress.' });
    expect(repairedJournal.ok).toBe(true);
    expect(repairedJournal.normalizedArgs.rawText).toBe('Long day, good progress.');

    const repairedTodo = normalizeToolArguments('todo_add', { task: 'Ship journal', due_date: 'tomorrow' });
    expect(repairedTodo.ok).toBe(true);
    expect(repairedTodo.normalizedArgs.title).toBe('Ship journal');
    expect(repairedTodo.normalizedArgs.dueDate).toBe('tomorrow');
  });
});
