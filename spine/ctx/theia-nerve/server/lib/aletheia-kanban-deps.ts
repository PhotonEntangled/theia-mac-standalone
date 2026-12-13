/**
 * Sequential stage-dependency gating for THEIA Kanban pods and dependent tasks.
 *
 * Ensures downstream stages never launch until all upstream `dependsOn` tasks reach
 * `done` or `review`, automatically launches newly-ready downstream stages when an
 * upstream stage finishes, and marks downstream tasks `blocked` when an upstream
 * stage fails.
 */

import type { KanbanStore, KanbanTask } from './kanban-store.js';

export const DEPENDENCY_SATISFIED_STATUSES = new Set<string>(['done', 'review']);

export interface TeamPodStageDef {
  stage_id: string;
  agent_name?: string;
  role?: string;
  input_from?: string[];
}

export interface StageDependencySpecInput {
  title?: string;
  stageId?: string;
  stage_id?: string;
  stageOrder?: number;
  stage_order?: number;
  dependsOn?: string[];
  depends_on?: string[];
  input_from?: string[];
}

export interface ResolvedStageDependencyPlan {
  /** 0-based indices of upstream specs within the same batch. */
  upstreamIndices: number[];
  /** External task IDs referenced outside the batch (already on the board). */
  externalTaskIds: string[];
  stageId?: string;
  stageOrder: number;
}

export interface DependencyCheckResult {
  ready: boolean;
  unmet: Array<{ id: string; status: string }>;
  failed: Array<{ id: string; status: string; error?: string }>;
}

export function isTaskDependencySatisfied(task: Pick<KanbanTask, 'status'>): boolean {
  return DEPENDENCY_SATISFIED_STATUSES.has(task.status);
}

/**
 * Evaluate whether all `dependsOn` upstream tasks for `task` have reached `done` or `review`.
 */
export function checkTaskDependencies(
  task: Pick<KanbanTask, 'id' | 'dependsOn'>,
  allTasks: ReadonlyArray<KanbanTask>,
): DependencyCheckResult {
  const deps = Array.isArray(task.dependsOn) ? task.dependsOn.filter(Boolean) : [];
  if (deps.length === 0) {
    return { ready: true, unmet: [], failed: [] };
  }
  const byId = new Map(allTasks.map((t) => [t.id, t]));
  const unmet: Array<{ id: string; status: string }> = [];
  const failed: Array<{ id: string; status: string; error?: string }> = [];

  for (const depId of deps) {
    const dep = byId.get(depId);
    if (!dep) {
      unmet.push({ id: depId, status: 'missing' });
      continue;
    }
    if (dep.run?.status === 'error' || dep.status === 'blocked' || dep.status === 'cancelled') {
      failed.push({ id: depId, status: dep.status, error: dep.run?.error });
      unmet.push({ id: depId, status: dep.status });
      continue;
    }
    if (!isTaskDependencySatisfied(dep)) {
      unmet.push({ id: depId, status: dep.status });
    }
  }

  return {
    ready: unmet.length === 0,
    unmet,
    failed,
  };
}

/**
 * Resolve stage dependencies across a batch of pod tasks.
 *
 * Resolution priority per task:
 * 1. Explicit `dependsOn` / `depends_on` / `input_from` referencing batch stage_ids, titles,
 *    indices ("0", "1", "stage-1"), or existing external task IDs.
 * 2. Matching `teamStages` definition (e.g. `software-feature-pod.json`'s `stages[].input_from`).
 * 3. Explicit `stageOrder` / `stage_order` sequencing (stage N depends on all stage N-1 tasks).
 */
export function resolvePodStageDependencies(
  specs: ReadonlyArray<StageDependencySpecInput>,
  teamStages?: ReadonlyArray<TeamPodStageDef>,
): ResolvedStageDependencyPlan[] {
  const stageIdByIndex = specs.map((spec, idx) => {
    const explicit = (spec.stageId || spec.stage_id || '').trim();
    if (explicit) return explicit;
    if (teamStages && teamStages.length === specs.length && teamStages[idx]?.stage_id) {
      return teamStages[idx]!.stage_id;
    }
    return undefined;
  });

  const indexByStageId = new Map<string, number>();
  const indexByTitle = new Map<string, number>();
  stageIdByIndex.forEach((sid, idx) => {
    if (sid) indexByStageId.set(sid.toLowerCase(), idx);
  });
  specs.forEach((spec, idx) => {
    if (spec.title && spec.title.trim()) {
      indexByTitle.set(spec.title.trim().toLowerCase(), idx);
    }
  });

  const explicitOrders = specs.map((spec) => {
    const raw = spec.stageOrder ?? spec.stage_order;
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
  });
  const hasAnyExplicitOrder = explicitOrders.some((v) => v !== undefined);

  const plans: ResolvedStageDependencyPlan[] = specs.map((spec, idx) => {
    const rawDeps = spec.dependsOn ?? spec.depends_on ?? spec.input_from;
    const upstreamSet = new Set<number>();
    const externalTaskIds: string[] = [];

    const resolveToken = (token: string) => {
      const cleaned = token.trim();
      if (!cleaned) return;
      const lower = cleaned.toLowerCase();
      if (indexByStageId.has(lower)) {
        const target = indexByStageId.get(lower)!;
        if (target !== idx) upstreamSet.add(target);
        return;
      }
      if (indexByTitle.has(lower)) {
        const target = indexByTitle.get(lower)!;
        if (target !== idx) upstreamSet.add(target);
        return;
      }
      if (/^\d+$/.test(cleaned)) {
        const n = Number(cleaned);
        if (n >= 0 && n < specs.length && n !== idx) {
          upstreamSet.add(n);
          return;
        }
      }
      externalTaskIds.push(cleaned);
    };

    if (Array.isArray(rawDeps) && rawDeps.length > 0) {
      for (const d of rawDeps) {
        if (typeof d === 'string') resolveToken(d);
      }
    } else if (teamStages && teamStages.length > 0) {
      const sid = stageIdByIndex[idx];
      const matchedStage =
        (sid ? teamStages.find((s) => s.stage_id.toLowerCase() === sid.toLowerCase()) : undefined) ??
        (teamStages.length === specs.length ? teamStages[idx] : undefined);
      if (matchedStage?.input_from && matchedStage.input_from.length > 0) {
        for (const upstreamStageId of matchedStage.input_from) {
          resolveToken(upstreamStageId);
        }
      }
    }

    return {
      upstreamIndices: [...upstreamSet].sort((a, b) => a - b),
      externalTaskIds,
      stageId: stageIdByIndex[idx],
      stageOrder: explicitOrders[idx] ?? idx + 1,
    };
  });

  // If explicit stageOrder was provided and a task has no explicit/team deps, gate it on the previous stageOrder level.
  if (hasAnyExplicitOrder) {
    const distinctOrders = [...new Set(plans.map((p) => p.stageOrder))].sort((a, b) => a - b);
    for (let i = 0; i < plans.length; i++) {
      if (plans[i]!.upstreamIndices.length > 0 || plans[i]!.externalTaskIds.length > 0) continue;
      const orderPos = distinctOrders.indexOf(plans[i]!.stageOrder);
      if (orderPos > 0) {
        const prevOrder = distinctOrders[orderPos - 1]!;
        const prevIndices = plans
          .map((p, idx) => (p.stageOrder === prevOrder ? idx : -1))
          .filter((idx) => idx >= 0 && idx !== i);
        plans[i]!.upstreamIndices = prevIndices;
      }
    }
  }

  // Recompute topological stageOrder when not explicitly provided (roots = 1, dependents = max(upstream) + 1)
  if (!hasAnyExplicitOrder) {
    const computed = new Map<number, number>();
    const computeOrder = (idx: number, visiting = new Set<number>()): number => {
      if (computed.has(idx)) return computed.get(idx)!;
      if (visiting.has(idx)) return 1;
      visiting.add(idx);
      const ups = plans[idx]!.upstreamIndices;
      const order = ups.length === 0 ? 1 : Math.max(...ups.map((u) => computeOrder(u, visiting))) + 1;
      visiting.delete(idx);
      computed.set(idx, order);
      return order;
    };
    for (let i = 0; i < plans.length; i++) {
      plans[i]!.stageOrder = computeOrder(i);
    }
  }

  return plans;
}

/**
 * Find all queued (`todo` or `backlog`) tasks that depend on `completedTaskId`
 * and now have ALL of their `dependsOn` upstream tasks satisfied (`done` or `review`).
 */
export function findReadyDownstreamTasks(
  completedTaskId: string,
  allTasks: ReadonlyArray<KanbanTask>,
): KanbanTask[] {
  return allTasks
    .filter((t) => {
      if (t.id === completedTaskId) return false;
      if (t.status !== 'todo' && t.status !== 'backlog') return false;
      if (t.run?.status === 'running') return false;
      if (!Array.isArray(t.dependsOn) || !t.dependsOn.includes(completedTaskId)) return false;
      return checkTaskDependencies(t, allTasks).ready;
    })
    .sort((a, b) => (a.stageOrder ?? 999) - (b.stageOrder ?? 999) || a.columnOrder - b.columnOrder);
}

/**
 * Transitively find all waiting (`todo` or `backlog`) downstream tasks affected by `failedTaskId`.
 */
export function findAffectedDownstreamTasks(
  failedTaskId: string,
  allTasks: ReadonlyArray<KanbanTask>,
): KanbanTask[] {
  const affectedIds = new Set<string>([failedTaskId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const task of allTasks) {
      if (affectedIds.has(task.id)) continue;
      if (!Array.isArray(task.dependsOn) || task.dependsOn.length === 0) continue;
      if (task.dependsOn.some((depId) => affectedIds.has(depId))) {
        affectedIds.add(task.id);
        changed = true;
      }
    }
  }
  affectedIds.delete(failedTaskId);
  return allTasks.filter(
    (t) => affectedIds.has(t.id) && (t.status === 'todo' || t.status === 'backlog'),
  );
}

/**
 * Build a concise context block summarizing completed upstream stages for a downstream worker.
 */
export function buildUpstreamContextBlock(
  task: KanbanTask,
  allTasks: ReadonlyArray<KanbanTask>,
  maxCharsPerUpstream = 2400,
): string {
  const deps = Array.isArray(task.dependsOn) ? task.dependsOn : [];
  if (deps.length === 0) return '';
  const byId = new Map(allTasks.map((t) => [t.id, t]));
  const sections: string[] = [];
  for (const depId of deps) {
    const dep = byId.get(depId);
    if (!dep) continue;
    const summary = (dep.result || '').trim();
    const snippet = summary.length > maxCharsPerUpstream
      ? `${summary.slice(0, maxCharsPerUpstream)}\n...[truncated]`
      : summary;
    sections.push(
      [
        `### Upstream Stage: ${dep.title} (id=${dep.id}, status=${dep.status}${dep.stageId ? `, stage=${dep.stageId}` : ''})`,
        snippet || '(Completed with no inline summary; inspect worktree/artifact files via list_dir / read_file.)',
      ].join('\n'),
    );
  }
  if (sections.length === 0) return '';
  return ['=== COMPLETED UPSTREAM STAGE OUTPUTS ===', ...sections].join('\n\n');
}

/**
 * Automatically launch any downstream tasks that became ready after `completedTaskId` finished.
 */
export async function advanceReadyDependentTasks(
  completedTaskId: string,
  store: Pick<KanbanStore, 'listTasks'>,
  launchTask: (task: KanbanTask, allTasks: KanbanTask[]) => Promise<void>,
): Promise<KanbanTask[]> {
  const { items: allTasks } = await store.listTasks({ limit: 500 });
  const ready = findReadyDownstreamTasks(completedTaskId, allTasks);
  const launched: KanbanTask[] = [];
  for (const task of ready) {
    try {
      await launchTask(task, allTasks);
      launched.push(task);
    } catch (err) {
      console.warn(
        `[aletheia-kanban-deps] Failed to auto-launch downstream task ${task.id}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
  return launched;
}

/**
 * Mark waiting downstream tasks as `blocked` when an upstream stage errors.
 */
export async function blockDownstreamTasksOnUpstreamError(
  failedTaskId: string,
  errorMessage: string,
  store: Pick<KanbanStore, 'listTasks' | 'updateTask'>,
): Promise<KanbanTask[]> {
  const { items: allTasks } = await store.listTasks({ limit: 500 });
  const affected = findAffectedDownstreamTasks(failedTaskId, allTasks);
  const blocked: KanbanTask[] = [];
  const reason = `Blocked: upstream task "${failedTaskId}" failed (${errorMessage.slice(0, 180)})`;

  for (const task of affected) {
    try {
      const updated = await store.updateTask(
        task.id,
        task.version,
        {
          status: 'blocked',
          blockedReason: reason,
        },
        'agent:main',
      );
      blocked.push(updated);
    } catch (err) {
      console.warn(
        `[aletheia-kanban-deps] Failed to mark downstream task ${task.id} blocked:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
  return blocked;
}
