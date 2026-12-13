import fs from 'node:fs';
import path from 'node:path';

export interface PodPlanStageInput {
  stage_id?: string;
  stage_order?: number;
  specialist_id?: string;
  title?: string;
  role?: string;
  depends_on?: string[];
  owned_paths?: string[];
  handoff_contract?: string;
}

export interface PodPlanGateItem {
  text: string;
  checked: boolean;
}

export interface PodPlanRecord {
  exists: boolean;
  podId: string;
  path: string;
  content: string;
  updatedAt: number;
  gates: {
    total: number;
    checked: number;
    items: PodPlanGateItem[];
  };
}

const DEFAULT_ARTIFACTS_ROOT = '/srv/aletheia/data/kanban-artifacts';
const SAFE_POD_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;

export function resolveKanbanArtifactsRoot(): string {
  return process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR?.trim() || DEFAULT_ARTIFACTS_ROOT;
}

export function sanitizePodId(podId: string): string {
  const trimmed = String(podId || '').trim();
  if (!SAFE_POD_ID_RE.test(trimmed)) {
    throw new Error(`Invalid podId "${trimmed}": expected 3-80 [a-zA-Z0-9_-] chars`);
  }
  return trimmed;
}

export function podPlanFilePath(podId: string): string {
  const safe = sanitizePodId(podId);
  return path.join(resolveKanbanArtifactsRoot(), safe, 'plan.md');
}

export function parsePlanCheckboxes(markdown: string): {
  total: number;
  checked: number;
  items: PodPlanGateItem[];
} {
  const items: PodPlanGateItem[] = [];
  for (const rawLine of String(markdown || '').split(/\r?\n/)) {
    const match = rawLine.match(/^\s*-\s*\[([ xX])\]\s+(.+?)\s*$/);
    if (!match) continue;
    items.push({
      checked: match[1].toLowerCase() === 'x',
      text: match[2].trim(),
    });
  }
  const checked = items.filter((i) => i.checked).length;
  return { total: items.length, checked, items };
}

export function buildPodPlanMarkdown(input: {
  podId: string;
  missionTitle: string;
  goal: string;
  mode: string;
  teamId: string;
  stages: PodPlanStageInput[];
  createdAtIso?: string;
  worktreeDir?: string;
  artifactDir?: string;
  needsFreshDocs?: boolean;
}): string {
  const createdAt = input.createdAtIso || new Date().toISOString();
  const sortedStages = [...input.stages].sort((a, b) => (a.stage_order ?? 99) - (b.stage_order ?? 99));
  const stageLines = sortedStages.map(
    (s, idx) => `- [ ] Stage ${s.stage_order ?? idx + 1} (${s.specialist_id || s.role || 'worker'}): ${s.title || s.stage_id || 'Execute stage'}`,
  );

  // Build auto-generated Mermaid stage-flow graph (F36)
  const mermaidNodes: string[] = ['    Coord["THEIA Coordinator"]'];
  const mermaidEdges: string[] = [];
  let prevNode = 'Coord';
  for (let i = 0; i < sortedStages.length; i += 1) {
    const s = sortedStages[i]!;
    const order = s.stage_order ?? i + 1;
    const specLabel = (s.specialist_id || s.role || 'worker').replace(/"/g, "'");
    const nodeId = `S${order}`;
    mermaidNodes.push(`    ${nodeId}["Stage ${order}: ${specLabel}"]`);
    if (i === 0) {
      mermaidEdges.push(`    ${prevNode} -->|"brief + plan.md"| ${nodeId}`);
    } else {
      const gateId = `G${order - 1}`;
      mermaidNodes.push(`    ${gateId}["JEV 1.14 Handoff Gate"]`);
      mermaidEdges.push(`    ${prevNode} -->|"F33 packet"| ${gateId}`);
      mermaidEdges.push(`    ${gateId} -->|"ready"| ${nodeId}`);
    }
    prevNode = nodeId;
  }
  mermaidNodes.push('    GateA["Gate A Human Review (Ezra)"]');
  mermaidEdges.push(`    ${prevNode} -->|"AI_PROPOSED"| GateA`);

  const ownershipRows = sortedStages.map((s, idx) => {
    const order = s.stage_order ?? idx + 1;
    const spec = s.specialist_id || s.role || 'worker';
    const owned = s.owned_paths && s.owned_paths.length > 0 ? s.owned_paths.map((p) => `\`${p}\``).join(', ') : '_Worktree scoped_';
    const contract = s.handoff_contract ? s.handoff_contract.replace(/\|/g, '/') : '_Verified diff + Handoff Summary (Decision + Why)_';
    return `| Stage ${order} | \`${spec}\` | ${owned} | ${contract} |`;
  });

  const worktreeRoot = input.worktreeDir || `/srv/aletheia/worktrees/${input.podId}`;
  const artifactRoot = input.artifactDir || `${resolveKanbanArtifactsRoot()}/${input.podId}`;

  return [
    `# Pod Plan: ${input.missionTitle}`,
    '',
    `- **podId:** \`${input.podId}\``,
    `- **mode:** \`${input.mode}\``,
    `- **teamId:** \`${input.teamId}\``,
    `- **createdAt:** ${createdAt}`,
    '',
    '> [!IMPORTANT]',
    `> **Hard Containment & Gate A Invariant:** Every code edit, test run, and commit MUST stay strictly inside \`${worktreeRoot}\`. Artifact reports belong in \`${artifactRoot}\`. Status stays \`AI_PROPOSED\` until Gate A human approval — never auto-merge or push directly to \`origin/main\`.`,
    '',
    '> [!WARNING]',
    '> **Canonical Repo Read-Only & OOM Test Guard:** NEVER `cd` into `/srv/aletheia/external-repos/*` to edit files or commit. NEVER run unbatched full-suite `npm test` or combine all Vitest projects in one process on repos with >200 test files — run targeted single files, `test:fast`, or one `--project` at a time with `--maxWorkers=2`.',
    '',
    '## Mission',
    input.goal.trim(),
    '',
    '## Architecture & Stage Flow',
    '```mermaid',
    'flowchart LR',
    ...mermaidNodes,
    ...mermaidEdges,
    '```',
    '',
    '## Team Ownership & Handoff Matrix',
    '| Stage | Specialist | Owned Paths | Handoff Contract |',
    '|---|---|---|---|',
    ...(ownershipRows.length > 0 ? ownershipRows : ['| Stage 1 | `worker` | _Worktree scoped_ | _Verified diff + Handoff Summary_ |']),
    '',
    '## Input & Output Path Contract (Mandatory)',
    `- **Artifact Output Root (writes permitted for stage reports/plan):** \`${artifactRoot}\``,
    `- **Code Worktree Write Root (ONLY writable code directory):** \`${worktreeRoot}\``,
    '- **Canonical Repos (`/srv/aletheia/external-repos/*`):** **READ-ONLY** to pod workers.',
    '- **Read-Only Obsidian Vault:** `/srv/aletheia/vault/ALETHEIORAMA` (`Papers/`, `Debby Research/`, `Sources/`, `Journal/`)',
    '- **Read-Only Nerve Contract:** `/srv/aletheia/stack/theia-nerve`',
    '- **Worker Tools:** `read_file`, `write_file`, `list_dir`, `exec` (worktree `vitest` on PATH), `web_search`, `fetch_url`',
    '',
    '## Frontier Engineering Spec (Stage 1 MUST populate BEFORE first code edit)',
    ...(input.needsFreshDocs
      ? [
          '### 0. Fresh Documentation Check (JEV-Gated)',
          '- [ ] Run 1–2 targeted `web_search` / `fetch_url` checks on external libraries/APIs touched by this mission and record verified signatures before editing.',
          '',
        ]
      : []),
    '### 1. File-Anchored Scope & Symbols (`[NEW]` / `[MODIFY]`)',
    '- [ ] Read target files first; list exact `[NEW]` / `[MODIFY]` paths, line ranges, and symbols to change.',
    '',
    '### 2. Explicit Non-Goals & Preserved Invariants',
    '- [ ] List out-of-scope files/features that must NOT be touched, plus existing invariants/tests that must remain green (and confirm zero mission deliverables were dropped).',
    '',
    '### 3. Edge Cases, Blast Radius & Rollback',
    '- [ ] List failure modes, security/data-loss boundaries, OOM/perf guards, and rollback posture.',
    '',
    '### 4. Concrete Step-by-Step Edit Plan',
    '- [ ] Numbered `[NEW]` / `[MODIFY]` file-level edits scoped strictly inside the Code Worktree Write Root.',
    '',
    '### 5. Deterministic Verification Commands',
    '- [ ] Exact runnable commands, expected exit codes, and bounded runtimes:',
    '```bash',
    '# Stage 1 replaces with exact targeted build / typecheck / bounded vitest commands',
    '```',
    '',
    '## Hard Acceptance Gates',
    '- [ ] Plan-Before-Edit spec (Sections 1–5) populated before code edits',
    '- [ ] Primary/source evidence or code diff verified against exact paths inside assigned worktree',
    '- [ ] Canonical repo (`/srv/aletheia/external-repos/*`) untouched (`git status --porcelain` clean)',
    '- [ ] Deterministic build, typecheck, or bounded regression tests pass cleanly',
    '- [ ] Independent checker verified output with zero unapproved scope creep or dropped deliverables',
    '- [ ] Ready for Gate A human review (no auto-merge/auto-publish)',
    '',
    '## Stage Plan',
    ...(stageLines.length > 0 ? stageLines : ['- [ ] Stage 1: Execute mission brief']),
    '',
    '## Verifier & Handoff Notes',
    '_Stages update this shared artifact as work advances and post `Decision + Why` handoff packets to the Team Context Room._',
    '',
  ].join('\n');
}

export function scaffoldPodPlan(input: {
  podId: string;
  missionTitle: string;
  goal: string;
  mode: string;
  teamId: string;
  stages: PodPlanStageInput[];
  worktreeDir?: string;
  needsFreshDocs?: boolean;
}): { podId: string; planPath: string; content: string } {
  const safePodId = sanitizePodId(input.podId);
  const planPath = podPlanFilePath(safePodId);
  fs.mkdirSync(path.dirname(planPath), { recursive: true });
  const content = buildPodPlanMarkdown({
    ...input,
    podId: safePodId,
    artifactDir: path.dirname(planPath),
  });
  fs.writeFileSync(planPath, content, 'utf8');
  return { podId: safePodId, planPath, content };
}

export function readPodPlan(podId: string): PodPlanRecord | null {
  let safePodId: string;
  try {
    safePodId = sanitizePodId(podId);
  } catch {
    return null;
  }
  const filePath = podPlanFilePath(safePodId);
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath, 'utf8');
  const stat = fs.statSync(filePath);
  return {
    exists: true,
    podId: safePodId,
    path: filePath,
    content,
    updatedAt: Math.round(stat.mtimeMs),
    gates: parsePlanCheckboxes(content),
  };
}

export function listPodPlans(limit = 20): Array<{
  podId: string;
  path: string;
  title: string;
  updatedAt: number;
  gates: { total: number; checked: number };
}> {
  const root = resolveKanbanArtifactsRoot();
  if (!fs.existsSync(root)) return [];
  const entries = fs.readdirSync(root, { withFileTypes: true });
  const plans: Array<{
    podId: string;
    path: string;
    title: string;
    updatedAt: number;
    gates: { total: number; checked: number };
  }> = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || !SAFE_POD_ID_RE.test(entry.name)) continue;
    const planPath = path.join(root, entry.name, 'plan.md');
    if (!fs.existsSync(planPath)) continue;
    try {
      const content = fs.readFileSync(planPath, 'utf8');
      const stat = fs.statSync(planPath);
      const heading = content.match(/^#\s+Pod Plan:\s*(.+)$/m)?.[1]?.trim() || entry.name;
      const parsed = parsePlanCheckboxes(content);
      plans.push({
        podId: entry.name,
        path: planPath,
        title: heading,
        updatedAt: Math.round(stat.mtimeMs),
        gates: { total: parsed.total, checked: parsed.checked },
      });
    } catch {
      // ignore malformed single entry
    }
  }

  return plans.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, Math.max(1, Math.min(100, limit)));
}

function checkMatchingBox(markdown: string, linePattern: RegExp): string {
  return markdown
    .split(/\r?\n/)
    .map((line) => {
      if (/^\s*-\s*\[\s\]\s+/.test(line) && linePattern.test(line)) {
        return line.replace(/^(\s*-\s*)\[\s\](\s+)/, '$1[x]$2');
      }
      return line;
    })
    .join('\n');
}

export function markPodPlanStageVerified(
  podId: string,
  input: {
    stageOrder?: number;
    workerRole?: string;
    verified: boolean;
    canonicalClean?: boolean;
    testsPassed?: boolean;
    isReviewerStage?: boolean;
    note?: string;
  },
): PodPlanRecord | null {
  let safePodId: string;
  try {
    safePodId = sanitizePodId(podId);
  } catch {
    return null;
  }
  const filePath = podPlanFilePath(safePodId);
  if (!fs.existsSync(filePath)) return null;

  let content = fs.readFileSync(filePath, 'utf8');

  if (input.verified) {
    if (typeof input.stageOrder === 'number' && input.stageOrder >= 1) {
      content = checkMatchingBox(content, new RegExp(`\\bStage\\s+${input.stageOrder}\\b`, 'i'));
    }
    if (input.stageOrder === 1) {
      content = checkMatchingBox(content, /Primary\/source evidence or code diff verified/i);
      // Check off Plan-Before-Edit gate if Stage 1 populated any concrete lines beyond the 5 template placeholders
      const specSection = content.split('## Hard Acceptance Gates')[0] || '';
      const populatedSpec =
        specSection.includes('### 1. File-Anchored Scope') &&
        !/-\s*\[\s\]\s*Read target files first; list exact paths, line ranges, and symbols to modify\./i.test(specSection);
      if (populatedSpec) {
        content = checkMatchingBox(content, /Plan-Before-Edit spec/i);
      }
    }
    if (input.canonicalClean) {
      content = checkMatchingBox(content, /Canonical repo .* untouched/i);
    }
    if (input.testsPassed) {
      content = checkMatchingBox(content, /Deterministic build, typecheck, or (?:bounded )?regression tests pass/i);
    }
    if (input.isReviewerStage) {
      content = checkMatchingBox(content, /Independent checker verified output/i);
      content = checkMatchingBox(content, /Ready for Gate A human review/i);
    }
  }

  const stamp = new Date().toISOString();
  const statusTag = input.verified ? 'VERIFIED' : 'NEEDS_ATTENTION';
  const stageLabel = typeof input.stageOrder === 'number' ? `Stage ${input.stageOrder}` : 'Stage';
  const roleLabel = input.workerRole ? ` (${input.workerRole})` : '';
  const summaryNote = input.note ? ` — ${input.note.trim().slice(0, 180)}` : '';
  const receiptLine = `- [${stamp}] ${stageLabel}${roleLabel}: ${statusTag}${summaryNote}`;

  if (content.includes('## Verifier & Handoff Notes')) {
    content = content.trimEnd() + `\n${receiptLine}\n`;
  } else {
    content = content.trimEnd() + `\n\n## Verifier & Handoff Notes\n${receiptLine}\n`;
  }

  fs.writeFileSync(filePath, content, 'utf8');
  return readPodPlan(safePodId);
}