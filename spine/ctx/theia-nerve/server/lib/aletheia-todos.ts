/**
 * Shared Aletheia To-Do List Store (/srv/aletheia/data/todos.json)
 * Atomic JSON persistence with CRUD + voice-friendly completion helpers.
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type TodoPriority = 'low' | 'medium' | 'high';

export interface TodoItem {
  id: string;
  title: string;
  completed: boolean;
  priority: TodoPriority;
  dueDate?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

interface TodoStoreFile {
  version: 1;
  updatedAt: string;
  items: TodoItem[];
}

export const DEFAULT_TODOS_FILE_PATH =
  process.env.ALETHEIA_TODOS_PATH?.trim() || '/srv/aletheia/data/todos.json';

function normalizePriority(raw?: unknown): TodoPriority {
  if (raw === 'low' || raw === 'medium' || raw === 'high') return raw;
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'low' || s === 'medium' || s === 'high') return s;
  if (s === 'urgent' || s === 'critical') return 'high';
  return 'medium';
}

function readTodosFile(filePath = DEFAULT_TODOS_FILE_PATH): TodoStoreFile {
  try {
    if (!fs.existsSync(filePath)) {
      return { version: 1, updatedAt: new Date().toISOString(), items: [] };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<TodoStoreFile>;
    const items = Array.isArray(parsed?.items) ? (parsed.items as TodoItem[]) : [];
    return {
      version: 1,
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      items,
    };
  } catch {
    return { version: 1, updatedAt: new Date().toISOString(), items: [] };
  }
}

function writeTodosFileAtomic(data: TodoStoreFile, filePath = DEFAULT_TODOS_FILE_PATH): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

const PRIORITY_RANK: Record<TodoPriority, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

function sortTodos(items: TodoItem[]): TodoItem[] {
  return [...items].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    if (PRIORITY_RANK[a.priority] !== PRIORITY_RANK[b.priority]) {
      return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    }
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
}

export function listTodos(opts?: {
  includeCompleted?: boolean;
  priority?: TodoPriority;
  filePath?: string;
}): { items: TodoItem[]; total: number; pendingCount: number; completedCount: number } {
  const store = readTodosFile(opts?.filePath);
  const all = sortTodos(store.items);
  const pendingCount = all.filter((t) => !t.completed).length;
  const completedCount = all.length - pendingCount;

  let filtered = all;
  if (opts?.includeCompleted === false) {
    filtered = filtered.filter((t) => !t.completed);
  }
  if (opts?.priority) {
    filtered = filtered.filter((t) => t.priority === opts.priority);
  }
  return {
    items: filtered,
    total: all.length,
    pendingCount,
    completedCount,
  };
}

export function addTodo(
  input: {
    title: string;
    priority?: TodoPriority | string;
    dueDate?: string;
    notes?: string;
  },
  filePath = DEFAULT_TODOS_FILE_PATH,
): TodoItem {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) {
    throw new Error('Todo title is required');
  }
  if (title.length > 300) {
    throw new Error('Todo title must be 300 characters or fewer');
  }

  const now = new Date().toISOString();
  const item: TodoItem = {
    id: `todo_${crypto.randomBytes(5).toString('hex')}`,
    title,
    completed: false,
    priority: normalizePriority(input.priority),
    ...(typeof input.dueDate === 'string' && input.dueDate.trim()
      ? { dueDate: input.dueDate.trim().slice(0, 64) }
      : {}),
    ...(typeof input.notes === 'string' && input.notes.trim()
      ? { notes: input.notes.trim().slice(0, 2000) }
      : {}),
    createdAt: now,
    updatedAt: now,
  };

  const store = readTodosFile(filePath);
  store.items.unshift(item);
  store.updatedAt = now;
  writeTodosFileAtomic(store, filePath);
  return item;
}

export function updateTodo(
  id: string,
  patch: {
    title?: string;
    completed?: boolean;
    priority?: TodoPriority | string;
    dueDate?: string | null;
    notes?: string | null;
  },
  filePath = DEFAULT_TODOS_FILE_PATH,
): TodoItem | null {
  const cleanId = id.trim();
  if (!cleanId) return null;

  const store = readTodosFile(filePath);
  const idx = store.items.findIndex((t) => t.id === cleanId);
  if (idx < 0) return null;

  const existing = store.items[idx];
  const now = new Date().toISOString();

  const next: TodoItem = { ...existing, updatedAt: now };

  if (typeof patch.title === 'string') {
    const t = patch.title.trim();
    if (!t) throw new Error('Todo title cannot be empty');
    if (t.length > 300) throw new Error('Todo title must be 300 characters or fewer');
    next.title = t;
  }
  if (patch.priority !== undefined) {
    next.priority = normalizePriority(patch.priority);
  }
  if (typeof patch.completed === 'boolean') {
    next.completed = patch.completed;
    if (patch.completed) {
      next.completedAt = existing.completedAt || now;
    } else {
      delete next.completedAt;
    }
  }
  if (patch.dueDate === null || patch.dueDate === '') {
    delete next.dueDate;
  } else if (typeof patch.dueDate === 'string') {
    next.dueDate = patch.dueDate.trim().slice(0, 64);
  }
  if (patch.notes === null || patch.notes === '') {
    delete next.notes;
  } else if (typeof patch.notes === 'string') {
    next.notes = patch.notes.trim().slice(0, 2000);
  }

  store.items[idx] = next;
  store.updatedAt = now;
  writeTodosFileAtomic(store, filePath);
  return next;
}

export function completeTodoByIdOrTitle(
  idOrTitle: string,
  completed = true,
  filePath = DEFAULT_TODOS_FILE_PATH,
): TodoItem | null {
  const query = idOrTitle.trim();
  if (!query) return null;

  const store = readTodosFile(filePath);
  let target = store.items.find((t) => t.id === query);
  if (!target) {
    const lower = query.toLowerCase();
    target =
      store.items.find((t) => t.title.toLowerCase() === lower) ||
      store.items.find((t) => !t.completed && t.title.toLowerCase().includes(lower)) ||
      store.items.find((t) => t.title.toLowerCase().includes(lower));
  }
  if (!target) return null;
  return updateTodo(target.id, { completed }, filePath);
}

export function deleteTodo(id: string, filePath = DEFAULT_TODOS_FILE_PATH): TodoItem | null {
  const cleanId = id.trim();
  if (!cleanId) return null;

  const store = readTodosFile(filePath);
  const idx = store.items.findIndex((t) => t.id === cleanId);
  if (idx < 0) return null;

  const [removed] = store.items.splice(idx, 1);
  store.updatedAt = new Date().toISOString();
  writeTodosFileAtomic(store, filePath);
  return removed;
}
