import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compileSpecialistSystemPrompt,
  resolveSpecialistPolicySection,
  validateSpecialistTemplateYaml,
} from './aletheia-specialists.js';
import { selectDarkFactoryBuilder } from './aletheia-gateway.js';

describe('Specialist prompt compilation & task-intent dark-factory routing', () => {
  it('compiles specialist charter, POLICY.md anchor section, bail-out contract, and verification rubric', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-spec-prompt-'));
    try {
      const promptsDir = path.join(tmpDir, 'prompts');
      fs.mkdirSync(promptsDir, { recursive: true });
      fs.writeFileSync(
        path.join(promptsDir, 'POLICY.md'),
        [
          '# Aletheia Policy',
          '',
          '## security-engineering-specialist',
          '- Enforce deny-by-default allowlists.',
          '- Replace FNV-1a with HMAC-SHA256.',
          '',
          '## backend-api-specialist',
          '- Keep API edits minimal.',
        ].join('\n'),
        'utf8',
      );

      const tpl = validateSpecialistTemplateYaml(
        `schema_version: 1
id: security-engineering-specialist
revision: 1
mode: dark-factory
allowed_modes: [dark-factory]
role: Design and red-team cryptographic controls inside scoped worktrees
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
  - "Threat model explicitly names trust boundaries before editing"
  - "No weak primitives remain in security paths"
independent_of: null
gate_policy: AI_PROPOSED_GATE_A
enabled: true
`,
        'security-engineering-specialist.yaml',
      );

      const section = resolveSpecialistPolicySection(tpl.system_prompt_ref, { policyBaseDir: tmpDir });
      expect(section).toContain('Enforce deny-by-default allowlists.');
      expect(section).not.toContain('Keep API edits minimal.');

      const compiled = compileSpecialistSystemPrompt(tpl, 'z-ai/glm-5.3-prime', { policyBaseDir: tmpDir });
      expect(compiled).toContain('You are security-engineering-specialist inside THEIA running on z-ai/glm-5.3-prime.');
      expect(compiled).toContain('Charter: Design and red-team cryptographic controls inside scoped worktrees');
      expect(compiled).toContain('### Domain Policy & Invariants');
      expect(compiled).toContain('Replace FNV-1a with HMAC-SHA256.');
      expect(compiled).toContain('### Specialist Verification Rubric (Mandatory)');
      expect(compiled).toContain('Threat model explicitly names trust boundaries before editing');
      expect(compiled).toContain('Bail-Out Contract:');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('routes Sozo security/V10/crypto goals to security-engineering-specialist even when brief mentions worktree/harness', () => {
    const stage0 = selectDarkFactoryBuilder(
      'Sozo Security Remediation Stage 0: Foundation & V10',
      'Work strictly inside assigned worktree under harness guardrails. Delete localStorage dev flags (devModeEnabled, devUnlocked) and gate on build-time env constant.',
      { repo: 'sozo', cwd: '/srv/aletheia/external-repos/ACC-RemittanceTracker' },
    );
    expect(stage0).toBe('security-engineering-specialist');

    const stage1 = selectDarkFactoryBuilder(
      'Sozo Anonymiser Rebuild',
      'Replace FNV-1a with HMAC-SHA256, add k-anonymity suppression, and run red-team tests inside the worktree.',
      { repo: 'sozo' },
    );
    expect(stage1).toBe('security-engineering-specialist');
  });

  it('does not falsely route Sozo backend work to harness-infra-specialist just because goal mentions worktree', () => {
    const backendTask = selectDarkFactoryBuilder(
      'Sozo Remittance CSV Parser Fix',
      'Fix invoice row matching inside the assigned worktree without modifying canonical repo.',
      { repo: 'sozo', cwd: '/srv/aletheia/external-repos/ACC-RemittanceTracker' },
    );
    expect(backendTask).toBe('backend-api-specialist');
  });

  it('routes infra repo tasks to harness-infra-specialist and UI tasks to frontend-ui-specialist', () => {
    expect(
      selectDarkFactoryBuilder(
        'Tighten pod worktree cleanup',
        'Update pod-promote cleanup inside theia-nerve.',
        { repo: 'theia-nerve', cwd: '/srv/aletheia/stack/theia-nerve' },
      ),
    ).toBe('harness-infra-specialist');

    expect(
      selectDarkFactoryBuilder(
        'Fix mobile popover layout',
        'Adjust Tailwind modal styling and navbar safe-area padding in React component.',
        { repo: 'sozo' },
      ),
    ).toBe('frontend-ui-specialist');
  });

  it('honors explicit specialist override and rejects invalid overrides', () => {
    expect(
      selectDarkFactoryBuilder('Any mission', 'Any goal', {
        specialist: 'security-engineering-specialist',
      }),
    ).toBe('security-engineering-specialist');

    expect(() =>
      selectDarkFactoryBuilder('Any mission', 'Any goal', {
        specialist: 'made-up-specialist',
      }),
    ).toThrow(/INVALID_SPECIALIST_OVERRIDE/);
  });
});
