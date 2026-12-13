import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { jevClassifyBatch, jevFilterFiles } from './aletheia-jev.js';

describe('declarative jev primitives', () => {
  const temps: string[] = [];
  afterEach(() => {
    while (temps.length > 0) fs.rmSync(temps.pop()!, { recursive: true, force: true });
  });

  function makeRoot() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jev-prim-'));
    temps.push(root);
    fs.writeFileSync(path.join(root, 'billing.test.ts'), 'describe("billing reconcile", () => {});\n');
    fs.writeFileSync(path.join(root, 'csv.test.ts'), 'describe("csv import", () => {});\n');
    fs.writeFileSync(path.join(root, 'util.ts'), 'export const x = 1;\n');
    return root;
  }

  const executor = async ({ userPrompt }: { userPrompt: string }) => {
    const isBilling = userPrompt.includes('describe("billing reconcile"');
    const isCsv = userPrompt.includes('describe("csv import"');
    if (userPrompt.includes('PREDICATE:')) {
      return { content: JSON.stringify({ match: isBilling, prob: isBilling ? 0.95 : 0.05, confidence: 0.9, reason: 'mock' }) };
    }
    const label = isBilling ? 'billing' : isCsv ? 'csv' : 'unknown-label';
    return { content: JSON.stringify({ label, confidence: 0.9, reason: 'mock' }) };
  };

  it('jevFilterFiles returns only files matching the predicate', async () => {
    const root = makeRoot();
    const res = await jevFilterFiles(
      { root, glob: '**/*.ts', predicate: 'Does this test billing reconcile?', allowedRoots: [root] },
      { executor, model: 'z-ai/glm-5.3-flash' },
    );
    expect(res.filesMatched).toBe(3);
    expect(res.matches.map((m) => m.relPath)).toEqual(['billing.test.ts']);
  });

  it('jevFilterFiles rejects explicit paths escaping root', async () => {
    const root = makeRoot();
    await expect(
      jevFilterFiles(
        { root, paths: ['../outside.ts'], predicate: 'anything', allowedRoots: [root] },
        { executor, model: 'z-ai/glm-5.3-flash' },
      ),
    ).rejects.toThrow(/escapes root/);
  });

  it('jevClassifyBatch groups by label and falls back to other', async () => {
    const root = makeRoot();
    const res = await jevClassifyBatch(
      {
        root,
        glob: '**/*.ts',
        question: 'Which domain does this file test?',
        labels: { billing: 'Billing tests', csv: 'CSV import tests' },
        allowedRoots: [root],
      },
      { executor, model: 'z-ai/glm-5.3-flash' },
    );
    expect(res.labels).toEqual(['billing', 'csv', 'other']);
    expect(res.byLabel.billing).toEqual(['billing.test.ts']);
    expect(res.byLabel.csv).toEqual(['csv.test.ts']);
    expect(res.byLabel.other).toEqual(['util.ts']);
  });
});
