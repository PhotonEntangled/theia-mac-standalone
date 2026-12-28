export interface SwarmThreadPlanLike {
  id: string;
  title?: string;
  goal?: string;
  tasks?: string[];
  members?: string[];
  done?: number;
  total?: number;
}

export interface SwarmPlanLike {
  goal?: { title?: string; line?: string };
  tasks?: Record<string, string>;
  threads?: SwarmThreadPlanLike[];
}

export interface SwarmMemberStatusLike {
  name?: string;
  status?: string;
}

export interface ThreadProgress {
  done: number;
  total: number;
  unit: 'tasks' | 'members';
  memberNames: string[];
}

export function isSwarmTaskDone(status: string | undefined | null): boolean {
  return /^(done|complete|completed|verified|pass|passed)$/i.test(String(status ?? '').trim());
}

export function normalizeSwarmMentions(mentions: unknown): string[] {
  if (!Array.isArray(mentions)) return [];
  return mentions.filter((m): m is string => typeof m === 'string' && m.trim().length > 0);
}

export function computeThreadProgress(
  th: SwarmThreadPlanLike | undefined | null,
  plan: SwarmPlanLike | undefined | null,
  members: SwarmMemberStatusLike[] | undefined | null,
): ThreadProgress {
  const threadTasks = Array.isArray(th?.tasks)
    ? th.tasks.filter((t): t is string => typeof t === 'string')
    : [];
  const threadMembers = Array.isArray(th?.members)
    ? th.members.filter((m): m is string => typeof m === 'string')
    : [];
  const safeMembers = Array.isArray(members) ? members : [];
  const tasksMap = plan?.tasks && typeof plan.tasks === 'object' ? plan.tasks : {};

  if (threadTasks.length > 0) {
    const done = threadTasks.filter((t) => isSwarmTaskDone(tasksMap[t])).length;
    return {
      done,
      total: threadTasks.length,
      unit: 'tasks',
      memberNames: threadMembers,
    };
  }

  const countDoneMembers = () =>
    threadMembers.filter((name) => safeMembers.find((m) => m?.name === name)?.status === 'done').length;

  if (typeof th?.total === 'number' && Number.isFinite(th.total) && th.total >= 0) {
    const done =
      typeof th.done === 'number' && Number.isFinite(th.done)
        ? th.done
        : countDoneMembers();
    return {
      done,
      total: th.total,
      unit: threadMembers.length > 0 ? 'members' : 'tasks',
      memberNames: threadMembers,
    };
  }

  if (threadMembers.length > 0) {
    return {
      done: countDoneMembers(),
      total: threadMembers.length,
      unit: 'members',
      memberNames: threadMembers,
    };
  }

  return {
    done: 0,
    total: 0,
    unit: 'tasks',
    memberNames: threadMembers,
  };
}
