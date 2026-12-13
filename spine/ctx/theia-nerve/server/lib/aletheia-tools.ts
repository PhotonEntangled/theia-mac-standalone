import { setPlanSteps } from './aletheia-plan-steps.js';
import { createSelfEditRun, verifySelfEditRun } from './aletheia-self-edit.js';
import { getSpendBudgetStatus, listDeadLetters } from './aletheia-fault-tolerance.js';
import { listWriterLeases } from './aletheia-writer-lease.js';
import { getSecurityStatus } from './aletheia-security.js';
/**
 * Aletheia Real Agent Tools — OpenRouter Tool Definitions & Safe Server Executors
 *
 * Tools:
 *  1. fetch_url          — Public web pages + X/Twitter (fxtwitter + yt-dlp --dump-json) + YouTube (yt-dlp --dump-json)
 *  2. web_search         — Live public web search (Bing RSS + Wikipedia API fallback)
 *  3. ingest_media       — Invoke /srv/aletheia/ingest/aletheia-ingest --url <url> into ALETHEIORAMA/Sources/
 *  4. run_server_cmd     — Sandboxed, L0 + L6 Jev guarded, logged shell execution (30s timeout, 8KB cap)
 *  4b. remote_exec       — One SSH lane to an allowlisted host. Reuses run_server_cmd L0 + L6 (30s, 8KB cap)
 *  5. dispatch_worker    — Jev-guided worker/factory classifier + durable-pi + Kanban Board launcher
 *  6. consult_researcher — Mid-conversation self-escalation to Value (GLM 5.3 Flash) or Deep (MiMo V2.6 Pro + OTR-1.0)
 *  7. ask_jev_file       — L8 zero-context file screening (bool / choice / score) over allowed server paths
 *
 * @module
 */

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  jevCheckSpecialistOverlap,
  jevChoice,
  jevClassifyBatch,
  jevFilterFiles,
  jevSelectSpecialist,
  jevGuardToolCall,
  jevDistillWebPage,
  jevGlobFanOut,
  jevReadFile,
  type JevCallOptions,
  type JevConfidenceBand,
  type JevScoreFactor,
} from './aletheia-jev.js';
import { restoreMaskedObservation, searchMaskedObservations, stabilizeToolDefinitions } from './aletheia-masking.js';
import { normalizeToolArguments } from './aletheia-tool-middleware.js';
import { addTodo, completeTodoByIdOrTitle, listTodos } from './aletheia-todos.js';
import { createJournalEntry, listJournalEntries } from './aletheia-journal.js';
import { readMorningBrief, refreshMorningBrief } from './aletheia-morning-brief.js';
import { sendPhoneNotification } from './aletheia-notify.js';
import { saveFounderMemory } from './vault-memory.js';
import { runImpactCheckTool } from './aletheia-context-map.js';
import {
  cloneExternalRepo,
  graphifyIndexRepo,
  graphifyPathRepo,
  graphifyQueryRepo,
  graphifyReportRepo,
  listExternalRepos,
} from './aletheia-graphify.js';
import {
  buildHighlightPassageDirective,
  buildOpenSourceDirective,
  buildShowWidgetCardDirective,
  buildSuggestNextInquiriesDirective,
  buildZoomToRegionDirective,
  getReaderDocument,
  listReaderSources,
  readBoundedVaultNote,
  searchReaderVault,
  type ReaderDirective,
} from './aletheia-reader.js';
import {
  WORKER_ENVELOPE_REPORT_SPEC,
  createStopBriefing,
} from './aletheia-envelopes.js';
import { CODING_STANDARDS_CONTRACT, renderRuntimePolicyBlock } from './aletheia-prompt-assembly.js';
import {
  L4_OUTPUT_CAP_BYTES,
  L5_READ_OUTPUT_CAP_BYTES,
  ToolDisabledL5Error,
  capOutputBytes,
  filterToolsForSecurityLevel,
  getSecurityLevel,
  validateL4PinnedCommand,
  type SecurityLevel,
} from './aletheia-security.js';
import { WriterLeaseConflictError } from './aletheia-writer-lease.js';
import {
  canSpecialistAccessRoot,
  createDynamicSpecialist,
  filterToolsForSpecialist,
  grantPodPermission,
  isToolAllowedForSpecialist,
  loadSpecialistTemplates,
  selectSpecialistTemplate,
  upsertSpecialistProjectOverlay,
  type SpecialistMode,
  type SpecialistModelTier,
  type SpecialistTemplateV1,
} from './aletheia-specialists.js';
import { appendPodContextPacket } from './pod-context-channel.js';

const execFileAsync = promisify(execFile);

interface SpawnStreamingOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxBufferBytes: number;
  onOutput?: (chunk: string) => void;
}

interface SpawnStreamingResult {
  stdout: string;
  stderr: string;
  exitCode: number | string;
}

function spawnStreamingCommand(
  binary: string,
  args: string[],
  options: SpawnStreamingOptions,
): Promise<SpawnStreamingResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let totalBytes = 0;
    let settled = false;
    let killedByTimeout = false;

    const timer = setTimeout(() => {
      killedByTimeout = true;
      child.kill('SIGTERM');
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 1500).unref();
    }, options.timeoutMs);

    const handleChunk = (kind: 'stdout' | 'stderr', buf: Buffer) => {
      const text = buf.toString('utf8');
      if (!text) return;
      if (options.onOutput) {
        try {
          options.onOutput(text);
        } catch {
          // never let UI callback crash tool execution
        }
      }
      totalBytes += buf.byteLength;
      if (totalBytes <= options.maxBufferBytes) {
        if (kind === 'stdout') stdout += text;
        else stderr += text;
      } else if (kind === 'stdout' && stdout.length < options.maxBufferBytes) {
        stdout += text.slice(0, Math.max(0, options.maxBufferBytes - stdout.length));
      } else if (kind === 'stderr' && stderr.length < options.maxBufferBytes) {
        stderr += text.slice(0, Math.max(0, options.maxBufferBytes - stderr.length));
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => handleChunk('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => handleChunk('stderr', chunk));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const wrapped = Object.assign(err, { stdout, stderr, code: (err as NodeJS.ErrnoException).code ?? 1 });
      reject(wrapped);
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killedByTimeout) {
        const timeoutErr = Object.assign(
          new Error(`Command timed out after ${options.timeoutMs}ms`),
          { code: 'ETIMEDOUT', stdout, stderr },
        );
        reject(timeoutErr);
        return;
      }
      if (code === 0) {
        resolve({ stdout, stderr, exitCode: 0 });
      } else {
        const exitErr = Object.assign(
          new Error(`Command exited with code ${code ?? signal ?? 1}`),
          { code: code ?? signal ?? 1, stdout, stderr },
        );
        reject(exitErr);
      }
    });
  });
}

const YT_DLP_BIN = fs.existsSync('/srv/aletheia/ingest/.venv/bin/yt-dlp')
  ? '/srv/aletheia/ingest/.venv/bin/yt-dlp'
  : 'yt-dlp';
const INGEST_BIN = '/srv/aletheia/ingest/aletheia-ingest';
const DEFAULT_SANDBOX_CWD = '/srv/aletheia/worktrees';
const TOOL_AUDIT_LOG_PATH = '/srv/aletheia/logs/theia-tool-audit.jsonl';

export type WorkerTaskType =
  | 'coding_factory'
  | 'deep_research'
  | 'fast_extraction'
  | 'media_ingest'
  | 'audit'
  | 'other';

export const WORKER_TASK_TYPES: readonly WorkerTaskType[] = [
  'coding_factory',
  'deep_research',
  'fast_extraction',
  'media_ingest',
  'audit',
  'other',
];

export interface OpenRouterToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ResearcherConsultResult {
  tier: 'value' | 'deep';
  model: string;
  answer: string;
  latencyMs: number;
  costUsd: number;
  promptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
}

export interface KanbanToolReceipt {
  taskId: string;
  status: 'queued' | 'running' | 'blocked' | 'completed';
  childSessionKey?: string;
  runId?: string;
  model?: string;
  reason?: string;
}

export interface ToolExecutionContext {
  sessionKey: string;
  runId: string;
  vaultReadRoots?: ReadonlyArray<string>;
  publicOnly?: boolean;
  projectMode?: string;
  specialist?: SpecialistTemplateV1;
  emitReaderDirective?: (directive: ReaderDirective) => void;
  jevOpts?: JevCallOptions;
  onOutput?: (chunk: string) => void;
  selfCompact?: (args: { noteToSelf: string }) => Promise<{
    cycle: number;
    lastCompactedAt: number;
    trimmedMessages: number;
    beforeTokens: number;
    afterTokens: number;
    noteToSelf: string;
    gauge: {
      usedTokens: number;
      maxTokens: number;
      pct: number;
      stage: string;
      cycle: number;
      lastCompactedAt: number | null;
    };
  }>;
  consultResearcher?: (args: {
    tier: 'value' | 'deep';
    question: string;
    vaultContext?: string;
  }) => Promise<ResearcherConsultResult>;
  kanbanList?: (query: string, limit: number) => Promise<Array<{ id: string; title: string; status: string }>>;
  kanbanCreate?: (args: { title: string; description: string; priority?: 'low' | 'normal' | 'high' | 'critical' }) => Promise<KanbanToolReceipt>;
  dispatchWorker: (args: {
    title: string;
    prompt: string;
    role?: string;
    priority?: 'low' | 'normal' | 'high' | 'critical';
    labels?: string[];
    model?: string;
    taskType?: WorkerTaskType;
    cwd?: string;
    jevConfidence?: number;
    jevBand?: JevConfidenceBand;
  }) => Promise<KanbanToolReceipt | { taskId: string; childSessionKey: string; runId: string; model: string }>;
  dispatchPod?: (args: {
    missionTitle: string;
    goal: string;
    mode?: 'dark-factory' | 'debby' | 'kurzgesagt' | 'nz-tradies';
    stages?: '2-stage' | '3-stage';
    cwd?: string;
    repo?: string;
    specialist?: string;
    stagesPlan?: Array<string | { specialist: string; stageGoal?: string; ownedPaths?: string[]; handoffContract?: string }>;
    allowWorktreeReference?: boolean;
    priority?: 'low' | 'normal' | 'high' | 'critical';
  }) => Promise<{ podId: string; mode: string; builderId?: string; builders?: string[]; builderRoutedBy?: string; teamId: string; tasks: Array<{ taskId: string; title: string; model: string; queued?: boolean }> }>;
  promotePod?: (args: {
    podId: string;
    force?: boolean;
    skipBuild?: boolean;
    pushToMain?: boolean;
    autoFixOnFail?: boolean;
    maxAutoFixRounds?: number;
  }) => Promise<unknown>;
}

export interface ToolExecutionOutcome {
  name: string;
  ok: boolean;
  durationMs: number;
  output: string;
}

export const THEIA_OPENROUTER_TOOLS: OpenRouterToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'fetch_url',
      description:
        'Ref-style clean URL extractor: fetches a public URL, strips nav/header/footer/aside/ads boilerplate into compact Markdown (plus fxtwitter/yt-dlp for X & YouTube), and optionally extracts only passages matching focusQuery with JEV distillation.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Public http:// or https:// URL to inspect.' },
          focusQuery: {
            type: 'string',
            description: 'Optional topic/keywords to filter & Ref-distill only relevant passages instead of full page text.',
          },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Multi-source search across local SearXNG (127.0.0.1:8888), CrossRef, Semantic Scholar, arXiv, and DuckDuckGo/Bing fallback (URL/DOI deduplicated). Set scholarly=true for academic papers.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query string.' },
          limit: { type: 'integer', description: 'Max results to return (1-10, default 6).' },
          scholarly: { type: 'boolean', description: 'Set true to prioritize CrossRef, Semantic Scholar, and arXiv.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ingest_media',
      description:
        'Run /srv/aletheia/ingest/aletheia-ingest --url <url> to download, transcribe (via local Parakeet CUDA), and distill a YouTube video, X video, or web article into ALETHEIORAMA/Sources/.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'YouTube, X, or public web article URL to ingest.' },
          tags: { type: 'string', description: 'Optional comma-separated tags.' },
          title: { type: 'string', description: 'Optional note title override.' },
          dry_run: { type: 'boolean', description: 'If true, preview without writing to vault.' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_server_cmd',
      description:
        'Execute a safe, logged shell command on aletheia-server inside the workspace sandbox (/srv/aletheia/worktrees by default; 30s timeout, output capped). Protected by both L0 regex blocks and L6 Jev semantic intent guardrail. Destructive commands, secret/.env reads, benchmark access, and modifying ALETHEIORAMA user notes are strictly blocked.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to execute safely.' },
          cwd: {
            type: 'string',
            description: 'Optional working directory inside /srv/aletheia (default /srv/aletheia/worktrees).',
          },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remote_exec',
      description:
        'Run one command on an allowlisted desktop over SSH (30s timeout, output capped). Host, user, and key come from the remote-exec config file. The command must pass the same L0 regex blocks and L6 Jev guardrail as run_server_cmd. cwd must stay inside the configured path allowlist.',
      parameters: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Allowlisted host id. Only local-workstation is configured.' },
          command: { type: 'string', description: 'Command to run on that host.' },
          cwd: {
            type: 'string',
            description: 'Optional working directory inside the configured path allowlist.',
          },
        },
        required: ['host', 'command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'kanban_list',
      description: 'Read a bounded list of Kanban card IDs, titles and states. This is separate from personal To-Dos.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 25 } },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'kanban_create',
      description: 'ONLY for passive unstarted backlog reminders/notes without launching agents. NEVER use kanban_create when the user asks to start a pod, launch a team, or have agents fix/build/research something â€” ALWAYS call dispatch_pod instead.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', maxLength: 120 },
          description: { type: 'string', maxLength: 8000 },
          priority: { type: 'string', enum: ['low', 'normal', 'high', 'critical'] },
        },
        required: ['title', 'description'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'dispatch_worker',
      description:
        'Queue and launch a longer autonomous background worker task on durable-pi and the Kanban Board. Uses L1 Jev to classify task_type (coding_factory, deep_research, fast_extraction, media_ingest, audit, other), pick the optimal durable-pi model, and apply a structured kickoff template.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Concise Kanban card title (max 120 chars).' },
          prompt: { type: 'string', description: 'Complete self-contained task brief for the worker.' },
          role: { type: 'string', description: 'Specialist role label (e.g. Research Analyst, Code Factory Builder).' },
          priority: { type: 'string', enum: ['low', 'normal', 'high', 'critical'] },
          labels: { type: 'array', items: { type: 'string' }, description: 'Optional short labels.' },
          cwd: {
            type: 'string',
            description: 'Optional target repo/directory inside /srv/aletheia for write-enabled tasks (single-writer CWD lease).',
          },
        },
        required: ['title', 'prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'dispatch_pod',
      description:
        'REQUIRED whenever the user asks to start a pod, spin up a team, or have agents autonomously fix UI/code bugs, build features, research papers, script videos, or handle tradie workflows. Launches a coordinated multi-stage specialist team (Pod DAG) with upstream->downstream handoffs, plan.md tracking, and independent verification. If mode is omitted, deterministic rules + JEV select the matching specialist team.',
      parameters: {
        type: 'object',
        properties: {
          missionTitle: { type: 'string', description: 'Short mission title (max 120 chars).' },
          goal: { type: 'string', description: 'Complete self-contained technical or research specification.' },
          mode: {
            type: 'string',
            enum: ['dark-factory', 'debby', 'kurzgesagt', 'nz-tradies'],
            description: 'Specialist pod lane (default: dark-factory).',
          },
          stages: {
            type: 'string',
            enum: ['2-stage', '3-stage'],
            description: '2-stage (build + independent verify) or 3-stage (build -> review -> verification gate).',
          },
          repo: {
            type: 'string',
            description:
              'PREFERRED canonical repo slug or alias (e.g. "ACC-RemittanceTracker", "sozo", "theia-nerve"). The harness resolves it under /srv/aletheia/external-repos/ or /srv/aletheia/stack/ and automatically creates a fresh isolated worktree per pod.',
          },
          specialist: {
            type: 'string',
            enum: [
              'security-engineering-specialist',
              'backend-api-specialist',
              'frontend-ui-specialist',
              'harness-infra-specialist',
            ],
            description:
              'Optional explicit Stage 1 dark-factory specialist override. Omit to let deterministic + JEV routing select automatically.',
          },
          stagesPlan: {
            type: 'array',
            items: {
              anyOf: [
                {
                  type: 'string',
                  enum: [
                    'security-engineering-specialist',
                    'backend-api-specialist',
                    'frontend-ui-specialist',
                    'harness-infra-specialist',
                  ],
                },
                {
                  type: 'object',
                  properties: {
                    specialist: {
                      type: 'string',
                      description: 'Any enabled core or dynamically created specialist ID from the live Specialist Roster.',
                    },
                    stageGoal: { type: 'string', description: 'Exact scoped objective owned by this specialist.' },
                    ownedPaths: { type: 'array', items: { type: 'string' }, description: 'Explicit file/dir boundaries owned by this stage.' },
                    handoffContract: { type: 'string', description: 'What this stage must leave ready in the shared Team Channel for the next specialist.' },
                  },
                  required: ['specialist'],
                },
              ],
            },
            maxItems: 4,
            description:
              'PREFERRED for non-trivial or cross-domain missions: As the Deep Coordinator (F32 Lead Agent), explicitly compose 1-4 sequential specialists in ANY order (core or newly created dynamic IDs) with per-stage stageGoal, ownedPaths, and handoffContract sharing one pod worktree. independent-code-reviewer is appended automatically. If omitted, deterministic rules + typesafe/jev-1.14 fallback select the team.',
          },
          cwd: {
            type: 'string',
            description:
              'Optional canonical repo path under /srv/aletheia/external-repos/ or /srv/aletheia/stack/. NEVER pass /srv/aletheia/worktrees/* paths.',
          },
          allowWorktreeReference: {
            type: 'boolean',
            description: 'Set true ONLY if goal intentionally references an existing pod worktree for read-only artifact inspection.',
          },
          priority: { type: 'string', enum: ['low', 'normal', 'high', 'critical'] },
        },
        required: ['missionTitle', 'goal'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'promote_pod',
      description:
        'Typed replacement for manual git merge/deploy bash commands after a coding pod finishes. Verifies a clean pod worktree, checks Stage 3 Gate A readiness, fast-forwards and builds theia-nerve commits, or places external-repo commits onto a local pod/<podId> review branch (or, with pushToMain=true, runs deterministic readiness checks, merges to main, pushes origin/main, and auto-queues a fix task on failure).',
      parameters: {
        type: 'object',
        properties: {
          podId: { type: 'string', description: 'Completed pod ID under /srv/aletheia/worktrees/.' },
          force: { type: 'boolean', description: 'Override a Stage 3 GATE A READINESS: FAILED block (default false).' },
          skipBuild: { type: 'boolean', description: 'Skip npm run build on self-hosted nerve promotion (default false).' },
          pushToMain: { type: 'boolean', description: 'Opt-in for external repos: run readiness checks, merge to main, push origin/main (default false).' },
          autoFixOnFail: { type: 'boolean', description: 'When pushToMain readiness fails, queue a targeted Kanban fix task (default true).' },
          maxAutoFixRounds: { type: 'number', description: 'Max bounded auto-fix rounds before human Gate A (1-3, default 2).' },
        },
        required: ['podId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_specialist',
      description:
        'Mint a new dynamic specialist persona (F34) ONLY when no existing specialist in the live roster covers the required domain. typesafe/jev-1.14 checks for overlap first (returning the existing ID if redundant). Containment (write_roots, denied_tools, AI_PROPOSED_GATE_A) is enforced deterministically in code; 12h Dreaming Hygiene audits dynamic roles automatically.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Kebab-case unique ID (e.g. database-migration-specialist).' },
          mode: { type: 'string', enum: ['dark-factory', 'debby', 'kurzgesagt', 'nz-tradies'] },
          role: { type: 'string', description: 'Concise charter describing what this specialist owns (5-240 chars).' },
          skills: { type: 'array', items: { type: 'string' }, description: 'Skill tags (e.g. ["postgres@1", "prisma-migrations@1"]).' },
          domainPolicyBullets: {
            type: 'array',
            items: { type: 'string' },
            description: 'At least 2 concrete domain invariants appended to POLICY.md under ## <id>.',
          },
          verificationRubric: {
            type: 'array',
            items: { type: 'string' },
            description: 'At least 2 concrete verifiable acceptance criteria for this specialist.',
          },
          filesystemAccess: { type: 'string', enum: ['scoped_write', 'read_only'] },
          modelTier: { type: 'string', enum: ['worker', 'value', 'deep'] },
          justification: { type: 'string', description: 'Why no existing specialist covers this role cleanly.' },
        },
        required: ['id', 'role', 'skills', 'domainPolicyBullets', 'verificationRubric'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'learn_project_overlay',
      description:
        'Persist a durable, verified project-specific lesson or invariant into a specialist project overlay (/srv/aletheia/prompts/specialist-overlays/<projectKey>/<specialistId>.md or _shared.md) so future pods on that project inherit it automatically without polluting other projects (F37).',
      parameters: {
        type: 'object',
        properties: {
          projectKey: { type: 'string', description: 'Short project slug (e.g. sozo, debby, nz-tradies, theia-nerve).' },
          specialistId: { type: 'string', description: 'Specialist ID or "_shared" for all specialists working on this project.' },
          lesson: { type: 'string', description: 'Single concrete, verified invariant or learned gotcha (no secrets).' },
        },
        required: ['projectKey', 'specialistId', 'lesson'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grant_pod_permission',
      description:
        'Grant bounded, pod-scoped permission extensions (extra safe read_roots, extra safe tools, or extra tool rounds up to 28) when a worker emits PERMISSION_REQUEST (F41). Canonical repos stay read-only to workers; secrets and notify_phone remain denied. Posts an audit packet with `why` to the pod Team Context Room.',
      parameters: {
        type: 'object',
        properties: {
          podId: { type: 'string', description: 'Target pod ID.' },
          addReadRoots: { type: 'array', items: { type: 'string' }, description: 'Extra /srv/aletheia/* read-only directories.' },
          addAllowedTools: { type: 'array', items: { type: 'string' }, description: 'Extra safe tools (e.g. web_search, fetch_url, graphify_repo).' },
          extraToolRounds: { type: 'number', description: 'Additional tool rounds to grant (capped at 28 total).' },
          reason: { type: 'string', description: 'Explicit WHY rationale logged to the Team Context Room audit trail.' },
        },
        required: ['podId', 'reason'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'consult_researcher',
      description:
        'Self-escalate mid-conversation to a stronger reasoning specialist when a question needs deeper philosophical, theological, analytical, or OTR-1.0 rigor than Talk mode. Use tier="value" (GLM 5.3 Flash) for nuanced analysis/worldview comparisons or tier="deep" (GLM 5.3 Prime + compact OTR-1.0 harness) for formal audits and frontier synthesis.',
      parameters: {
        type: 'object',
        properties: {
          tier: {
            type: 'string',
            enum: ['value', 'deep'],
            description: 'Target specialist tier: "value" (GLM 5.3 Flash) or "deep" (MiMo V2.6 Pro + OTR-1.0).',
          },
          question: {
            type: 'string',
            description: 'Focused, self-contained question or analytical brief for the specialist.',
          },
          vault_context: {
            type: 'string',
            description: 'Optional short excerpts or note titles from ALETHEIORAMA to ground the specialist.',
          },
        },
        required: ['tier', 'question'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_plan_steps',
      description:
        'Live Inline Checklist (Antigravity Parity): display or update a real-time step checklist inside the active Mobile & Desktop chat thread on multi-step work (3+ steps). Mark active step "in_progress" and completed steps "done".',
      parameters: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'Short imperative step title (2-7 words).' },
                status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'failed', 'skipped'] },
              },
              required: ['title', 'status'],
            },
            description: 'Full ordered checklist (max 12 steps). Send empty array to clear.',
          },
          session_key: { type: 'string', description: 'Optional sessionKey override; defaults to active conversation.' },
        },
        required: ['steps'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'start_self_edit_run',
      description:
        'Safe Harness Self-Edit: create an isolated git worktree under /srv/aletheia/worktrees before editing any THEIA/theia-nerve harness files. Never edit /srv/aletheia/stack/theia-nerve live or SOUL.md.',
      parameters: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: 'Concrete fix or improvement specification.' },
          target_files: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional relative paths inside theia-nerve to scope the edit.',
          },
          specialist_id: {
            type: 'string',
            description: 'Optional specialist id (backend-api-specialist or frontend-ui-specialist).',
          },
        },
        required: ['goal'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'verify_self_edit_run',
      description:
        'Run deterministic typecheck/vitest/diff inspection and independent J1 review inside a self-edit worktree so Gate A promotion becomes ready.',
      parameters: {
        type: 'object',
        properties: {
          run_id: { type: 'string', description: 'The self-edit run id returned by start_self_edit_run.' },
          test_pattern: { type: 'string', description: 'Optional Vitest file/pattern inside the worktree.' },
        },
        required: ['run_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_factory_traces',
      description:
        'Agentic Access Parity (read-only): read live THEIA spend, daily budget utilization, OpenRouter token counts, DLQ error count, and security level. Always call this instead of guessing spend or usage from memory.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_context_status',
      description:
        'Agentic Access Parity (read-only): read live harness boot snapshot receipt, security level, shell status, and active writer leases.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_jev_file',
      description:
        'L8 Zero-Context File Screening: screen a single file inside ALETHEIORAMA, /srv/aletheia/logs, /srv/aletheia/prompts, or /srv/aletheia/stack/theia-nerve using Jev and return ONLY a compact JSON verdict + confidence. Only for yes/no, multiple-choice, or weighted-factor screening — never for listing folders or reading/summarizing prose (use read_vault_note instead).',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Absolute path inside allowed roots, or relative path inside /srv/aletheia/vault/ALETHEIORAMA.',
          },
          mode: {
            type: 'string',
            enum: ['bool', 'choice', 'score'],
            description: 'Jev judgment primitive to apply.',
          },
          question: {
            type: 'string',
            description: 'Specific question Jev should answer about the file.',
          },
          choices: {
            type: 'array',
            items: { type: 'string' },
            description: 'Required when mode="choice". An explicit "other" exit is added automatically.',
          },
          factors: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                weight: { type: 'number' },
                description: { type: 'string' },
              },
              required: ['name', 'weight'],
            },
            description: 'Required when mode="score". Weights are computed deterministically in L0 code.',
          },
        },
        required: ['path', 'mode', 'question'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'self_compact',
      description:
        'Compact the active session context when the context gauge enters notice, warning, or forced stage. Runs the dedicated compaction summary prompt, preserves your note_to_self (1..12000 chars) byte-verbatim in the handoff message, trims old turns, increments cycle, and unlocks tools if forced.',
      parameters: {
        type: 'object',
        properties: {
          note_to_self: {
            type: 'string',
            minLength: 1,
            maxLength: 12000,
            description:
              'Exact handoff note (1..12000 chars) preserved byte-verbatim after compaction: active goal, verified paths, open F/D/O/R/Q/A codes, test status, and immediate next action.',
          },
        },
        required: ['note_to_self'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'emit_stop_briefing',
      description:
        'Stage a validated Consolidated Stop-Briefing card (Section 6) into the Aletheia UI using the synced WorkerEnvelope schema (O-02). Agents may ONLY emit AI_PROPOSED, NEEDS_DECISION, or BLOCKED (Gate A invariant; HUMAN_REVIEWED is rejected).',
      parameters: {
        type: 'object',
        properties: {
          runId: { type: 'string', description: 'Unique run identifier (e.g. sbx-042).' },
          taskTitle: { type: 'string', description: 'Concise Stop-Briefing card title.' },
          status: {
            type: 'string',
            enum: ['AI_PROPOSED', 'NEEDS_DECISION', 'BLOCKED'],
            description: 'Gate A status. Never HUMAN_REVIEWED.',
          },
          summary: { type: 'string', description: '1-2 sentence bottom-line summary.' },
          artifacts: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                kind: { type: 'string' },
                bytes: { type: 'number' },
                verified: { type: 'boolean' },
              },
              required: ['path', 'kind'],
            },
            description: 'Non-empty list of verified output artifacts (bytes > 0).',
          },
          receipts: {
            type: 'object',
            properties: {
              phases: { type: 'array', items: { type: 'string' } },
              testsPassed: { type: 'number' },
              testsTotal: { type: 'number' },
              spendUsd: { type: 'number' },
              durationSec: { type: 'number' },
            },
            required: ['phases', 'testsPassed', 'testsTotal', 'spendUsd', 'durationSec'],
          },
          findings: {
            type: 'array',
            items: {
              type: 'object',
              properties: { code: { type: 'string' }, text: { type: 'string' } },
              required: ['code', 'text'],
            },
            description: 'Reference-coded findings (F1..Fn).',
          },
          risks: {
            type: 'array',
            items: {
              type: 'object',
              properties: { code: { type: 'string' }, text: { type: 'string' } },
              required: ['code', 'text'],
            },
            description: 'Reference-coded risks (R1..Rn).',
          },
          decisions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                code: { type: 'string' },
                prompt: { type: 'string' },
                options: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      code: { type: 'string' },
                      label: { type: 'string' },
                      recommended: { type: 'boolean' },
                    },
                    required: ['code', 'label'],
                  },
                },
              },
              required: ['code', 'prompt', 'options'],
            },
            description: 'Crisp decisions (D1..Dn) with options (O1..On).',
          },
          visualArtifact: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['mermaid', 'diff', 'table', 'image'] },
              content: { type: 'string' },
            },
            required: ['kind', 'content'],
          },
          checkDisk: {
            type: 'boolean',
            description: 'When true, verify each artifact exists on disk with bytes > 0.',
          },
        },
        required: ['runId', 'taskTitle', 'status', 'summary', 'artifacts', 'receipts'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'todo_list',
      description:
        'List items in the shared Aletheia To-Do List (synced across mobile Talk, mobile HUD, and Desktop THEIA).',
      parameters: {
        type: 'object',
        properties: {
          includeCompleted: {
            type: 'boolean',
            description: 'Include completed items (default false for concise voice readouts).',
          },
          priority: {
            type: 'string',
            enum: ['low', 'medium', 'high'],
            description: 'Optional priority filter.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'todo_add',
      description:
        'Add a new item to the shared Aletheia To-Do List.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Concise task title.' },
          priority: {
            type: 'string',
            enum: ['low', 'medium', 'high'],
            description: 'Task priority (default "medium").',
          },
          dueDate: { type: 'string', description: 'Optional due date or timeframe (e.g. "2026-12-06" or "tomorrow").' },
          notes: { type: 'string', description: 'Optional extra notes.' },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'todo_complete',
      description:
        'Mark a To-Do List item as completed (or reopen it) by ID or title match.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Todo ID (preferred) or partial title match.' },
          title: { type: 'string', description: 'Optional title match if ID is unknown.' },
          completed: { type: 'boolean', description: 'Set completion state (default true).' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'journal_log',
      description:
        'Structure and save a personal Voice Journal / Diary entry into the Obsidian vault (ALETHEIORAMA/Journal/YYYY-MM-DD.md in Pacific/Auckland time) and journal index.',
      parameters: {
        type: 'object',
        properties: {
          rawText: {
            type: 'string',
            description: 'Raw spoken/dictated journal thoughts to auto-structure into a clean entry while preserving voice.',
          },
          title: { type: 'string', description: 'Optional concise title.' },
          content: { type: 'string', description: 'Optional pre-structured Markdown body.' },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional short tags (without #).',
          },
          mood: { type: 'string', description: 'Optional mood/energy label.' },
          actionItems: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional action items mentioned in the entry.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'journal_recent',
      description:
        'Read recent Voice Journal / Diary entries from the shared Aletheia journal index.',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Max recent entries to return (default 5).' },
          date: { type: 'string', description: 'Optional YYYY-MM-DD date filter (Pacific/Auckland).' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'morning_brief',
      description:
        'Read the latest 07:30 AM NZDT Aletheia Morning Wake-Up Brief (executive summary, open To-Dos, yesterday journal carryover, Top 5 Auckland Tradies leads with phone & 1-line opener, pending Stop-Briefings, Dream Mode consolidations, and server/spend health). Set refresh=true only if the user explicitly asks to regenerate it now.',
      parameters: {
        type: 'object',
        properties: {
          refresh: {
            type: 'boolean',
            description: 'If true, regenerate the Morning Brief live before returning (default false).',
          },
          date: {
            type: 'string',
            description: 'Optional YYYY-MM-DD date key to load an archived morning brief.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'notify_phone',
      description:
        'Send an instant push notification to the founder\'s phone via ntfy.sh. Use whenever the founder asks to "ping my phone", "remind me", send a mobile alert, or when escalating an urgent Stop-Briefing.',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: 'Short notification title (default: "THEIA Alert").',
          },
          message: {
            type: 'string',
            description: 'Concise push notification body text.',
          },
          priority: {
            type: 'string',
            enum: ['min', 'low', 'default', 'high', 'urgent'],
            description: 'Push priority level (default: "default"; use "high" for Stop-Briefings or urgent reminders).',
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional ntfy tags/emoji shortcodes (e.g. ["bell", "aletheia"]).',
          },
          clickUrl: {
            type: 'string',
            description: 'Optional http/https URL to open when tapping the notification.',
          },
        },
        required: ['message'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_sources',
      description: 'Find uploaded PDF and Markdown papers in the Interactive Reader by title/filename. Omit query to browse; use oldest order for the first uploaded paper. Returns real file IDs and upload dates (not publication dates). Call open_source with the selected file_id.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional title keywords, not a whole request.' },
          order: { type: 'string', enum: ['newest', 'oldest'] },
          limit: { type: 'number', description: 'Maximum results (1–12, default 6).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_vault',
      description: 'Find read-only ALETHEIORAMA notes by title, folder, and indexed contents. Use for papers or drafts mentioned in the vault, when you do not know the path. Pass the returned vault_path to open_source only if it matches the request.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Title fragments, paper topic, author, or other specific keywords.' },
          limit: { type: 'number', description: 'Maximum results (1–12, default 6).' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_vault_note',
      description:
        'Read prose from a read-only ALETHEIORAMA Obsidian Markdown note (such as Papers 1–11 or drafts). Returns a compact headings outline plus a bounded excerpt (up to 10,000 chars) with optional section heading lookup or character offset pagination so you can summarize, quote accurately, and drive highlight_passage or zoom_to_region.',
      parameters: {
        type: 'object',
        properties: {
          vault_path: {
            type: 'string',
            description: 'Relative path to a Markdown note inside ALETHEIORAMA (e.g. "Papers/paper-1-fine-grant-palamas-contingent-energies.md").',
          },
          section: {
            type: 'string',
            description: 'Optional Markdown heading title or fragment to read a specific section.',
          },
          offset: {
            type: 'number',
            description: 'Optional 0-indexed character offset for paginating long notes or sections.',
          },
          max_chars: {
            type: 'number',
            description: 'Optional maximum characters to return (200–10000, default 10000).',
          },
        },
        required: ['vault_path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_source',
      description:
        'Open an uploaded PDF or Markdown paper (file_id), a public web article (url), or a read-only Obsidian note (vault_path) in the Interactive Reader. For obsidian_note sources, also returns the headings outline and opening excerpt (~1,500 chars) for immediate reading context; use read_vault_note for deeper sections or pagination. For unknown titles or ordinal requests such as "my first paper", discover real IDs with list_sources or search_vault first rather than guessing.',
      parameters: {
        type: 'object',
        properties: {
          source_type: {
            type: 'string',
            enum: ['pdf', 'markdown', 'web_article', 'obsidian_note'],
            description: 'Source kind to open in the Reader.',
          },
          file_id: {
            type: 'string',
            description: 'Stored reader file ID (for pdf or markdown papers).',
          },
          url: {
            type: 'string',
            description: 'Public http/https URL of a web article to extract and open.',
          },
          vault_path: {
            type: 'string',
            description: 'Relative path to a Markdown note inside ALETHEIORAMA (read-only).',
          },
          title: {
            type: 'string',
            description: 'Optional human-friendly display title.',
          },
          author: {
            type: 'string',
            description: 'Optional author name.',
          },
          page: {
            type: 'number',
            description: 'Optional 1-indexed page to jump to on open (PDF).',
          },
          quote: {
            type: 'string',
            description: 'Optional passage quote to anchor & scroll to on open.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'highlight_passage',
      description:
        'Highlight a specific quote, page, or section in the currently open Reader document with a crimson pulse and smooth scroll while speaking.',
      parameters: {
        type: 'object',
        properties: {
          quote: {
            type: 'string',
            description: 'Exact or near-exact quote from the open paper/article/note to highlight.',
          },
          prefix: {
            type: 'string',
            description: 'Optional short text immediately preceding the quote for disambiguation.',
          },
          suffix: {
            type: 'string',
            description: 'Optional short text immediately following the quote for disambiguation.',
          },
          page: {
            type: 'number',
            description: 'Optional 1-indexed PDF page number.',
          },
          section: {
            type: 'string',
            description: 'Optional section heading or locus label.',
          },
          label: {
            type: 'string',
            description: 'Optional short citation pill label (e.g., "Palamas, Triads I.3.23").',
          },
          style: {
            type: 'string',
            enum: ['active_speech', 'citation_pin', 'contrast_claim'],
            description: 'Visual highlight style (default: active_speech).',
          },
          source_id: {
            type: 'string',
            description: 'Optional target sourceId.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'zoom_to_region',
      description:
        'Smoothly zoom and focus the Reader viewport onto a specific page, normalized region box (0..1), or passage anchor (or reset zoom to fit width).',
      parameters: {
        type: 'object',
        properties: {
          page: {
            type: 'number',
            description: '1-indexed PDF page number to focus.',
          },
          scale: {
            type: 'number',
            description: 'Target zoom scale (0.6 to 3.5, e.g., 1.65 for paragraph close-up).',
          },
          anchor_quote: {
            type: 'string',
            description: 'Optional quote anchor to center when zooming.',
          },
          region: {
            type: 'object',
            description: 'Optional normalized 0..1 bounding box { x1, y1, x2, y2 }.',
            properties: {
              x1: { type: 'number' },
              y1: { type: 'number' },
              x2: { type: 'number' },
              y2: { type: 'number' },
            },
          },
          reset: {
            type: 'boolean',
            description: 'Set true to reset zoom back to fit-width.',
          },
          source_id: {
            type: 'string',
            description: 'Optional target sourceId.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'show_widget_card',
      description:
        'Display a stylized obsidian/crimson interactive widget card in the Reader overlay (and inline in Talk). Supports 4 Zod-validated card types: term_definition, primary_source_quote, thinker_bio, argument_comparison.',
      parameters: {
        type: 'object',
        properties: {
          card_type: {
            type: 'string',
            enum: ['term_definition', 'primary_source_quote', 'thinker_bio', 'argument_comparison'],
            description: 'Card variant to display.',
          },
          term: { type: 'string', description: 'For term_definition: term name.' },
          original_script: { type: 'string', description: 'For term_definition: original Greek/Latin/etc.' },
          summary: { type: 'string', description: 'For term_definition: concise definition.' },
          nuance: { type: 'string', description: 'For term_definition: philosophical/contextual nuance.' },
          vault_links: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                qmdPath: { type: 'string' },
              },
              required: ['title', 'qmdPath'],
            },
          },
          work: { type: 'string', description: 'For primary_source_quote: work title.' },
          author: { type: 'string', description: 'For primary_source_quote: author name.' },
          citation: { type: 'string', description: 'For primary_source_quote: locus/citation.' },
          quote: { type: 'string', description: 'For primary_source_quote: primary quote text.' },
          name: { type: 'string', description: 'For thinker_bio: thinker name.' },
          era: { type: 'string', description: 'For thinker_bio: historical era/dates.' },
          tradition: { type: 'string', description: 'For thinker_bio: school or tradition.' },
          core_thesis: { type: 'string', description: 'For thinker_bio: core philosophical thesis.' },
          key_works: {
            type: 'array',
            items: { type: 'string' },
            description: 'For thinker_bio: 1-4 seminal works.',
          },
          topic: { type: 'string', description: 'For argument_comparison: disputed topic.' },
          positions: {
            type: 'array',
            description: 'For argument_comparison: 2-3 contrasting positions.',
            items: {
              type: 'object',
              properties: {
                thinker: { type: 'string' },
                claim: { type: 'string' },
                key_premise: { type: 'string' },
              },
              required: ['thinker', 'claim', 'key_premise'],
            },
          },
          crux: { type: 'string', description: 'For argument_comparison: the core hinge of disagreement.' },
          pinned: { type: 'boolean', description: 'Keep card pinned on screen.' },
        },
        required: ['card_type'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'suggest_next_inquiries',
      description:
        'Surface 2 to 4 concise clickable follow-up inquiry chips above the Reader ambient voice dock.',
      parameters: {
        type: 'object',
        properties: {
          source_id: { type: 'string', description: 'Optional current sourceId.' },
          inquiries: {
            type: 'array',
            minItems: 2,
            maxItems: 4,
            items: {
              type: 'object',
              properties: {
                label: { type: 'string', description: 'Short chip label (max 72 chars).' },
                intent: {
                  type: 'string',
                  enum: ['define_term', 'compare_thinker', 'jump_vault_note', 'challenge_claim'],
                },
                prompt: { type: 'string', description: 'Full prompt sent when clicked.' },
              },
              required: ['label', 'prompt'],
            },
          },
        },
        required: ['inquiries'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'memory_save',
      description:
        'Persist a durable founder fact, preference, project decision, or episode into canonical Obsidian YAML-frontmatter Markdown under _theia-memory/Memory/ with a deterministic receipt and MEMORY.md cache update. Call immediately whenever the founder says "remember that...", "don\'t forget...", or states a durable preference.',
      parameters: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['profile', 'preference', 'project', 'episode'],
            description: 'Target canonical memory domain.',
          },
          fact: {
            type: 'string',
            description: 'Concise, factual statement to remember.',
          },
          project_slug: {
            type: 'string',
            description: 'Kebab-case project slug when kind is "project" (e.g., "aletheia", "debby").',
          },
          supersedes: {
            type: 'string',
            description: 'Optional prior memory ID (e.g., "mem-20261206-a1b2c3") that this fact supersedes.',
          },
          do_not_project: {
            type: 'boolean',
            description: 'Keep private from public lanes (defaults true for profile/preference/episode).',
          },
        },
        required: ['kind', 'fact'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'impact_check',
      description:
        'Run a pre-edit codebase blast-radius analysis using code-graph.sqlite (direct AST importers with EXTRACTED/INFERRED/AMBIGUOUS provenance, 90-day git co-change neighbors, # WHY: / // INVARIANT: rationale nodes, and namespace/dynamic import blind-spot warnings).',
      parameters: {
        type: 'object',
        properties: {
          file: {
            type: 'string',
            description: 'Repository-relative file path to analyze (e.g., "server/lib/vault-memory.ts").',
          },
          symbol: {
            type: 'string',
            description: 'Optional symbol name inside the target file.',
          },
        },
        required: ['file'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ctx_search',
      description:
        'Search archived bulky tool outputs (masked observations) via SQLite FTS5 BM25 snippets, or fetch a bounded slice of an observation_id without re-running expensive shell/search commands.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Keywords or symbol names to search inside masked tool observations.',
          },
          tool: {
            type: 'string',
            description: 'Optional tool name filter (e.g., "run_server_cmd", "fetch_url", "web_search").',
          },
          observation_id: {
            type: 'string',
            description: 'Optional 12-char masked observation ID (or pointer string) to read directly.',
          },
          limit: {
            type: 'number',
            description: 'Maximum BM25 hits to return (1-20, default 5).',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_jev_glob',
      description:
        'IndyDevDan Level 8+ Multi-File Jev Fan-Out: screen up to 40 matching files across an allowed repo or vault directory in parallel using TypeSafe Jev and return ONLY the ranked relevant file list + roles (saving raw file tokens before deep inspection).',
      parameters: {
        type: 'object',
        properties: {
          root: {
            type: 'string',
            description: 'Directory under /srv/aletheia/external-repos, /srv/aletheia/worktrees, /srv/aletheia/stack/theia-nerve, or ALETHEIORAMA (short external repo names also accepted).',
          },
          glob: {
            type: 'string',
            description: 'Optional glob pattern (e.g. "**/*.{ts,tsx}", "src/**/*.py").',
          },
          question: {
            type: 'string',
            description: 'What functionality, symbol, bug, or feature to locate across those files.',
          },
          max_files: { type: 'number', description: 'Max candidate files to screen (1-40, default 20).' },
          top_k: { type: 'number', description: 'Max ranked hits to return (1-20, default 8).' },
          min_prob: { type: 'number', description: 'Minimum relevance probability threshold 0.0-1.0 (default 0.45).' },
        },
        required: ['root', 'question'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'jev_filter_files',
      description:
        'Declarative Jev boolean filter: screen up to 60 files (glob or explicit paths) in parallel against any custom yes/no predicate and return ONLY matching files with concise evidence.',
      parameters: {
        type: 'object',
        properties: {
          root: { type: 'string', description: 'Directory under /srv/aletheia/external-repos, /srv/aletheia/worktrees, /srv/aletheia/stack/theia-nerve, or ALETHEIORAMA.' },
          glob: { type: 'string', description: 'Optional glob pattern (ignored if paths provided).' },
          paths: { type: 'array', items: { type: 'string' }, description: 'Optional explicit file paths inside root.' },
          predicate: { type: 'string', description: 'Exact boolean condition evaluated per file.' },
          max_files: { type: 'number', description: 'Max candidate files (1-60, default 30).' },
          min_prob: { type: 'number', description: 'Minimum match probability 0.0-1.0 (default 0.55).' },
        },
        required: ['root', 'predicate'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'jev_classify_batch',
      description:
        'Declarative Jev multi-class classifier: classify up to 60 files in parallel into a custom label schema (e.g. test layer, domain, owner-provenance) with automatic "other" fallback. Returns byLabel groups.',
      parameters: {
        type: 'object',
        properties: {
          root: { type: 'string', description: 'Directory under /srv/aletheia/external-repos, /srv/aletheia/worktrees, /srv/aletheia/stack/theia-nerve, or ALETHEIORAMA.' },
          glob: { type: 'string', description: 'Optional glob pattern (ignored if paths provided).' },
          paths: { type: 'array', items: { type: 'string' }, description: 'Optional explicit file paths inside root.' },
          question: { type: 'string', description: 'Classification question applied to every file.' },
          labels: { type: 'object', description: 'Map of 2-12 label keys to criteria descriptions.', additionalProperties: { type: 'string' } },
          max_files: { type: 'number', description: 'Max candidate files (1-60, default 30).' },
        },
        required: ['root', 'question', 'labels'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'graphify_repo',
      description:
        'Sandboxed Graphify External-Repo Knowledge Graph (AST-only, $0 LLM cost). Scoped strictly to /srv/aletheia/external-repos and worktrees. Actions: "list_repos", "clone" (owner/repo), "index", "report", "query", "path".',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list_repos', 'clone', 'index', 'report', 'query', 'path'],
          },
          repo: { type: 'string', description: 'Repo folder name under /srv/aletheia/external-repos or allowed worktree path.' },
          slug: { type: 'string', description: 'GitHub owner/repo slug for action="clone".' },
          query: { type: 'string', description: 'Architectural question for action="query".' },
          from_node: { type: 'string', description: 'Source node label for action="path".' },
          to_node: { type: 'string', description: 'Target node label for action="path".' },
          budget: { type: 'number', description: 'Token budget for action="query" (default 2000).' },
        },
        required: ['action'],
      },
    },
  },
];

export function getAdvertisedTheiaTools(opts?: {
  compactionStage?: string;
  securityLevel?: SecurityLevel;
  specialist?: SpecialistTemplateV1;
}): OpenRouterToolDefinition[] {
  const level = opts?.securityLevel ?? getSecurityLevel();
  let allowed = stabilizeToolDefinitions(filterToolsForSecurityLevel(THEIA_OPENROUTER_TOOLS, level));
  if (opts?.specialist) {
    allowed = filterToolsForSpecialist(allowed, opts.specialist);
  }
  if (opts?.compactionStage === 'forced') {
    return allowed.filter((t) => t.function.name === 'self_compact');
  }
  return allowed;
}

// ── Worker Task-Type Classification & Model Selection (Jev-Guided) ───

export function selectWorkerModelForTaskType(taskType: WorkerTaskType): {
  model: string;
  defaultRole: string;
  templateFocus: string;
} {
  switch (taskType) {
    case 'deep_research':
      return {
        model: 'z-ai/glm-5.3-prime',
        defaultRole: 'Deep Research Analyst',
        templateFocus: 'Primary-source grounded synthesis, D50/OTR-1.0 symmetry discipline, explicit citation hygiene.',
      };
    case 'audit':
      return {
        model: 'xiaomi/mimo-v2.6-pro',
        defaultRole: 'Verification & Audit Specialist',
        templateFocus: 'Deterministic evidence checks, edge-case red-teaming, zero unverified claims.',
      };
    case 'coding_factory':
      return {
        model: 'z-ai/glm-5.3-prime',
        defaultRole: 'Coding Factory Builder',
        templateFocus:
          'Plan -> Build -> Verify loop, minimal targeted diffs; parse overlapping delimiters/tokens in a single positional pass, write explicit case-sensitivity/preservation tests, and run typecheck/build/tests before reporting.',
      };
    case 'fast_extraction':
      return {
        model: 'qwen/qwen4-35b-a3b',
        defaultRole: 'Fast Extraction Scout',
        templateFocus: 'Compact structured extraction, high signal-to-noise tables/JSON, zero padding.',
      };
    case 'media_ingest':
      return {
        model: 'qwen/qwen4-35b-a3b',
        defaultRole: 'Media Ingest Curator',
        templateFocus: 'Transcribe/distill into ALETHEIORAMA/Sources/ with clean frontmatter, never touch user notes.',
      };
    default:
      return {
        model: 'qwen/qwen4-35b-a3b',
        defaultRole: 'Autonomous Worker',
        templateFocus: 'Concise, verified execution with clear Definition of Done.',
      };
  }
}

export async function classifyWorkerTaskWithJev(
  title: string,
  prompt: string,
  opts?: JevCallOptions,
): Promise<{
  taskType: WorkerTaskType;
  model: string;
  defaultRole: string;
  kickoffPrompt: string;
  confidence: number;
  band: JevConfidenceBand;
  reason: string;
  latencyMs: number;
  costUsd: number;
}> {
  const question = [
    'Classify this autonomous background worker task into the best factory lane:',
    '- "coding_factory": writing/editing code, fixing bugs, adding tests, refactoring, or deploying services.',
    '- "deep_research": philosophical, theological, academic, multi-paper synthesis, or literature research.',
    '- "fast_extraction": quick summarization, scraping, metadata extraction, or tabular comparison.',
    '- "media_ingest": downloading, transcribing, or distilling YouTube/X/audio/video/web sources.',
    '- "audit": security review, verification audit, red-teaming, QA, or compliance checking.',
    '- "other": general or ambiguous background task.',
  ].join('\n');

  const res = await jevChoice<WorkerTaskType>(
    question,
    WORKER_TASK_TYPES,
    `TITLE: ${title}\nBRIEF:\n${prompt.slice(0, 4000)}`,
    { ...opts, fallbackChoice: 'other' },
  );

  const taskType: WorkerTaskType = res.value === 'other' ? 'other' : res.value;
  const spec = selectWorkerModelForTaskType(taskType);

  const runtimePolicy = renderRuntimePolicyBlock({
    lane: taskType === 'coding_factory' ? 'coding_factory' : 'specialist_worker',
    activeModel: spec.model,
    overrideReason:
      taskType === 'coding_factory'
        ? 'coding_factory Jev lane override over default worker model'
        : taskType === 'deep_research' || taskType === 'audit'
          ? `${taskType} Jev lane override over default worker model`
          : undefined,
  });

  const kickoffPrompt = [
    runtimePolicy,
    '',
    `## Factory Lane: ${taskType} (Jev confidence: ${Math.round(res.confidence * 100)}%, band: ${res.band})`,
    `## Mission: ${title}`,
    `## Execution Focus: ${spec.templateFocus}`,
    '',
    '## Task Brief',
    prompt.trim(),
    ...(taskType === 'coding_factory' ? ['', CODING_STANDARDS_CONTRACT] : []),
    '',
    '## Definition Of Done',
    '- Execute strictly within scope; do not modify ALETHEIORAMA user notes outside Sources/ and _theia-memory/.',
    '- Verify outputs deterministically before reporting; never fabricate citations, logs, or test passes.',
    '- Return a concise structured receipt matching the synced WorkerEnvelope JSON schema below (AI_PROPOSED).',
    '',
    WORKER_ENVELOPE_REPORT_SPEC,
  ].join('\n');

  return {
    taskType,
    model: spec.model,
    defaultRole: spec.defaultRole,
    kickoffPrompt,
    confidence: res.confidence,
    band: res.band,
    reason: res.reason,
    latencyMs: res.latencyMs,
    costUsd: res.costUsd,
  };
}

// ── URL Validation & SSRF Guard ──────────────────────────────────────

function validatePublicUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^0\./.test(host) ||
    /^fc|^fd|^fe80:/i.test(host)
  ) {
    throw new Error(`Private or loopback host blocked: ${host}`);
  }
  return parsed;
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n...[truncated ${text.length - maxChars} chars]`;
}

// ── Tool 1: fetch_url (X/Twitter + YouTube + General Web) ────────────

async function runYtDlpMetadata(url: string): Promise<Record<string, unknown> | null> {
  try {
    const { stdout } = await execFileAsync(
      YT_DLP_BIN,
      ['--dump-json', '--no-warnings', '--no-playlist', '--socket-timeout', '15', url],
      { timeout: 22_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const firstLine = stdout.trim().split(/\r?\n/)[0];
    if (!firstLine) return null;
    const raw = JSON.parse(firstLine) as Record<string, unknown>;
    return {
      id: raw.id,
      title: raw.title,
      uploader: raw.uploader,
      uploader_id: raw.uploader_id,
      duration_sec: raw.duration,
      view_count: raw.view_count,
      like_count: raw.like_count,
      repost_count: raw.repost_count,
      comment_count: raw.comment_count,
      upload_date: raw.upload_date,
      description: typeof raw.description === 'string' ? truncateText(raw.description, 2200) : undefined,
      webpage_url: raw.webpage_url,
      subtitles_langs: raw.subtitles && typeof raw.subtitles === 'object' ? Object.keys(raw.subtitles as Record<string, unknown>).slice(0, 10) : [],
      has_video_stream: true,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      has_video_stream: false,
      yt_dlp_note: truncateText(msg, 300),
    };
  }
}

async function fetchXPost(parsed: URL): Promise<Record<string, unknown>> {
  const match = /^\/([^/]+)\/status\/(\d+)/i.exec(parsed.pathname);
  const canonicalUrl = match
    ? `https://x.com/${match[1]}/status/${match[2]}`
    : parsed.toString();

  const [fxData, ytdlpData] = await Promise.all([
    (async () => {
      if (!match) return null;
      const apiUrl = `https://api.fxtwitter.com/${encodeURIComponent(match[1])}/status/${match[2]}`;
      try {
        const res = await fetch(apiUrl, {
          headers: { 'User-Agent': 'AletheiaBot/1.0' },
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) return { error: `fxtwitter HTTP ${res.status}` };
        const json = (await res.json()) as {
          tweet?: {
            url?: string;
            id?: string;
            text?: string;
            created_at?: string;
            views?: number;
            likes?: number;
            retweets?: number;
            replies?: number;
            bookmarks?: number;
            author?: { name?: string; screen_name?: string; followers?: number; description?: string };
            quote?: { text?: string; url?: string; author?: { screen_name?: string } };
            media?: { all?: Array<{ type?: string; url?: string; duration?: number }> };
          };
        };
        const t = json.tweet;
        if (!t) return null;
        const mediaItems = (t.media?.all || []).slice(0, 20).map((m) => ({
          type: m.type,
          url: m.url,
          ...(typeof m.duration === 'number' ? { duration_sec: m.duration } : {}),
        }));
        return {
          url: t.url || canonicalUrl,
          author: t.author
            ? {
                name: t.author.name,
                handle: t.author.screen_name,
                followers: t.author.followers,
                bio: t.author.description,
              }
            : undefined,
          created_at: t.created_at,
          text: t.text,
          metrics: {
            views: t.views,
            likes: t.likes,
            retweets: t.retweets,
            replies: t.replies,
            bookmarks: t.bookmarks,
          },
          media_count: t.media?.all?.length || 0,
          media: mediaItems,
          quoted_post: t.quote
            ? {
                handle: t.quote.author?.screen_name,
                url: t.quote.url,
                text: t.quote.text,
              }
            : undefined,
        };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    })(),
    runYtDlpMetadata(canonicalUrl),
  ]);

  return {
    source_type: 'x_post',
    url: canonicalUrl,
    post: fxData,
    video_metadata: ytdlpData,
    note: 'Public post metadata & media extracted. Deep X reply threads may require web_search or user-supplied comment exports.',
  };
}

function decodeHtmlOnly(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}

function extractCleanMarkdownTalk(
  rawHtml: string,
  focusQuery?: string,
  maxChars = 7000,
): { title: string; text: string; rawChars: number; cleanChars: number; matchedSections: number; totalSections: number } {
  const rawChars = rawHtml.length;
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rawHtml);
  const title = titleMatch ? decodeHtmlOnly(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';

  let body = rawHtml
    .replace(/<!--([\s\S]*?)-->/g, ' ')
    .replace(/<(script|style|noscript|svg|canvas|template|iframe)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|header|footer|aside|form)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<div[^>]*(?:cookie|banner|consent|popup|modal|sidebar|newsletter)[^>]*>[\s\S]*?<\/div>/gi, ' ');

  const articleMatch = /<article[^>]*>([\s\S]*?)<\/article>/i.exec(body);
  const mainMatch = /<main[^>]*>([\s\S]*?)<\/main>/i.exec(body);
  if (articleMatch?.[1] && articleMatch[1].trim().length > 200) body = articleMatch[1];
  else if (mainMatch?.[1] && mainMatch[1].trim().length > 200) body = mainMatch[1];

  let md = body
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, '\n# $1\n')
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n## $1\n')
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n### $1\n')
    .replace(/<h[4-6][^>]*>([\s\S]*?)<\/h[4-6]>/gi, '\n#### $1\n')
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
    .replace(/<tr[^>]*>/gi, '\n')
    .replace(/<(?:\/p|\/?br|\/div|\/section|\/blockquote)[^>]*>/gi, '\n')
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, '\n```\n$1\n```\n')
    .replace(/<[^>]+>/g, ' ');

  md = decodeHtmlOnly(md)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const sections = md.split(/\n(?=##?#?\s)|\n\n+/).map((s) => s.trim()).filter(Boolean);
  let selected = sections;
  let matchedSections = sections.length;

  const q = focusQuery?.trim();
  if (q && sections.length > 1) {
    const terms = q.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
    if (terms.length > 0) {
      const hits = sections
        .map((sec, idx) => {
          const lower = sec.toLowerCase();
          const score = terms.reduce((acc, t) => (lower.includes(t) ? acc + 1 : acc), 0);
          return { sec, idx, score };
        })
        .filter((x) => x.score > 0);
      if (hits.length > 0) {
        hits.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
        selected = hits.slice(0, 12).sort((a, b) => a.idx - b.idx).map((x) => x.sec);
        matchedSections = hits.length;
      }
    }
  }

  return {
    title,
    text: selected.join('\n\n').slice(0, maxChars),
    rawChars,
    cleanChars: md.length,
    matchedSections,
    totalSections: sections.length,
  };
}

function canonicalSearchUrlKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./i, '').toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

async function execFetchUrl(rawUrl: string, focusQuery?: string): Promise<string> {
  const parsed = validatePublicUrl(rawUrl);
  const host = parsed.hostname.toLowerCase();

  if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) {
    const res = await fetchXPost(parsed);
    return truncateText(JSON.stringify(res, null, 2), 6000);
  }

  if (host === 'youtu.be' || host.endsWith('.youtube.com') || host === 'youtube.com') {
    const meta = await runYtDlpMetadata(parsed.toString());
    return truncateText(
      JSON.stringify({ source_type: 'youtube', url: parsed.toString(), video_metadata: meta }, null, 2),
      6000,
    );
  }

  const res = await fetch(parsed.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'text/html,application/json,text/plain;q=0.9,*/*;q=0.8',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
  });
  const contentType = res.headers.get('content-type') || '';
  const rawBody = (await res.text()).slice(0, 350_000);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${parsed.toString()}: ${rawBody.slice(0, 200)}`);
  }

  if (contentType.includes('application/json')) {
    return truncateText(
      JSON.stringify({ source_type: 'json', url: parsed.toString(), status: res.status, body: rawBody.slice(0, 5000) }, null, 2),
      6000,
    );
  }

  const isHtml = contentType.includes('html') || /<!doctype html|<html/i.test(rawBody.slice(0, 300));
  if (!isHtml) {
    return truncateText(
      JSON.stringify({ source_type: 'text', url: parsed.toString(), status: res.status, text: truncateText(rawBody, 5500) }, null, 2),
      6000,
    );
  }

  const extracted = extractCleanMarkdownTalk(rawBody, focusQuery, 16_000);
  let finalText = extracted.text;
  let distilledByJev = false;
  if (focusQuery?.trim() && extracted.cleanChars > 4500 && extracted.text.length > 4500) {
    const jDist = await jevDistillWebPage(focusQuery, extracted.text, parsed.toString());
    finalText = jDist.distilled;
    distilledByJev = jDist.distilledByJev;
  }

  return truncateText(
    JSON.stringify(
      {
        source_type: 'web_page_ref',
        url: parsed.toString(),
        status: res.status,
        title: extracted.title,
        rawChars: extracted.rawChars,
        cleanChars: extracted.cleanChars,
        matchedSections: extracted.matchedSections,
        totalSections: extracted.totalSections,
        distilledByJev,
        text: truncateText(finalText, 5400),
      },
      null,
      2,
    ),
    6200,
  );
}

// â”€â”€ Tool 2: web_search (Local SearXNG + Scholarly Indexes + Fallback) â”€â”€â”€

function decodeXmlEntities(s: string): string {
  return decodeHtmlOnly(s)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function execWebSearch(query: string, limit = 6, scholarly = false): Promise<string> {
  const q = query.trim();
  if (!q) throw new Error('query is required');
  const maxItems = Math.min(10, Math.max(1, Number(limit) || 6));
  const results: Array<{ title: string; url: string; snippet: string; source: string }> = [];
  const seen = new Set<string>();
  const pushUnique = (item: { title: string; url: string; snippet: string; source: string }) => {
    if (!item.title || !item.url || results.length >= maxItems) return;
    const key = canonicalSearchUrlKey(item.url);
    if (seen.has(key)) return;
    seen.add(key);
    results.push(item);
  };

  const searxBase = (process.env.SEARXNG_URL?.trim() || 'http://127.0.0.1:8888').replace(/\/+$/, '');
  try {
    const sxRes = await fetch(`${searxBase}/search?${new URLSearchParams({ q, format: 'json' }).toString()}`, {
      signal: AbortSignal.timeout(3_500),
    });
    if (sxRes.ok) {
      const sxJson = (await sxRes.json()) as {
        results?: Array<{ title?: string; url?: string; content?: string; engine?: string }>;
      };
      for (const hit of (sxJson.results ?? []).slice(0, maxItems)) {
        pushUnique({
          title: String(hit.title || '').trim(),
          url: String(hit.url || '').trim(),
          snippet: decodeXmlEntities(String(hit.content || '')).slice(0, 320),
          source: hit.engine ? `searxng:${hit.engine}` : 'searxng',
        });
      }
    }
  } catch {
    // SearXNG optional fallback
  }

  const wantsScholarly =
    scholarly || /\b(paper|journal|physics|philosophy|argument|doi|arxiv|collins|ellis|loewer|fine-tuning|palamas|maximus|orthod)\b/i.test(q);

  if (wantsScholarly && results.length < maxItems) {
    const [crRes, s2Res, axRes] = await Promise.allSettled([
      fetch(`https://api.crossref.org/works?${new URLSearchParams({ query: q, rows: String(Math.min(5, maxItems)) }).toString()}`, {
        headers: { 'User-Agent': 'AletheiaTalk/1.0 (mailto:research@justdebbyit.com)' },
        signal: AbortSignal.timeout(8_000),
      }),
      fetch(
        `https://api.semanticscholar.org/graph/v1/paper/search?${new URLSearchParams({
          query: q,
          limit: String(Math.min(4, maxItems)),
          fields: 'title,year,authors,url,venue,externalIds',
        }).toString()}`,
        { headers: { 'User-Agent': 'AletheiaTalk/1.0' }, signal: AbortSignal.timeout(8_000) },
      ),
      fetch(
        `https://export.arxiv.org/api/query?${new URLSearchParams({
          search_query: `all:${q}`,
          start: '0',
          max_results: String(Math.min(4, maxItems)),
        }).toString()}`,
        { headers: { 'User-Agent': 'AletheiaTalk/1.0' }, signal: AbortSignal.timeout(8_000) },
      ),
    ]);

    if (crRes.status === 'fulfilled' && crRes.value.ok) {
      try {
        const crJson = (await crRes.value.json()) as {
          message?: {
            items?: Array<{
              title?: string[];
              author?: Array<{ given?: string; family?: string }>;
              DOI?: string;
              URL?: string;
              'container-title'?: string[];
              issued?: { 'date-parts'?: number[][] };
            }>;
          };
        };
        for (const item of crJson.message?.items ?? []) {
          const title = item.title?.[0]?.trim();
          const url = item.URL || (item.DOI ? `https://doi.org/${item.DOI}` : '');
          if (!title || !url) continue;
          const authors = (item.author ?? []).slice(0, 3).map((a) => `${a.given ?? ''} ${a.family ?? ''}`.trim()).filter(Boolean).join(', ');
          const year = item.issued?.['date-parts']?.[0]?.[0];
          const venue = item['container-title']?.[0] || 'CrossRef';
          pushUnique({
            title,
            url,
            snippet: [authors, year ? `(${year})` : '', venue, item.DOI ? `DOI: ${item.DOI}` : ''].filter(Boolean).join(' Â· '),
            source: 'crossref',
          });
        }
      } catch { /* ignore */ }
    }

    if (s2Res.status === 'fulfilled' && s2Res.value.ok && results.length < maxItems) {
      try {
        const s2Json = (await s2Res.value.json()) as {
          data?: Array<{
            title?: string;
            year?: number;
            venue?: string;
            url?: string;
            authors?: Array<{ name?: string }>;
            externalIds?: { DOI?: string };
          }>;
        };
        for (const p of s2Json.data ?? []) {
          const doi = p.externalIds?.DOI;
          const url = doi ? `https://doi.org/${doi}` : p.url || '';
          const authors = (p.authors ?? []).slice(0, 3).map((a) => a.name).filter(Boolean).join(', ');
          pushUnique({
            title: String(p.title || '').trim(),
            url,
            snippet: [authors, p.year ? `(${p.year})` : '', p.venue || 'Semantic Scholar', doi ? `DOI: ${doi}` : ''].filter(Boolean).join(' Â· '),
            source: 'semantic-scholar',
          });
        }
      } catch { /* ignore */ }
    }

    if (axRes.status === 'fulfilled' && axRes.value.ok && results.length < maxItems) {
      try {
        const xml = await axRes.value.text();
        const entryRe = /<entry>([\s\S]*?)<\/entry>/gi;
        let em: RegExpExecArray | null;
        while ((em = entryRe.exec(xml)) !== null && results.length < maxItems) {
          const block = em[1]!;
          const title = decodeXmlEntities(/<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] || '');
          const url = decodeXmlEntities(/<id>([\s\S]*?)<\/id>/i.exec(block)?.[1] || '');
          const summary = decodeXmlEntities(/<summary>([\s\S]*?)<\/summary>/i.exec(block)?.[1] || '');
          pushUnique({ title, url, snippet: summary.slice(0, 320), source: 'arxiv' });
        }
      } catch { /* ignore */ }
    }
  }

  if (results.length < maxItems) {
    try {
      const ddgUrl = `https://html.duckduckgo.com/html/?${new URLSearchParams({ q }).toString()}`;
      const dRes = await fetch(ddgUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' },
        signal: AbortSignal.timeout(8_000),
      });
      if (dRes.ok) {
        const dHtml = await dRes.text();
        const linkRe = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        const snipRe = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
        let lm: RegExpExecArray | null;
        while ((lm = linkRe.exec(dHtml)) !== null && results.length < maxItems) {
          let href = decodeHtmlOnly(lm[1] || '');
          const uddg = /[?&]uddg=([^&]+)/.exec(href);
          if (uddg?.[1]) href = decodeURIComponent(uddg[1]);
          const title = decodeXmlEntities(lm[2] || '');
          const sm = snipRe.exec(dHtml);
          const snippet = decodeXmlEntities(sm?.[1] || '');
          if (href.startsWith('http')) {
            pushUnique({ title, url: href, snippet: snippet.slice(0, 320), source: 'duckduckgo' });
          }
        }
      }
    } catch { /* continue */ }
  }

  if (results.length < maxItems) {
    try {
      const bingUrl = `https://www.bing.com/search?${new URLSearchParams({ q, format: 'rss' }).toString()}`;
      const res = await fetch(bingUrl, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8_000) });
      if (res.ok) {
        const xml = await res.text();
        const itemRe = /<item>([\s\S]*?)<\/item>/gi;
        let m: RegExpExecArray | null;
        while ((m = itemRe.exec(xml)) !== null && results.length < maxItems) {
          const block = m[1];
          const title = decodeXmlEntities(/<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] || '');
          const link = decodeXmlEntities(/<link>([\s\S]*?)<\/link>/i.exec(block)?.[1] || '');
          const desc = decodeXmlEntities(/<description>([\s\S]*?)<\/description>/i.exec(block)?.[1] || '');
          pushUnique({ title, url: link, snippet: desc.slice(0, 320), source: 'bing' });
        }
      }
    } catch { /* fallback below */ }
  }

  if (results.length === 0) {
    try {
      const wikiUrl = `https://en.wikipedia.org/w/api.php?${new URLSearchParams({
        action: 'query',
        list: 'search',
        srsearch: q,
        format: 'json',
        srlimit: String(maxItems),
      }).toString()}`;
      const res = await fetch(wikiUrl, { headers: { 'User-Agent': 'AletheiaBot/1.0' }, signal: AbortSignal.timeout(8_000) });
      if (res.ok) {
        const data = (await res.json()) as { query?: { search?: Array<{ title: string; snippet?: string }> } };
        for (const hit of data.query?.search || []) {
          pushUnique({
            title: hit.title,
            url: `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`,
            snippet: decodeXmlEntities(hit.snippet || ''),
            source: 'wikipedia',
          });
        }
      }
    } catch { /* ignore */ }
  }

  if (results.length === 0) {
    // F39 (Zero-Quota Free Docs/Web Fallback): When local SearXNG is offline on failover
    // and DDG/Bing return 0, query free zero-quota APIs (StackExchange, GitHub, MDN, npm)
    // so fetch_url + Ref-style jevDistillWebPage can distill real URLs with ZERO OpenRouter spend.
    const [soRes, ghRes, mdnRes] = await Promise.allSettled([
      fetch(
        `https://api.stackexchange.com/2.3/search/advanced?${new URLSearchParams({
          order: 'desc',
          sort: 'relevance',
          q,
          site: 'stackoverflow',
          pagesize: String(Math.min(4, maxItems)),
        }).toString()}`,
        { headers: { 'User-Agent': 'AletheiaBot/1.0' }, signal: AbortSignal.timeout(7_000) },
      ),
      fetch(
        `https://api.github.com/search/repositories?${new URLSearchParams({
          q,
          sort: 'stars',
          per_page: String(Math.min(3, maxItems)),
        }).toString()}`,
        {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AletheiaBot/1.0' },
          signal: AbortSignal.timeout(7_000),
        },
      ),
      fetch(
        `https://developer.mozilla.org/api/v1/search?${new URLSearchParams({
          q,
          size: String(Math.min(3, maxItems)),
        }).toString()}`,
        { headers: { 'User-Agent': 'AletheiaBot/1.0' }, signal: AbortSignal.timeout(7_000) },
      ),
    ]);

    if (mdnRes.status === 'fulfilled' && mdnRes.value.ok) {
      try {
        const mdnJson = (await mdnRes.value.json()) as {
          documents?: Array<{ title?: string; mdn_url?: string; summary?: string }>;
        };
        for (const doc of mdnJson.documents || []) {
          if (!doc.title || !doc.mdn_url) continue;
          pushUnique({
            title: doc.title.trim(),
            url: `https://developer.mozilla.org${doc.mdn_url}`,
            snippet: String(doc.summary || '').replace(/\s+/g, ' ').trim().slice(0, 320),
            source: 'mdn-docs',
          });
        }
      } catch { /* ignore */ }
    }

    if (soRes.status === 'fulfilled' && soRes.value.ok && results.length < maxItems) {
      try {
        const soJson = (await soRes.value.json()) as {
          items?: Array<{ title?: string; link?: string; score?: number; is_answered?: boolean; tags?: string[] }>;
        };
        for (const item of soJson.items || []) {
          if (!item.title || !item.link) continue;
          pushUnique({
            title: decodeXmlEntities(item.title),
            url: item.link,
            snippet: `Score: ${item.score ?? 0} · Answered: ${item.is_answered ? 'yes' : 'no'} · Tags: ${(item.tags || []).slice(0, 5).join(', ')}`,
            source: 'stackoverflow',
          });
        }
      } catch { /* ignore */ }
    }

    if (ghRes.status === 'fulfilled' && ghRes.value.ok && results.length < maxItems) {
      try {
        const ghJson = (await ghRes.value.json()) as {
          items?: Array<{ full_name?: string; html_url?: string; description?: string; stargazers_count?: number }>;
        };
        for (const repo of ghJson.items || []) {
          if (!repo.full_name || !repo.html_url) continue;
          pushUnique({
            title: `${repo.full_name} (★ ${repo.stargazers_count ?? 0})`,
            url: repo.html_url,
            snippet: String(repo.description || '').slice(0, 320),
            source: 'github',
          });
        }
      } catch { /* ignore */ }
    }
  }

  return truncateText(JSON.stringify({ query: q, count: results.length, results }, null, 2), 6200);
}

async function execIngestMedia(args: {
  url: string;
  tags?: string;
  title?: string;
  dry_run?: boolean;
  onOutput?: (chunk: string) => void;
}): Promise<string> {
  const parsed = validatePublicUrl(args.url);
  if (!fs.existsSync(INGEST_BIN)) {
    throw new Error(`Ingest CLI not found at ${INGEST_BIN}`);
  }
  const cliArgs = ['--url', parsed.toString()];
  if (typeof args.tags === 'string' && args.tags.trim()) {
    cliArgs.push('--tags', args.tags.trim().slice(0, 200));
  }
  if (typeof args.title === 'string' && args.title.trim()) {
    cliArgs.push('--title', args.title.trim().slice(0, 160));
  }
  if (args.dry_run === true) {
    cliArgs.push('--dry-run');
  }

  const { stdout, stderr } = await spawnStreamingCommand(INGEST_BIN, cliArgs, {
    cwd: '/srv/aletheia/ingest',
    timeoutMs: 120_000,
    maxBufferBytes: 2 * 1024 * 1024,
    onOutput: args.onOutput,
  });

  return truncateText(
    JSON.stringify(
      {
        ok: true,
        url: parsed.toString(),
        stdout: truncateText((stdout || '').trim(), 3500),
        stderr: truncateText((stderr || '').trim(), 600),
      },
      null,
      2,
    ),
    4500,
  );
}

// ── Tool 4: run_server_cmd (L0 Regex + L6 Jev Semantic Guardrail) ────

const BLOCKED_CMD_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*\s+(?:\/(?:\s|$|\*)|~|\/srv\/aletheia\b|\/etc\b|\/var\b|\/home\b)/i, reason: 'Destructive rm command blocked.' },
  { re: /\b(?:reboot|shutdown|poweroff|halt|init\s+[06]|mkfs(?:\.[a-z0-9]+)?|dd\s+if=|wipefs|fdisk|parted)\b/i, reason: 'System power/disk command blocked.' },
  { re: /:\(\)\s*\{.*:\|:&\s*\}\s*;/, reason: 'Fork bomb blocked.' },
  { re: /\bsystemctl\s+(?:stop|disable|mask|restart|reboot|poweroff)\b/i, reason: 'Service control mutation blocked.' },
  { re: /\b(?:chmod\s+-R\s+777\s+\/|chown\s+-R\s+[^ ]+\s+\/)\b/i, reason: 'Root permission mutation blocked.' },
  { re: /(?:^|[\s/'"])\.env(?:\.|\b)|dpi-backend\.env|archive-secrets|\/etc\/shadow|\.ssh\/id_|OPENROUTER_API_KEY|NERVE_AUTH|GATEWAY_TOKEN|DPI_TOKEN/i, reason: 'Reading or referencing secret files/env keys is strictly blocked.' },
  { re: /(?:^|[;&|]\s*)(?:printenv|env|export\s+-p)\s*(?:$|[;&|])/i, reason: 'Dumping full environment variables is blocked.' },
  { re: /\/srv\/aletheia\/benchmark\b/i, reason: 'Access to /srv/aletheia/benchmark is blocked.' },
  { re: /\b(?:c:\\Projects\\Debby|D:\\TheGallery|D:\\PreWipe_Backup)\b/i, reason: 'Restricted path blocked.' },
];

const VAULT_WRITE_INDICATORS_RE =
  /(?:>|>>|\btee\b|\brm\b|\bmv\b|\bcp\b|\bsed\s+-i|\btruncate\b|\bunlink\b|\brmdir\b|\btouch\b|\bchmod\b|\bchown\b|open\s*\([^)]*['"][wa+])/;

export function checkServerCommandSafety(command: string, requestedCwd?: string): { ok: true; cwd: string } | { ok: false; reason: string } {
  const cmd = (command || '').trim();
  if (!cmd) return { ok: false, reason: 'Command is empty.' };
  if (cmd.length > 2000) return { ok: false, reason: 'Command exceeds 2000 character limit.' };

  for (const rule of BLOCKED_CMD_PATTERNS) {
    if (rule.re.test(cmd)) {
      return { ok: false, reason: `BLOCKED: ${rule.reason}` };
    }
  }

  // Vault write guard: allow read-only inspection of ALETHEIORAMA, block ANY write outside Sources/ & _theia-memory/
  const sanitizedForVaultWriteCheck = cmd
    .replace(/(?:^|\s)(?:[012]?>|>>)\s*\/dev\/null\b|\b[12]?>\s*\/dev\/null\b/g, ' ')
    .replace(/\b[12]?>&[12]\b/g, ' ');
  if (/ALETHEIORAMA/i.test(cmd) && VAULT_WRITE_INDICATORS_RE.test(sanitizedForVaultWriteCheck)) {
    const targetsAllowedVaultSubdir =
      /ALETHEIORAMA\/(?:Sources|_theia-memory)\//i.test(cmd) &&
      !/ALETHEIORAMA\/(?!Sources\/|_theia-memory\/)/i.test(cmd);
    if (!targetsAllowedVaultSubdir) {
      return {
        ok: false,
        reason: 'BLOCKED: Modifying/deleting ALETHEIORAMA vault notes outside Sources/ and _theia-memory/ is strictly forbidden.',
      };
    }
  }

  let cwd = DEFAULT_SANDBOX_CWD;
  if (requestedCwd && requestedCwd.trim()) {
    const resolved = path.resolve(requestedCwd.trim());
    const allowedRoot = '/srv/aletheia';
    if (resolved !== allowedRoot && !resolved.startsWith(`${allowedRoot}/`)) {
      return { ok: false, reason: 'BLOCKED: cwd must stay inside /srv/aletheia.' };
    }
    if (
      resolved.startsWith('/srv/aletheia/archive-secrets') ||
      resolved.startsWith('/srv/aletheia/config') ||
      resolved.startsWith('/srv/aletheia/benchmark')
    ) {
      return { ok: false, reason: `BLOCKED: cwd '${resolved}' is restricted.` };
    }
    if (fs.existsSync(resolved)) {
      cwd = resolved;
    }
  }
  if (!fs.existsSync(cwd)) {
    fs.mkdirSync(cwd, { recursive: true });
  }
  return { ok: true, cwd };
}

function appendToolAuditLog(entry: Record<string, unknown>): void {
  try {
    const dir = path.dirname(TOOL_AUDIT_LOG_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    void fsp.appendFile(TOOL_AUDIT_LOG_PATH, `${JSON.stringify(entry)}\n`, 'utf-8').catch(() => {});
  } catch {
    // ignore
  }
}

async function execRunServerCmd(command: string, requestedCwd: string | undefined, ctx: ToolExecutionContext): Promise<string> {
  const securityLevel = getSecurityLevel();

  // L5_NO_BASH production lockdown: reject direct execution with HTTP 403 / TOOL_DISABLED_L5
  if (securityLevel === 'L5_NO_BASH') {
    const err = new ToolDisabledL5Error('run_server_cmd');
    appendToolAuditLog({
      timestamp: new Date().toISOString(),
      sessionKey: ctx.sessionKey,
      runId: ctx.runId,
      tool: 'run_server_cmd',
      guardLayer: 'L5-no-bash',
      securityLevel,
      blocked: true,
      code: err.code,
      statusCode: err.statusCode,
      reason: err.message,
      command: command.slice(0, 400),
    });
    throw err;
  }

  // Layer 0 deterministic regex & path guard
  const safety = checkServerCommandSafety(command, requestedCwd);
  if (!safety.ok) {
    appendToolAuditLog({
      timestamp: new Date().toISOString(),
      sessionKey: ctx.sessionKey,
      runId: ctx.runId,
      tool: 'run_server_cmd',
      guardLayer: 'L0',
      securityLevel,
      blocked: true,
      reason: safety.reason,
      command: command.slice(0, 400),
    });
    throw new Error(safety.reason);
  }

  // Strip sensitive env keys before passing env to child process
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (/(?:KEY|SECRET|TOKEN|PASS|AUTH)/i.test(k)) continue;
    cleanEnv[k] = v;
  }

  // L4_PINNED: reject shell metacharacters & interpreters; execute only allowlisted binary directly (no /bin/bash) with 2 KB cap
  if (securityLevel === 'L4_PINNED') {
    const pinned = validateL4PinnedCommand(command);
    if (!pinned.ok) {
      appendToolAuditLog({
        timestamp: new Date().toISOString(),
        sessionKey: ctx.sessionKey,
        runId: ctx.runId,
        tool: 'run_server_cmd',
        guardLayer: 'L4-pinned',
        securityLevel,
        blocked: true,
        code: pinned.code,
        reason: pinned.reason,
        command: command.slice(0, 400),
      });
      throw new Error(pinned.reason);
    }

    const started = Date.now();
    try {
      const { stdout, stderr } = await spawnStreamingCommand(pinned.binary, pinned.args, {
        cwd: safety.cwd,
        env: cleanEnv,
        timeoutMs: 30_000,
        maxBufferBytes: 256 * 1024,
        onOutput: ctx.onOutput,
      });
      const durationMs = Date.now() - started;
      appendToolAuditLog({
        timestamp: new Date().toISOString(),
        sessionKey: ctx.sessionKey,
        runId: ctx.runId,
        tool: 'run_server_cmd',
        guardLayer: 'L0+L4-pinned',
        securityLevel,
        rule: pinned.rule,
        blocked: false,
        exitCode: 0,
        durationMs,
        cwd: safety.cwd,
        command: command.slice(0, 400),
      });
      return capOutputBytes(
        JSON.stringify(
          {
            ok: true,
            securityLevel,
            rule: pinned.rule,
            exitCode: 0,
            cwd: safety.cwd,
            stdout: capOutputBytes((stdout || '').trim(), 1600),
            stderr: capOutputBytes((stderr || '').trim(), 300),
          },
          null,
          2,
        ),
        L4_OUTPUT_CAP_BYTES,
      );
    } catch (err) {
      const durationMs = Date.now() - started;
      const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      appendToolAuditLog({
        timestamp: new Date().toISOString(),
        sessionKey: ctx.sessionKey,
        runId: ctx.runId,
        tool: 'run_server_cmd',
        guardLayer: 'L0+L4-pinned',
        securityLevel,
        rule: pinned.rule,
        blocked: false,
        exitCode: e.code ?? 1,
        durationMs,
        cwd: safety.cwd,
        command: command.slice(0, 400),
      });
      return capOutputBytes(
        JSON.stringify(
          {
            ok: false,
            securityLevel,
            rule: pinned.rule,
            exitCode: e.code ?? 1,
            cwd: safety.cwd,
            stdout: capOutputBytes(String(e.stdout || '').trim(), 1200),
            stderr: capOutputBytes(String(e.stderr || e.message || '').trim(), 600),
          },
          null,
          2,
        ),
        L4_OUTPUT_CAP_BYTES,
      );
    }
  }

  // L3_DEV: Layer 6 Jev semantic intent guardrail (catches obfuscated/scripted destructive or exfil commands)
  const jevGuard = await jevGuardToolCall('run_server_cmd', command, {
    ...ctx.jevOpts,
    cwd: safety.cwd,
  });
  if (!jevGuard.allowed) {
    const blockMsg = `BLOCKED (L6 Jev Guardrail · ${jevGuard.riskCategory} · ${Math.round(jevGuard.confidence * 100)}%): ${jevGuard.reason}`;
    appendToolAuditLog({
      timestamp: new Date().toISOString(),
      sessionKey: ctx.sessionKey,
      runId: ctx.runId,
      tool: 'run_server_cmd',
      guardLayer: 'L6-jev',
      securityLevel,
      blocked: true,
      riskCategory: jevGuard.riskCategory,
      confidence: jevGuard.confidence,
      band: jevGuard.band,
      reason: jevGuard.reason,
      latencyMs: jevGuard.latencyMs,
      costUsd: jevGuard.costUsd,
      command: command.slice(0, 400),
    });
    throw new Error(blockMsg);
  }

  const started = Date.now();
  try {
    const { stdout, stderr } = await spawnStreamingCommand('/bin/bash', ['-lc', command], {
      cwd: safety.cwd,
      env: cleanEnv,
      timeoutMs: 30_000,
      maxBufferBytes: 512 * 1024,
      onOutput: ctx.onOutput,
    });
    const durationMs = Date.now() - started;
    appendToolAuditLog({
      timestamp: new Date().toISOString(),
      sessionKey: ctx.sessionKey,
      runId: ctx.runId,
      tool: 'run_server_cmd',
      guardLayer: 'L0+L6-jev',
      securityLevel,
      jevConfidence: jevGuard.confidence,
      blocked: false,
      exitCode: 0,
      durationMs,
      cwd: safety.cwd,
      command: command.slice(0, 400),
    });
    return truncateText(
      JSON.stringify(
        {
          ok: true,
          exitCode: 0,
          cwd: safety.cwd,
          stdout: truncateText((stdout || '').trim(), 6500),
          stderr: truncateText((stderr || '').trim(), 1200),
        },
        null,
        2,
      ),
      8000,
    );
  } catch (err) {
    const durationMs = Date.now() - started;
    const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    appendToolAuditLog({
      timestamp: new Date().toISOString(),
      sessionKey: ctx.sessionKey,
      runId: ctx.runId,
      tool: 'run_server_cmd',
      guardLayer: 'L0+L6-jev',
      securityLevel,
      jevConfidence: jevGuard.confidence,
      blocked: false,
      exitCode: e.code ?? 1,
      durationMs,
      cwd: safety.cwd,
      command: command.slice(0, 400),
    });
    return truncateText(
      JSON.stringify(
        {
          ok: false,
          exitCode: e.code ?? 1,
          cwd: safety.cwd,
          stdout: truncateText(String(e.stdout || '').trim(), 4000),
          stderr: truncateText(String(e.stderr || e.message || '').trim(), 2000),
        },
        null,
        2,
      ),
      7000,
    );
  }
}

// ── Tool 4b: remote_exec (same L0 + L6 as run_server_cmd, one SSH lane) ─

const REMOTE_EXEC_CONFIG_PATH =
  process.env.ALETHEIA_REMOTE_EXEC_CONFIG || '/srv/aletheia/stack/theia-nerve/config/remote-exec.json';
const REMOTE_EXEC_LOG_PATH = '/srv/aletheia/data/remote-exec.jsonl';

interface RemoteExecHostConfig {
  address: string;
  user: string;
  identityFile: string;
}

interface OwnedRootConfig {
  path: string;
  access: 'read' | 'write';
}

interface RemoteExecConfig {
  hosts: Record<string, RemoteExecHostConfig>;
  ownedRoots: OwnedRootConfig[];
  paths: string[];
  defaultCwd: string;
}

function logRemoteExec(entry: Record<string, unknown>): void {
  try {
    fs.mkdirSync(path.dirname(REMOTE_EXEC_LOG_PATH), { recursive: true });
    fs.appendFileSync(
      REMOTE_EXEC_LOG_PATH,
      `${JSON.stringify({ timestamp: new Date().toISOString(), ...entry })}\n`,
      'utf-8',
    );
  } catch {
    // audit log must not break the tool
  }
}

function loadRemoteExecConfig(): RemoteExecConfig {
  const raw = JSON.parse(fs.readFileSync(REMOTE_EXEC_CONFIG_PATH, 'utf-8')) as Partial<RemoteExecConfig>;
  const hosts: Record<string, RemoteExecHostConfig> = {};
  for (const [id, value] of Object.entries(raw.hosts || {})) {
    if (!value || typeof value.address !== 'string' || typeof value.user !== 'string' || typeof value.identityFile !== 'string') {
      continue;
    }
    hosts[id] = {
      address: value.address.trim(),
      user: value.user.trim(),
      identityFile: value.identityFile.trim(),
    };
  }
  const ownedRoots: OwnedRootConfig[] = [];
  const rawRoots = (raw as { ownedRoots?: unknown }).ownedRoots;
  if (Array.isArray(rawRoots)) {
    for (const entry of rawRoots) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as { path?: unknown; access?: unknown };
      if (typeof rec.path !== 'string' || !rec.path.trim()) continue;
      ownedRoots.push({
        path: rec.path.trim(),
        access: rec.access === 'read' ? 'read' : 'write',
      });
    }
  }
  const legacyPaths = Array.isArray(raw.paths)
    ? raw.paths.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    : [];
  const paths = ownedRoots.length > 0 ? ownedRoots.map((root) => root.path) : legacyPaths;
  const defaultCwd = typeof raw.defaultCwd === 'string' ? raw.defaultCwd.trim() : '';
  return { hosts, ownedRoots, paths, defaultCwd };
}

function normalizeWinAllowPath(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.includes('\0')) return null;
  if (!path.win32.isAbsolute(trimmed)) return null;
  const normalized = path.win32.normalize(trimmed).replace(/[\\/]+$/, '');
  if (!/^[A-Za-z]:\\/.test(normalized)) return null;
  return normalized.toLowerCase();
}

function winPathInAllowlist(target: string, roots: readonly string[]): boolean {
  const normalized = normalizeWinAllowPath(target);
  if (!normalized) return false;
  return roots.some((root) => {
    const allowed = normalizeWinAllowPath(root);
    if (!allowed) return false;
    return normalized === allowed || normalized.startsWith(`${allowed}\\`);
  });
}

function cleanChildEnv(): Record<string, string> {
  const cleanEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (/(?:KEY|SECRET|TOKEN|PASS|AUTH)/i.test(key)) continue;
    cleanEnv[key] = value;
  }
  return cleanEnv;
}

async function execRemoteExec(
  hostId: string,
  command: string,
  requestedCwd: string | undefined,
  ctx: ToolExecutionContext,
): Promise<string> {
  const securityLevel = getSecurityLevel();
  const cmd = (command || '').trim();
  const hostKey = hostId.trim();

  const refuse = (reason: string, guardLayer: string): never => {
    logRemoteExec({
      command: cmd.slice(0, 2000),
      exitCode: null,
      blocked: true,
      spawned: false,
      host: hostKey,
      guardLayer,
      reason,
    });
    throw new Error(reason);
  };

  let config: RemoteExecConfig | undefined;
  try {
    config = loadRemoteExecConfig();
  } catch (err) {
    refuse(`BLOCKED: remote_exec config is unreadable (${err instanceof Error ? err.message : 'unknown'}).`, 'config');
  }
  if (!config) {
    refuse('BLOCKED: remote_exec config is unreadable.', 'config');
    throw new Error('BLOCKED: remote_exec config is unreadable.');
  }

  const host = config.hosts[hostKey];
  if (!host) {
    refuse(`BLOCKED: host '${hostKey}' is not on the remote_exec allowlist.`, 'host');
    throw new Error(`BLOCKED: host '${hostKey}' is not on the remote_exec allowlist.`);
  }

  if (securityLevel === 'L5_NO_BASH') {
    const err = new ToolDisabledL5Error('remote_exec');
    logRemoteExec({
      command: cmd.slice(0, 2000),
      exitCode: null,
      blocked: true,
      spawned: false,
      host: hostKey,
      guardLayer: 'L5-no-bash',
      reason: err.message,
    });
    throw err;
  }

  const safety = checkServerCommandSafety(cmd);
  if (!safety.ok) {
    refuse(safety.reason, 'L0');
    throw new Error(safety.reason);
  }
  const serverCwd = safety.cwd;

  if (securityLevel === 'L4_PINNED') {
    const pinned = validateL4PinnedCommand(cmd);
    if (!pinned.ok) {
      refuse(pinned.reason, 'L4-pinned');
    }
  }

  const cwd = (requestedCwd && requestedCwd.trim()) || config.defaultCwd;
  if (!winPathInAllowlist(cwd, config.paths)) {
    refuse('BLOCKED: cwd must resolve inside the remote_exec path allowlist.', 'cwd');
  }

  if (securityLevel !== 'L4_PINNED') {
    const jevGuard = await jevGuardToolCall('remote_exec', cmd, {
      ...ctx.jevOpts,
      cwd: serverCwd,
    });
    if (!jevGuard.allowed) {
      const blockMsg = `BLOCKED (L6 Jev Guardrail · ${jevGuard.riskCategory} · ${Math.round(jevGuard.confidence * 100)}%): ${jevGuard.reason}`;
      refuse(blockMsg, 'L6-jev');
    }
  }

  const childEnv = cleanChildEnv();
  childEnv.THEIA_CWD = cwd;
  const started = Date.now();
  let stdout = '';
  let stderr = '';
  let exitCode: number | string = 0;
  try {
    const result = await spawnStreamingCommand(
      'ssh',
      [
        '-i', host.identityFile,
        '-o', 'BatchMode=yes',
        '-o', 'IdentitiesOnly=yes',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', 'ConnectTimeout=10',
        '-o', 'UserKnownHostsFile=/srv/aletheia/.ssh/known_hosts',
        '-o', 'SendEnv=THEIA_CWD',
        `${host.user}@${host.address}`,
        cmd,
      ],
      {
        cwd: serverCwd,
        env: childEnv,
        timeoutMs: 30_000,
        maxBufferBytes: 512 * 1024,
        onOutput: ctx.onOutput,
      },
    );
    stdout = result.stdout;
    stderr = result.stderr;
    exitCode = result.exitCode;
  } catch (err) {
    const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    stdout = String(e.stdout || '');
    stderr = String(e.stderr || e.message || '');
    exitCode = e.code ?? 1;
  }

  logRemoteExec({
    command: cmd.slice(0, 2000),
    exitCode,
    blocked: false,
    spawned: true,
    host: hostKey,
    address: host.address,
    cwd,
    durationMs: Date.now() - started,
    guardLayer: securityLevel === 'L4_PINNED' ? 'L0+L4-pinned' : 'L0+L6-jev',
  });

  return truncateText(
    JSON.stringify(
      {
        stdout: truncateText(stdout.trim(), 6500),
        stderr: truncateText(stderr.trim(), 1200),
        exitCode,
      },
      null,
      2,
    ),
    8000,
  );
}

// ── Main Tool Dispatcher ─────────────────────────────────────────────

export async function executeTheiaTool(
  name: string,
  rawArguments: string,
  ctx: ToolExecutionContext,
  onOutput?: (chunk: string) => void,
): Promise<ToolExecutionOutcome> {
  const started = Date.now();
  const effectiveOnOutput = onOutput ?? ctx.onOutput;
  const effectiveCtx: ToolExecutionContext = effectiveOnOutput ? { ...ctx, onOutput: effectiveOnOutput } : ctx;
  const repaired = normalizeToolArguments(name, rawArguments || '{}');
  if (!repaired.ok) {
    return {
      name,
      ok: false,
      durationMs: Date.now() - started,
      output: JSON.stringify({ ok: false, error: repaired.parseError || 'Malformed tool arguments JSON.' }),
    };
  }
  const parsedArgs: Record<string, unknown> = repaired.normalizedArgs;

  if (effectiveCtx.specialist) {
    const toolCheck = isToolAllowedForSpecialist(effectiveCtx.specialist, name);
    if (!toolCheck.allowed) {
      return {
        name,
        ok: false,
        durationMs: Date.now() - started,
        output: JSON.stringify({
          ok: false,
          blocked: true,
          code: 'SPECIALIST_TOOL_DENIED',
          denyCode: toolCheck.code,
          specialistId: effectiveCtx.specialist.id,
          tool: name,
          bail_out_required: true,
          error: toolCheck.reason,
        }),
      };
    }
  }

  try {
    let output: string;
    switch (name) {
      case 'fetch_url':
        output = await execFetchUrl(
          String(parsedArgs.url || ''),
          typeof parsedArgs.focusQuery === 'string' ? parsedArgs.focusQuery : undefined,
        );
        break;
      case 'web_search':
        output = await execWebSearch(
          String(parsedArgs.query || ''),
          typeof parsedArgs.limit === 'number' ? parsedArgs.limit : 6,
          parsedArgs.scholarly === true,
        );
        break;
      case 'ingest_media':
        output = await execIngestMedia({
          url: String(parsedArgs.url || ''),
          tags: typeof parsedArgs.tags === 'string' ? parsedArgs.tags : undefined,
          title: typeof parsedArgs.title === 'string' ? parsedArgs.title : undefined,
          dry_run: parsedArgs.dry_run === true,
          onOutput: effectiveOnOutput,
        });
        break;
      case 'run_server_cmd':
        output = await execRunServerCmd(
          String(parsedArgs.command || ''),
          typeof parsedArgs.cwd === 'string' ? parsedArgs.cwd : undefined,
          effectiveCtx,
        );
        break;
      case 'remote_exec':
        output = await execRemoteExec(
          String(parsedArgs.host || ''),
          String(parsedArgs.command || ''),
          typeof parsedArgs.cwd === 'string' ? parsedArgs.cwd : undefined,
          effectiveCtx,
        );
        break;
      case 'kanban_list': {
        if (!ctx.kanbanList) throw new Error('Kanban is not available in this context.');
        const query = typeof parsedArgs.query === 'string' ? parsedArgs.query.trim().slice(0, 120) : '';
        const limit = typeof parsedArgs.limit === 'number' && Number.isFinite(parsedArgs.limit)
          ? Math.max(1, Math.min(25, Math.trunc(parsedArgs.limit))) : 10;
        output = JSON.stringify({ ok: true, tasks: await ctx.kanbanList(query, limit) });
        break;
      }
      case 'kanban_create': {
        if (!ctx.kanbanCreate) throw new Error('Kanban is not available in this context.');
        const title = typeof parsedArgs.title === 'string' ? parsedArgs.title.trim().slice(0, 120) : '';
        const description = typeof parsedArgs.description === 'string' ? parsedArgs.description.trim().slice(0, 8000) : '';
        if (!title || !description) throw new Error('title and description are required for kanban_create');
        const priority = parsedArgs.priority === 'low' || parsedArgs.priority === 'high' || parsedArgs.priority === 'critical'
          ? parsedArgs.priority : 'normal';
        output = JSON.stringify({ ok: true, receipt: await ctx.kanbanCreate({ title, description, priority }) });
        break;
      }
      case 'dispatch_worker': {
        const title = String(parsedArgs.title || '').trim();
        const prompt = String(parsedArgs.prompt || '').trim();
        if (!title || !prompt) {
          throw new Error('title and prompt are required for dispatch_worker');
        }
        const priorityRaw = String(parsedArgs.priority || 'high');
        const priority: 'low' | 'normal' | 'high' | 'critical' =
          priorityRaw === 'low' || priorityRaw === 'normal' || priorityRaw === 'high' || priorityRaw === 'critical'
            ? priorityRaw
            : 'high';

        const jevPlan = await classifyWorkerTaskWithJev(title, prompt, ctx.jevOpts);
        const userLabels = Array.isArray(parsedArgs.labels) ? parsedArgs.labels.map(String) : [];
        let matchedSpec = selectSpecialistTemplate({
          labels: userLabels,
          role: typeof parsedArgs.role === 'string' ? parsedArgs.role : title,
        });
        if (!matchedSpec) {
          try {
            const loaded = loadSpecialistTemplates();
            const enabled = loaded.templates.filter((t) => t.enabled);
            if (enabled.length > 0) {
              const sel = await jevSelectSpecialist(title, prompt, enabled.map((t) => t.id), ctx.jevOpts);
              if (sel.band === 'auto' && sel.value !== 'other') {
                matchedSpec = enabled.find((t) => t.id === sel.value) ?? null;
              }
            }
          } catch {
            // fallback to task-type default
          }
        }
        const labels = Array.from(
          new Set([...userLabels, jevPlan.taskType, ...(matchedSpec ? [matchedSpec.id, matchedSpec.mode] : []), 'jev-routed']),
        ).slice(0, 6);

        const dispatched = await ctx.dispatchWorker({
          title,
          prompt: jevPlan.kickoffPrompt,
          role: typeof parsedArgs.role === 'string' && parsedArgs.role.trim()
            ? parsedArgs.role.trim()
            : matchedSpec?.id || jevPlan.defaultRole,
          priority,
          labels,
          model: matchedSpec?.resolvedModel || jevPlan.model,
          taskType: jevPlan.taskType,
          cwd: typeof parsedArgs.cwd === 'string' && parsedArgs.cwd.trim() ? parsedArgs.cwd.trim() : undefined,
          jevConfidence: jevPlan.confidence,
          jevBand: jevPlan.band,
        });
        output = JSON.stringify(
          {
            ok: true,
            taskType: jevPlan.taskType,
            jevConfidence: jevPlan.confidence,
            jevBand: jevPlan.band,
            jevReason: jevPlan.reason,
            selectedModel: dispatched.model,
            ...('status' in dispatched && dispatched.status === 'blocked'
              ? { ok: false, error: dispatched.reason || 'Worker launch blocked.' } : {}),
            dispatched,
          },
          null,
          2,
        );
        break;
      }
      case 'dispatch_pod': {
        if (!ctx.dispatchPod) {
          throw new Error('dispatch_pod is not enabled in this session context.');
        }
        const missionTitle = String(parsedArgs.missionTitle || '').trim();
        const goal = String(parsedArgs.goal || '').trim();
        if (!missionTitle || !goal) {
          throw new Error('missionTitle and goal are required for dispatch_pod');
        }
        const rawMode = String(parsedArgs.mode || 'dark-factory').trim();
        const mode =
          rawMode === 'debby' || rawMode === 'kurzgesagt' || rawMode === 'nz-tradies'
            ? rawMode
            : 'dark-factory';
        const stages = String(parsedArgs.stages || '3-stage') === '2-stage' ? '2-stage' : '3-stage';
        const prioRaw = String(parsedArgs.priority || 'high');
        const priority: 'low' | 'normal' | 'high' | 'critical' =
          prioRaw === 'low' || prioRaw === 'normal' || prioRaw === 'high' || prioRaw === 'critical'
            ? prioRaw
            : 'high';
        const res = await ctx.dispatchPod({
          missionTitle,
          goal,
          mode,
          stages,
          cwd: typeof parsedArgs.cwd === 'string' && parsedArgs.cwd.trim() ? parsedArgs.cwd.trim() : undefined,
          repo: typeof parsedArgs.repo === 'string' && parsedArgs.repo.trim() ? parsedArgs.repo.trim() : undefined,
          specialist:
            typeof parsedArgs.specialist === 'string' && parsedArgs.specialist.trim()
              ? parsedArgs.specialist.trim()
              : undefined,
          stagesPlan: Array.isArray(parsedArgs.stagesPlan)
            ? (parsedArgs.stagesPlan as Array<string | { specialist: string; stageGoal?: string; ownedPaths?: string[]; handoffContract?: string }>)
            : undefined,
          allowWorktreeReference: parsedArgs.allowWorktreeReference === true,
          priority,
        });
        output = JSON.stringify({ ok: true, ...res }, null, 2);
        break;
      }
      case 'promote_pod': {
        if (!ctx.promotePod) {
          throw new Error('promote_pod is not enabled in this session context.');
        }
        const podId = String(parsedArgs.podId || '').trim();
        if (!podId) {
          throw new Error('podId is required for promote_pod');
        }
        const res = await ctx.promotePod({
          podId,
          force: parsedArgs.force === true,
          skipBuild: parsedArgs.skipBuild === true,
          pushToMain: parsedArgs.pushToMain === true,
          autoFixOnFail: typeof parsedArgs.autoFixOnFail === 'boolean' ? parsedArgs.autoFixOnFail : undefined,
          maxAutoFixRounds: typeof parsedArgs.maxAutoFixRounds === 'number' ? parsedArgs.maxAutoFixRounds : undefined,
        });
        output = JSON.stringify(res, null, 2);
        break;
      }
      case 'create_specialist': {
        const id = String(parsedArgs.id || '').trim();
        const role = String(parsedArgs.role || '').trim();
        const mode = (String(parsedArgs.mode || 'dark-factory').trim() || 'dark-factory') as SpecialistMode;
        const skills = Array.isArray(parsedArgs.skills) ? parsedArgs.skills.map(String) : [];
        const domainPolicyBullets = Array.isArray(parsedArgs.domainPolicyBullets)
          ? parsedArgs.domainPolicyBullets.map(String)
          : [];
        const verificationRubric = Array.isArray(parsedArgs.verificationRubric)
          ? parsedArgs.verificationRubric.map(String)
          : [];
        const loaded = loadSpecialistTemplates();
        const overlap = await jevCheckSpecialistOverlap(
          { id, mode, role, skills },
          loaded.templates.filter((t) => t.enabled).map((t) => ({ id: t.id, mode: t.mode, role: t.role, skills: t.skills })),
          ctx.jevOpts,
        );
        if (overlap.value === 'reuse_existing' && overlap.band === 'auto' && overlap.matchedExistingId) {
          output = JSON.stringify(
            {
              ok: true,
              action: 'reused_existing',
              specialistId: overlap.matchedExistingId,
              jevConfidence: overlap.confidence,
              jevReason: overlap.reason,
              note: `JEV 1.14 determined existing specialist "${overlap.matchedExistingId}" already covers this role (${Math.round(overlap.confidence * 100)}%). Reuse it in stagesPlan instead of duplicating.`,
            },
            null,
            2,
          );
          break;
        }
        const created = createDynamicSpecialist({
          id,
          mode,
          role,
          skills,
          domainPolicyBullets,
          verificationRubric,
          filesystemAccess: parsedArgs.filesystemAccess === 'read_only' ? 'read_only' : 'scoped_write',
          modelTier: (parsedArgs.modelTier as SpecialistModelTier) || 'worker',
          justification: typeof parsedArgs.justification === 'string' ? parsedArgs.justification : undefined,
        });
        output = JSON.stringify(
          {
            ok: true,
            action: 'created_dynamic',
            specialistId: created.template.id,
            filePath: created.filePath,
            policyPath: created.policyPath,
            resolvedModel: created.template.resolvedModel,
            writeRoots: created.template.write_roots,
            jevOverlapCheck: { value: overlap.value, confidence: overlap.confidence, reason: overlap.reason },
          },
          null,
          2,
        );
        break;
      }
      case 'learn_project_overlay': {
        const projectKey = String(parsedArgs.projectKey || '').trim();
        const specialistId = String(parsedArgs.specialistId || '').trim();
        const lesson = String(parsedArgs.lesson || '').trim();
        const res = upsertSpecialistProjectOverlay(projectKey, specialistId, lesson);
        output = JSON.stringify(res, null, 2);
        break;
      }
      case 'grant_pod_permission': {
        const podId = String(parsedArgs.podId || '').trim();
        const reason = String(parsedArgs.reason || '').trim();
        const addReadRoots = Array.isArray(parsedArgs.addReadRoots) ? parsedArgs.addReadRoots.map(String) : [];
        const addAllowedTools = Array.isArray(parsedArgs.addAllowedTools) ? parsedArgs.addAllowedTools.map(String) : [];
        const extraToolRounds = typeof parsedArgs.extraToolRounds === 'number' ? parsedArgs.extraToolRounds : undefined;
        const res = grantPodPermission({ podId, addReadRoots, addAllowedTools, extraToolRounds, reason });
        try {
          appendPodContextPacket(podId, {
            stageOrder: 0,
            stageId: 'permission_grant',
            fromSpecialist: 'THEIA Coordinator',
            toSpecialist: 'Pod Team',
            kind: 'permission',
            status: res.rejected.length > 0 ? 'warn' : 'ok',
            summary: `Granted pod-scoped permissions: read_roots=[${res.grant.addReadRoots.join(', ') || 'none'}], tools=[${res.grant.addAllowedTools.join(', ') || 'none'}], maxToolRounds=${res.grant.maxToolRounds ?? 'default'}`,
            filesChanged: [],
            ownedPaths: [],
            decisionsMade: [{ decision: 'Granted bounded pod permission extension', why: reason }],
            openRisks: res.rejected.length > 0 ? [`Rejected unsafe escalation items: ${res.rejected.join(', ')}`] : [],
            nextInstructions: 'Resume stage execution within granted pod bounds.',
          });
        } catch {
          // non-fatal
        }
        output = JSON.stringify(res, null, 2);
        break;
      }
      case 'consult_researcher': {
        if (!ctx.consultResearcher) {
          throw new Error('consult_researcher is not enabled in this session context.');
        }
        const tierRaw = String(parsedArgs.tier || 'value').trim().toLowerCase();
        const tier: 'value' | 'deep' = tierRaw === 'deep' ? 'deep' : 'value';
        const question = String(parsedArgs.question || '').trim();
        if (!question) {
          throw new Error('question is required for consult_researcher');
        }
        const vaultContext =
          typeof parsedArgs.vault_context === 'string' && parsedArgs.vault_context.trim()
            ? parsedArgs.vault_context.trim().slice(0, 8000)
            : undefined;
        const consulted = await ctx.consultResearcher({ tier, question, vaultContext });
        output = truncateText(
          JSON.stringify(
            {
              ok: true,
              tier: consulted.tier,
              model: consulted.model,
              latencyMs: consulted.latencyMs,
              costUsd: consulted.costUsd,
              answer: consulted.answer,
            },
            null,
            2,
          ),
          12_000,
        );
        break;
      }
      case 'update_plan_steps': {
        const rawSteps = Array.isArray(parsedArgs.steps) ? parsedArgs.steps : [];
        const targetKey = typeof parsedArgs.session_key === 'string' && parsedArgs.session_key.trim()
          ? parsedArgs.session_key.trim()
          : ctx.sessionKey || 'agent:main:main';
        const receipt = setPlanSteps(
          targetKey,
          rawSteps as Array<{ title?: unknown; status?: unknown }>,
        );
        output = JSON.stringify({ ok: true, checklist: receipt }, null, 2);
        break;
      }
      case 'start_self_edit_run': {
        const goal = String(parsedArgs.goal || '').trim();
        const targetFiles = Array.isArray(parsedArgs.target_files)
          ? parsedArgs.target_files.map((x) => String(x).trim()).filter(Boolean)
          : undefined;
        const specialistId = typeof parsedArgs.specialist_id === 'string' ? parsedArgs.specialist_id.trim() : undefined;
        const run = await createSelfEditRun({ goal, targetFiles, specialistId });
        output = JSON.stringify({ ok: true, run }, null, 2);
        break;
      }
      case 'verify_self_edit_run': {
        const runId = String(parsedArgs.run_id || '').trim();
        const testPattern = typeof parsedArgs.test_pattern === 'string' ? parsedArgs.test_pattern.trim() : undefined;
        const run = await verifySelfEditRun(runId, { testPattern });
        output = JSON.stringify({ ok: true, run }, null, 2);
        break;
      }
      case 'get_factory_traces': {
        const budget = getSpendBudgetStatus();
        const dlq = listDeadLetters();
        const sec = getSecurityStatus();
        let usageSummary: Record<string, unknown> = {};
        try {
          const usagePath = path.join(process.env.ALETHEIA_NERVE_DATA_DIR || '/srv/aletheia/data/nerve', 'usage.json');
          if (fs.existsSync(usagePath)) {
            const raw = JSON.parse(fs.readFileSync(usagePath, 'utf-8')) as Record<string, unknown>;
            usageSummary = {
              totalCostUsd: raw.totalCost ?? 0,
              totalInputTokens: raw.totalInput ?? 0,
              totalOutputTokens: raw.totalOutput ?? 0,
              totalReasoningTokens: raw.totalReasoning ?? 0,
              totalTurns: raw.totalMessages ?? 0,
            };
          }
        } catch {
          usageSummary = {};
        }
        output = JSON.stringify(
          {
            ok: true,
            budget,
            dlqActiveCount: dlq.activeCount,
            securityLevel: sec.securityLevel,
            usage: usageSummary,
          },
          null,
          2,
        );
        break;
      }
      case 'get_context_status': {
        const sec = getSecurityStatus();
        const leases = listWriterLeases();
        output = JSON.stringify(
          {
            ok: true,
            securityLevel: sec.securityLevel,
            shellEnabled: sec.shellEnabled,
            activeWriterLeases: leases.activeCount,
            uptimeSec: Math.round(process.uptime()),
          },
          null,
          2,
        );
        break;
      }
      case 'ask_jev_file': {
        const filePath = String(parsedArgs.path || '').trim();
        const modeRaw = String(parsedArgs.mode || 'bool').trim().toLowerCase();
        const question = String(parsedArgs.question || '').trim();
        if (!filePath || !question) {
          throw new Error('path and question are required for ask_jev_file');
        }
        let outcome;
        if (modeRaw === 'choice') {
          const choices = Array.isArray(parsedArgs.choices)
            ? parsedArgs.choices.map((c) => String(c).trim()).filter(Boolean)
            : [];
          if (choices.length === 0) {
            throw new Error('choices array is required when mode="choice"');
          }
          outcome = await jevReadFile(filePath, { mode: 'choice', question, choices }, ctx.jevOpts);
        } else if (modeRaw === 'score') {
          const rawFactors = Array.isArray(parsedArgs.factors) ? parsedArgs.factors : [];
          const factors: JevScoreFactor[] = rawFactors
            .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
            .map((f) => ({
              name: String(f.name || '').trim(),
              weight: Number(f.weight ?? 1),
              ...(typeof f.description === 'string' ? { description: f.description } : {}),
            }))
            .filter((f) => f.name.length > 0);
          if (factors.length === 0) {
            throw new Error('factors array is required when mode="score"');
          }
          outcome = await jevReadFile(filePath, { mode: 'score', question, factors }, ctx.jevOpts);
        } else {
          outcome = await jevReadFile(filePath, { mode: 'bool', question }, ctx.jevOpts);
        }
        output = JSON.stringify(outcome, null, 2);
        break;
      }
      case 'self_compact': {
        if (!ctx.selfCompact) {
          throw new Error('self_compact is not enabled in this session context.');
        }
        const rawNote = parsedArgs.note_to_self;
        if (typeof rawNote !== 'string' || rawNote.trim().length === 0) {
          throw new Error('note_to_self must be a non-empty string (1..12000 chars).');
        }
        if (rawNote.length > 12_000) {
          throw new Error(`note_to_self exceeds 12000 chars (got ${rawNote.length}).`);
        }
        const compacted = await ctx.selfCompact({ noteToSelf: rawNote });
        output = JSON.stringify(
          {
            ok: true,
            cycle: compacted.cycle,
            lastCompactedAt: compacted.lastCompactedAt,
            trimmedMessages: compacted.trimmedMessages,
            beforeTokens: compacted.beforeTokens,
            afterTokens: compacted.afterTokens,
            note_to_self_chars: compacted.noteToSelf.length,
            gauge: compacted.gauge,
          },
          null,
          2,
        );
        break;
      }
      case 'emit_stop_briefing': {
        const checkDisk = parsedArgs.checkDisk === true;
        const envelopeInput =
          parsedArgs.envelope && typeof parsedArgs.envelope === 'object'
            ? parsedArgs.envelope
            : {
                runId: parsedArgs.runId ?? ctx.runId,
                taskTitle: parsedArgs.taskTitle,
                status: parsedArgs.status,
                summary: parsedArgs.summary,
                artifacts: parsedArgs.artifacts,
                receipts: parsedArgs.receipts,
                findings: parsedArgs.findings ?? [],
                risks: parsedArgs.risks ?? [],
                decisions: parsedArgs.decisions ?? [],
                ...(parsedArgs.visualArtifact ? { visualArtifact: parsedArgs.visualArtifact } : {}),
              };
        const staged = createStopBriefing(
          envelopeInput,
          { sessionKey: ctx.sessionKey, source: 'talk' },
          { checkDisk },
        );
        if (!staged.ok) {
          return {
            name,
            ok: false,
            durationMs: Date.now() - started,
            output: JSON.stringify(
              {
                ok: false,
                error: 'WorkerEnvelope validation failed (L0 gate)',
                violations: staged.violations,
              },
              null,
              2,
            ),
          };
        }
        output = JSON.stringify(
          {
            ok: true,
            briefingId: staged.briefing.id,
            runId: staged.briefing.envelope.runId,
            status: staged.briefing.envelope.status,
            lifecycle: staged.briefing.lifecycle,
            pendingCount: staged.pendingCount,
          },
          null,
          2,
        );
        break;
      }
      case 'todo_list': {
        const includeCompleted = parsedArgs.includeCompleted === true;
        const rawPriority = typeof parsedArgs.priority === 'string' ? parsedArgs.priority : undefined;
        const priority =
          rawPriority === 'low' || rawPriority === 'medium' || rawPriority === 'high'
            ? rawPriority
            : undefined;
        const res = listTodos({ includeCompleted, priority });
        output = JSON.stringify({ ok: true, ...res }, null, 2);
        break;
      }
      case 'todo_add': {
        const title = typeof parsedArgs.title === 'string' ? parsedArgs.title.trim() : '';
        if (!title) throw new Error('title is required for todo_add');
        const item = addTodo({
          title,
          priority: typeof parsedArgs.priority === 'string' ? parsedArgs.priority : undefined,
          dueDate: typeof parsedArgs.dueDate === 'string' ? parsedArgs.dueDate : undefined,
          notes: typeof parsedArgs.notes === 'string' ? parsedArgs.notes : undefined,
        });
        output = JSON.stringify({ ok: true, item }, null, 2);
        break;
      }
      case 'todo_complete': {
        const target =
          (typeof parsedArgs.id === 'string' && parsedArgs.id.trim()) ||
          (typeof parsedArgs.title === 'string' && parsedArgs.title.trim()) ||
          '';
        if (!target) throw new Error('id or title is required for todo_complete');
        const completed = parsedArgs.completed !== false;
        const item = completeTodoByIdOrTitle(target, completed);
        if (!item) {
          return {
            name,
            ok: false,
            durationMs: Date.now() - started,
            output: JSON.stringify({ ok: false, error: `No matching todo found for "${target}"` }),
          };
        }
        output = JSON.stringify({ ok: true, item }, null, 2);
        break;
      }
      case 'journal_log': {
        const rawText = typeof parsedArgs.rawText === 'string' ? parsedArgs.rawText.trim() : '';
        const content = typeof parsedArgs.content === 'string' ? parsedArgs.content.trim() : '';
        if (!rawText && !content) {
          throw new Error('rawText or content is required for journal_log');
        }
        const entry = await createJournalEntry({
          ...(rawText ? { rawText } : {}),
          ...(typeof parsedArgs.title === 'string' ? { title: parsedArgs.title } : {}),
          ...(content ? { content } : {}),
          ...(Array.isArray(parsedArgs.tags) ? { tags: parsedArgs.tags.map(String) } : {}),
          ...(typeof parsedArgs.mood === 'string' ? { mood: parsedArgs.mood } : {}),
          ...(Array.isArray(parsedArgs.actionItems)
            ? { actionItems: parsedArgs.actionItems.map(String) }
            : {}),
        });
        output = JSON.stringify(
          {
            ok: true,
            entry: {
              id: entry.id,
              dateKey: entry.dateKey,
              timeLabel: entry.timeLabel,
              title: entry.title,
              tags: entry.tags,
              mood: entry.mood,
              actionItems: entry.actionItems,
              vaultRelativePath: entry.vaultRelativePath,
              structuredByModel: entry.structuredByModel,
            },
          },
          null,
          2,
        );
        break;
      }
      case 'journal_recent': {
        const rawLimit = Number(parsedArgs.limit ?? 5);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(25, Math.floor(rawLimit)) : 5;
        const dateKey = typeof parsedArgs.date === 'string' ? parsedArgs.date.trim() : undefined;
        const res = listJournalEntries({ limit, dateKey });
        output = JSON.stringify({ ok: true, ...res }, null, 2);
        break;
      }
      case 'morning_brief': {
        const shouldRefresh = parsedArgs.refresh === true;
        const dateKey = typeof parsedArgs.date === 'string' && parsedArgs.date.trim()
          ? parsedArgs.date.trim()
          : undefined;
        const res = shouldRefresh
          ? await refreshMorningBrief({ notify: false, date: dateKey })
          : readMorningBrief({ date: dateKey });
        output = JSON.stringify({ ok: true, available: res.available, brief: res.brief }, null, 2);
        break;
      }
      case 'notify_phone': {
        const message = typeof parsedArgs.message === 'string' ? parsedArgs.message.trim() : '';
        if (!message) {
          throw new Error('message is required for notify_phone');
        }
        const title =
          typeof parsedArgs.title === 'string' && parsedArgs.title.trim()
            ? parsedArgs.title.trim()
            : 'THEIA Alert';
        const priority = typeof parsedArgs.priority === 'string' ? parsedArgs.priority : 'default';
        const tags = Array.isArray(parsedArgs.tags)
          ? parsedArgs.tags.map(String)
          : typeof parsedArgs.tags === 'string'
            ? parsedArgs.tags
            : ['bell', 'aletheia'];
        const clickUrl =
          typeof parsedArgs.clickUrl === 'string' && parsedArgs.clickUrl.trim()
            ? parsedArgs.clickUrl.trim()
            : undefined;
        const res = await sendPhoneNotification({
          title,
          message,
          priority,
          tags,
          clickUrl,
        });
        output = JSON.stringify(res, null, 2);
        break;
      }
      case 'list_sources': {
        output = JSON.stringify(await listReaderSources({
          query: typeof parsedArgs.query === 'string' ? parsedArgs.query.trim().slice(0, 200) : undefined,
          oldestFirst: parsedArgs.order === 'oldest',
          limit: Math.min(12, Math.max(1, Math.floor(Number(parsedArgs.limit) || 6))),
        }));
        break;
      }
      case 'search_vault': {
        const query = typeof parsedArgs.query === 'string' ? parsedArgs.query.trim().slice(0, 200) : '';
        if (!query) throw new Error('search_vault requires title or topic keywords');
        const limit = Math.min(12, Math.max(1, Math.floor(Number(parsedArgs.limit) || 6)));
        let notes = await searchReaderVault(query, limit);
        if (effectiveCtx.specialist) {
          const spec = effectiveCtx.specialist;
          notes = notes.filter((note) => canSpecialistAccessRoot(spec, note.vault_path, 'read').allowed);
        }
        output = JSON.stringify({ notes });
        break;
      }
      case 'read_vault_note': {
        const vaultPath = String(parsedArgs.vault_path || parsedArgs.path || '').trim();
        if (!vaultPath) throw new Error('read_vault_note requires vault_path');
        if (effectiveCtx.specialist) {
          const rootCheck = canSpecialistAccessRoot(effectiveCtx.specialist, vaultPath, 'read');
          if (!rootCheck.allowed) {
            return {
              name,
              ok: false,
              durationMs: Date.now() - started,
              output: JSON.stringify({
                ok: false,
                blocked: true,
                code: 'SPECIALIST_ROOT_DENIED',
                specialistId: effectiveCtx.specialist.id,
                vault_path: vaultPath,
                bail_out_required: true,
                error: rootCheck.reason,
              }),
            };
          }
        }
        const isScopedProjectMode = Boolean(effectiveCtx.projectMode && effectiveCtx.projectMode !== 'operator');
        const readRoots = effectiveCtx.vaultReadRoots !== undefined
          ? effectiveCtx.vaultReadRoots
          : effectiveCtx.specialist
            ? effectiveCtx.specialist.read_roots
            : isScopedProjectMode
              ? []
              : undefined;
        const blockDoNotProject = Boolean(effectiveCtx.publicOnly || isScopedProjectMode);
        const note = await readBoundedVaultNote({
          vaultPath,
          section: typeof parsedArgs.section === 'string' ? parsedArgs.section : undefined,
          offset: typeof parsedArgs.offset === 'number' ? parsedArgs.offset : undefined,
          maxChars: typeof parsedArgs.max_chars === 'number' ? parsedArgs.max_chars : undefined,
          readRoots,
          blockDoNotProject,
        });
        output = JSON.stringify({ ok: true, ...note });
        break;
      }
      case 'open_source': {
        const built = buildOpenSourceDirective(parsedArgs, effectiveCtx.runId);
        if (!built.ok) {
          return {
            name,
            ok: false,
            durationMs: Date.now() - started,
            output: JSON.stringify({ ok: false, error: built.error }),
          };
        }
        const directive = built.directive;
        if (!effectiveCtx.emitReaderDirective) throw new Error('No interactive Reader is attached to this turn');
        let notePreview: {
          title: string;
          vault_path: string;
          headings: Array<{ level: number; text: string }>;
          excerpt: string;
          total_chars: number;
          has_more: boolean;
          next_offset: number | null;
        } | undefined;
        if (directive.sourceType === 'pdf' || directive.sourceType === 'markdown') {
          const file = await getReaderDocument(directive.sourceId);
          if (!file) throw new Error('Uploaded source not found; use list_sources for valid file IDs');
          directive.sourceType = file.kind;
        } else if (directive.sourceType === 'obsidian_note' && directive.vaultPath) {
          const isScopedProjectMode = Boolean(effectiveCtx.projectMode && effectiveCtx.projectMode !== 'operator');
          const readRoots = effectiveCtx.vaultReadRoots !== undefined
            ? effectiveCtx.vaultReadRoots
            : isScopedProjectMode
              ? []
              : undefined;
          const blockDoNotProject = Boolean(effectiveCtx.publicOnly || isScopedProjectMode);
          const bounded = await readBoundedVaultNote({
            vaultPath: directive.vaultPath,
            maxChars: 1500,
            readRoots,
            blockDoNotProject,
          });
          const relPosix = bounded.vault_path;
          directive.vaultPath = relPosix;
          directive.sourceId = `vault:${relPosix}`;
          directive.url = `/api/aletheia/reader/vault?path=${encodeURIComponent(relPosix)}`;
          notePreview = {
            title: bounded.title,
            vault_path: bounded.vault_path,
            headings: bounded.headings,
            excerpt: bounded.excerpt,
            total_chars: bounded.note_total_chars,
            has_more: bounded.has_more,
            next_offset: bounded.next_offset,
          };
        }
        effectiveCtx.emitReaderDirective(directive);
        output = JSON.stringify({ ok: true, emitted: true, directive, ...(notePreview ? { note: notePreview } : {}) });
        break;
      }
      case 'highlight_passage': {
        const built = buildHighlightPassageDirective(parsedArgs, effectiveCtx.runId);
        if (!built.ok) {
          return {
            name,
            ok: false,
            durationMs: Date.now() - started,
            output: JSON.stringify({ ok: false, error: built.error }),
          };
        }
        effectiveCtx.emitReaderDirective?.(built.directive);
        output = JSON.stringify({ ok: true, emitted: true, directive: built.directive }, null, 2);
        break;
      }
      case 'zoom_to_region': {
        const built = buildZoomToRegionDirective(parsedArgs, effectiveCtx.runId);
        if (!built.ok) {
          return {
            name,
            ok: false,
            durationMs: Date.now() - started,
            output: JSON.stringify({ ok: false, error: built.error }),
          };
        }
        effectiveCtx.emitReaderDirective?.(built.directive);
        output = JSON.stringify({ ok: true, emitted: true, directive: built.directive }, null, 2);
        break;
      }
      case 'show_widget_card': {
        const built = buildShowWidgetCardDirective(parsedArgs, effectiveCtx.runId);
        if (!built.ok) {
          return {
            name,
            ok: false,
            durationMs: Date.now() - started,
            output: JSON.stringify({ ok: false, error: built.error }),
          };
        }
        effectiveCtx.emitReaderDirective?.(built.directive);
        output = JSON.stringify({ ok: true, emitted: true, directive: built.directive }, null, 2);
        break;
      }
      case 'suggest_next_inquiries': {
        const built = buildSuggestNextInquiriesDirective(parsedArgs, effectiveCtx.runId);
        if (!built.ok) {
          return {
            name,
            ok: false,
            durationMs: Date.now() - started,
            output: JSON.stringify({ ok: false, error: built.error }),
          };
        }
        effectiveCtx.emitReaderDirective?.(built.directive);
        output = JSON.stringify({ ok: true, emitted: true, directive: built.directive }, null, 2);
        break;
      }
      case 'memory_save': {
        const kindRaw = String(parsedArgs.kind || '').trim().toLowerCase();
        if (
          kindRaw !== 'profile' &&
          kindRaw !== 'preference' &&
          kindRaw !== 'project' &&
          kindRaw !== 'episode'
        ) {
          throw new Error('memory_save requires kind in {profile, preference, project, episode}.');
        }
        const receipt = await saveFounderMemory({
          kind: kindRaw,
          fact: String(parsedArgs.fact || ''),
          project_slug: typeof parsedArgs.project_slug === 'string' ? parsedArgs.project_slug : undefined,
          supersedes: typeof parsedArgs.supersedes === 'string' ? parsedArgs.supersedes : undefined,
          do_not_project: typeof parsedArgs.do_not_project === 'boolean' ? parsedArgs.do_not_project : undefined,
          source_session: effectiveCtx.sessionKey,
          confidence: 1.0,
          editorial_state: 'CONFIRMED',
        });
        output = JSON.stringify(receipt, null, 2);
        break;
      }
      case 'impact_check': {
        const res = runImpactCheckTool({
          file: String(parsedArgs.file || parsedArgs.path || ''),
          symbol: typeof parsedArgs.symbol === 'string' ? parsedArgs.symbol : undefined,
        });
        output = JSON.stringify(res, null, 2);
        break;
      }
      case 'ask_jev_glob': {
        const root = String(parsedArgs.root || '').trim();
        const question = String(parsedArgs.question || '').trim();
        if (!root || !question) {
          throw new Error('root and question are required for ask_jev_glob');
        }
        const res = await jevGlobFanOut(
          {
            root,
            glob: typeof parsedArgs.glob === 'string' ? parsedArgs.glob : undefined,
            question,
            maxFiles: typeof parsedArgs.max_files === 'number' ? parsedArgs.max_files : undefined,
            topK: typeof parsedArgs.top_k === 'number' ? parsedArgs.top_k : undefined,
            minProb: typeof parsedArgs.min_prob === 'number' ? parsedArgs.min_prob : undefined,
          },
          ctx.jevOpts,
        );
        output = JSON.stringify(res, null, 2);
        break;
      }
      case 'jev_filter_files': {
        const root = String(parsedArgs.root || '').trim();
        const predicate = String(parsedArgs.predicate || '').trim();
        if (!root || !predicate) {
          throw new Error('root and predicate are required for jev_filter_files');
        }
        const paths = Array.isArray(parsedArgs.paths)
          ? parsedArgs.paths.map((p) => String(p).trim()).filter(Boolean)
          : undefined;
        const res = await jevFilterFiles(
          {
            root,
            glob: typeof parsedArgs.glob === 'string' ? parsedArgs.glob : undefined,
            paths,
            predicate,
            maxFiles: typeof parsedArgs.max_files === 'number' ? parsedArgs.max_files : undefined,
            minProb: typeof parsedArgs.min_prob === 'number' ? parsedArgs.min_prob : undefined,
          },
          ctx.jevOpts,
        );
        output = JSON.stringify(res, null, 2);
        break;
      }
      case 'jev_classify_batch': {
        const root = String(parsedArgs.root || '').trim();
        const question = String(parsedArgs.question || '').trim();
        const rawLabels = parsedArgs.labels && typeof parsedArgs.labels === 'object' && !Array.isArray(parsedArgs.labels)
          ? (parsedArgs.labels as Record<string, unknown>)
          : null;
        if (!root || !question || !rawLabels) {
          throw new Error('root, question, and labels object are required for jev_classify_batch');
        }
        const labels: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawLabels)) {
          if (k.trim() && typeof v === 'string' && v.trim()) labels[k.trim()] = v.trim();
        }
        const paths = Array.isArray(parsedArgs.paths)
          ? parsedArgs.paths.map((p) => String(p).trim()).filter(Boolean)
          : undefined;
        const res = await jevClassifyBatch(
          {
            root,
            glob: typeof parsedArgs.glob === 'string' ? parsedArgs.glob : undefined,
            paths,
            question,
            labels,
            maxFiles: typeof parsedArgs.max_files === 'number' ? parsedArgs.max_files : undefined,
          },
          ctx.jevOpts,
        );
        output = JSON.stringify(res, null, 2);
        break;
      }
      case 'graphify_repo': {
        const action = String(parsedArgs.action || 'list_repos').trim().toLowerCase();
        if (action === 'list_repos') {
          output = JSON.stringify(listExternalRepos(), null, 2);
        } else if (action === 'clone') {
          const slug = String(parsedArgs.slug || '').trim();
          output = JSON.stringify(await cloneExternalRepo(slug), null, 2);
        } else if (action === 'index') {
          const repo = String(parsedArgs.repo || '').trim();
          output = JSON.stringify(await graphifyIndexRepo(repo), null, 2);
        } else if (action === 'report') {
          const repo = String(parsedArgs.repo || '').trim();
          output = JSON.stringify(graphifyReportRepo(repo), null, 2);
        } else if (action === 'query') {
          const repo = String(parsedArgs.repo || '').trim();
          const query = String(parsedArgs.query || '').trim();
          output = JSON.stringify(
            await graphifyQueryRepo(repo, query, {
              budget: typeof parsedArgs.budget === 'number' ? parsedArgs.budget : undefined,
            }),
            null,
            2,
          );
        } else if (action === 'path') {
          const repo = String(parsedArgs.repo || '').trim();
          const fromNode = String(parsedArgs.from_node || '').trim();
          const toNode = String(parsedArgs.to_node || '').trim();
          output = JSON.stringify(await graphifyPathRepo(repo, fromNode, toNode), null, 2);
        } else {
          throw new Error(`Unsupported graphify_repo action: ${action}`);
        }
        break;
      }
      case 'ctx_search': {
        const obsId = typeof parsedArgs.observation_id === 'string' ? parsedArgs.observation_id.trim() : '';
        const query = typeof parsedArgs.query === 'string' ? parsedArgs.query.trim() : '';
        if (obsId && !query) {
          const restored = restoreMaskedObservation(obsId);
          output = restored
            ? JSON.stringify({
                ok: true,
                observation_id: obsId,
                bytes: Buffer.byteLength(restored, 'utf8'),
                excerpt: truncateText(restored, 6000),
              }, null, 2)
            : JSON.stringify({ ok: false, error: `Masked observation '${obsId}' not found.` });
        } else {
          if (!query) {
            throw new Error('query or observation_id is required for ctx_search');
          }
          const res = searchMaskedObservations(query, {
            tool: typeof parsedArgs.tool === 'string' ? parsedArgs.tool.trim() : undefined,
            limit: typeof parsedArgs.limit === 'number' ? parsedArgs.limit : undefined,
          });
          output = JSON.stringify(res, null, 2);
        }
        break;
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
    const L5_CAPPED_READ_TOOLS = new Set([
      'fetch_url',
      'web_search',
      'ingest_media',
      'consult_researcher',
      'ask_jev_file',
    ]);
    if (getSecurityLevel() === 'L5_NO_BASH' && L5_CAPPED_READ_TOOLS.has(name)) {
      output = capOutputBytes(output, L5_READ_OUTPUT_CAP_BYTES);
    }
    return { name, ok: true, durationMs: Date.now() - started, output };
  } catch (err) {
    if (err instanceof ToolDisabledL5Error) {
      return {
        name,
        ok: false,
        durationMs: Date.now() - started,
        output: JSON.stringify({
          ok: false,
          tool: name,
          statusCode: err.statusCode,
          code: err.code,
          error: err.message,
        }),
      };
    }
    if (err instanceof WriterLeaseConflictError) {
      return {
        name,
        ok: false,
        durationMs: Date.now() - started,
        output: JSON.stringify({
          ok: false,
          tool: name,
          statusCode: err.statusCode,
          code: err.code,
          conflict: err.conflict,
          error: err.message,
        }),
      };
    }
    return {
      name,
      ok: false,
      durationMs: Date.now() - started,
      output: JSON.stringify({
        ok: false,
        tool: name,
        error: err instanceof Error ? err.message : String(err),
      }),
    };
  }
}
