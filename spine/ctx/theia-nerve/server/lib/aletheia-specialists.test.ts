import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import app from '../routes/aletheia-api.js';
import { assembleWorkerPrompt } from './aletheia-prompt-assembly.js';
import {
  DEFAULT_SPECIALISTS_DIR,
  LOCKED_SPECIALIST_TIER_MODELS,
  LOCKED_SPECIALIST_VISION_MODEL,
  canSpecialistAccessRoot,
  filterToolsForSpecialist,
  getSpecialistRegistryOverview,
  isToolAllowedForSpecialist,
  loadSpecialistTemplates,
  selectSpecialistTemplate,
  validateSpecialistTemplateYaml,
} from './aletheia-specialists.js';
import { executeTheiaTool, getAdvertisedTheiaTools } from './aletheia-tools.js';
import { isModelBanned } from './openrouter-pricing.js';

const VALID_TRADIES_YAML = `
schema_version: 1
id: quote-compliance-pricing-checker
revision: 1
mode: nz-tradies
allowed_modes: [nz-tradies]
role: Compare candidate quote proposal against redacted intake and approved NZD price book
model_tier: value
vision: false
system_prompt_ref: prompts/POLICY.md#quote-compliance-pricing-checker
skills: [nz-quote-source-check@1]
allowed_tools: [read_artifact, read_source, emit_stop_briefing]
denied_tools: [run_server_cmd, write_artifact, read_vault_note]
filesystem_access: read_only
read_roots: [nz-tradies/redacted_intake, nz-tradies/approved_price_book]
write_roots: []
max_tool_rounds: 4
budget:
  max_turns: 4
  max_tool_calls: 8
  max_total_tokens: 12000
  max_elapsed_seconds: 90
  max_spend_usd: 0.05
  max_retries: 1
bail_out_contract:
  enabled: true
  required_fields: [operation, target, reason, evidence_needed]
  escalate_to: gate_a_stop_briefing
  forbidden_escalations: [write_artifact, send, approve]
verification_rubric:
  - "Independently flags omissions and contradictions"
  - "Never guesses missing prices"
independent_of: quote-spec-extractor
gate_policy: AI_PROPOSED_GATE_A
enabled: true
`;

describe('Specialist Sub-Agent Templates (v1 YAML schema, default-deny, isolation, overview)', () => {
  const origDir = process.env.ALETHEIA_SPECIALISTS_DIR;
  let tmpDir: string | null = null;

  afterEach(() => {
    if (origDir === undefined) delete process.env.ALETHEIA_SPECIALISTS_DIR;
    else process.env.ALETHEIA_SPECIALISTS_DIR = origDir;
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
  });

  it('validates a strict v1 YAML specialist template and resolves locked open-weight models', () => {
    const tpl = validateSpecialistTemplateYaml(VALID_TRADIES_YAML);
    expect(tpl.id).toBe('quote-compliance-pricing-checker');
    expect(tpl.mode).toBe('nz-tradies');
    expect(tpl.resolvedModel).toBe(LOCKED_SPECIALIST_TIER_MODELS.value);
    expect(isModelBanned(tpl.resolvedModel)).toBe(false);
    expect(tpl.visionModel).toBeNull();
  });

  it('rejects unknown keys, invalid schema_version, read_only write_roots, and overlapping allow/deny tools', () => {
    expect(() =>
      validateSpecialistTemplateYaml(`${VALID_TRADIES_YAML}\nextra_unknown_field: true\n`),
    ).toThrow();

    expect(() =>
      validateSpecialistTemplateYaml(VALID_TRADIES_YAML.replace('schema_version: 1', 'schema_version: 2')),
    ).toThrow();

    expect(() =>
      validateSpecialistTemplateYaml(
        VALID_TRADIES_YAML.replace('write_roots: []', 'write_roots: [nz-tradies/draft_outbox]'),
      ),
    ).toThrow(/empty write_roots/i);

    expect(() =>
      validateSpecialistTemplateYaml(
        VALID_TRADIES_YAML.replace(
          'allowed_tools: [read_artifact, read_source, emit_stop_briefing]',
          'allowed_tools: [read_artifact, run_server_cmd]',
        ),
      ),
    ).toThrow(/both allowed_tools and denied_tools/i);

    expect(() =>
      validateSpecialistTemplateYaml(
        VALID_TRADIES_YAML.replace(
          'allowed_tools: [read_artifact, read_source, emit_stop_briefing]',
          'allowed_tools: [read_artifact, nonexistent_shell_tool]',
        ),
      ),
    ).toThrow(/unknown tool ID/i);
  });

  it('enforces strict nz-tradies cross-mode isolation in schema validation and root checks', () => {
    // nz-tradies cannot declare debby in allowed_modes or read_roots
    expect(() =>
      validateSpecialistTemplateYaml(
        VALID_TRADIES_YAML.replace('allowed_modes: [nz-tradies]', 'allowed_modes: [nz-tradies, debby]'),
      ),
    ).toThrow(/strictly isolated/i);

    expect(() =>
      validateSpecialistTemplateYaml(
        VALID_TRADIES_YAML.replace(
          'read_roots: [nz-tradies/redacted_intake, nz-tradies/approved_price_book]',
          'read_roots: [nz-tradies/redacted_intake, debby/manuscript]',
        ),
      ),
    ).toThrow(/mode isolation/i);

    const tradiesTpl = validateSpecialistTemplateYaml(VALID_TRADIES_YAML);
    expect(canSpecialistAccessRoot(tradiesTpl, 'nz-tradies/redacted_intake/lead-1.json', 'read').allowed).toBe(true);
    expect(canSpecialistAccessRoot(tradiesTpl, 'debby/manuscript/ch1.md', 'read').allowed).toBe(false);
    expect(canSpecialistAccessRoot(tradiesTpl, 'debby/sources/aquinas.md', 'read').allowed).toBe(false);
    expect(canSpecialistAccessRoot(tradiesTpl, '../debby/manuscript/ch1.md', 'read').allowed).toBe(false);
    expect(canSpecialistAccessRoot(tradiesTpl, 'nz-tradies/redacted_intake/lead-1.json', 'write').allowed).toBe(false);
  });

  it('enforces static default-deny tool scoping in both advertisement and runtime execution', async () => {
    const tradiesTpl = validateSpecialistTemplateYaml(VALID_TRADIES_YAML);

    // Static check
    expect(isToolAllowedForSpecialist(tradiesTpl, 'emit_stop_briefing').allowed).toBe(true);
    expect(isToolAllowedForSpecialist(tradiesTpl, 'run_server_cmd').allowed).toBe(false);
    expect(isToolAllowedForSpecialist(tradiesTpl, 'fetch_url').allowed).toBe(false);
    expect(isToolAllowedForSpecialist(tradiesTpl, 'made_up_tool').allowed).toBe(false);

    // Advertised tools intersection
    const advertised = getAdvertisedTheiaTools({ specialist: tradiesTpl });
    const advertisedNames = advertised.map((t) => t.function.name);
    expect(advertisedNames).toEqual(['emit_stop_briefing']);

    const filtered = filterToolsForSpecialist(
      [
        { function: { name: 'emit_stop_briefing' } },
        { function: { name: 'run_server_cmd' } },
        { function: { name: 'read_vault_note' } },
      ],
      tradiesTpl,
    );
    expect(filtered.map((f) => f.function.name)).toEqual(['emit_stop_briefing']);

    // Runtime execution refusal (default-deny)
    const deniedOutcome = await executeTheiaTool(
      'run_server_cmd',
      JSON.stringify({ command: 'ls' }),
      {
        sessionKey: 'test-session',
        runId: 'test-run',
        projectMode: 'nz-tradies',
        specialist: tradiesTpl,
        dispatchWorker: async () => {
          throw new Error('should not be called');
        },
      },
    );
    expect(deniedOutcome.ok).toBe(false);
    const deniedPayload = JSON.parse(deniedOutcome.output);
    expect(deniedPayload.blocked).toBe(true);
    expect(deniedPayload.code).toBe('SPECIALIST_TOOL_DENIED');
    expect(deniedPayload.bail_out_required).toBe(true);

    // Even if a template had read_vault_note allowed, nz-tradies cannot read debby paths
    const syntheticTradiesReader = {
      ...tradiesTpl,
      allowed_tools: ['read_vault_note'],
      denied_tools: ['run_server_cmd'],
    };
    const crossModeRead = await executeTheiaTool(
      'read_vault_note',
      JSON.stringify({ vault_path: 'debby/manuscript/chapter-1.md' }),
      {
        sessionKey: 'test-session',
        runId: 'test-run',
        projectMode: 'nz-tradies',
        specialist: syntheticTradiesReader,
        dispatchWorker: async () => {
          throw new Error('should not be called');
        },
      },
    );
    expect(crossModeRead.ok).toBe(false);
    const crossModePayload = JSON.parse(crossModeRead.output);
    expect(crossModePayload.blocked).toBe(true);
    expect(crossModePayload.code).toBe('SPECIALIST_ROOT_DENIED');
  });

  it('loads all seeded mode rosters under /srv/aletheia/prompts/specialists with zero errors and locked models only', () => {
    const loaded = loadSpecialistTemplates(DEFAULT_SPECIALISTS_DIR);
    expect(loaded.errors).toEqual([]);
    expect(loaded.totalCount).toBe(15);
    expect(loaded.rosterCounts['dark-factory']).toBe(5);
    expect(loaded.rosterCounts.debby).toBe(4);
    expect(loaded.rosterCounts.kurzgesagt).toBe(3);
    expect(loaded.rosterCounts['nz-tradies']).toBe(3);

    const allowedModels = new Set([
      ...Object.values(LOCKED_SPECIALIST_TIER_MODELS),
      LOCKED_SPECIALIST_VISION_MODEL,
    ]);
    for (const tpl of loaded.templates) {
      expect(allowedModels.has(tpl.resolvedModel)).toBe(true);
      expect(isModelBanned(tpl.resolvedModel)).toBe(false);
      if (tpl.visionModel) {
        expect(tpl.visionModel).toBe(LOCKED_SPECIALIST_VISION_MODEL);
        expect(isModelBanned(tpl.visionModel)).toBe(false);
      }
    }

    // Selection isolates nz-tradies unless explicitly requested with nz-tradies mode or specialistId
    expect(selectSpecialistTemplate({ specialistId: 'quote-compliance-pricing-checker', mode: 'debby' })).toBeNull();
    expect(
      selectSpecialistTemplate({ specialistId: 'quote-compliance-pricing-checker', mode: 'nz-tradies' })?.id,
    ).toBe('quote-compliance-pricing-checker');
  });

  it('injects specialist contract, tools, roots, and Gate A bail_out boundaries into assembleWorkerPrompt', () => {
    const tpl = validateSpecialistTemplateYaml(VALID_TRADIES_YAML);
    const prompt = assembleWorkerPrompt({
      lane: 'specialist_worker',
      role: tpl.role,
      compiledSystemPrompt: 'Check candidate quote against approved price book.',
      compiledTaskPrompt: 'Verify quote #42.',
      specialist: tpl,
      activeModel: tpl.resolvedModel,
    });

    expect(prompt).toContain('SPECIALIST SUB-AGENT CONTRACT (quote-compliance-pricing-checker@v1)');
    expect(prompt).toContain('STATIC DEFAULT-DENY');
    expect(prompt).toContain('read_artifact, read_source, emit_stop_briefing');
    expect(prompt).toContain('nz-tradies/redacted_intake');
    expect(prompt).toContain('AI_PROPOSED_GATE_A');
    expect(prompt).toContain('bail_out');
  });

  it('exposes loaded specialist templates and roster counts in GET /api/aletheia/harness/overview', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specialists-overview-'));
    fs.writeFileSync(path.join(tmpDir, 'quote-checker.yaml'), VALID_TRADIES_YAML, 'utf8');
    process.env.ALETHEIA_SPECIALISTS_DIR = tmpDir;

    const overviewDirect = getSpecialistRegistryOverview();
    expect(overviewDirect.totalCount).toBe(1);
    expect(overviewDirect.rosterCounts['nz-tradies']).toBe(1);

    const res = await app.request('/api/aletheia/harness/overview');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      specialists: {
        totalCount: number;
        enabledCount: number;
        rosterCounts: Record<string, number>;
        templates: Array<{ id: string; mode: string; resolvedModel: string }>;
      };
    };
    expect(body.ok).toBe(true);
    expect(body.specialists.totalCount).toBe(1);
    expect(body.specialists.enabledCount).toBe(1);
    expect(body.specialists.rosterCounts['nz-tradies']).toBe(1);
    expect(body.specialists.templates[0]?.id).toBe('quote-compliance-pricing-checker');
    expect(body.specialists.templates[0]?.resolvedModel).toBe('z-ai/glm-5.3-flash');
  });
});
