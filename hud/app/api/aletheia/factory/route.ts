import { NextRequest, NextResponse } from 'next/server';
import { isForbiddenModel } from '@/app/lib/server/models';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_ORIGIN = 'http://127.0.0.1:30190';

function aletheiaOrigin(): string {
  const explicit = process.env.ALETHEIA_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const proxy = process.env.JARVIS_AI_PROXY?.trim();
  if (proxy) return proxy.replace(/\/api\/aletheia(?:\/v1)?\/?$/i, '').replace(/\/+$/, '');
  return DEFAULT_ORIGIN;
}

function authHeaders(json = false): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (json) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function forwardJson(
  url: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {},
) {
  const res = await fetch(url, {
    method: init.method ?? 'GET',
    headers: authHeaders(init.body !== undefined),
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    cache: 'no-store',
    signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

export async function GET(req: NextRequest) {
  const origin = aletheiaOrigin();
  const status = req.nextUrl.searchParams.get('status')?.trim();
  const limit = req.nextUrl.searchParams.get('limit')?.trim() || '30';
  const qs = new URLSearchParams({ limit });
  if (status) qs.set('status', status);

  try {
    const out = await forwardJson(`${origin}/api/kanban/tasks?${qs.toString()}`);
    return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Factory endpoint unreachable' },
      { status: 502 },
    );
  }
}

export async function POST(req: NextRequest) {
  const origin = aletheiaOrigin();
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action || 'list').trim().toLowerCase();

  try {
    switch (action) {
      case 'list': {
        const limit = Math.max(1, Math.min(200, Number(body.limit) || 30));
        const qs = new URLSearchParams({ limit: String(limit) });
        if (typeof body.status === 'string' && body.status.trim()) qs.set('status', body.status.trim());
        const out = await forwardJson(`${origin}/api/kanban/tasks?${qs.toString()}`);
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      case 'list_plans': {
        const limit = Math.max(1, Math.min(50, Number(body.limit) || 15));
        const out = await forwardJson(`${origin}/api/aletheia/pods/plans?limit=${limit}`);
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      case 'get': {
        const taskId = String(body.taskId || '').trim();
        if (!taskId) return NextResponse.json({ ok: false, error: 'taskId is required' }, { status: 400 });
        const out = await forwardJson(`${origin}/api/kanban/tasks/${encodeURIComponent(taskId)}`);
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      case 'get_plan': {
        const podId = String(body.podId || '').trim();
        if (!podId) return NextResponse.json({ ok: false, error: 'podId is required' }, { status: 400 });
        const out = await forwardJson(`${origin}/api/aletheia/pods/${encodeURIComponent(podId)}/plan`);
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      case 'get_channel': {
        const podId = String(body.podId || '').trim();
        if (!podId) return NextResponse.json({ ok: false, error: 'podId is required' }, { status: 400 });
        const out = await forwardJson(`${origin}/api/aletheia/pods/${encodeURIComponent(podId)}/channel`);
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      case 'comms': {
        const limit = Math.max(1, Math.min(100, Number(body.limit) || 30));
        const out = await forwardJson(`${origin}/api/aletheia/team/comms?limit=${limit}`);
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      case 'abort': {
        const taskId = String(body.taskId || '').trim();
        if (!taskId) return NextResponse.json({ ok: false, error: 'taskId is required' }, { status: 400 });
        const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined;
        const out = await forwardJson(`${origin}/api/kanban/tasks/${encodeURIComponent(taskId)}/abort`, {
          method: 'POST',
          body: note ? { note } : {},
        });
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      case 'cancel': {
        const taskId = String(body.taskId || '').trim();
        if (!taskId) return NextResponse.json({ ok: false, error: 'taskId is required' }, { status: 400 });
        const out = await forwardJson(`${origin}/api/kanban/tasks/${encodeURIComponent(taskId)}/cancel`, {
          method: 'POST',
          body: {},
        });
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      case 'clear_stale': {
        const statuses = Array.isArray(body.statuses) ? body.statuses : undefined;
        const out = await forwardJson(`${origin}/api/kanban/tasks/clear-stale`, {
          method: 'POST',
          body: statuses ? { statuses } : {},
        });
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      case 'clear_comms': {
        const out = await forwardJson(`${origin}/api/aletheia/notifications/clear`, {
          method: 'POST',
          body: {},
        });
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      case 'run_specialist_hygiene': {
        const out = await forwardJson(`${origin}/api/aletheia/harness/specialist-hygiene`, {
          method: 'POST',
          body: {},
          timeoutMs: 45_000,
        });
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      case 'dispatch': {
        const title = String(body.title || '').trim();
        if (!title) return NextResponse.json({ ok: false, error: 'title is required' }, { status: 400 });
        const model = typeof body.model === 'string' ? body.model.trim() : '';
        if (model && isForbiddenModel(model)) {
          return NextResponse.json(
            { ok: false, error: `VETO_BANNED_PROVIDER: "${model}" is permanently blocked.` },
            { status: 403 },
          );
        }
        const created = await forwardJson(`${origin}/api/kanban/tasks`, {
          method: 'POST',
          body: {
            title,
            ...(typeof body.description === 'string' && body.description.trim()
              ? { description: body.description.trim() }
              : {}),
            priority: typeof body.priority === 'string' ? body.priority : 'normal',
            ...(Array.isArray(body.labels) ? { labels: body.labels } : {}),
            ...(model ? { model } : {}),
          },
        });
        if (!created.ok) return NextResponse.json(created.data ?? { ok: false }, { status: created.status });

        const taskObj = created.data as { id?: string } | null;
        if (body.executeNow !== false && taskObj?.id) {
          const executed = await forwardJson(`${origin}/api/kanban/tasks/${encodeURIComponent(taskObj.id)}/execute`, {
            method: 'POST',
            body: {
              ...(model ? { model } : {}),
              thinking: typeof body.thinking === 'string' ? body.thinking : 'high',
            },
            timeoutMs: 25_000,
          });
          return NextResponse.json(
            { ok: executed.ok, task: created.data, execution: executed.data },
            { status: executed.status },
          );
        }
        return NextResponse.json({ ok: true, task: created.data }, { status: created.status });
      }

      case 'dispatch_pod': {
        const goal = String(body.goal || body.description || '').trim();
        const missionTitle = String(body.missionTitle || body.title || goal.slice(0, 72)).trim();
        if (!goal) return NextResponse.json({ ok: false, error: 'goal or description is required' }, { status: 400 });
        const out = await forwardJson(`${origin}/api/aletheia/pods/dispatch`, {
          method: 'POST',
          body: {
            missionTitle,
            goal,
            mode: typeof body.mode === 'string' ? body.mode : 'dark-factory',
            stages: typeof body.stages === 'string' ? body.stages : '3-stage',
            ...(typeof body.repo === 'string' && body.repo.trim() ? { repo: body.repo.trim() } : {}),
            ...(typeof body.cwd === 'string' && body.cwd.trim() ? { cwd: body.cwd.trim() } : {}),
            ...(typeof body.specialist === 'string' && body.specialist.trim()
              ? { specialist: body.specialist.trim() }
              : typeof body.specialistRole === 'string' && body.specialistRole.trim()
                ? { specialist: body.specialistRole.trim() }
                : {}),
            ...(Array.isArray(body.stagesPlan) && body.stagesPlan.length > 0
              ? { stagesPlan: body.stagesPlan }
              : {}),
            ...(typeof body.worktreePath === 'string' ? { worktreePath: body.worktreePath } : {}),
          },
          timeoutMs: 25_000,
        });
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      case 'self_edit': {
        const title = String(body.title || body.missionTitle || '').trim();
        const goal = String(body.goal || body.description || '').trim();
        if (!title || !goal) {
          return NextResponse.json({ ok: false, error: 'title and goal are required for self_edit' }, { status: 400 });
        }
        const out = await forwardJson(`${origin}/api/aletheia/self-edit/runs`, {
          method: 'POST',
          body: {
            title,
            goal,
            ...(Array.isArray(body.targetFiles) ? { targetFiles: body.targetFiles } : {}),
          },
          timeoutMs: 25_000,
        });
        return NextResponse.json(out.data ?? { ok: out.ok }, { status: out.status });
      }

      default:
        return NextResponse.json({ ok: false, error: `Unknown factory action "${action}"` }, { status: 400 });
    }
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Factory action failed' },
      { status: 502 },
    );
  }
}
