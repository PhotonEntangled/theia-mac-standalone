import type { JarvisFunction } from './functions';

/**
 * Live native toolset exposing THEIA's server-side Dark Factory, Specialist
 * Pods, Self-Edit runs, and Agent Comms queue directly to Desktop Voice,
 * Text Message, and HUD widgets without requiring an external MCP process.
 */
export type PodBusinessMode = 'dark-factory' | 'debby' | 'kurzgesagt' | 'nz-tradies';

const DEBBY_POD_RE =
  /\b(debby|paper\s*\d+|p\d{1,2}\b|fine[- ]tuning|theolog|philosoph|orthod|patristic|otc-\d+|apologet|cosmolog|design argument|palamas|maximus|trinity|research packet|THEIA-Vault)\b/i;
const KURZGESAGT_POD_RE =
  /\b(kurzgesagt|youtube|short[- ]form|storyboard|animation|voiceover|manim|remotion|video script)\b/i;
const NZ_TRADIES_POD_RE =
  /\b(tradie|nz tradies|plumber|electrician|sparky|builder|quote bot|lead gen|invoice)\b/i;

export function inferPodMode(
  missionTitle: string,
  goal: string,
  explicitMode?: unknown,
): PodBusinessMode {
  if (
    explicitMode === 'debby' ||
    explicitMode === 'kurzgesagt' ||
    explicitMode === 'nz-tradies' ||
    explicitMode === 'dark-factory'
  ) {
    return explicitMode;
  }
  const combined = `${missionTitle} ${goal}`;
  if (DEBBY_POD_RE.test(combined)) return 'debby';
  if (KURZGESAGT_POD_RE.test(combined)) return 'kurzgesagt';
  if (NZ_TRADIES_POD_RE.test(combined)) return 'nz-tradies';
  return 'dark-factory';
}

export const ALETHEIA_FACTORY_FUNCTIONS: JarvisFunction[] = [
  {
    name: 'aletheia_dispatch_factory',
    label: 'Aletheia Dark Factory',
    description:
      'List, inspect, dispatch, abort, or safely clear stale Dark Factory Kanban tasks and Agent Comms, or launch server-side Specialist Pods and Self-Edit runs on aletheia-server',
    responseTimeoutSecs: 30,
    tool: {
      type: 'function',
      name: 'aletheia_dispatch_factory',
      description:
        'Control the Aletheia Dark Factory Kanban board, Specialist Teams, Self-Edit pipeline, and Agent Comms on aletheia-server (theia-nerve). ' +
        'Use this tool whenever the user asks to list, dispatch, abort, cancel, or clear stale tasks ("clear done/failed/cancelled cards", "clear comms", "abort that factory task"), ' +
        'OR whenever code changes belong to server-resident repos like `theia-nerve`, `durable-pi`, or `/srv/aletheia/*` that local `coding_agent` cannot access. ' +
        'Actions: "list" lists Kanban tasks; "list_plans" lists recent pod plan.md summaries and gate progress; "get" inspects one taskId; "get_plan" reads a pod\'s server-side plan.md by podId; "get_channel" reads a pod\'s Team Context Room packets by podId; "comms" reads recent inter-agent tool/handoff events; ' +
        '"dispatch" creates & executes a worker task; "dispatch_pod" launches a multi-stage Specialist Pod (mode: dark-factory|debby|kurzgesagt|nz-tradies); ' +
        '"self_edit" opens a 7-stage gated Self-Edit run directly on aletheia-server; "abort" safely cancels a queued card or aborts an active run by taskId; ' +
        '"cancel" cancels a queued card; "clear_stale" safely deletes only terminal done/cancelled/failed rows (never queued or active work); "clear_comms" clears the Agent Comms notification feed. ' +
        'CRITICAL: NEVER guess whether a pod worktree or plan.md exists from local Windows paths — pods live on Linux aletheia-server; ALWAYS call action="get_plan", "get_channel", and "comms" with the podId before claiming a pod is stuck or missing. ' +
        'NEVER dispatch a server-side pod to scrape a local logged-in Windows browser tab (like Zen Browser Discord); capture locally with `computer_use` and ingest via `/api/aletheia/research/discord` first, then dispatch a server pod on the ingested `THEIA-Vault/Sources/discord/` path.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'list_plans', 'get', 'get_plan', 'get_channel', 'comms', 'dispatch', 'dispatch_pod', 'self_edit', 'abort', 'cancel', 'clear_stale', 'clear_comms', 'run_specialist_hygiene'],
            description: 'Factory operation to run. Defaults to "list".',
          },
          taskId: { type: 'string', description: 'Task ID for "get", "abort", or "cancel".' },
          podId: { type: 'string', description: 'Pod ID (e.g. "software-feature-pod-...") for "get_plan" or "get_channel".' },
          status: { type: 'string', description: 'Optional status filter for "list" (e.g. "todo", "in-progress", "review", "done").' },
          limit: { type: 'number', description: 'Max tasks to return for "list" (default 30).' },
          title: { type: 'string', description: 'Task or Self-Edit run title (required for "dispatch" and "self_edit").' },
          description: { type: 'string', description: 'Detailed task brief (for "dispatch").' },
          missionTitle: { type: 'string', description: 'Mission title for "dispatch_pod".' },
          goal: { type: 'string', description: 'Goal specification for "dispatch_pod" or "self_edit".' },
          mode: {
            type: 'string',
            enum: ['dark-factory', 'debby', 'kurzgesagt', 'nz-tradies'],
            description: 'Specialist pod domain for "dispatch_pod": use "debby" for Papers/philosophy/theology/research, "kurzgesagt" for video/animation scripts, "nz-tradies" for tradie ops, "dark-factory" for coding. Inferred automatically from missionTitle/goal if omitted.',
          },
          stages: {
            type: 'string',
            enum: ['2-stage', '3-stage'],
            description: 'DAG stage count for "dispatch_pod" (default "3-stage").',
          },
          repo: {
            type: 'string',
            description: 'Canonical repo alias or path for "dispatch_pod" (e.g. "sozo", "theia-nerve", "debby"). Never pass /srv/aletheia/worktrees/*.',
          },
          specialist: {
            type: 'string',
            description: 'Optional explicit Stage 1 specialist ID override for "dispatch_pod" (any active core or dynamic specialist). Omit to auto-route by task intent.',
          },
          stagesPlan: {
            type: 'array',
            items: {
              anyOf: [
                {
                  type: 'string',
                },
                {
                  type: 'object',
                  properties: {
                    specialist: {
                      type: 'string',
                    },
                    stageGoal: { type: 'string', description: 'Exact scoped objective owned by this specialist.' },
                    ownedPaths: { type: 'array', items: { type: 'string' }, description: 'Explicit file/dir boundaries owned by this stage.' },
                    handoffContract: { type: 'string', description: 'What this stage must leave ready in the shared Team Context Channel for the next specialist.' },
                  },
                  required: ['specialist'],
                },
              ],
            },
            maxItems: 4,
            description: 'PREFERRED for non-trivial/cross-domain missions: As the Deep Coordinator (F32 Lead Agent), explicitly compose 1-4 sequential writer specialists (any active core or dynamic specialist ID, in any order) with per-stage stageGoal, ownedPaths, and handoffContract sharing one pod worktree. independent-code-reviewer is appended automatically.',
          },
          cwd: {
            type: 'string',
            description: 'Optional canonical repo directory for "dispatch_pod" (prefer `repo` alias instead; /srv/aletheia/worktrees/* is rejected).',
          },
          priority: { type: 'string', enum: ['low', 'normal', 'high', 'critical'] },
          labels: { type: 'array', items: { type: 'string' } },
          model: { type: 'string', description: 'Open-weight model override (zero Grok/Claude).' },
          thinking: { type: 'string', enum: ['low', 'medium', 'high'] },
          executeNow: { type: 'boolean', description: 'For "dispatch", start execution immediately (default true).' },
          note: { type: 'string', description: 'Optional abort note for "abort".' },
          statuses: {
            type: 'array',
            items: { type: 'string', enum: ['done', 'cancelled', 'failed'] },
            description: 'Optional subset of terminal statuses to clear for "clear_stale" (defaults to done, cancelled, failed).',
          },
        },
        required: [],
      },
    },
    handler: async (args) => {
      try {
        const payload = { ...(args ?? {}) } as Record<string, unknown>;
        if (payload.action === 'dispatch_pod' && !payload.mode) {
          payload.mode = inferPodMode(
            String(payload.missionTitle || ''),
            String(payload.goal || ''),
          );
        }
        const res = await fetch('/api/aletheia/factory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('jarvis:aletheia-factory-updated'));
        }
        if (!res.ok) {
          return { error: (data?.error as string) || (data?.details as string) || `Factory call failed (${res.status})`, ...(data ?? {}) };
        }
        return data ?? { ok: true };
      } catch (err) {
        return { error: err instanceof Error ? err.message : 'Aletheia factory endpoint unreachable' };
      }
    },
  },
  {
    name: 'aletheia_repo_intel',
    label: 'Aletheia Repo Intelligence (Graphify & Jev Glob)',
    description:
      'Explore unfamiliar external GitHub repos and multi-file codebases via sandboxed Graphify AST graphs or parallel TypeSafe Jev glob fan-out on aletheia-server',
    responseTimeoutSecs: 90,
    tool: {
      type: 'function',
      name: 'aletheia_repo_intel',
      description:
        'Explore external GitHub repositories and screen multi-file directories on aletheia-server without burning context tokens. ' +
        'Actions: "jev_glob" screens up to 40 matching files in parallel via TypeSafe Jev and returns ranked file paths & roles before reading; ' +
        '"list_repos" lists external repos under /srv/aletheia/external-repos; "clone" clones a GitHub owner/repo slug; ' +
        '"index" builds an AST-only ($0 LLM) Graphify knowledge graph & report; "report" reads GRAPH_REPORT.md god nodes; ' +
        '"query" runs BFS/DFS graph traversal for an architectural question; "path" traces dependency paths between two symbols.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['jev_glob', 'list_repos', 'clone', 'index', 'report', 'query', 'path'],
            description: 'Repo-intel operation to execute.',
          },
          root: { type: 'string', description: 'Directory or repo name for action="jev_glob".' },
          glob: { type: 'string', description: 'Optional glob pattern for "jev_glob" (e.g. "**/*.{ts,tsx}").' },
          question: { type: 'string', description: 'What functionality or feature to locate for "jev_glob".' },
          max_files: { type: 'number', description: 'Max candidate files to screen in "jev_glob" (1-40).' },
          top_k: { type: 'number', description: 'Max ranked hits to return in "jev_glob" (1-20).' },
          repo: { type: 'string', description: 'External repo folder name for "index", "report", "query", or "path".' },
          slug: { type: 'string', description: 'GitHub owner/repo slug for "clone".' },
          query: { type: 'string', description: 'Architectural question for Graphify "query".' },
          from_node: { type: 'string', description: 'Source node for Graphify "path".' },
          to_node: { type: 'string', description: 'Target node for Graphify "path".' },
          budget: { type: 'number', description: 'Token budget for Graphify "query" (default 2000).' },
        },
        required: ['action'],
      },
    },
    handler: async (args) => {
      try {
        const res = await fetch('/api/aletheia/repo-intel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(args ?? {}),
        });
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (!res.ok) {
          return { error: (data?.error as string) || `Repo-intel call failed (${res.status})`, ...(data ?? {}) };
        }
        return data ?? { ok: true };
      } catch (err) {
        return { error: err instanceof Error ? err.message : 'Aletheia repo-intel endpoint unreachable' };
      }
    },
  },
];
