import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import app from './aletheia-api.js';

describe('GET /api/aletheia/harness/overview Dream counters', () => {
  const origConsolidations = process.env.ALETHEIA_CONSOLIDATIONS_PATH;
  const origUsageLog = process.env.ALETHEIA_DREAM_USAGE_LOG_PATH;
  let tmpDir: string | null = null;

  afterEach(() => {
    if (origConsolidations === undefined) delete process.env.ALETHEIA_CONSOLIDATIONS_PATH;
    else process.env.ALETHEIA_CONSOLIDATIONS_PATH = origConsolidations;
    if (origUsageLog === undefined) delete process.env.ALETHEIA_DREAM_USAGE_LOG_PATH;
    else process.env.ALETHEIA_DREAM_USAGE_LOG_PATH = origUsageLog;
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
  });

  it('returns separated last_successful_run_at, runs_24h, additions_24h, and pending/approved/dismissed counts', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dream-api-'));
    const usagePath = path.join(tmpDir, 'dream-usage.jsonl');
    const storePath = path.join(tmpDir, 'dream-consolidations.json');

    const now = Date.now();
    const run1Iso = new Date(now - 2 * 60 * 60 * 1000).toISOString();
    const run2Iso = new Date(now - 14 * 60 * 60 * 1000).toISOString();
    const oldRunIso = new Date(now - 48 * 60 * 60 * 1000).toISOString();
    const storeUpdatedIso = new Date(now - 3 * 60 * 60 * 1000).toISOString();

    fs.writeFileSync(
      usagePath,
      [
        JSON.stringify({ timestamp: oldRunIso, tool: 'aletheia-dream', consolidations_added: 5 }),
        JSON.stringify({ timestamp: run2Iso, tool: 'aletheia-dream', consolidations_added: 2 }),
        JSON.stringify({ timestamp: run1Iso, tool: 'aletheia-dream', consolidations_added: 1 }),
      ].join('\n') + '\n',
      'utf8',
    );

    fs.writeFileSync(
      storePath,
      JSON.stringify({
        version: 1,
        updated_at: storeUpdatedIso,
        model: 'deepseek/deepseek-v4.1-flash-1017',
        editorial_state: 'AI_PROPOSED',
        auto_apply: false,
        audit_summary: 'Test summary',
        proposals: [
          { id: 'p1', title: 'Pending', status: 'AI_PROPOSED', summary: 's' },
          { id: 'a1', title: 'Approved', status: 'APPROVED', summary: 's' },
          { id: 'd1', title: 'Dismissed 1', status: 'DISMISSED', summary: 's' },
          { id: 'd2', title: 'Dismissed 2', status: 'DISMISSED', summary: 's' },
        ],
      }),
      'utf8',
    );

    process.env.ALETHEIA_CONSOLIDATIONS_PATH = storePath;
    process.env.ALETHEIA_DREAM_USAGE_LOG_PATH = usagePath;

    const res = await app.request('/api/aletheia/harness/overview');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      dream: {
        last_successful_run_at: string | null;
        runs_24h: number;
        additions_24h: number;
        pending_count: number;
        approved_count: number;
        dismissed_count: number;
      };
      consolidations: {
        updated_at: string | null;
        last_successful_run_at: string | null;
        runs_24h: number;
        additions_24h: number;
        pending_count: number;
        approved_count: number;
        dismissed_count: number;
      };
    };

    expect(body.ok).toBe(true);
    expect(body.dream.last_successful_run_at).toBe(run1Iso);
    expect(body.dream.last_successful_run_at).not.toBe(storeUpdatedIso);
    expect(body.dream.runs_24h).toBe(2);
    expect(body.dream.additions_24h).toBe(3);
    expect(body.dream.pending_count).toBe(1);
    expect(body.dream.approved_count).toBe(1);
    expect(body.dream.dismissed_count).toBe(2);

    expect(body.consolidations.last_successful_run_at).toBe(run1Iso);
    expect(body.consolidations.runs_24h).toBe(2);
    expect(body.consolidations.additions_24h).toBe(3);
    expect(body.consolidations.pending_count).toBe(1);
    expect(body.consolidations.approved_count).toBe(1);
    expect(body.consolidations.dismissed_count).toBe(2);
  });
});
