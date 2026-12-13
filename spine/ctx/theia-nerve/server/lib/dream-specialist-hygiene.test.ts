import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildLiveCoordinatorHarnessManifest,
  compileSpecialistSystemPrompt,
  createDynamicSpecialist,
  grantPodPermission,
  resolveSpecialistProjectOverlay,
  upsertSpecialistProjectOverlay,
} from './aletheia-specialists.js';
import {
  detectOutOfScopeFiles,
  extractTaskContractMetadata,
  parseStructuredHandoffFromOutput,
} from './pod-context-channel.js';
import { buildPodPlanMarkdown } from './pod-plan.js';
import { runDreamSpecialistHygiene } from './dream-specialist-hygiene.js';
import { resolveDarkFactoryBuildersWithJev } from './aletheia-gateway.js';

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('F33-F41 dynamic specialists, overlays, permissions, Dreaming Hygiene, and frontier plan.md', () => {
  it('parses Decision + Why, Open Risks, Next Instructions, PERMISSION_REQUEST, and detects out-of-scope files', () => {
    const output = [
      'Completed Stage 1.',
      '## Handoff Summary',
      '### Decisions Made',
      '- **Decision:** Replaced FNV-1a with HMAC-SHA256 | **Why:** Prevents deterministic rainbow-table re-identification',
      '### Open Risks',
      '- Legacy fixtures need updated expected hash lengths',
      '### Next Stage Instructions',
      '- Update red-team assertions in anonymise.redteam.test.ts without weakening k=5 suppression.',
      '## PERMISSION_REQUEST',
      '- **Need:** Extra read access to /srv/aletheia/data/kanban-artifacts/sozo-security-audit',
      '- **Reason:** Need to verify red-team fixture baselines',
      '- **RequestedPathOrTool:** /srv/aletheia/data/kanban-artifacts/sozo-security-audit',
      '- **ExtraRounds:** 6',
    ].join('\n');

    const parsed = parseStructuredHandoffFromOutput(output);
    expect(parsed.decisionsMade).toEqual([
      {
        decision: 'Replaced FNV-1a with HMAC-SHA256',
        why: 'Prevents deterministic rainbow-table re-identification',
      },
    ]);
    expect(parsed.openRisks).toContain('Legacy fixtures need updated expected hash lengths');
    expect(parsed.nextInstructions).toContain('anonymise.redteam.test.ts');
    expect(parsed.permissionRequest?.extraRounds).toBe(6);

    const meta = extractTaskContractMetadata(
      'Owned Paths: src/lib/anonymise.ts, src/lib/export.ts\nHandoff Contract (what you MUST leave ready for Stage 2): Hardened anonymise.ts + green red-team suite',
    );
    expect(meta.ownedPaths).toEqual(['src/lib/anonymise.ts', 'src/lib/export.ts']);
    expect(meta.handoffContract).toContain('Hardened anonymise.ts');
    expect(detectOutOfScopeFiles(['src/lib/anonymise.ts', 'package.json'], meta.ownedPaths)).toEqual(['package.json']);
  });

  it('creates dynamic specialist inside containment envelope, layers project overlay, and allows it in 4-stage stagesPlan', async () => {
    const root = makeTmpDir('theia-dyn-spec-');
    const specsDir = path.join(root, 'prompts', 'specialists');
    const overlaysDir = path.join(root, 'prompts', 'specialist-overlays');
    const policyPath = path.join(root, 'prompts', 'POLICY.md');
    const telemetryPath = path.join(root, 'data', 'specialist-telemetry.json');

    const created = createDynamicSpecialist({
      id: 'crypto-audit-specialist',
      mode: 'dark-factory',
      role: 'Audit cryptographic anonymisation, HMAC key derivation, and k-anonymity thresholds',
      skills: ['crypto@1', 'privacy-audit@1'],
      domainPolicyBullets: [
        'Reject FNV-1a or Math.random in any privacy or anonymisation path.',
        'Require deterministic k>=5 suppression tests before Gate A.',
      ],
      verificationRubric: [
        'Zero weak hash primitives remain in modified files',
        'Targeted red-team tests exit 0 inside worktree',
      ],
      allowedTools: ['read_artifact', 'notify_phone', 'web_search'],
      justification: 'Distinct cryptographic audit specialist for Sozo remediation',
      specialistsDir: specsDir,
      policyFilePath: policyPath,
      telemetryPath,
    });

    expect(created.ok).toBe(true);
    expect(created.template.origin).toBe('dynamic');
    expect(created.template.allowed_tools).not.toContain('notify_phone');
    expect(created.template.denied_tools).toContain('notify_phone');
    expect(created.template.write_roots).toEqual(['/srv/aletheia/worktrees', '/srv/aletheia/data/kanban-artifacts']);

    upsertSpecialistProjectOverlay('sozo', '_shared', 'Never run unbatched npm test on Sozo (OOM risk).', overlaysDir);
    const dup = upsertSpecialistProjectOverlay('sozo', '_shared', 'Never run unbatched npm test on Sozo (OOM risk).', overlaysDir);
    expect(dup.deduplicated).toBe(true);
    expect(() => upsertSpecialistProjectOverlay('sozo', '_shared', 'OPENROUTER_API_KEY=sk-or-v1-secret12345', overlaysDir)).toThrow();

    const overlay = resolveSpecialistProjectOverlay('sozo', 'crypto-audit-specialist', overlaysDir);
    expect(overlay).toContain('Never run unbatched npm test on Sozo');

    const compiled = compileSpecialistSystemPrompt(created.template, created.template.resolvedModel, {
      policyBaseDir: root,
      projectKey: 'sozo',
      overlaysDir,
    });
    expect(compiled).toContain('Project-Specific Learned Overlay (sozo)');
    expect(compiled).toContain('## Handoff Summary');
    expect(compiled).toContain('## PERMISSION_REQUEST');

    const manifest = buildLiveCoordinatorHarnessManifest({ specialistsDir: specsDir });
    expect(manifest).toContain('crypto-audit-specialist');

    // G5: resolveDarkFactoryBuildersWithJev accepts the newly minted dynamic specialist ID
    const resolved = await resolveDarkFactoryBuildersWithJev('Sozo Stage 0', 'Audit crypto anonymisation', {
      stagesPlan: [{ specialist: 'crypto-audit-specialist', ownedPaths: ['src/lib/anonymise.ts'] }],
      directory: specsDir,
      allowJev: false,
    });
    expect(resolved.builders).toEqual(['crypto-audit-specialist']);
  });

  it('clamps grantPodPermission to safe paths/tools and <=28 rounds', () => {
    const tmpArtifacts = makeTmpDir('theia-perms-');
    const prev = process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR;
    process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR = tmpArtifacts;
    try {
      const res = grantPodPermission({
        podId: 'software-feature-pod-testperm1',
        addReadRoots: ['/srv/aletheia/data/kanban-artifacts/sozo-security-audit', '/srv/aletheia/config/.env'],
        addAllowedTools: ['web_search', 'notify_phone', 'run_server_cmd'],
        extraToolRounds: 50,
        reason: 'Stage 1 needs audit baseline folder and extra verification rounds',
      });
      expect(res.grant.addReadRoots).toEqual(['/srv/aletheia/data/kanban-artifacts/sozo-security-audit']);
      expect(res.grant.addAllowedTools).toEqual(['web_search']);
      expect(res.grant.maxToolRounds).toBe(28);
      expect(res.rejected).toContain('read_root:/srv/aletheia/config/.env');
      expect(res.rejected).toContain('tool:notify_phone');
    } finally {
      if (prev === undefined) delete process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR;
      else process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR = prev;
    }
  });

  it('Dreaming Hygiene skips active pods, archives stale dynamic specialist with WHY receipt, and builds frontier plan.md', async () => {
    const root = makeTmpDir('theia-hygiene-');
    const specsDir = path.join(root, 'prompts', 'specialists');
    const policyPath = path.join(root, 'prompts', 'POLICY.md');
    const telemetryPath = path.join(root, 'data', 'specialist-telemetry.json');
    const logPath = path.join(root, 'data', 'specialist-hygiene-log.jsonl');

    createDynamicSpecialist({
      id: 'stale-temp-specialist',
      mode: 'dark-factory',
      role: 'Temporary unused specialist for hygiene archival test',
      skills: ['temp@1'],
      domainPolicyBullets: ['Keep changes scoped to worktree.', 'Verify with targeted tests.'],
      verificationRubric: ['Targeted tests pass cleanly', 'Zero out-of-scope diffs'],
      specialistsDir: specsDir,
      policyFilePath: policyPath,
      telemetryPath,
    });

    const tenDaysLater = Date.now() + 10 * 24 * 3_600_000;
    // Active pod protection (R8)
    const skipped = await runDreamSpecialistHygiene({
      specialistsDir: specsDir,
      policyFilePath: policyPath,
      telemetryPath,
      logPath,
      activeSpecialistIds: new Set(['stale-temp-specialist']),
      nowMs: tenDaysLater,
    });
    expect(skipped.skippedCount).toBe(1);
    expect(skipped.archivedCount).toBe(0);

    // Unused >7 days => auto-archive with mandatory WHY receipt (R14)
    const archived = await runDreamSpecialistHygiene({
      specialistsDir: specsDir,
      policyFilePath: policyPath,
      telemetryPath,
      logPath,
      activeSpecialistIds: new Set(),
      nowMs: tenDaysLater,
      jevOpts: {
        executor: async () => ({
          content: JSON.stringify({ value: 'retire', confidence: 0.96, reason: '0 uses in 10 days' }),
        }),
      },
    });
    expect(archived.archivedCount).toBe(1);
    const reasonFile = path.join(specsDir, '_archive', 'stale-temp-specialist.reason.json');
    expect(fs.existsSync(reasonFile)).toBe(true);
    const receipt = JSON.parse(fs.readFileSync(reasonFile, 'utf8'));
    expect(receipt.why).toContain('stale-temp-specialist');

    // Frontier plan.md (F36)
    const md = buildPodPlanMarkdown({
      podId: 'software-feature-pod-demo1',
      missionTitle: 'Sozo Stage 0',
      goal: 'Harden anonymisation',
      mode: 'dark-factory',
      teamId: 'software-feature-pod',
      needsFreshDocs: true,
      stages: [
        {
          stage_order: 1,
          specialist_id: 'security-engineering-specialist',
          title: 'Harden anonymise.ts',
          owned_paths: ['src/lib/anonymise.ts'],
          handoff_contract: 'Red-team vitest green',
        },
        { stage_order: 2, specialist_id: 'independent-code-reviewer', title: 'Review' },
      ],
    });
    expect(md).toContain('> [!IMPORTANT]');
    expect(md).toContain('> [!WARNING]');
    expect(md).toContain('```mermaid');
    expect(md).toContain('## Team Ownership & Handoff Matrix');
    expect(md).toContain('### 0. Fresh Documentation Check (JEV-Gated)');
  });
});
