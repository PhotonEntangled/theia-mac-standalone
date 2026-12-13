import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clearPlanSteps, getPlanSteps, setPlanSteps } from './aletheia-plan-steps.js';

const tmpDirs: string[] = [];
function makeStorePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'theia-plan-steps-'));
  tmpDirs.push(dir);
  return path.join(dir, 'plan-steps.json');
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('aletheia-plan-steps', () => {
  it('persists, caps at 12 steps, normalizes invalid statuses, and clears cleanly', () => {
    const storePath = makeStorePath();
    const raw = Array.from({ length: 15 }, (_, i) => ({
      title: `Step ${i + 1}`,
      status: i === 0 ? 'done' : i === 1 ? 'in_progress' : 'bogus_status',
    }));

    const saved = setPlanSteps('agent:main:main', raw, storePath);
    expect(saved.steps).toHaveLength(12);
    expect(saved.steps[0]).toEqual({ title: 'Step 1', status: 'done' });
    expect(saved.steps[1]).toEqual({ title: 'Step 2', status: 'in_progress' });
    expect(saved.steps[2]).toEqual({ title: 'Step 3', status: 'pending' });

    const loaded = getPlanSteps('agent:main:main', storePath);
    expect(loaded?.steps).toHaveLength(12);

    expect(clearPlanSteps('agent:main:main', storePath)).toBe(true);
    expect(getPlanSteps('agent:main:main', storePath)).toBeNull();
  });
});
