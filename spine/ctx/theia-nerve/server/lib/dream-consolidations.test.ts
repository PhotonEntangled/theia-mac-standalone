import { describe, expect, it } from 'vitest';
import {
  computeConsolidationCounts,
  hasConcreteEvidence,
  isDuplicateProposal,
  mergeConsolidationProposals,
  type DreamConsolidationProposal,
} from './dream-consolidations.js';

const baseModelConflict: DreamConsolidationProposal = {
  id: 'dc-dc3b46d81fb3',
  kind: 'rule_conflict',
  severity: 'high',
  title: 'Canonical model stack conflicts across prompts and skills',
  status: 'AI_PROPOSED',
  gate_a_approved: false,
  summary:
    'MEMORY.md and SOUL.md designate Gemini lead/worker models, while all three registered skills require an open-source OpenRouter stack.',
  targets: [
    '/srv/aletheia/prompts/MEMORY.md',
    '/srv/aletheia/prompts/SOUL.md',
    '/srv/aletheia/prompts/skills/meta-skill-factory/SKILL.md',
    '/srv/aletheia/prompts/skills/research-ingest/SKILL.md',
    '/srv/aletheia/prompts/skills/revenue-factory-scout/SKILL.md',
  ],
  evidence: ["/srv/aletheia/prompts/MEMORY.md:L4: 'google/gemini-4-carbon'"],
};

const baseReplyLength: DreamConsolidationProposal = {
  id: 'dc-39a3b67f8226',
  kind: 'rule_conflict',
  severity: 'low',
  title: 'Spoken reply length ranges disagree',
  status: 'APPROVED',
  gate_a_approved: true,
  summary:
    'coordinator-persona.md requires spoken_reply at 25-65 words, while talk-persona.md defaults to 25-80 words.',
  targets: [
    '/srv/aletheia/prompts/coordinator-persona.md',
    '/srv/aletheia/prompts/talk-persona.md',
  ],
  evidence: ["/srv/aletheia/prompts/talk-persona.md:L7: '(25-80 words)'"],
};

const baseFriction: DreamConsolidationProposal = {
  id: 'dc-68fbc7dca48a',
  kind: 'friction_pattern',
  severity: 'medium',
  title: 'Repeated run_server_cmd retries during vault cross-linking',
  status: 'DISMISSED',
  gate_a_approved: false,
  summary: 'Telemetry shows one run with four repeated run_server_cmd calls during vault cross-linking.',
  targets: ['/srv/aletheia/prompts/skills/registry.json'],
  evidence: ['theia-dev.jsonl: runId run-18d1b1ed-762, repeats.run_server_cmd=4'],
  proposed_skill_id: 'vault-crosslink-verification',
};

describe('dream-consolidations dedupe guard', () => {
  it('detects rephrased duplicates across title, targets, and friction runId', () => {
    const rephrasedModel: DreamConsolidationProposal = {
      id: 'dc-70ee677f0328',
      kind: 'rule_conflict',
      title: 'Model policy contradicts skill stack mandates',
      status: 'AI_PROPOSED',
      summary: 'MEMORY.md and SOUL.md mandate Gemini while SKILL.md files mandate OpenRouter.',
      targets: [
        '/srv/aletheia/prompts/MEMORY.md',
        '/srv/aletheia/prompts/SOUL.md',
        '/srv/aletheia/prompts/skills/meta-skill-factory/SKILL.md',
      ],
      evidence: ['/srv/aletheia/prompts/MEMORY.md:L4: google/gemini-4-carbon'],
    };
    expect(isDuplicateProposal(rephrasedModel, baseModelConflict).duplicate).toBe(true);

    const rephrasedLength: DreamConsolidationProposal = {
      id: 'dc-818bb6a61496',
      kind: 'rule_conflict',
      title: 'Talk-mode spoken reply length conflict',
      status: 'AI_PROPOSED',
      summary: 'coordinator-persona.md uses 25-65 words while talk-persona.md uses 25-80 words.',
      targets: [
        '/srv/aletheia/prompts/coordinator-persona.md',
        '/srv/aletheia/prompts/talk-persona.md',
      ],
      evidence: ['/srv/aletheia/prompts/talk-persona.md:L7: 25-80 words'],
    };
    expect(isDuplicateProposal(rephrasedLength, baseReplyLength).duplicate).toBe(true);

    const rephrasedFriction: DreamConsolidationProposal = {
      id: 'dc-ce1cdd38f914',
      kind: 'friction_pattern',
      title: 'Repeated run_server_cmd retries in vault cross-link run',
      status: 'AI_PROPOSED',
      summary: 'run-18d1b1ed-762 called run_server_cmd four times.',
      targets: ['/srv/aletheia/prompts/skills/registry.json'],
      evidence: ['repeated_tool_runs: runId run-18d1b1ed-762'],
      proposed_skill_id: 'vault-crosslink-audit',
    };
    expect(isDuplicateProposal(rephrasedFriction, baseFriction).duplicate).toBe(true);
  });

  it('does not flag genuinely distinct proposals as duplicates', () => {
    expect(isDuplicateProposal(baseReplyLength, baseModelConflict).duplicate).toBe(false);
    expect(isDuplicateProposal(baseFriction, baseModelConflict).duplicate).toBe(false);
  });

  it('enforces concrete file/line or metric evidence', () => {
    expect(
      hasConcreteEvidence({
        id: 'dc-vague',
        title: 'Cosmetic nit',
        status: 'AI_PROPOSED',
        summary: 'Wording feels slightly different',
        evidence: ['Feels inconsistent'],
      }),
    ).toBe(false);
    expect(hasConcreteEvidence(baseModelConflict)).toBe(true);
  });

  it('drops duplicates against pending, approved, and dismissed items while admitting novel grounded items', () => {
    const existing = [baseModelConflict, baseReplyLength, baseFriction];
    const incoming: DreamConsolidationProposal[] = [
      {
        id: 'dc-dup-approved',
        kind: 'rule_conflict',
        title: 'Voice reply length mismatch across personas',
        status: 'AI_PROPOSED',
        summary: 'coordinator-persona.md requires spoken_reply at 25-65 words while talk-persona.md differs.',
        targets: ['/srv/aletheia/prompts/talk-persona.md', '/srv/aletheia/prompts/coordinator-persona.md'],
        evidence: ['/srv/aletheia/prompts/talk-persona.md:L7: 25-65 words'],
      },
      {
        id: 'dc-dup-dismissed',
        kind: 'friction_pattern',
        title: 'Vault cross-link retries',
        status: 'AI_PROPOSED',
        summary: 'run-18d1b1ed-762 retried run_server_cmd',
        targets: ['/srv/aletheia/prompts/skills/registry.json'],
        evidence: ['run-18d1b1ed-762 repeats=4'],
      },
      {
        id: 'dc-ungrounded',
        kind: 'rule_conflict',
        title: 'Minor style nitpick',
        status: 'AI_PROPOSED',
        summary: 'Some headings use title case.',
        targets: ['/srv/aletheia/prompts/inbox-synthesizer.md'],
        evidence: ['Different capitalization'],
      },
      {
        id: 'dc-novel',
        kind: 'rule_conflict',
        title: 'Compaction prompt omits critic score requirement',
        status: 'AI_PROPOSED',
        summary: 'compaction-prompt.md omits preservation of numeric critic_score from inbox-synthesizer.md.',
        targets: ['/srv/aletheia/prompts/compaction-prompt.md', '/srv/aletheia/prompts/inbox-synthesizer.md'],
        evidence: ['/srv/aletheia/prompts/compaction-prompt.md:L14: under 350 words'],
      },
    ];

    const merged = mergeConsolidationProposals(existing, incoming, '2026-12-05T21:00:00+13:00');
    expect(merged.added).toBe(1);
    expect(merged.dropped).toBe(3);
    expect(merged.proposals.map((p) => p.id)).toContain('dc-novel');

    const counts = computeConsolidationCounts(merged.proposals);
    expect(counts).toEqual({
      total: 4,
      ai_proposed: 2,
      approved: 1,
      dismissed: 1,
      staged: 0,
    });
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeDreamOverviewSummary,
  readDreamConsolidationsFile,
  readDreamRunReceipts,
  type DreamConsolidationsDoc,
} from './dream-consolidations.js';

describe('dream overview accurate run vs pending counters', () => {
  it('separates last_successful_run_at, runs_24h, and additions_24h from pending/approved/dismissed queue counts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dream-overview-'));
    const usagePath = path.join(tmpDir, 'dream-usage.jsonl');
    const storePath = path.join(tmpDir, 'dream-consolidations.json');

    // 5 retained receipts: 2 within the 24h window (+2 and +1 = +3), 3 older
    const receiptsLines = [
      JSON.stringify({ timestamp: '2026-12-04T19:24:15+13:00', tool: 'aletheia-dream', rules_added: 4 }),
      JSON.stringify({ timestamp: '2026-12-05T00:22:54+13:00', tool: 'aletheia-dream', consolidations_added: 3 }),
      JSON.stringify({ timestamp: '2026-12-05T03:02:18+13:00', tool: 'aletheia-dream', consolidations_added: 4 }),
      JSON.stringify({ timestamp: '2026-12-05T15:01:25+13:00', tool: 'aletheia-dream', consolidations_added: 2 }),
      JSON.stringify({ timestamp: '2026-12-06T03:01:10+13:00', tool: 'aletheia-dream', consolidations_added: 1 }),
      '{malformed-line',
    ];
    fs.writeFileSync(usagePath, receiptsLines.join('\n') + '\n', 'utf8');

    // Store has updated_at set to an earlier start time (03:00:16) or reviewer action — MUST NOT be used as last_successful_run_at
    const doc: DreamConsolidationsDoc = {
      version: 1,
      updated_at: '2026-12-06T03:00:16+13:00',
      model: 'deepseek/deepseek-v4.1-flash-1017',
      editorial_state: 'AI_PROPOSED',
      auto_apply: false,
      audit_summary: '1 pending, 3 approved, 6 dismissed',
      counts: { total: 10, ai_proposed: 1, approved: 3, dismissed: 6, staged: 0 },
      proposals: [
        { id: 'p1', title: 'Pending', status: 'AI_PROPOSED', summary: 's' },
        { id: 'a1', title: 'Approved 1', status: 'APPROVED', summary: 's' },
        { id: 'a2', title: 'Approved 2', status: 'APPROVED', summary: 's' },
        { id: 'a3', title: 'Approved 3', status: 'APPROVED', summary: 's' },
        { id: 'd1', title: 'Dismissed 1', status: 'DISMISSED', summary: 's' },
        { id: 'd2', title: 'Dismissed 2', status: 'DISMISSED', summary: 's' },
        { id: 'd3', title: 'Dismissed 3', status: 'DISMISSED', summary: 's' },
        { id: 'd4', title: 'Dismissed 4', status: 'DISMISSED', summary: 's' },
        { id: 'd5', title: 'Dismissed 5', status: 'DISMISSED', summary: 's' },
        { id: 'd6', title: 'Dismissed 6', status: 'DISMISSED', summary: 's' },
      ],
    };
    fs.writeFileSync(storePath, JSON.stringify(doc, null, 2), 'utf8');

    const loadedDoc = readDreamConsolidationsFile(storePath);
    const receipts = readDreamRunReceipts(usagePath);
    const nowMs = Date.parse('2026-12-06T11:15:00+13:00');
    const summary = computeDreamOverviewSummary(loadedDoc, receipts, nowMs);

    expect(summary).toEqual({
      last_successful_run_at: '2026-12-06T03:01:10+13:00',
      runs_24h: 2,
      additions_24h: 3,
      retained_runs_count: 5,
      pending_count: 1,
      approved_count: 3,
      dismissed_count: 6,
      staged_count: 0,
      total_proposals: 10,
    });
    // Explicitly verify last_successful_run_at comes from dream-usage.jsonl, NOT doc.updated_at
    expect(summary.last_successful_run_at).not.toBe(loadedDoc.updated_at);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
