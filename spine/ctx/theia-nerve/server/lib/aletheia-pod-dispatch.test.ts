import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { dispatchSpecialistPod, inferPodMode, resolvePodModeWithJev } from './aletheia-gateway.js';
import { podPlanFilePath } from './pod-plan.js';
import { getKanbanStore } from './kanban-store.js';

describe('dispatchSpecialistPod (O1)', () => {
  it('builds linked multi-stage specialist DAG cards with dependsOn wiring and clean cleanup', async () => {
    const store = getKanbanStore();
    const res = await dispatchSpecialistPod({
      missionTitle: 'Unit Test Dark Factory Pod',
      goal: 'Implement clean TypeScript parser and verify with vitest.',
      mode: 'dark-factory',
      stages: '3-stage',
      startImmediately: false,
    });

    expect(res.mode).toBe('dark-factory');
    expect(res.teamId).toBe('software-feature-pod');
    expect(res.tasks).toHaveLength(3);

    const t1 = await store.getTask(res.tasks[0].taskId);
    const t2 = await store.getTask(res.tasks[1].taskId);
    const t3 = await store.getTask(res.tasks[2].taskId);

    expect(t1?.labels).toContain('backend-api-specialist');
    expect(t1?.dependsOn ?? []).toHaveLength(0);
    expect(t2?.labels).toContain('independent-code-reviewer');
    expect(t2?.dependsOn).toContain(t1!.id);
    expect(t3?.labels).toContain('test-verifier');
    expect(t3?.dependsOn).toContain(t2!.id);

    expect(fs.existsSync(res.planPath)).toBe(true);
    fs.rmSync(path.dirname(podPlanFilePath(res.podId)), { recursive: true, force: true });
    for (const r of res.tasks) {
      await store.deleteTask(r.taskId).catch(() => {});
    }
  });
});

describe('inferPodMode (deterministic specialist routing)', () => {
  it('routes Paper/Debby research missions to debby-otr-pod even when mode is omitted', async () => {
    expect(
      inferPodMode('P12: Fine-Tuning Paper — Research & Design-Argument Draft', 'Search ALETHEIORAMA Papers and Collins/Ellis literature'),
    ).toBe('debby');

    const store = getKanbanStore();
    const res = await dispatchSpecialistPod({
      missionTitle: 'P12: Fine-Tuning Paper — Research & Design-Argument Draft',
      goal: 'Search ALETHEIORAMA vault and recent philosophy-of-physics literature.',
      stages: '3-stage',
      startImmediately: false,
    });
    expect(res.mode).toBe('debby');
    expect(res.inferredMode).toBe(true);
    expect(res.teamId).toBe('debby-otr-pod');
    const t1 = await store.getTask(res.tasks[0].taskId);
    expect(t1?.labels).toContain('primary-source-researcher');

    fs.rmSync(path.dirname(podPlanFilePath(res.podId)), { recursive: true, force: true });
    for (const r of res.tasks) {
      await store.deleteTask(r.taskId).catch(() => {});
    }
  });

  it('supports deterministic dark-factory UI routing and JEV semantic fallback via resolvePodModeWithJev', async () => {
    const det = await resolvePodModeWithJev(
      'Fix mobile UI dropdown spacing',
      'Update TalkView CSS and MobileHudDeck layout',
    );
    expect(det.mode).toBe('dark-factory');
    expect(det.routedBy).toBe('deterministic');

    const jevRouted = await resolvePodModeWithJev(
      'Check synergy doctrine nuance',
      'Compare historical sources systematically',
      undefined,
      {
        allowJev: true,
        executor: async () => ({
          content: JSON.stringify({
            value: 'debby',
            confidence: 0.94,
            reason: 'Theological comparison belongs to debby lane',
          }),
        }),
      },
    );
    expect(jevRouted.mode).toBe('debby');
    expect(jevRouted.routedBy).toBe('jev');
  });
});
