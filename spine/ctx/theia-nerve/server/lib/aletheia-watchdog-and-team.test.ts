import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  finalizeKanbanWorkerRun,
  resolveDarkFactoryBuildersWithJev,
  runStalePodWatchdog,
  sanitizePodOwnedPaths,
} from './aletheia-gateway.js';
import { jevValidateHandoffReadiness } from './aletheia-jev.js';
import {
  appendPodContextPacket,
  formatSharedTeamChannelForPrompt,
  podContextChannelPath,
  readPodContextChannel,
} from './pod-context-channel.js';
import {
  markPodPlanStageVerified,
  readPodPlan,
  scaffoldPodPlan,
} from './pod-plan.js';
import { getSpecialistRegistryOverview } from './aletheia-specialists.js';

describe('A1 Stale-Pod Watchdog, A2 JEV Team Composition, A3 plan.md Gate Sync, A4 Overview Prompts', () => {
  it('A1: flags stale in-progress tasks (>20m idle), reaps orphaned vitest PIDs, and spares active pods', async () => {
    const now = Date.now();
    const aborted: Array<{ id: string; note: string }> = [];
    const killed: number[] = [];

    const mockStore = {
      listTasks: async () => ({
        items: [
          {
            id: 'task-stale-1',
            title: 'Stale Sozo Stage 0',
            status: 'in-progress',
            podId: 'software-feature-pod-stale1',
            updatedAt: now - 25 * 60_000,
            run: { status: 'running', startedAt: now - 30 * 60_000 },
          },
          {
            id: 'task-active-1',
            title: 'Healthy Active Pod',
            status: 'in-progress',
            podId: 'software-feature-pod-live1',
            updatedAt: now - 2 * 60_000,
            run: { status: 'running', startedAt: now - 3 * 60_000 },
          },
        ],
      }),
      abortTask: async (id: string, note: string) => {
        aborted.push({ id, note });
      },
    } as unknown as Parameters<typeof runStalePodWatchdog>[0] extends { store?: infer S } ? S : never;

    const res = await runStalePodWatchdog({
      nowMs: now,
      staleIdleMs: 20 * 60_000,
      store: mockStore,
      listProcesses: () => [
        { pid: 4001, cmd: 'node /srv/aletheia/worktrees/software-feature-pod-stale1/node_modules/.bin/vitest run' },
        { pid: 4002, cmd: 'node /srv/aletheia/worktrees/software-feature-pod-live1/node_modules/.bin/vitest run' },
        { pid: 4003, cmd: 'node /srv/aletheia/data/kanban-artifacts/software-feature-pod-dead9/vitest.log' },
      ],
      killPid: (pid) => {
        killed.push(pid);
      },
    });

    expect(res.checkedActiveTasks).toBe(2);
    expect(res.flaggedStaleTasks).toEqual(['task-stale-1']);
    expect(aborted.map((a) => a.id)).toEqual(['task-stale-1']);
    expect(killed).toEqual([4001, 4003]);
    expect(killed).not.toContain(4002);
  });

  it('A2: composes sequential 2-writer teams via JEV fallback and validates explicit stagesPlan cap', async () => {
    const jevMock = vi.fn(async () => ({
      content: JSON.stringify({
        value: 'security-plus-ui',
        confidence: 0.91,
        reason: 'Touches both encryption core and React passphrase modal',
      }),
    }));

    const jevRes = await resolveDarkFactoryBuildersWithJev(
      'Sozo Stage 2 Encryption & Passphrase Modal',
      'Implement AES-GCM passphrase encryption and add a React modal toggle in export settings.',
      { repo: 'sozo', allowJev: true, executor: jevMock },
    );
    expect(jevRes.routedBy).toBe('jev');
    expect(jevRes.builders).toEqual(['security-engineering-specialist', 'frontend-ui-specialist']);
    expect(jevMock).toHaveBeenCalledTimes(1);

    const explicitRes = await resolveDarkFactoryBuildersWithJev(
      'Custom Structured Chain',
      'Overall mission',
      {
        stagesPlan: [
          {
            specialist: 'security-engineering-specialist',
            stageGoal: 'Replace FNV-1a with HMAC-SHA256',
            ownedPaths: ['src/lib/anonymise.ts'],
            handoffContract: 'Export typed anonymiseRecord() helper',
          },
          {
            specialist: 'backend-api-specialist',
            stageGoal: 'Wire export serializer',
            ownedPaths: ['src/lib/anonymisedExport.ts'],
          },
          {
            specialist: 'frontend-ui-specialist',
            stageGoal: 'Add export profile toggle',
            ownedPaths: ['src/components/ExportModal.tsx'],
          },
        ],
      },
    );
    expect(explicitRes.routedBy).toBe('explicit');
    expect(explicitRes.builders).toEqual([
      'security-engineering-specialist',
      'backend-api-specialist',
      'frontend-ui-specialist',
    ]);
    expect(explicitRes.stagePlans[0]!.ownedPaths).toEqual(['src/lib/anonymise.ts']);
    expect(explicitRes.stagePlans[0]!.handoffContract).toContain('anonymiseRecord');

    await expect(
      resolveDarkFactoryBuildersWithJev('Too Many Writers', 'Any goal', {
        stagesPlan: [
          'security-engineering-specialist',
          'backend-api-specialist',
          'frontend-ui-specialist',
          'harness-infra-specialist',
          'quote-spec-extractor',
        ],
      }),
    ).rejects.toThrow(/INVALID_STAGES_PLAN/);
  });

  it('F33 + JEV 1.14: persists shared team context packets, formats prompt block, and pauses on auto-band escalate', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-f33-channel-'));
    const prevEnv = process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR;
    process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR = tmpDir;
    try {
      const podId = 'software-feature-pod-f33test';
      appendPodContextPacket(podId, {
        stageOrder: 0,
        stageId: 'coordinator',
        fromSpecialist: 'THEIA Coordinator',
        toSpecialist: 'security-engineering-specialist',
        kind: 'brief',
        status: 'ok',
        summary: 'Stage 1 owns anonymise.ts; Stage 2 owns ExportModal.tsx',
        filesChanged: [],
        ownedPaths: ['src/lib/anonymise.ts', 'src/components/ExportModal.tsx'],
        decisionsMade: ['Use HMAC-SHA256'],
        openRisks: [],
        nextInstructions: 'Complete Stage 1 and hand off cleanly.',
      });

      const gate = await jevValidateHandoffReadiness(
        {
          missionTitle: 'Sozo Stage 1',
          stageGoal: 'Replace FNV-1a with HMAC-SHA256',
          stageOutput: 'Completed HMAC-SHA256 implementation and red-team tests.',
          filesChanged: ['src/lib/anonymise.ts'],
          nextSpecialist: 'frontend-ui-specialist',
        },
        {
          executor: async () => ({
            content: JSON.stringify({
              value: 'ready',
              confidence: 0.95,
              reason: 'All files and tests match stageGoal',
            }),
          }),
        },
      );
      expect(gate.value).toBe('ready');
      expect(gate.band).toBe('auto');

      // Test auto-band escalate blocks downstream launch in finalizeKanbanWorkerRun
      let downstreamLaunched = false;
      const aborted: string[] = [];
      const mockStore = {
        getTask: async (id: string) => ({
          id,
          title: 'Stage 1 Security',
          status: 'in-progress',
          podId,
          stageId: 'stage_1',
          stageOrder: 1,
          labels: ['dark-factory', 'security-engineering-specialist'],
          description: 'Replace FNV-1a',
        }),
        completeRun: async () => {},
        listTasks: async () => ({
          items: [
            { id: 't1', title: 'Stage 1', status: 'review', podId, stageOrder: 1, dependsOn: [] },
            { id: 't2', title: 'Stage 2 UI', status: 'todo', podId, stageOrder: 2, dependsOn: ['t1'], labels: ['frontend-ui-specialist'] },
          ],
        }),
        abortTask: async (id: string) => {
          aborted.push(id);
        },
      } as unknown as Parameters<typeof finalizeKanbanWorkerRun>[0]['deps'] extends { store?: infer S } ? S : never;

      await finalizeKanbanWorkerRun({
        taskId: 't1',
        runKey: 'run-1',
        finalText: 'Failed to compile; bail_out triggered.',
        workerRole: 'security-engineering-specialist',
        podId,
        deps: {
          store: mockStore,
          verify: async () => ({ verified: false, receiptMarkdown: 'FAILED', checks: [] } as never),
          launchTask: async () => {
            downstreamLaunched = true;
            return { taskId: 't2', childSessionKey: 's', runSessionKey: 'r', model: 'm' };
          },
          getWorktreeFiles: () => ['src/lib/anonymise.ts'],
          validateHandoff: async () => ({
            value: 'escalate',
            confidence: 0.96,
            band: 'auto',
            reason: 'Stage 1 emitted bail_out and failed compile',
            latencyMs: 50,
            costUsd: 0.0001,
            model: 'typesafe/jev-1.14',
          }),
        },
      });

      expect(downstreamLaunched).toBe(false);
      expect(aborted).toEqual(['t2']);

      const packets = readPodContextChannel(podId);
      expect(packets.some((p) => p.kind === 'brief')).toBe(true);
      expect(packets.some((p) => p.kind === 'handoff' && p.filesChanged.includes('src/lib/anonymise.ts'))).toBe(true);
      expect(packets.some((p) => p.kind === 'jev_gate' && p.jevVerdict?.value === 'escalate')).toBe(true);

      const formatted = formatSharedTeamChannelForPrompt(podId, 2);
      expect(formatted).toContain('SHARED TEAM CONTEXT CHANNEL (F33');
      expect(formatted).toContain('src/lib/anonymise.ts');
      expect(formatted).toContain('typesafe/jev-1.14');
    } finally {
      if (prevEnv === undefined) delete process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR;
      else process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR = prevEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('A3: markPodPlanStageVerified checks off Stage N and Hard Acceptance Gates deterministically', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-plan-sync-'));
    const prevEnv = process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR;
    process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR = tmpDir;
    try {
      scaffoldPodPlan({
        podId: 'software-feature-pod-test1',
        missionTitle: 'Stage 0 V10 Test',
        goal: 'Gate dev mode on build-time env constant.',
        mode: 'dark-factory',
        teamId: 'software-feature-pod',
        stages: [
          { stage_id: 'stage_1', stage_order: 1, specialist_id: 'security-engineering-specialist', title: 'Implement V10' },
          { stage_id: 'stage_2', stage_order: 2, specialist_id: 'independent-code-reviewer', title: 'Review V10' },
        ],
      });

      const before = readPodPlan('software-feature-pod-test1');
      expect(before?.gates.checked).toBe(0);

      const afterS1 = markPodPlanStageVerified('software-feature-pod-test1', {
        stageOrder: 1,
        workerRole: 'security-engineering-specialist',
        verified: true,
        canonicalClean: true,
        note: 'Stage 1 diff clean',
      });
      expect(afterS1?.gates.checked).toBeGreaterThanOrEqual(3);

      const afterS2 = markPodPlanStageVerified('software-feature-pod-test1', {
        stageOrder: 2,
        workerRole: 'independent-code-reviewer',
        verified: true,
        canonicalClean: true,
        testsPassed: true,
        isReviewerStage: true,
        note: 'All checks green',
      });
      expect(afterS2?.gates.checked).toBeGreaterThan(afterS1!.gates.checked);
      expect(afterS2?.content).toContain('[x] Stage 1');
      expect(afterS2?.content).toContain('[x] Stage 2');
      expect(afterS2?.content).toContain('[x] Ready for Gate A human review');
    } finally {
      if (prevEnv === undefined) delete process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR;
      else process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR = prevEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('A4: getSpecialistRegistryOverview exposes compiledSystemPrompt and policySection', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-overview-spec-'));
    try {
      const specDir = path.join(tmpDir, 'prompts', 'specialists');
      fs.mkdirSync(specDir, { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, 'prompts', 'POLICY.md'),
        '# Policy\n\n## security-engineering-specialist\n- Deny-by-default allowlists.\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(specDir, 'security-engineering-specialist.yaml'),
        `schema_version: 1
id: security-engineering-specialist
revision: 1
mode: dark-factory
allowed_modes: [dark-factory]
role: Design and red-team cryptographic controls
model_tier: worker
vision: false
system_prompt_ref: prompts/POLICY.md#security-engineering-specialist
skills: [dark-factory@1, security-crypto@1]
allowed_tools: [read_artifact, write_artifact]
denied_tools: [notify_phone]
filesystem_access: scoped_write
read_roots: [/srv/aletheia/worktrees]
write_roots: [/srv/aletheia/worktrees]
max_tool_rounds: 16
budget:
  max_turns: 18
  max_tool_calls: 45
  max_total_tokens: 140000
  max_elapsed_seconds: 600
  max_spend_usd: 0.65
  max_retries: 1
bail_out_contract:
  enabled: true
  required_fields: [reason, blocked_step, what_would_unblock_me]
  escalate_to: gate_a_stop_briefing
  forbidden_escalations: [silent_fallback, fabricated_evidence]
verification_rubric:
  - "Threat model names trust boundaries before editing"
independent_of: null
gate_policy: AI_PROPOSED_GATE_A
enabled: true
`,
        'utf8',
      );

      const overview = getSpecialistRegistryOverview(specDir);
      expect(overview.errorCount).toBe(0);
      expect(overview.templates).toHaveLength(1);
      expect(overview.templates[0]!.policySection).toContain('Deny-by-default allowlists.');
      expect(overview.templates[0]!.compiledSystemPrompt).toContain('You are security-engineering-specialist');
      expect(overview.templates[0]!.compiledSystemPrompt).toContain('Threat model names trust boundaries before editing');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Issue #1 + #2 regressions: normalizes malformed manual channel packets and rewrites stale podId ownedPaths', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-issue12-'));
    const prevEnv = process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR;
    process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR = tmpDir;
    try {
      const podId = 'software-feature-pod-fresh99';
      const channelFile = podContextChannelPath(podId);
      fs.mkdirSync(path.dirname(channelFile), { recursive: true });
      fs.writeFileSync(
        channelFile,
        JSON.stringify([
          {
            stage: 2,
            agent: 'independent-code-reviewer',
            status: 'OK',
            type: 'HANDOFF',
            summary: 'Manual packet written without id, ts, or kind',
            decisionsMade: [{ decision: 'Audit only', why: 'Gate A pending' }],
          },
        ]),
        'utf8',
      );

      const packets = readPodContextChannel(podId);
      expect(packets).toHaveLength(1);
      expect(packets[0]!.id).toBe('pkt-norm-2-0');
      expect(packets[0]!.kind).toBe('handoff');
      expect(packets[0]!.status).toBe('ok');
      expect(packets[0]!.fromSpecialist).toBe('independent-code-reviewer');
      expect(packets[0]!.stageOrder).toBe(2);
      expect(packets[0]!.filesChanged).toEqual([]);
      expect(packets[0]!.ownedPaths).toEqual([]);

      const rewrite = sanitizePodOwnedPaths(
        [
          '/srv/aletheia/worktrees/software-feature-pod-mxhzsnk0',
          '/srv/aletheia/worktrees/software-feature-pod-mxhzsnk0/src/lib/anonymise.ts',
          'src/components/ExportModal.tsx',
        ],
        podId,
      );
      expect(rewrite.stalePodIdsRewritten).toEqual(['software-feature-pod-mxhzsnk0']);
      expect(rewrite.sanitized).toEqual([
        `/srv/aletheia/worktrees/${podId}`,
        `/srv/aletheia/worktrees/${podId}/src/lib/anonymise.ts`,
        'src/components/ExportModal.tsx',
      ]);
    } finally {
      if (prevEnv === undefined) delete process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR;
      else process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR = prevEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Issue #3 regression: spares a long-running bash/Vitest pod when live session heartbeat is recent', async () => {
    const now = Date.now();
    const aborted: string[] = [];
    const killed: number[] = [];

    const mockStore = {
      listTasks: async () => ({
        items: [
          {
            id: 'task-long-vitest',
            title: 'Sozo --project lib full suite',
            status: 'in-progress',
            podId: 'software-feature-pod-longrun1',
            // Kanban timestamps are 35m old (well past the 20m threshold)
            updatedAt: now - 35 * 60_000,
            run: {
              status: 'running',
              startedAt: now - 35 * 60_000,
              childSessionKey: 'agent:main:subagent:task-long-vitest-live',
            },
          },
          {
            id: 'task-truly-stuck',
            title: 'Stuck worker with no heartbeat',
            status: 'in-progress',
            podId: 'software-feature-pod-stuck99',
            updatedAt: now - 35 * 60_000,
            run: {
              status: 'running',
              startedAt: now - 35 * 60_000,
              childSessionKey: 'agent:main:subagent:task-truly-stuck-dead',
            },
          },
        ],
      }),
      abortTask: async (id: string) => {
        aborted.push(id);
      },
    } as unknown as Parameters<typeof runStalePodWatchdog>[0] extends { store?: infer S } ? S : never;

    const res = await runStalePodWatchdog({
      nowMs: now,
      staleIdleMs: 20 * 60_000,
      store: mockStore,
      getSessionLastActivity: (key) =>
        key === 'agent:main:subagent:task-long-vitest-live' ? now - 60_000 : now - 35 * 60_000,
      listProcesses: () => [
        { pid: 27851, cmd: 'node /srv/aletheia/worktrees/software-feature-pod-longrun1/node_modules/.bin/vitest run --project lib' },
        { pid: 27852, cmd: 'node /srv/aletheia/worktrees/software-feature-pod-stuck99/node_modules/.bin/vitest run' },
      ],
      killPid: (pid) => {
        killed.push(pid);
      },
    });

    expect(res.checkedActiveTasks).toBe(2);
    expect(res.flaggedStaleTasks).toEqual(['task-truly-stuck']);
    expect(aborted).toEqual(['task-truly-stuck']);
    expect(killed).toEqual([27852]);
    expect(killed).not.toContain(27851);
  });

  it('Watchdog hardening: spares pods with fresh artifact/heartbeat writes and writes abort receipt + bail_out packet on true stall', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-wd-hardening-'));
    const prevEnv = process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR;
    process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR = tmpDir;
    try {
      const now = Date.now();
      const alivePod = 'software-feature-pod-heartbeat1';
      const deadPod = 'software-feature-pod-deadstall1';

      // Alive pod has a fresh shard checkpoint written 2m ago
      fs.mkdirSync(path.join(tmpDir, alivePod), { recursive: true });
      const freshShard = path.join(tmpDir, alivePod, 'shard-1-results.md');
      fs.writeFileSync(freshShard, '# Shard 1 findings\n- 12 clusters found\n', 'utf8');
      const twoMinsAgo = new Date(now - 2 * 60_000);
      fs.utimesSync(freshShard, twoMinsAgo, twoMinsAgo);

      // Dead pod has an old partial artifact written 35m ago
      fs.mkdirSync(path.join(tmpDir, deadPod), { recursive: true });
      const oldPartial = path.join(tmpDir, deadPod, 'partial-scan.md');
      fs.writeFileSync(oldPartial, '# Partial scan before stall\n', 'utf8');
      const oldTime = new Date(now - 35 * 60_000);
      fs.utimesSync(oldPartial, oldTime, oldTime);

      const aborted: string[] = [];
      const mockStore = {
        listTasks: async () => ({
          items: [
            {
              id: 'task-alive-shard',
              title: 'Cluster Map with active checkpointing',
              status: 'in-progress',
              podId: alivePod,
              stageOrder: 1,
              updatedAt: now - 35 * 60_000,
              run: { status: 'running', startedAt: now - 35 * 60_000 },
            },
            {
              id: 'task-dead-stall',
              title: 'Monolithic scan stalled',
              status: 'in-progress',
              podId: deadPod,
              stageOrder: 1,
              updatedAt: now - 35 * 60_000,
              run: { status: 'running', startedAt: now - 35 * 60_000 },
            },
          ],
        }),
        abortTask: async (id: string) => {
          aborted.push(id);
        },
      } as unknown as Parameters<typeof runStalePodWatchdog>[0] extends { store?: infer S } ? S : never;

      const res = await runStalePodWatchdog({
        nowMs: now,
        staleIdleMs: 20 * 60_000,
        store: mockStore,
        artifactsRoot: tmpDir,
        listProcesses: () => [],
        killPid: () => {},
      });

      expect(res.flaggedStaleTasks).toEqual(['task-dead-stall']);
      expect(aborted).toEqual(['task-dead-stall']);

      const receiptPath = path.join(tmpDir, deadPod, 'watchdog-abort-receipt.md');
      expect(fs.existsSync(receiptPath)).toBe(true);
      const receipt = fs.readFileSync(receiptPath, 'utf8');
      expect(receipt).toContain('partial-scan.md');
      expect(receipt).toContain('STALE_POD_WATCHDOG');

      const packets = readPodContextChannel(deadPod);
      expect(packets.some((p) => p.kind === 'watchdog' && p.status === 'blocked' && p.fromSpecialist === 'THEIA Watchdog')).toBe(true);
    } finally {
      if (prevEnv === undefined) delete process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR;
      else process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR = prevEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
