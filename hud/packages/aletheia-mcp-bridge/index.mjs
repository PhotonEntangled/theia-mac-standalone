#!/usr/bin/env node
/**
 * aletheia-mcp-bridge — Zero-bloat stdio MCP server (protocol 2025-03-26)
 * Bridges Jarvis V5 on local-workstation to aletheia-server (theia-nerve) over Tailscale.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const PROTOCOL_VERSION = '2025-03-26';
const SERVER_INFO = { name: 'aletheia-mcp-bridge', version: '1.0.0' };

const DEFAULT_BASE_URL = 'http://127.0.0.1:30190';
const BASE_URL = (process.env.ALETHEIA_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
const AUTH_TOKEN = process.env.ALETHEIA_AUTH_TOKEN || '';
const REQUEST_TIMEOUT_MS = Number(process.env.ALETHEIA_TIMEOUT_MS || 25_000);
const TALK_TIMEOUT_MS = Number(process.env.ALETHEIA_TALK_TIMEOUT_MS || 120_000);
const DEEP_TALK_TIMEOUT_MS = Number(process.env.ALETHEIA_DEEP_TIMEOUT_MS || 300_000);
const LOCAL_VIDEO_REPORT_PATH =
  process.env.ALETHEIA_VIDEO_REPORT_PATH ||
  'C:\\Projects\\Aletheia Nexus\\kurzgesagt-studio\\out\\render-report.json';

const FORBIDDEN_MODEL_RE = /(?:^|[/:\-_])(grok|x-ai|xai|claude|anthropic)(?:$|[/:\-_0-9.])/i;

function assertAllowedModel(model) {
  if (!model) return;
  if (FORBIDDEN_MODEL_RE.test(String(model))) {
    throw new Error(
      `Model "${model}" is permanently blocked by Aletheia policy (zero Grok/xAI, zero Claude/Anthropic). Use DeepSeek, GLM, MiMo, or Gemini tiers.`,
    );
  }
}

async function fetchJson(endpoint, { method = 'GET', body, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const url = `${BASE_URL}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
  const headers = { Accept: 'application/json' };
  if (AUTH_TOKEN) {
    headers.Authorization = `Bearer ${AUTH_TOKEN}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text.slice(0, 2000) };
  }

  return { ok: res.ok, status: res.status, url, data };
}

function textResult(payload, isError = false) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

const TOOLS = [
  {
    name: 'aletheia_status',
    description:
      'Get live aletheia-server harness overview: USD budgets, writer leases, DLQ, progressive skills, Dream consolidations, security level (L3/L4/L5), and service health.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'aletheia_talk',
    description:
      'Send a research or chat turn to Aletheia on aletheia-server (DeepSeek V4.1 Flash Talk, GLM 5.3 Flash Value, or MiMo V2.6 Pro Deep) via /api/aletheia/talk.',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Prompt or question to send to Aletheia.' },
        mode: {
          type: 'string',
          enum: ['talk', 'deep'],
          description: 'Routing tier: "talk" (fast DeepSeek/GLM) or "deep" (MiMo V2.6 Pro). Defaults to "talk".',
        },
        model: {
          type: 'string',
          description: 'Optional OpenRouter model override (DeepSeek/GLM/MiMo/Gemini only).',
        },
        sessionKey: {
          type: 'string',
          description: 'Optional session key for continuity (e.g. "jarvis:main").',
        },
      },
      required: ['message'],
      additionalProperties: false,
    },
  },
  {
    name: 'aletheia_briefings_list',
    description: 'List Stop-Briefings awaiting or completed after founder approval on aletheia-server.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['all', 'pending', 'decided'],
          description: 'Filter briefings by status. Defaults to "all".',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'aletheia_briefing_decide',
    description: 'Approve, reject, or select an option on a pending Stop-Briefing on aletheia-server.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Stop-Briefing ID.' },
        action: {
          type: 'string',
          enum: ['approve', 'reject', 'option'],
          description: 'Decision action to record.',
        },
        decisionCode: { type: 'string', description: 'Decision code (e.g. "D1") when action is "option".' },
        optionCode: { type: 'string', description: 'Option code when action is "option".' },
        note: { type: 'string', description: 'Optional founder note.' },
        resumeSession: {
          type: 'boolean',
          description: 'Whether to resume the linked durable-pi session. Defaults to true.',
        },
      },
      required: ['id', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'aletheia_dispatch_factory',
    description:
      'Dispatch, monitor, abort, or safely clear stale aletheia-dpi dark-factory tasks, Specialist Pods, Self-Edit runs, and Agent Comms via theia-nerve API.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'get', 'dispatch', 'dispatch_pod', 'self_edit', 'abort', 'cancel', 'clear_stale', 'clear_comms'],
          description: 'Operation to perform. Defaults to "list".',
        },
        taskId: { type: 'string', description: 'Task ID (required for "get", "abort", and "cancel").' },
        status: {
          type: 'string',
          description: 'Optional status filter for "list" (e.g. "in-progress", "todo", "review", "done").',
        },
        limit: { type: 'number', description: 'Max tasks to return for "list" (default 20).' },
        title: { type: 'string', description: 'Task or Self-Edit title (required for "dispatch" and "self_edit").' },
        description: { type: 'string', description: 'Task specification/prompt (for "dispatch").' },
        missionTitle: { type: 'string', description: 'Mission title (for "dispatch_pod").' },
        goal: { type: 'string', description: 'Goal specification (for "dispatch_pod" or "self_edit").' },
        mode: {
          type: 'string',
          enum: ['dark-factory', 'debby', 'kurzgesagt', 'nz-tradies'],
          description: 'Specialist pod domain (for "dispatch_pod").',
        },
        stages: {
          type: 'string',
          enum: ['2-stage', '3-stage'],
          description: 'Stage count (for "dispatch_pod").',
        },
        priority: {
          type: 'string',
          enum: ['low', 'normal', 'high', 'critical'],
          description: 'Task priority (for "dispatch", default "normal").',
        },
        labels: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional labels (for "dispatch").',
        },
        model: { type: 'string', description: 'Optional worker model override (GLM/Qwen/MiMo only).' },
        thinking: {
          type: 'string',
          enum: ['low', 'medium', 'high'],
          description: 'Thinking level for execution (default "high").',
        },
        executeNow: {
          type: 'boolean',
          description: 'For "dispatch": immediately start durable-pi execution (default true).',
        },
        note: { type: 'string', description: 'Optional abort note (for "abort").' },
        statuses: {
          type: 'array',
          items: { type: 'string', enum: ['done', 'cancelled', 'failed'] },
          description: 'Terminal statuses for "clear_stale" (defaults to done, cancelled, failed).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'aletheia_video_status',
    description:
      'Read local Kurzgesagt Studio render-report.json on local-workstation and check remote /api/aletheia/video/status if available.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'aletheia_todos_list',
    description:
      'List items in the shared Aletheia To-Do List from aletheia-server (/api/aletheia/todos).',
    inputSchema: {
      type: 'object',
      properties: {
        includeCompleted: {
          type: 'boolean',
          description: 'Include completed items (default true).',
        },
        priority: {
          type: 'string',
          enum: ['low', 'medium', 'high'],
          description: 'Optional priority filter.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'aletheia_todo_add',
    description:
      'Add a new item to the shared Aletheia To-Do List on aletheia-server.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'To-do title.' },
        priority: {
          type: 'string',
          enum: ['low', 'medium', 'high'],
          description: 'Priority (default "medium").',
        },
        dueDate: { type: 'string', description: 'Optional due date.' },
        notes: { type: 'string', description: 'Optional notes.' },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'aletheia_todo_toggle',
    description:
      'Toggle completion (or delete) an item in the shared Aletheia To-Do List on aletheia-server.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'To-do item ID.' },
        completed: {
          type: 'boolean',
          description: 'Target completion state (true or false).',
        },
        delete: {
          type: 'boolean',
          description: 'When true, deletes the to-do item instead of toggling.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'aletheia_journal_list',
    description:
      'List recent Voice Journal / Diary entries from aletheia-server (/api/aletheia/journal).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max entries to return (default 20).' },
        date: { type: 'string', description: 'Optional YYYY-MM-DD date filter (Pacific/Auckland).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'aletheia_journal_add',
    description:
      'Structure and save a Voice Journal / Diary entry to Obsidian (ALETHEIORAMA/Journal/YYYY-MM-DD.md in Pacific/Auckland time) via aletheia-server.',
    inputSchema: {
      type: 'object',
      properties: {
        rawText: {
          type: 'string',
          description: 'Raw dictated/written thoughts to auto-structure via DeepSeek V4.1 Flash.',
        },
        title: { type: 'string', description: 'Optional concise title.' },
        content: { type: 'string', description: 'Optional pre-structured Markdown body.' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional tags.',
        },
        mood: { type: 'string', description: 'Optional mood label.' },
        actionItems: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional action items.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'aletheia_vault_search',
    description:
      'Search the Obsidian vault ALETHEIORAMA (Papers 1-11, Debby Research/, Sources/, _theia-memory/) on aletheia-server via QMD/FTS before answering philosophical, theological, or Debby research questions.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Keywords, paper title, theologian, concept, or claim to look up in ALETHEIORAMA.',
        },
        limit: {
          type: 'number',
          description: 'Max search hits to return (1-10, default 6).',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
];

async function handleStatus() {
  const [statusRes, overviewRes] = await Promise.all([
    fetchJson('/api/aletheia/status'),
    fetchJson('/api/aletheia/harness/overview'),
  ]);

  if (!statusRes.ok && !overviewRes.ok) {
    return textResult(
      {
        ok: false,
        baseUrl: BASE_URL,
        error: `Failed to reach aletheia-server (status=${statusRes.status}, overview=${overviewRes.status})`,
        statusBody: statusRes.data,
        overviewBody: overviewRes.data,
      },
      true,
    );
  }

  const s = statusRes.data || {};
  const o = overviewRes.data || {};
  const skillsRaw = Array.isArray(o.skills) ? o.skills : o.skills?.skills || [];
  const consolidationsRaw = Array.isArray(o.consolidations)
    ? o.consolidations
    : o.consolidations?.proposals || o.consolidations?.items || [];

  return textResult({
    ok: true,
    baseUrl: BASE_URL,
    services: s.services || null,
    activeMode: s.activeMode || null,
    activeModel: s.activeModel || null,
    tiers: s.tiers || null,
    securityLevel: o.budget?.securityLevel || s.securityLevel || null,
    shellEnabled: o.budget?.shellEnabled ?? s.shellEnabled ?? null,
    budget: o.budget || s.budget || null,
    leases: o.leases || { activeCount: s.activeWriterLeases ?? 0 },
    dlq: {
      count: o.budget?.dlqCount ?? s.dlqCount ?? 0,
      items: o.budget?.dlqItems || [],
    },
    pendingBriefingsCount: s.pendingBriefingsCount ?? 0,
    skills: {
      count: Array.isArray(skillsRaw) ? skillsRaw.length : 0,
      names: Array.isArray(skillsRaw) ? skillsRaw.map((sk) => sk.name || sk.id || String(sk)) : [],
    },
    dreamConsolidations: {
      count: Array.isArray(consolidationsRaw) ? consolidationsRaw.length : 0,
      items: Array.isArray(consolidationsRaw) ? consolidationsRaw.slice(0, 10) : [],
    },
    contextGauge: s.contextGauge || null,
    bootReceiptPrefix: s.bootReceipt?.combinedSha256Prefix || o.rules?.bootReceipt?.combinedSha256Prefix || null,
    policy: {
      grokProhibited: s.grokProhibited ?? true,
      claudeProhibited: s.claudeProhibited ?? true,
    },
  });
}

async function handleTalk(args) {
  const message = String(args?.message || '').trim();
  if (!message) {
    return textResult({ ok: false, error: 'message is required' }, true);
  }
  const mode = args?.mode === 'deep' ? 'deep' : 'talk';
  const model = typeof args?.model === 'string' && args.model.trim() ? args.model.trim() : undefined;
  assertAllowedModel(model);

  const payload = {
    message,
    mode,
    ...(model ? { model } : {}),
    ...(typeof args?.sessionKey === 'string' && args.sessionKey.trim()
      ? { sessionKey: args.sessionKey.trim() }
      : {}),
  };

  const isDeep = mode === 'deep' || Boolean(model && /mimo-v2\.6/i.test(model));
  const timeoutMs = isDeep
    ? Math.max(REQUEST_TIMEOUT_MS, DEEP_TALK_TIMEOUT_MS)
    : Math.max(REQUEST_TIMEOUT_MS, TALK_TIMEOUT_MS);

  try {
    const res = await fetchJson('/api/aletheia/talk', {
      method: 'POST',
      body: payload,
      timeoutMs,
    });

    return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError' || /timeout|aborted/i.test(err.message));
    const detail = err instanceof Error ? err.message : String(err);
    return textResult(
      {
        ok: false,
        endpoint: `${BASE_URL}/api/aletheia/talk`,
        mode,
        ...(model ? { model } : {}),
        timeoutMs,
        error: isTimeout
          ? `Request to ${BASE_URL}/api/aletheia/talk timed out after ${timeoutMs}ms (${detail})`
          : `Request to ${BASE_URL}/api/aletheia/talk failed: ${detail}`,
      },
      true,
    );
  }
}

async function handleBriefingsList(args) {
  const statusFilter = args?.status || 'all';
  const res = await fetchJson('/api/aletheia/briefings');
  if (!res.ok) {
    return textResult({ ok: false, status: res.status, error: res.data }, true);
  }

  let briefings = Array.isArray(res.data?.briefings) ? res.data.briefings : [];
  if (statusFilter === 'pending') {
    briefings = briefings.filter((b) => b.status === 'pending' || !b.decision);
  } else if (statusFilter === 'decided') {
    briefings = briefings.filter((b) => b.status !== 'pending' && Boolean(b.decision));
  }

  return textResult({
    ok: true,
    pendingCount: res.data?.pendingCount ?? 0,
    count: briefings.length,
    briefings,
  });
}

async function handleBriefingDecide(args) {
  const id = String(args?.id || '').trim();
  const action = args?.action;
  if (!id) return textResult({ ok: false, error: 'id is required' }, true);
  if (action !== 'approve' && action !== 'reject' && action !== 'option') {
    return textResult({ ok: false, error: 'action must be "approve", "reject", or "option"' }, true);
  }

  const body = {
    action,
    ...(typeof args?.decisionCode === 'string' ? { decisionCode: args.decisionCode } : {}),
    ...(typeof args?.optionCode === 'string' ? { optionCode: args.optionCode } : {}),
    ...(typeof args?.note === 'string' ? { note: args.note } : {}),
    ...(typeof args?.resumeSession === 'boolean' ? { resumeSession: args.resumeSession } : {}),
  };

  const res = await fetchJson(`/api/aletheia/briefings/${encodeURIComponent(id)}/decide`, {
    method: 'POST',
    body,
  });
  return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
}

async function handleDispatchFactory(args) {
  const action = args?.action || 'list';

  if (action === 'list') {
    const params = new URLSearchParams();
    if (args?.status) params.set('status', String(args.status));
    if (args?.limit) params.set('limit', String(args.limit));
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await fetchJson(`/api/kanban/tasks${qs}`);
    return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
  }

  if (action === 'get') {
    const taskId = String(args?.taskId || '').trim();
    if (!taskId) return textResult({ ok: false, error: 'taskId is required for action="get"' }, true);
    const res = await fetchJson(`/api/kanban/tasks/${encodeURIComponent(taskId)}`);
    return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
  }

  if (action === 'abort') {
    const taskId = String(args?.taskId || '').trim();
    if (!taskId) return textResult({ ok: false, error: 'taskId is required for action="abort"' }, true);
    const res = await fetchJson(`/api/kanban/tasks/${encodeURIComponent(taskId)}/abort`, {
      method: 'POST',
      body: args?.note ? { note: String(args.note) } : {},
    });
    return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
  }

  if (action === 'cancel') {
    const taskId = String(args?.taskId || '').trim();
    if (!taskId) return textResult({ ok: false, error: 'taskId is required for action="cancel"' }, true);
    const res = await fetchJson(`/api/kanban/tasks/${encodeURIComponent(taskId)}/cancel`, {
      method: 'POST',
      body: {},
    });
    return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
  }

  if (action === 'clear_stale') {
    const res = await fetchJson('/api/kanban/tasks/clear-stale', {
      method: 'POST',
      body: Array.isArray(args?.statuses) ? { statuses: args.statuses } : {},
    });
    return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
  }

  if (action === 'clear_comms') {
    const res = await fetchJson('/api/aletheia/notifications/clear', {
      method: 'POST',
      body: {},
    });
    return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
  }

  if (action === 'dispatch_pod') {
    const goal = String(args?.goal || args?.description || '').trim();
    const missionTitle = String(args?.missionTitle || args?.title || goal.slice(0, 72)).trim();
    if (!goal) return textResult({ ok: false, error: 'goal or description is required for action="dispatch_pod"' }, true);
    const res = await fetchJson('/api/aletheia/pods/dispatch', {
      method: 'POST',
      body: {
        missionTitle,
        goal,
        mode: args?.mode || 'dark-factory',
        stages: args?.stages || '3-stage',
      },
    });
    return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
  }

  if (action === 'self_edit') {
    const title = String(args?.title || args?.missionTitle || '').trim();
    const goal = String(args?.goal || args?.description || '').trim();
    if (!title || !goal) {
      return textResult({ ok: false, error: 'title and goal are required for action="self_edit"' }, true);
    }
    const res = await fetchJson('/api/aletheia/self-edit/runs', {
      method: 'POST',
      body: { title, goal },
    });
    return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
  }

  if (action === 'dispatch') {
    const title = String(args?.title || '').trim();
    if (!title) return textResult({ ok: false, error: 'title is required for action="dispatch"' }, true);
    const model = typeof args?.model === 'string' && args.model.trim() ? args.model.trim() : undefined;
    assertAllowedModel(model);

    const createPayload = {
      title,
      ...(typeof args?.description === 'string' ? { description: args.description } : {}),
      priority: args?.priority || 'normal',
      labels: Array.isArray(args?.labels) ? args.labels : ['jarvis-dispatch'],
      ...(model ? { model } : {}),
      ...(args?.thinking ? { thinking: args.thinking } : {}),
    };

    const created = await fetchJson('/api/kanban/tasks', {
      method: 'POST',
      body: createPayload,
    });
    if (!created.ok) {
      return textResult({ ok: false, step: 'create', status: created.status, error: created.data }, true);
    }

    const task = created.data;
    const executeNow = args?.executeNow !== false;
    if (!executeNow || !task?.id) {
      return textResult({ ok: true, dispatched: false, task });
    }

    const execRes = await fetchJson(`/api/kanban/tasks/${encodeURIComponent(task.id)}/execute`, {
      method: 'POST',
      body: {
        ...(model ? { model } : {}),
        ...(args?.thinking ? { thinking: args.thinking } : {}),
      },
    });

    return textResult(
      {
        ok: execRes.ok,
        dispatched: execRes.ok,
        task,
        execution: execRes.data,
      },
      !execRes.ok,
    );
  }

  return textResult({ ok: false, error: `Unsupported action: ${action}` }, true);
}

function statSafe(filePath) {
  if (!filePath) return null;
  try {
    const st = fs.statSync(filePath);
    return {
      exists: true,
      path: filePath,
      sizeBytes: st.size,
      mtimeIso: st.mtime.toISOString(),
    };
  } catch {
    return { exists: false, path: filePath };
  }
}

async function handleVideoStatus() {
  let local = { reportPath: LOCAL_VIDEO_REPORT_PATH, exists: false, report: null, artifacts: null };
  try {
    if (fs.existsSync(LOCAL_VIDEO_REPORT_PATH)) {
      const raw = fs.readFileSync(LOCAL_VIDEO_REPORT_PATH, 'utf-8');
      const report = JSON.parse(raw);
      local = {
        reportPath: LOCAL_VIDEO_REPORT_PATH,
        exists: true,
        report,
        artifacts: {
          localMp4: statSafe(report.localMp4),
          localPng: statSafe(report.localPng),
        },
      };
    }
  } catch (err) {
    local = {
      reportPath: LOCAL_VIDEO_REPORT_PATH,
      exists: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  let remote = { available: false };
  try {
    const res = await fetchJson('/api/aletheia/video/status', { timeoutMs: 3000 });
    remote = res.ok
      ? { available: true, status: res.status, data: res.data }
      : { available: false, status: res.status };
  } catch (err) {
    remote = { available: false, error: err instanceof Error ? err.message : String(err) };
  }

  return textResult({
    ok: true,
    local,
    remote,
  });
}

async function handleTodosList(args) {
  const params = new URLSearchParams();
  if (args?.includeCompleted === false) params.set('includeCompleted', 'false');
  if (args?.priority) params.set('priority', String(args.priority));
  const qs = params.toString() ? `?${params.toString()}` : '';
  const res = await fetchJson(`/api/aletheia/todos${qs}`);
  return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
}

async function handleTodoAdd(args) {
  const title = String(args?.title || '').trim();
  if (!title) return textResult({ ok: false, error: 'title is required' }, true);
  const body = {
    title,
    ...(typeof args?.priority === 'string' ? { priority: args.priority } : {}),
    ...(typeof args?.dueDate === 'string' ? { dueDate: args.dueDate } : {}),
    ...(typeof args?.notes === 'string' ? { notes: args.notes } : {}),
  };
  const res = await fetchJson('/api/aletheia/todos', { method: 'POST', body });
  return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
}

async function handleTodoToggle(args) {
  const id = String(args?.id || '').trim();
  if (!id) return textResult({ ok: false, error: 'id is required' }, true);
  if (args?.delete === true) {
    const res = await fetchJson(`/api/aletheia/todos/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
  }
  const completed = typeof args?.completed === 'boolean' ? args.completed : true;
  const res = await fetchJson(`/api/aletheia/todos/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: { completed },
  });
  return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
}

async function handleJournalList(args) {
  const params = new URLSearchParams();
  if (typeof args?.limit === 'number' && Number.isFinite(args.limit)) {
    params.set('limit', String(args.limit));
  }
  if (typeof args?.date === 'string' && args.date.trim()) {
    params.set('date', args.date.trim());
  }
  const qs = params.toString() ? `?${params.toString()}` : '';
  const res = await fetchJson(`/api/aletheia/journal${qs}`);
  return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
}

async function handleJournalAdd(args) {
  const rawText = typeof args?.rawText === 'string' ? args.rawText.trim() : '';
  const content = typeof args?.content === 'string' ? args.content.trim() : '';
  if (!rawText && !content) {
    return textResult({ ok: false, error: 'Either rawText or content is required' }, true);
  }
  const body = {
    ...(rawText ? { rawText } : {}),
    ...(typeof args?.title === 'string' ? { title: args.title } : {}),
    ...(content ? { content } : {}),
    ...(Array.isArray(args?.tags) ? { tags: args.tags } : {}),
    ...(typeof args?.mood === 'string' ? { mood: args.mood } : {}),
    ...(Array.isArray(args?.actionItems) ? { actionItems: args.actionItems } : {}),
  };
  const res = await fetchJson('/api/aletheia/journal', {
    method: 'POST',
    body,
    timeoutMs: Math.max(REQUEST_TIMEOUT_MS, 45_000),
  });
  return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
}

async function handleVaultSearch(args) {
  const query = String(args?.query || '').trim();
  if (!query) {
    return textResult({ ok: false, error: 'query is required' }, true);
  }
  const limitRaw = Number(args?.limit ?? 6);
  const limit = Number.isFinite(limitRaw) ? Math.min(10, Math.max(1, Math.round(limitRaw))) : 6;
  const res = await fetchJson(
    `/api/aletheia/memory/search?q=${encodeURIComponent(query)}&limit=${limit}`,
  );
  return textResult(res.data ?? { ok: res.ok, status: res.status }, !res.ok);
}

async function dispatchToolCall(name, args) {
  try {
    switch (name) {
      case 'aletheia_status':
        return await handleStatus();
      case 'aletheia_talk':
        return await handleTalk(args);
      case 'aletheia_vault_search':
        return await handleVaultSearch(args);
      case 'aletheia_briefings_list':
        return await handleBriefingsList(args);
      case 'aletheia_briefing_decide':
        return await handleBriefingDecide(args);
      case 'aletheia_dispatch_factory':
        return await handleDispatchFactory(args);
      case 'aletheia_video_status':
        return await handleVideoStatus();
      case 'aletheia_todos_list':
        return await handleTodosList(args);
      case 'aletheia_todo_add':
        return await handleTodoAdd(args);
      case 'aletheia_todo_toggle':
        return await handleTodoToggle(args);
      case 'aletheia_journal_list':
        return await handleJournalList(args);
      case 'aletheia_journal_add':
        return await handleJournalAdd(args);
      default:
        return textResult({ ok: false, error: `Unknown tool: ${name}` }, true);
    }
  } catch (err) {
    return textResult(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      true,
    );
  }
}

function sendResponse(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function sendError(id, code, message, data) {
  const err = { code, message, ...(data !== undefined ? { data } : {}) };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: err }) + '\n');
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  // Notifications have no id — never respond to them.
  if (id === undefined || id === null) {
    return;
  }

  switch (method) {
    case 'initialize':
      sendResponse(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
      return;

    case 'ping':
      sendResponse(id, {});
      return;

    case 'shutdown':
      sendResponse(id, {});
      return;

    case 'tools/list':
      sendResponse(id, { tools: TOOLS });
      return;

    case 'tools/call': {
      const toolName = params?.name;
      const toolArgs = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      if (!toolName || typeof toolName !== 'string') {
        sendError(id, -32602, 'Invalid params: tool name is required');
        return;
      }
      const result = await dispatchToolCall(toolName, toolArgs);
      sendResponse(id, result);
      return;
    }

    default:
      sendError(id, -32601, `Method not found: ${String(method)}`);
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`[aletheia-mcp-bridge] Invalid JSON input: ${err.message}\n`);
    return;
  }
  handleMessage(parsed).catch((err) => {
    process.stderr.write(`[aletheia-mcp-bridge] Unhandled error: ${err?.stack || err}\n`);
    if (parsed?.id !== undefined && parsed?.id !== null) {
      sendError(parsed.id, -32603, err instanceof Error ? err.message : String(err));
    }
  });
});

rl.on('close', () => {
  process.exit(0);
});

process.stderr.write(`[aletheia-mcp-bridge] Ready (baseUrl=${BASE_URL})\n`);
