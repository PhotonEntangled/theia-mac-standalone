import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listPodPlans, parsePlanCheckboxes, readPodPlan, scaffoldPodPlan } from './pod-plan.js';

describe('pod-plan hardcoded plan.md artifact helper', () => {
  let tmpDir: string;
  let prevEnv: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'theia-pod-plan-'));
    prevEnv = process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR;
    process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR = tmpDir;
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR;
    else process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR = prevEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('scaffolds, reads, and lists pod plan.md with checkable gates', () => {
    const res = scaffoldPodPlan({
      podId: 'software-feature-pod-test123',
      missionTitle: 'Add Swarm Topology UI',
      goal: 'Build connected SVG graph and hard gate rail.',
      mode: 'dark-factory',
      teamId: 'software-feature-pod',
      stages: [
        { stage_id: 'stage_1', stage_order: 1, specialist_id: 'frontend-ui-specialist', title: 'Implement UI', role: 'frontend-ui-specialist' },
        { stage_id: 'stage_2', stage_order: 2, specialist_id: 'independent-code-reviewer', title: 'Review diff', role: 'independent-code-reviewer' },
        { stage_id: 'stage_3', stage_order: 3, specialist_id: 'test-verifier', title: 'Regression gate', role: 'test-verifier' },
      ],
    });

    expect(fs.existsSync(res.planPath)).toBe(true);
    const readBack = readPodPlan('software-feature-pod-test123');
    expect(readBack?.exists).toBe(true);
    expect(readBack?.gates.total).toBe(8);
    expect(readBack?.gates.checked).toBe(0);

    const parsed = parsePlanCheckboxes('- [x] One\n- [ ] Two\n- [X] Three');
    expect(parsed).toEqual({
      total: 3,
      checked: 2,
      items: [
        { text: 'One', checked: true },
        { text: 'Two', checked: false },
        { text: 'Three', checked: true },
      ],
    });

    const listed = listPodPlans(10);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.podId).toBe('software-feature-pod-test123');
  });

  it('rejects path traversal in podId', () => {
    expect(() =>
      scaffoldPodPlan({
        podId: '../escape',
        missionTitle: 'Bad',
        goal: 'Bad',
        mode: 'dark-factory',
        teamId: 'x',
        stages: [],
      }),
    ).toThrow(/Invalid podId/);
    expect(readPodPlan('../escape')).toBeNull();
  });
});