import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  readMorningBrief,
  refreshMorningBrief,
  validateMorningBriefDate,
  type MorningBriefPayload,
} from './aletheia-morning-brief.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-morning-brief-'));
  tempDirs.push(dir);
  return dir;
}

function sampleBrief(dateKey = '2026-12-06'): MorningBriefPayload {
  return {
    version: 1,
    dateKey,
    dateLabel: 'Sunday, 06 Dec 2026 (NZDT)',
    isSunday: true,
    generatedAt: `${dateKey}T07:30:00+13:00`,
    synthesizedBy: 'deepseek/deepseek-v4.1-flash-1017',
    synthesis: {
      headline: `Morning Brief — ${dateKey}`,
      executiveSummary: 'Calm Sunday prep with 5 Auckland tradie leads staged.',
      topPriorities: ['Prep 60-sec WhatsApp demo', 'Review Dream Mode proposal'],
      tradiesFocus: 'Sunday rule: zero outbound calls; prep Monday openers.',
      journalCarryover: 'No journal entries yesterday.',
      opsHealthLine: 'Server healthy · Spend $0.0170/$5.00.',
      spokenBrief: 'Morena. Five Auckland tradie leads are staged for Monday.',
    },
    todos: { openCount: 1, completedCount: 0, topOpen: [{ id: 't1', title: 'Prep demo', priority: 'high' }] },
    journal: {
      yesterdayDate: '2026-12-05',
      yesterdayCount: 0,
      totalEntries: 0,
      recentEntries: [],
      unresolvedActionItems: [],
    },
    tradieLeads: {
      available: true,
      totalCount: 20,
      uncalledCount: 20,
      topLeads: [
        {
          id: 1,
          businessName: 'Lake Road Electrical',
          trade: 'Residential Electrician',
          suburb: 'Totara Vale / North Shore',
          website: 'https://lakeroadelectrical.co.nz/',
          phone: '029 128 7494',
          email: 'lewis@lakeroadelectrical.co.nz',
          contactName: 'Lewis',
          score: 96,
          painSignal: 'Bill shock review + manual photo email workflow.',
          opener: 'Hey Lewis, quick 20-sec WhatsApp voice-note quote demo?',
          status: 'staged',
        },
      ],
    },
    opsQueue: {
      pendingStopBriefingsCount: 0,
      totalStopBriefingsCount: 0,
      dreamConsolidationsCount: 1,
      pendingDreamConsolidationsCount: 1,
    },
    health: {
      kurzgesagt: { available: true, pipelineReady: true, outArtifactsCount: 0 },
      server: {
        loadAvg1m: 0.4,
        loadAvg5m: 0.35,
        memoryUsedPct: 42.1,
        memoryAvailableGb: 8.4,
        diskUsedPct: 38.2,
        diskFreeGb: 120.5,
        uptimeHours: 72.1,
        services: { 'aletheia-nerve.service': 'active' },
      },
      spend: { date: '2026-12-05', dailySpentUsd: 0.017, dailyCapUsd: 5, callCount: 8 },
    },
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('aletheia-morning-brief', () => {
  it('validates YYYY-MM-DD date keys and rejects traversal', () => {
    expect(validateMorningBriefDate('2026-12-06')).toBe('2026-12-06');
    expect(() => validateMorningBriefDate('../etc/passwd')).toThrow();
    expect(() => validateMorningBriefDate('2026-12-6')).toThrow();
  });

  it('returns available=false when latest brief does not exist', () => {
    const dir = makeTempDir();
    const res = readMorningBrief({ latestPath: path.join(dir, 'missing.json') });
    expect(res.available).toBe(false);
    expect(res.brief).toBeNull();
  });

  it('reads latest brief and dated archive brief', () => {
    const dir = makeTempDir();
    const latestPath = path.join(dir, 'morning-brief-latest.json');
    const archivePath = path.join(dir, 'morning-2026-12-06.json');
    const payload = sampleBrief('2026-12-06');
    fs.writeFileSync(latestPath, JSON.stringify(payload), 'utf-8');
    fs.writeFileSync(archivePath, JSON.stringify(payload), 'utf-8');

    const latest = readMorningBrief({ latestPath, archiveDir: dir });
    expect(latest.available).toBe(true);
    expect(latest.brief?.dateKey).toBe('2026-12-06');
    expect(latest.brief?.tradieLeads.topLeads[0]?.businessName).toBe('Lake Road Electrical');

    const dated = readMorningBrief({ date: '2026-12-06', latestPath, archiveDir: dir });
    expect(dated.available).toBe(true);
    expect(dated.sourcePath).toBe(archivePath);
  });

  it('refreshes brief via script runner and reads output', async () => {
    const dir = makeTempDir();
    const latestPath = path.join(dir, 'morning-brief-latest.json');
    const fakeScript = path.join(dir, 'fake_brief.mjs');
    const payload = sampleBrief('2026-12-07');
    fs.writeFileSync(
      fakeScript,
      `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(latestPath)}, ${JSON.stringify(JSON.stringify(payload))});`,
      'utf-8',
    );

    const refreshed = await refreshMorningBrief({
      pythonBin: process.execPath,
      scriptPath: fakeScript,
      latestPath,
      archiveDir: dir,
    });
    expect(refreshed.available).toBe(true);
    expect(refreshed.brief?.dateKey).toBe('2026-12-07');
  });
});