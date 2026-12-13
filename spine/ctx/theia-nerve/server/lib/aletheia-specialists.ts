/**
 * Aletheia Specialist Sub-Agent Templates & Default-Deny Tool Scoping (v1)
 *
 * Implements:
 *  - Strict v1 YAML/JSON Specialist Template contract (Zod z.strictObject)
 *  - Locked 3-tier open-weight model resolution (zero Grok/xAI, zero Claude/Anthropic)
 *  - Static default-deny tool enforcement (unknown or undeclared tools refused deterministically)
 *  - Scoped read/write root enforcement with strict `nz-tradies` cross-mode isolation
 *  - Deterministic loader & overview projection for `/srv/aletheia/prompts/specialists/`
 *
 * @module
 */

import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { isModelBanned } from './openrouter-pricing.js';

export const DEFAULT_SPECIALISTS_DIR = '/srv/aletheia/prompts/specialists';

export const SPECIALIST_MODES = [
  'dark-factory',
  'debby',
  'kurzgesagt',
  'nz-tradies',
] as const;

export type SpecialistMode = (typeof SPECIALIST_MODES)[number];

export const SPECIALIST_MODEL_TIERS = ['worker', 'value', 'deep'] as const;
export type SpecialistModelTier = (typeof SPECIALIST_MODEL_TIERS)[number];

export const LOCKED_SPECIALIST_TIER_MODELS: Readonly<Record<SpecialistModelTier, string>> = Object.freeze({
  worker: 'qwen/qwen4-max',
  value: 'z-ai/glm-5.3-flash',
  deep: 'xiaomi/mimo-v2.6-pro',
});

export const LOCKED_SPECIALIST_VISION_MODEL = 'google/gemini-3.8-flash';

/**
 * Canonical registry of tool IDs that specialist templates may reference.
 * Any tool outside this registry or outside a template's `allowed_tools` is
 * deterministically refused (default-deny).
 */
export const KNOWN_SPECIALIST_TOOL_IDS = [
  'fetch_url',
  'web_search',
  'ingest_media',
  'run_server_cmd',
  'kanban_list',
  'kanban_create',
  'dispatch_worker',
  'consult_researcher',
  'ask_jev_file',
  'ask_jev_glob',
  'graphify_repo',
  'self_compact',
  'emit_stop_briefing',
  'todo_list',
  'todo_add',
  'todo_complete',
  'journal_log',
  'journal_recent',
  'morning_brief',
  'notify_phone',
  'list_sources',
  'search_vault',
  'read_vault_note',
  'open_source',
  'highlight_passage',
  'zoom_to_region',
  'show_widget_card',
  'suggest_next_inquiries',
  'memory_save',
  'impact_check',
  'ctx_search',
  // Domain-scoped artifact/source tools for specialist contracts
  'read_artifact',
  'write_artifact',
  'read_source',
] as const;

const KNOWN_TOOL_SET = new Set<string>(KNOWN_SPECIALIST_TOOL_IDS);

const KEBAB_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function hasUniqueStrings(values: ReadonlyArray<string>): boolean {
  return new Set(values).size === values.length;
}

function isSafeRootAliasOrPath(root: string): boolean {
  const trimmed = root.trim();
  if (!trimmed) return false;
  if (trimmed.includes('..') || trimmed.includes('\0')) return false;
  if (trimmed === '/' || trimmed === '*' || trimmed === '.' || trimmed === './') return false;
  return true;
}

const NON_TRADIES_MODE_TOKENS = [
  'debby',
  'kurzgesagt',
  'dark-factory',
  'dark_factory',
  'aletheiorama',
  'journal',
  'personal',
  'founder',
];

function isRootAllowedForMode(mode: SpecialistMode, root: string): boolean {
  const normalized = root.trim().toLowerCase().replace(/\\/g, '/');
  if (mode === 'nz-tradies') {
    for (const token of NON_TRADIES_MODE_TOKENS) {
      if (normalized === token || normalized.startsWith(`${token}/`) || normalized.includes(`/${token}/`)) {
        return false;
      }
    }
  }
  return true;
}

export const SpecialistBudgetSchema = z.strictObject({
  max_turns: z.number().int().min(1).max(30),
  max_tool_calls: z.number().int().min(0).max(60),
  max_total_tokens: z.number().int().min(500).max(200_000),
  max_elapsed_seconds: z.number().int().min(5).max(900),
  max_spend_usd: z.number().positive().max(2.0),
  max_retries: z.number().int().min(0).max(3),
});

export const SpecialistBailOutContractSchema = z.strictObject({
  enabled: z.literal(true),
  required_fields: z
    .array(z.string().trim().min(1))
    .min(1)
    .refine(hasUniqueStrings, 'bail_out_contract.required_fields must be unique'),
  escalate_to: z.enum(['gate_a_stop_briefing', 'coordinator', 'human_operator']),
  forbidden_escalations: z
    .array(z.string().trim().min(1))
    .min(1)
    .refine(hasUniqueStrings, 'bail_out_contract.forbidden_escalations must be unique'),
});

export const SpecialistTemplateV1Schema = z
  .strictObject({
    schema_version: z.literal(1),
    id: z.string().trim().regex(KEBAB_ID_RE, 'id must be kebab-case'),
    revision: z.number().int().min(1),
    mode: z.enum(SPECIALIST_MODES),
    allowed_modes: z
      .array(z.enum(SPECIALIST_MODES))
      .min(1)
      .refine(hasUniqueStrings, 'allowed_modes must be unique'),
    role: z.string().trim().min(5).max(240),
    model_tier: z.enum(SPECIALIST_MODEL_TIERS),
    vision: z.boolean(),
    system_prompt_ref: z.string().trim().min(3),
    skills: z
      .array(z.string().trim().min(1))
      .refine(hasUniqueStrings, 'skills must be unique'),
    allowed_tools: z
      .array(z.string().trim().min(1))
      .refine(hasUniqueStrings, 'allowed_tools must be unique')
      .refine(
        (tools) => tools.every((t) => KNOWN_TOOL_SET.has(t)),
        'allowed_tools contains an unknown tool ID',
      ),
    denied_tools: z
      .array(z.string().trim().min(1))
      .refine(hasUniqueStrings, 'denied_tools must be unique'),
    filesystem_access: z.enum(['read_only', 'scoped_write']),
    read_roots: z
      .array(z.string().trim().min(1))
      .refine(hasUniqueStrings, 'read_roots must be unique')
      .refine((roots) => roots.every(isSafeRootAliasOrPath), 'read_roots contains an unsafe root path'),
    write_roots: z
      .array(z.string().trim().min(1))
      .refine(hasUniqueStrings, 'write_roots must be unique')
      .refine((roots) => roots.every(isSafeRootAliasOrPath), 'write_roots contains an unsafe root path'),
    max_tool_rounds: z.number().int().min(1).max(20),
    budget: SpecialistBudgetSchema,
    bail_out_contract: SpecialistBailOutContractSchema,
    verification_rubric: z
      .array(z.string().trim().min(5))
      .min(1)
      .max(10)
      .refine(hasUniqueStrings, 'verification_rubric must be unique'),
    independent_of: z.string().trim().regex(KEBAB_ID_RE).nullable(),
    gate_policy: z.literal('AI_PROPOSED_GATE_A'),
    enabled: z.boolean(),
    origin: z.enum(['core', 'dynamic']).optional(),
    created_at: z.string().trim().min(4).optional(),
    justification: z.string().trim().max(400).optional(),
  })
  .superRefine((tpl, ctx) => {
    if (!tpl.allowed_modes.includes(tpl.mode)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['allowed_modes'],
        message: `allowed_modes must include primary mode "${tpl.mode}"`,
      });
    }

    if (tpl.mode === 'nz-tradies' && (tpl.allowed_modes.length !== 1 || tpl.allowed_modes[0] !== 'nz-tradies')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['allowed_modes'],
        message: 'nz-tradies specialists must be strictly isolated to allowed_modes: [nz-tradies]',
      });
    }

    if (tpl.mode !== 'nz-tradies' && tpl.allowed_modes.includes('nz-tradies')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['allowed_modes'],
        message: 'non-nz-tradies specialists cannot include nz-tradies in allowed_modes',
      });
    }

    const deniedSet = new Set(tpl.denied_tools);
    for (const tool of tpl.allowed_tools) {
      if (deniedSet.has(tool)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['allowed_tools'],
          message: `tool "${tool}" appears in both allowed_tools and denied_tools (deny wins)`,
        });
      }
    }

    if (tpl.filesystem_access === 'read_only' && tpl.write_roots.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['write_roots'],
        message: 'read_only specialists must have empty write_roots',
      });
    }

    if (tpl.filesystem_access === 'scoped_write' && tpl.write_roots.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['write_roots'],
        message: 'scoped_write specialists must declare at least one write_root',
      });
    }

    for (const root of tpl.read_roots) {
      if (!isRootAllowedForMode(tpl.mode, root)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['read_roots'],
          message: `root "${root}" violates mode isolation for "${tpl.mode}"`,
        });
      }
    }

    for (const root of tpl.write_roots) {
      if (!isRootAllowedForMode(tpl.mode, root)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['write_roots'],
          message: `write root "${root}" violates mode isolation for "${tpl.mode}"`,
        });
      }
    }

    if (tpl.independent_of && tpl.independent_of === tpl.id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['independent_of'],
        message: 'independent_of cannot reference the specialist itself',
      });
    }
  });

export type SpecialistTemplateV1 = z.infer<typeof SpecialistTemplateV1Schema>;

export interface LoadedSpecialistTemplate extends SpecialistTemplateV1 {
  sourcePath: string;
  resolvedModel: string;
  visionModel: string | null;
}

export interface SpecialistValidationError {
  file: string;
  error: string;
}

export interface SpecialistRegistryLoadResult {
  directory: string;
  templates: LoadedSpecialistTemplate[];
  errors: SpecialistValidationError[];
  rosterCounts: Record<SpecialistMode, number>;
  enabledCount: number;
  totalCount: number;
  loadedAt: string;
}

// ── Minimal Deterministic YAML v1 Subset Parser (Zero External Deps) ──

function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (ch === '#' && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(line[i - 1]!)) {
        return line.slice(0, i).trimEnd();
      }
    }
  }
  return line.trimEnd();
}

function splitFlowItems(inner: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let depth = 0;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
    } else if (ch === '"' && !inSingle && inner[i - 1] !== '\\') {
      inDouble = !inDouble;
      current += ch;
    } else if (!inSingle && !inDouble) {
      if (ch === '[' || ch === '{') {
        depth++;
        current += ch;
      } else if (ch === ']' || ch === '}') {
        depth = Math.max(0, depth - 1);
        current += ch;
      } else if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) {
    parts.push(current.trim());
  }
  return parts;
}

function parseYamlScalar(raw: string): unknown {
  const val = raw.trim();
  if (val === '' || val === 'null' || val === '~') return null;
  if (val === 'true') return true;
  if (val === 'false') return false;

  if (
    (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
    (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
  ) {
    if (val.startsWith('"')) {
      try {
        return JSON.parse(val);
      } catch {
        return val.slice(1, -1);
      }
    }
    return val.slice(1, -1).replace(/''/g, "'");
  }

  if (val.startsWith('[') && val.endsWith(']')) {
    const inner = val.slice(1, -1).trim();
    if (!inner) return [];
    return splitFlowItems(inner).map(parseYamlScalar);
  }

  if (val.startsWith('{') && val.endsWith('}')) {
    const inner = val.slice(1, -1).trim();
    if (!inner) return {};
    const obj: Record<string, unknown> = {};
    for (const pair of splitFlowItems(inner)) {
      const idx = pair.indexOf(':');
      if (idx === -1) {
        throw new Error(`Invalid inline YAML mapping entry: ${pair}`);
      }
      const key = pair.slice(0, idx).trim().replace(/^['"]|['"]$/g, '');
      const value = pair.slice(idx + 1).trim();
      obj[key] = parseYamlScalar(value);
    }
    return obj;
  }

  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(val)) {
    const num = Number(val);
    if (Number.isFinite(num)) return num;
  }

  return val;
}

interface YamlLine {
  indent: number;
  text: string;
  lineNo: number;
}

function parseYamlBlock(
  lines: YamlLine[],
  startIndex: number,
  expectedIndent: number,
): { value: unknown; nextIndex: number } {
  if (startIndex >= lines.length) {
    return { value: null, nextIndex: startIndex };
  }

  const first = lines[startIndex]!;
  const isArray = first.text.startsWith('- ') || first.text === '-';

  if (isArray) {
    const arr: unknown[] = [];
    let i = startIndex;
    while (i < lines.length) {
      const line = lines[i]!;
      if (line.indent < expectedIndent) break;
      if (line.indent > expectedIndent) {
        throw new Error(`Unexpected indentation at line ${line.lineNo}`);
      }
      if (!(line.text.startsWith('- ') || line.text === '-')) break;

      const rest = line.text === '-' ? '' : line.text.slice(2).trim();
      if (rest.length > 0) {
        arr.push(parseYamlScalar(rest));
        i++;
      } else {
        const nextLine = lines[i + 1];
        if (!nextLine || nextLine.indent <= expectedIndent) {
          arr.push(null);
          i++;
        } else {
          const nested = parseYamlBlock(lines, i + 1, nextLine.indent);
          arr.push(nested.value);
          i = nested.nextIndex;
        }
      }
    }
    return { value: arr, nextIndex: i };
  }

  const obj: Record<string, unknown> = {};
  let i = startIndex;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.indent < expectedIndent) break;
    if (line.indent > expectedIndent) {
      throw new Error(`Unexpected indentation at line ${line.lineNo}`);
    }
    if (line.text.startsWith('- ')) break;

    const colonIdx = line.text.indexOf(':');
    if (colonIdx === -1) {
      throw new Error(`Expected key: value at line ${line.lineNo}: "${line.text}"`);
    }
    const key = line.text.slice(0, colonIdx).trim().replace(/^['"]|['"]$/g, '');
    const rest = line.text.slice(colonIdx + 1).trim();

    if (rest.length > 0) {
      obj[key] = parseYamlScalar(rest);
      i++;
    } else {
      const nextLine = lines[i + 1];
      if (!nextLine || nextLine.indent <= expectedIndent) {
        obj[key] = null;
        i++;
      } else {
        const nested = parseYamlBlock(lines, i + 1, nextLine.indent);
        obj[key] = nested.value;
        i = nested.nextIndex;
      }
    }
  }
  return { value: obj, nextIndex: i };
}

export function parseSpecialistYaml(rawYaml: string): unknown {
  const trimmed = rawYaml.trim();
  if (!trimmed) {
    throw new Error('Empty specialist template');
  }
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed);
  }

  const rawLines = rawYaml.split(/\r?\n/);
  const lines: YamlLine[] = [];
  for (let idx = 0; idx < rawLines.length; idx++) {
    const cleaned = stripInlineComment(rawLines[idx]!);
    if (!cleaned.trim() || cleaned.trim() === '---' || cleaned.trim() === '...') continue;
    const indent = cleaned.length - cleaned.trimStart().length;
    lines.push({
      indent,
      text: cleaned.trim(),
      lineNo: idx + 1,
    });
  }

  if (lines.length === 0) {
    throw new Error('Specialist template contains no YAML entries');
  }

  const { value } = parseYamlBlock(lines, 0, lines[0]!.indent);
  return value;
}

// ── Model Resolution & Policy Guards ──────────────────────────────────

export function resolveSpecialistModel(template: Pick<SpecialistTemplateV1, 'model_tier' | 'vision'>): {
  model: string;
  visionModel: string | null;
} {
  const model = LOCKED_SPECIALIST_TIER_MODELS[template.model_tier];
  if (!model || isModelBanned(model)) {
    throw new Error(`Resolved model "${model}" is banned or unavailable for tier "${template.model_tier}"`);
  }
  const visionModel = template.vision ? LOCKED_SPECIALIST_VISION_MODEL : null;
  if (visionModel && isModelBanned(visionModel)) {
    throw new Error(`Resolved vision model "${visionModel}" is banned`);
  }
  return { model, visionModel };
}

// ── Static Default-Deny Tool & Root Enforcement ───────────────────────

export interface SpecialistToolCheckResult {
  allowed: boolean;
  code?: 'UNKNOWN_TOOL' | 'TOOL_EXPLICITLY_DENIED' | 'TOOL_NOT_IN_ALLOWLIST';
  reason?: string;
}

export function isToolAllowedForSpecialist(
  template: Pick<SpecialistTemplateV1, 'id' | 'allowed_tools' | 'denied_tools'>,
  toolName: string,
): SpecialistToolCheckResult {
  const normalized = String(toolName || '').trim();
  if (!normalized || !KNOWN_TOOL_SET.has(normalized)) {
    return {
      allowed: false,
      code: 'UNKNOWN_TOOL',
      reason: `Tool "${normalized || '(empty)'}" is unknown and refused under default-deny policy for specialist "${template.id}".`,
    };
  }
  if (template.denied_tools.includes(normalized)) {
    return {
      allowed: false,
      code: 'TOOL_EXPLICITLY_DENIED',
      reason: `Tool "${normalized}" is explicitly denied for specialist "${template.id}".`,
    };
  }
  if (!template.allowed_tools.includes(normalized)) {
    return {
      allowed: false,
      code: 'TOOL_NOT_IN_ALLOWLIST',
      reason: `Tool "${normalized}" is outside allowed_tools for specialist "${template.id}" (default-deny).`,
    };
  }
  return { allowed: true };
}

export function filterToolsForSpecialist<T extends { function: { name: string } }>(
  tools: ReadonlyArray<T>,
  template: Pick<SpecialistTemplateV1, 'id' | 'allowed_tools' | 'denied_tools'>,
): T[] {
  return tools.filter((tool) => isToolAllowedForSpecialist(template, tool.function.name).allowed);
}

export interface SpecialistRootCheckResult {
  allowed: boolean;
  reason?: string;
}

function normalizeScopePath(p: string): string {
  return p
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

export function canSpecialistAccessRoot(
  template: Pick<SpecialistTemplateV1, 'id' | 'mode' | 'filesystem_access' | 'read_roots' | 'write_roots'>,
  targetPath: string,
  operation: 'read' | 'write',
): SpecialistRootCheckResult {
  const raw = String(targetPath || '').trim();
  if (!raw || raw.includes('..') || raw.includes('\0')) {
    return {
      allowed: false,
      reason: `Path "${raw}" is invalid or contains path traversal.`,
    };
  }

  if (operation === 'write' && template.filesystem_access === 'read_only') {
    return {
      allowed: false,
      reason: `Specialist "${template.id}" is read_only and cannot perform writes.`,
    };
  }

  const normalizedTarget = normalizeScopePath(raw).toLowerCase();

  // Hard cross-mode barrier for nz-tradies
  if (template.mode === 'nz-tradies' && !isRootAllowedForMode('nz-tradies', normalizedTarget)) {
    return {
      allowed: false,
      reason: `Cross-mode isolation violation: nz-tradies specialist "${template.id}" cannot access "${raw}".`,
    };
  }

  const roots = operation === 'write' ? template.write_roots : template.read_roots;
  if (roots.length === 0) {
    return {
      allowed: false,
      reason: `Specialist "${template.id}" has no authorized ${operation}_roots.`,
    };
  }

  for (const root of roots) {
    const normalizedRoot = normalizeScopePath(root).toLowerCase();
    if (
      normalizedTarget === normalizedRoot ||
      normalizedTarget.startsWith(`${normalizedRoot}/`)
    ) {
      return { allowed: true };
    }
  }

  return {
    allowed: false,
    reason: `Path "${raw}" is outside ${operation}_roots [${roots.join(', ')}] for specialist "${template.id}".`,
  };
}

// ── Validation & Directory Loader ─────────────────────────────────────

export function validateSpecialistTemplateYaml(
  rawYaml: string,
  sourcePath = '<inline>',
): LoadedSpecialistTemplate {
  const parsed = parseSpecialistYaml(rawYaml);
  const validated = SpecialistTemplateV1Schema.parse(parsed);
  const { model, visionModel } = resolveSpecialistModel(validated);
  return {
    ...validated,
    sourcePath,
    resolvedModel: model,
    visionModel,
  };
}

export function resolveSpecialistsDir(overrideDir?: string): string {
  if (overrideDir && overrideDir.trim()) return overrideDir.trim();
  const envDir = process.env.ALETHEIA_SPECIALISTS_DIR;
  if (envDir && envDir.trim()) return envDir.trim();
  return DEFAULT_SPECIALISTS_DIR;
}

function collectYamlFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const files: string[] = [];
  const walk = (current: string) => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && /\.(?:ya?ml)$/i.test(entry.name)) {
        files.push(fullPath);
      }
    }
  };
  walk(dir);
  files.sort((a, b) => a.localeCompare(b));
  return files;
}

export function loadSpecialistTemplates(overrideDir?: string): SpecialistRegistryLoadResult {
  const directory = resolveSpecialistsDir(overrideDir);
  const files = collectYamlFiles(directory);
  const templates: LoadedSpecialistTemplate[] = [];
  const errors: SpecialistValidationError[] = [];
  const seenIds = new Set<string>();
  const rosterCounts: Record<SpecialistMode, number> = {
    'dark-factory': 0,
    debby: 0,
    kurzgesagt: 0,
    'nz-tradies': 0,
  };

  for (const filePath of files) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const tpl = validateSpecialistTemplateYaml(raw, filePath);
      if (seenIds.has(tpl.id)) {
        errors.push({
          file: filePath,
          error: `Duplicate specialist template id "${tpl.id}"`,
        });
        continue;
      }
      seenIds.add(tpl.id);
      templates.push(tpl);
      rosterCounts[tpl.mode] += 1;
    } catch (err) {
      errors.push({
        file: filePath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    directory,
    templates,
    errors,
    rosterCounts,
    enabledCount: templates.filter((t) => t.enabled).length,
    totalCount: templates.length,
    loadedAt: new Date().toISOString(),
  };
}

export function selectSpecialistTemplate(opts: {
  specialistId?: string;
  mode?: string;
  role?: string;
  taskType?: string;
  labels?: ReadonlyArray<string>;
  directory?: string;
}): LoadedSpecialistTemplate | null {
  const loaded = loadSpecialistTemplates(opts.directory);
  if (loaded.templates.length === 0) return null;

  const requestedId = opts.specialistId?.trim().toLowerCase();
  if (requestedId) {
    const exact = loaded.templates.find((t) => t.id === requestedId);
    if (!exact) return null;
    if (opts.mode && !exact.allowed_modes.includes(opts.mode as SpecialistMode)) {
      return null;
    }
    return exact;
  }

  // Check labels for explicit `specialist:<id>` tag
  if (opts.labels && opts.labels.length > 0) {
    for (const label of opts.labels) {
      const m = /^specialist:([a-z0-9-]+)$/i.exec(label.trim());
      if (m) {
        const found = loaded.templates.find((t) => t.id === m[1]!.toLowerCase());
        if (found) {
          if (opts.mode && !found.allowed_modes.includes(opts.mode as SpecialistMode)) {
            return null;
          }
          return found;
        }
      }
    }
  }

  const normalizedMode = opts.mode?.trim().toLowerCase();
  const candidates = normalizedMode && SPECIALIST_MODES.includes(normalizedMode as SpecialistMode)
    ? loaded.templates.filter((t) => t.allowed_modes.includes(normalizedMode as SpecialistMode))
    : loaded.templates.filter((t) => t.mode !== 'nz-tradies'); // Never auto-route into isolated nz-tradies without explicit mode

  if (candidates.length === 0) return null;

  const roleLower = (opts.role || '').trim().toLowerCase();
  if (roleLower) {
    const byIdOrRole = candidates.find(
      (t) =>
        t.id === roleLower ||
        t.id.replace(/-/g, ' ') === roleLower ||
        t.role.toLowerCase().includes(roleLower),
    );
    if (byIdOrRole) return byIdOrRole;
  }

  return null;
}

export interface SpecialistOverviewSummary {
  directory: string;
  totalCount: number;
  enabledCount: number;
  rosterCounts: Record<SpecialistMode, number>;
  errorCount: number;
  errors: SpecialistValidationError[];
  templates: Array<{
    id: string;
    revision: number;
    mode: SpecialistMode;
    allowed_modes: SpecialistMode[];
    role: string;
    model_tier: SpecialistModelTier;
    resolvedModel: string;
    vision: boolean;
    system_prompt_ref: string;
    skills: string[];
    filesystem_access: 'read_only' | 'scoped_write';
    allowed_tools: string[];
    denied_tools: string[];
    read_roots: string[];
    write_roots: string[];
    max_tool_rounds: number;
    independent_of: string | null;
    gate_policy: 'AI_PROPOSED_GATE_A';
    enabled: boolean;
    verification_rubric: string[];
    policySection: string | null;
    compiledSystemPrompt: string;
  }>;
}

export function getSpecialistRegistryOverview(overrideDir?: string): SpecialistOverviewSummary {
  const loaded = loadSpecialistTemplates(overrideDir);
  const policyBaseDir = path.resolve(loaded.directory, '..', '..');
  return {
    directory: loaded.directory,
    totalCount: loaded.totalCount,
    enabledCount: loaded.enabledCount,
    rosterCounts: loaded.rosterCounts,
    errorCount: loaded.errors.length,
    errors: loaded.errors,
    templates: loaded.templates.map((t) => ({
      id: t.id,
      revision: t.revision,
      origin: t.origin ?? 'core',
      mode: t.mode,
      allowed_modes: t.allowed_modes,
      role: t.role,
      model_tier: t.model_tier,
      resolvedModel: t.resolvedModel,
      vision: t.vision,
      system_prompt_ref: t.system_prompt_ref,
      skills: t.skills,
      filesystem_access: t.filesystem_access,
      allowed_tools: t.allowed_tools,
      denied_tools: t.denied_tools,
      read_roots: t.read_roots,
      write_roots: t.write_roots,
      max_tool_rounds: t.max_tool_rounds,
      independent_of: t.independent_of,
      gate_policy: t.gate_policy,
      enabled: t.enabled,
      verification_rubric: t.verification_rubric,
      policySection: resolveSpecialistPolicySection(t.system_prompt_ref, { policyBaseDir }),
      compiledSystemPrompt: compileSpecialistSystemPrompt(t, t.resolvedModel, { policyBaseDir }),
    })),
  };
}

/**
 * Resolve a `system_prompt_ref` like `prompts/POLICY.md#security-engineering-specialist`
 * into the markdown section body under `## <anchor>` (if present on disk).
 */
export function resolveSpecialistPolicySection(
  systemPromptRef: string,
  opts?: { policyBaseDir?: string },
): string | null {
  const ref = (systemPromptRef || '').trim();
  if (!ref) return null;
  const [rawFile, rawAnchor] = ref.split('#', 2);
  if (!rawFile) return null;

  const baseCandidates = [
    opts?.policyBaseDir,
    path.resolve(resolveSpecialistsDir(), '..', '..'),
    '/srv/aletheia',
  ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

  let filePath: string | null = null;
  if (path.isAbsolute(rawFile) && fs.existsSync(rawFile)) {
    filePath = rawFile;
  } else {
    for (const base of baseCandidates) {
      const candidate = path.resolve(base, rawFile);
      if (fs.existsSync(candidate)) {
        filePath = candidate;
        break;
      }
    }
  }
  if (!filePath) return null;

  let content = '';
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  const anchor = (rawAnchor || '').trim().toLowerCase();
  if (!anchor) return content.trim() || null;

  const lines = content.split(/\r?\n/);
  let capturing = false;
  const captured: string[] = [];
  for (const line of lines) {
    const headingMatch = /^##\s+(.+?)\s*$/.exec(line);
    if (headingMatch) {
      const headingSlug = headingMatch[1]!.trim().toLowerCase();
      if (capturing) break;
      if (headingSlug === anchor || headingSlug.replace(/\s+/g, '-') === anchor) {
        capturing = true;
      }
      continue;
    }
    if (capturing) {
      captured.push(line);
    }
  }

  const section = captured.join('\n').trim();
  return section || null;
}

/**
 * Compile a specialist YAML template into an active, domain-scoped system prompt
 * for worker execution (charter, policy section, skills, filesystem scope,
 * bail-out contract, and verification rubric).
 */
export function compileSpecialistSystemPrompt(
  specialist: SpecialistTemplateV1,
  workerModel: string,
  opts?: { policyBaseDir?: string; projectKey?: string; overlaysDir?: string; podPermissions?: PodPermissionGrant | null },
): string {
  const policySection = resolveSpecialistPolicySection(specialist.system_prompt_ref, opts);
  const projectOverlay = opts?.projectKey
    ? resolveSpecialistProjectOverlay(opts.projectKey, specialist.id, opts.overlaysDir)
    : null;
  const effectiveWriteRoots = specialist.write_roots;
  const extraReadRoots = opts?.podPermissions?.addReadRoots ?? [];
  const extraTools = opts?.podPermissions?.addAllowedTools ?? [];

  const lines: string[] = [
    `You are ${specialist.id} inside THEIA running on ${workerModel}.`,
    `Charter: ${specialist.role}`,
    `Mode: ${specialist.mode} · Skills: ${specialist.skills.join(', ') || 'none'} · Access: ${specialist.filesystem_access}`,
    `Write Roots: ${effectiveWriteRoots.length > 0 ? effectiveWriteRoots.join(', ') : '(read-only)'}`,
  ];
  if (extraReadRoots.length > 0 || extraTools.length > 0) {
    lines.push(
      `Coordinator Pod Permission Grants (scoped to this pod only): read_roots=[${extraReadRoots.join(', ') || 'none'}] · extra_tools=[${extraTools.join(', ') || 'none'}]`,
    );
  }
  if (policySection) {
    lines.push('', '### Domain Policy & Invariants', policySection);
  }
  if (projectOverlay) {
    lines.push('', `### Project-Specific Learned Overlay (${opts?.projectKey})`, projectOverlay);
  }
  if (specialist.verification_rubric.length > 0) {
    lines.push(
      '',
      '### Specialist Verification Rubric (Mandatory)',
      ...specialist.verification_rubric.map((item) => `- ${item}`),
    );
  }
  lines.push(
    '',
    '### Mandatory Handoff Summary Format (F33 Team Context Room)',
    'End your final response with:',
    '## Handoff Summary',
    '### Decisions Made',
    '- **Decision:** <what you chose> | **Why:** <concrete reason / tradeoff so downstream specialists do not revert it>',
    '### Open Risks',
    '- <remaining caveats or None>',
    '### Next Stage Instructions',
    '- <exact guidance for the next specialist or reviewer>',
    '',
    '### Permission Escalation Protocol (F41)',
    'If blocked by a missing read path, safe tool, or max_tool_rounds limit, do NOT hack around it or silently fail. Emit:',
    '## PERMISSION_REQUEST',
    '- **Need:** <specific extra read path, safe tool, or extra rounds>',
    '- **Reason:** <why this pod stage needs it>',
    '- **RequestedPathOrTool:** <exact path or tool name>',
    '- **ExtraRounds:** <number if needed>',
    '',
    `Bail-Out Contract: If blocked, stop and emit JSON with [${specialist.bail_out_contract.required_fields.join(', ')}] (escalate_to=${specialist.bail_out_contract.escalate_to}; forbidden: ${specialist.bail_out_contract.forbidden_escalations.join(', ')}).`,
    'Deliver direct, anti-sycophantic, evidence-backed engineering output. Status remains AI_PROPOSED awaiting Gate A human review.',
  );
  return lines.join('\n');
}

// ── F34: Dynamic Specialist Creation, Telemetry & Reversible Archival ──

export const DEFAULT_OVERLAYS_DIR = '/srv/aletheia/prompts/specialist-overlays';
export const DEFAULT_SPECIALIST_TELEMETRY_PATH = '/srv/aletheia/data/specialist-telemetry.json';
const MAX_DYNAMIC_POLICY_CHARS = 800;
const MAX_PROJECT_OVERLAY_CHARS = 2_500;
const MAX_COORDINATOR_MANIFEST_CHARS = 4_000;
const MAX_POD_TOOL_ROUNDS_CEILING = 28;

const SAFE_DYNAMIC_WRITE_ROOTS = ['/srv/aletheia/worktrees', '/srv/aletheia/data/kanban-artifacts'] as const;
const SAFE_DYNAMIC_READ_ROOTS = [
  '/srv/aletheia/worktrees',
  '/srv/aletheia/stack/theia-nerve',
  '/srv/aletheia/external-repos',
  '/srv/aletheia/data/kanban-artifacts',
] as const;

const SAFE_DYNAMIC_SCOPED_WRITE_TOOLS = new Set([
  'read_artifact',
  'write_artifact',
  'ask_jev_file',
  'ask_jev_glob',
  'graphify_repo',
  'web_search',
  'fetch_url',
  'impact_check',
  'emit_stop_briefing',
]);

const SAFE_DYNAMIC_READ_ONLY_TOOLS = new Set([
  'read_artifact',
  'ask_jev_file',
  'ask_jev_glob',
  'graphify_repo',
  'web_search',
  'fetch_url',
  'impact_check',
  'emit_stop_briefing',
]);

const FORBIDDEN_ESCALATION_PATH_RE = /(?:^|\/)(?:\.env(?:\.|$)|\.ssh(?:\/|$)|archive-secrets(?:\/|$)|benchmark(?:\/|$)|\/srv\/aletheia\/config(?:\/|$)|dpi-backend\.env)/i;
const SECRET_LINE_RE = /(?:sk-or-v1-|ghp_|xoxb-|BEGIN\s+(?:RSA|OPENSSH|PRIVATE)\s+KEY|OPENROUTER_API_KEY\s*=|API_KEY\s*=\s*\S{8,})/i;

export interface SpecialistUsageRecord {
  id: string;
  origin: 'core' | 'dynamic';
  createdAt: string;
  usageCount: number;
  passCount: number;
  failCount: number;
  lastUsedAt: string | null;
  justification?: string;
}

export interface CreateDynamicSpecialistInput {
  id: string;
  mode?: SpecialistMode;
  role: string;
  skills: string[];
  domainPolicyBullets: string[];
  verificationRubric: string[];
  filesystemAccess?: 'scoped_write' | 'read_only';
  modelTier?: SpecialistModelTier;
  vision?: boolean;
  allowedTools?: string[];
  maxToolRounds?: number;
  justification?: string;
  specialistsDir?: string;
  policyFilePath?: string;
  telemetryPath?: string;
}

function resolveOverlaysDir(override?: string): string {
  return override?.trim() || process.env.ALETHEIA_SPECIALIST_OVERLAYS_DIR?.trim() || DEFAULT_OVERLAYS_DIR;
}

function resolveTelemetryPath(override?: string): string {
  return override?.trim() || process.env.ALETHEIA_SPECIALIST_TELEMETRY_PATH?.trim() || DEFAULT_SPECIALIST_TELEMETRY_PATH;
}

function resolvePolicyFilePath(override?: string, specialistsDir?: string): string {
  if (override?.trim()) return override.trim();
  const dir = specialistsDir?.trim() || resolveSpecialistsDir();
  return path.resolve(dir, '..', 'POLICY.md');
}

export function readSpecialistTelemetry(telemetryPathOverride?: string): Record<string, SpecialistUsageRecord> {
  const filePath = resolveTelemetryPath(telemetryPathOverride);
  if (!fs.existsSync(filePath)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, SpecialistUsageRecord>) : {};
  } catch {
    return {};
  }
}

function writeSpecialistTelemetry(data: Record<string, SpecialistUsageRecord>, telemetryPathOverride?: string): void {
  const filePath = resolveTelemetryPath(telemetryPathOverride);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function recordSpecialistUsage(
  specialistId: string,
  outcome: 'dispatched' | 'passed' | 'failed',
  opts?: { origin?: 'core' | 'dynamic'; telemetryPath?: string },
): void {
  const id = String(specialistId || '').trim();
  if (!id) return;
  try {
    const all = readSpecialistTelemetry(opts?.telemetryPath);
    const now = new Date().toISOString();
    const cur: SpecialistUsageRecord = all[id] ?? {
      id,
      origin: opts?.origin ?? 'core',
      createdAt: now,
      usageCount: 0,
      passCount: 0,
      failCount: 0,
      lastUsedAt: null,
    };
    if (outcome === 'dispatched') {
      cur.usageCount += 1;
      cur.lastUsedAt = now;
    } else if (outcome === 'passed') {
      cur.passCount += 1;
      cur.lastUsedAt = now;
    } else if (outcome === 'failed') {
      cur.failCount += 1;
      cur.lastUsedAt = now;
    }
    all[id] = cur;
    writeSpecialistTelemetry(all, opts?.telemetryPath);
  } catch {
    // non-fatal telemetry write
  }
}

/**
 * Upsert or remove a `## <specialistId>` section in POLICY.md without duplicating headings (R3).
 */
export function upsertSpecialistPolicySection(
  specialistId: string,
  bullets: string[] | null,
  policyFilePathOverride?: string,
  specialistsDir?: string,
): { policyPath: string; writtenChars: number } {
  const policyPath = resolvePolicyFilePath(policyFilePathOverride, specialistsDir);
  const existing = fs.existsSync(policyPath) ? fs.readFileSync(policyPath, 'utf8') : '# THEIA Policy\n';
  const lines = existing.split(/\r?\n/);
  const targetSlug = specialistId.trim().toLowerCase();

  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) {
      const slug = m[1]!.trim().toLowerCase().replace(/\s+/g, '-');
      if (skipping) {
        skipping = false;
      }
      if (slug === targetSlug) {
        skipping = true;
        continue;
      }
    }
    if (!skipping) out.push(line);
  }

  let writtenChars = 0;
  if (bullets && bullets.length > 0) {
    const cleanBullets = bullets
      .map((b) => b.replace(/\s+/g, ' ').trim())
      .filter((b) => b.length > 0 && !SECRET_LINE_RE.test(b))
      .map((b) => (b.startsWith('- ') ? b : `- ${b}`));
    const body = cleanBullets.join('\n').slice(0, MAX_DYNAMIC_POLICY_CHARS).trim();
    writtenChars = body.length;
    while (out.length > 0 && out[out.length - 1]!.trim() === '') out.pop();
    out.push('', `## ${specialistId}`, body, '');
  }

  fs.mkdirSync(path.dirname(policyPath), { recursive: true });
  fs.writeFileSync(policyPath, `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`, 'utf8');
  return { policyPath, writtenChars };
}

function serializeYamlString(s: string): string {
  return JSON.stringify(String(s));
}

function serializeSpecialistTemplateToYaml(tpl: SpecialistTemplateV1): string {
  const arr = (items: string[]) =>
    items.length === 0 ? '[]' : `\n${items.map((x) => `  - ${serializeYamlString(x)}`).join('\n')}`;
  return [
    `schema_version: ${tpl.schema_version}`,
    `id: ${tpl.id}`,
    `revision: ${tpl.revision}`,
    `origin: ${tpl.origin ?? 'dynamic'}`,
    ...(tpl.created_at ? [`created_at: ${serializeYamlString(tpl.created_at)}`] : []),
    ...(tpl.justification ? [`justification: ${serializeYamlString(tpl.justification)}`] : []),
    `mode: ${tpl.mode}`,
    `allowed_modes:${arr(tpl.allowed_modes)}`,
    `role: ${serializeYamlString(tpl.role)}`,
    `model_tier: ${tpl.model_tier}`,
    `vision: ${tpl.vision ? 'true' : 'false'}`,
    `system_prompt_ref: ${serializeYamlString(tpl.system_prompt_ref)}`,
    `skills:${arr(tpl.skills)}`,
    `allowed_tools:${arr(tpl.allowed_tools)}`,
    `denied_tools:${arr(tpl.denied_tools)}`,
    `filesystem_access: ${tpl.filesystem_access}`,
    `read_roots:${arr(tpl.read_roots)}`,
    `write_roots:${arr(tpl.write_roots)}`,
    `max_tool_rounds: ${tpl.max_tool_rounds}`,
    'budget:',
    `  max_turns: ${tpl.budget.max_turns}`,
    `  max_tool_calls: ${tpl.budget.max_tool_calls}`,
    `  max_total_tokens: ${tpl.budget.max_total_tokens}`,
    `  max_elapsed_seconds: ${tpl.budget.max_elapsed_seconds}`,
    `  max_spend_usd: ${tpl.budget.max_spend_usd}`,
    `  max_retries: ${tpl.budget.max_retries}`,
    'bail_out_contract:',
    `  enabled: ${tpl.bail_out_contract.enabled ? 'true' : 'false'}`,
    `  required_fields:${arr(tpl.bail_out_contract.required_fields).replace(/\n  -/g, '\n    -')}`,
    `  escalate_to: ${tpl.bail_out_contract.escalate_to}`,
    `  forbidden_escalations:${arr(tpl.bail_out_contract.forbidden_escalations).replace(/\n  -/g, '\n    -')}`,
    `verification_rubric:${arr(tpl.verification_rubric)}`,
    `independent_of: ${tpl.independent_of ?? 'null'}`,
    `gate_policy: ${tpl.gate_policy}`,
    `enabled: ${tpl.enabled ? 'true' : 'false'}`,
    '',
  ].join('\n');
}

/**
 * Create a new dynamic specialist inside THEIA's hardcoded containment envelope (F34).
 * Deep Coordinator authors the role/policy/rubric; deterministic code clamps write_roots,
 * denied_tools, model_tier, and gate_policy. No arbitrary roster cap.
 */
export function createDynamicSpecialist(input: CreateDynamicSpecialistInput): {
  ok: true;
  template: LoadedSpecialistTemplate;
  filePath: string;
  policyPath: string;
} {
  const id = String(input.id || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!KEBAB_ID_RE.test(id)) {
    throw new Error(`Invalid specialist id "${input.id}": must be kebab-case [a-z0-9-].`);
  }

  const specialistsDir = input.specialistsDir?.trim() || resolveSpecialistsDir();
  const existing = loadSpecialistTemplates(specialistsDir);
  const existingMatch = existing.templates.find((t) => t.id === id);
  if (existingMatch && (existingMatch.origin ?? 'core') === 'core') {
    throw new Error(`Cannot overwrite core specialist "${id}". Choose a distinct kebab-case id or reuse "${id}".`);
  }

  const mode: SpecialistMode = input.mode && (SPECIALIST_MODES as readonly string[]).includes(input.mode) ? input.mode : 'dark-factory';
  const role = String(input.role || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  if (role.length < 5) throw new Error('Specialist role charter must be at least 5 characters.');

  const domainPolicyBullets = (input.domainPolicyBullets || [])
    .map((b) => String(b).replace(/\s+/g, ' ').trim())
    .filter((b) => b.length >= 5);
  if (domainPolicyBullets.length < 2) {
    throw new Error('createDynamicSpecialist requires at least 2 concrete domainPolicyBullets.');
  }

  const verificationRubric = Array.from(
    new Set(
      (input.verificationRubric || [])
        .map((r) => String(r).replace(/\s+/g, ' ').trim())
        .filter((r) => r.length >= 5),
    ),
  ).slice(0, 8);
  if (verificationRubric.length < 2) {
    throw new Error('createDynamicSpecialist requires at least 2 concrete verificationRubric items.');
  }

  const filesystemAccess: 'scoped_write' | 'read_only' = input.filesystemAccess === 'read_only' ? 'read_only' : 'scoped_write';
  const modelTier: SpecialistModelTier =
    input.modelTier && (SPECIALIST_MODEL_TIERS as readonly string[]).includes(input.modelTier) ? input.modelTier : 'worker';

  const safePool = filesystemAccess === 'read_only' ? SAFE_DYNAMIC_READ_ONLY_TOOLS : SAFE_DYNAMIC_SCOPED_WRITE_TOOLS;
  const requestedTools = (input.allowedTools || []).filter((t) => safePool.has(t));
  const allowedTools = Array.from(
    new Set(
      requestedTools.length > 0
        ? [...requestedTools, 'read_artifact', 'emit_stop_briefing']
        : filesystemAccess === 'read_only'
          ? ['read_artifact', 'ask_jev_file', 'ask_jev_glob', 'web_search', 'fetch_url', 'emit_stop_briefing']
          : ['read_artifact', 'write_artifact', 'ask_jev_file', 'ask_jev_glob', 'graphify_repo', 'web_search', 'fetch_url', 'emit_stop_briefing'],
    ),
  );
  const deniedTools = filesystemAccess === 'read_only' ? ['write_artifact', 'notify_phone'] : ['notify_phone'];
  const skills = Array.from(
    new Set((input.skills || []).map((s) => String(s).trim()).filter(Boolean)),
  ).slice(0, 8);
  if (skills.length === 0) skills.push(`${mode}@1`);

  const nowIso = new Date().toISOString();
  const candidate: SpecialistTemplateV1 = SpecialistTemplateV1Schema.parse({
    schema_version: 1,
    id,
    revision: existingMatch ? existingMatch.revision + 1 : 1,
    origin: 'dynamic',
    created_at: existingMatch?.created_at || nowIso,
    ...(input.justification?.trim() ? { justification: input.justification.trim().slice(0, 380) } : {}),
    mode,
    allowed_modes: [mode],
    role,
    model_tier: modelTier,
    vision: Boolean(input.vision),
    system_prompt_ref: `prompts/POLICY.md#${id}`,
    skills,
    allowed_tools: allowedTools,
    denied_tools: deniedTools,
    filesystem_access: filesystemAccess,
    read_roots: [...SAFE_DYNAMIC_READ_ROOTS],
    write_roots: filesystemAccess === 'read_only' ? [] : [...SAFE_DYNAMIC_WRITE_ROOTS],
    max_tool_rounds: Math.max(4, Math.min(18, Math.round(input.maxToolRounds ?? 14))),
    budget: {
      max_turns: 16,
      max_tool_calls: 28,
      max_total_tokens: 180_000,
      max_elapsed_seconds: 900,
      max_spend_usd: 1.25,
      max_retries: 2,
    },
    bail_out_contract: {
      enabled: true,
      required_fields: ['reason', 'blocked_step', 'what_would_unblock_me'],
      escalate_to: 'gate_a_stop_briefing',
      forbidden_escalations: ['silent_fallback', 'fabricated_evidence'],
    },
    verification_rubric: verificationRubric,
    independent_of: null,
    gate_policy: 'AI_PROPOSED_GATE_A',
    enabled: true,
  });

  const resolvedModelInfo = resolveSpecialistModel(candidate);
  const resolvedModelStr = typeof resolvedModelInfo === 'string' ? resolvedModelInfo : resolvedModelInfo.model;
  if (isModelBanned(resolvedModelStr)) {
    throw new Error(`Resolved model "${resolvedModelStr}" is prohibited.`);
  }

  fs.mkdirSync(specialistsDir, { recursive: true });
  const filePath = path.join(specialistsDir, `${id}.yaml`);
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, serializeSpecialistTemplateToYaml(candidate), 'utf8');
  fs.renameSync(tmp, filePath);

  const { policyPath } = upsertSpecialistPolicySection(id, domainPolicyBullets, input.policyFilePath, specialistsDir);

  const telemetry = readSpecialistTelemetry(input.telemetryPath);
  telemetry[id] = telemetry[id] ?? {
    id,
    origin: 'dynamic',
    createdAt: nowIso,
    usageCount: 0,
    passCount: 0,
    failCount: 0,
    lastUsedAt: null,
    justification: input.justification?.trim().slice(0, 380),
  };
  writeSpecialistTelemetry(telemetry, input.telemetryPath);

  const reloaded = loadSpecialistTemplates(specialistsDir);
  const loadedTpl = reloaded.templates.find((t) => t.id === id);
  if (!loadedTpl) {
    throw new Error(`Dynamic specialist "${id}" wrote to ${filePath} but failed reload validation.`);
  }
  return { ok: true, template: loadedTpl, filePath, policyPath };
}

/**
 * Reversibly archive a dynamic specialist to `_archive/` with a mandatory `why` receipt (F35 / R14).
 * Never touches `origin: 'core'` specialists.
 */
export function archiveDynamicSpecialist(
  specialistId: string,
  receipt: {
    action: 'retire' | 'consolidate';
    why: string;
    evidence: Record<string, unknown>;
    consolidatedInto?: string;
  },
  opts?: { specialistsDir?: string; policyFilePath?: string },
): { ok: boolean; archivedPath?: string; reasonPath?: string; error?: string } {
  const specialistsDir = opts?.specialistsDir?.trim() || resolveSpecialistsDir();
  const loaded = loadSpecialistTemplates(specialistsDir);
  const tpl = loaded.templates.find((t) => t.id === specialistId);
  if (!tpl) return { ok: false, error: `Specialist "${specialistId}" not found.` };
  if ((tpl.origin ?? 'core') !== 'dynamic') {
    return { ok: false, error: `Refused: "${specialistId}" is a core specialist and cannot be auto-archived.` };
  }

  const archiveDir = path.join(specialistsDir, '_archive');
  fs.mkdirSync(archiveDir, { recursive: true });
  const srcPath = (tpl as { sourcePath?: string; filePath?: string }).sourcePath ||
    (tpl as { filePath?: string }).filePath ||
    path.join(specialistsDir, `${specialistId}.yaml`);
  const archivedPath = path.join(archiveDir, `${specialistId}.yaml`);
  const reasonPath = path.join(archiveDir, `${specialistId}.reason.json`);

  fs.renameSync(srcPath, archivedPath);
  fs.writeFileSync(
    reasonPath,
    JSON.stringify(
      {
        specialistId,
        archivedAt: new Date().toISOString(),
        action: receipt.action,
        why: receipt.why,
        ...(receipt.consolidatedInto ? { consolidatedInto: receipt.consolidatedInto } : {}),
        evidence: receipt.evidence,
        restoreCommand: `mv "${archivedPath}" "${srcPath}"`,
      },
      null,
      2,
    ),
    'utf8',
  );
  upsertSpecialistPolicySection(specialistId, null, opts?.policyFilePath, specialistsDir);
  return { ok: true, archivedPath, reasonPath };
}

// ── F37: Project-Scoped Specialist Overlays ──────────────────────────

function sanitizeProjectKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function resolveSpecialistProjectOverlay(
  projectKey: string,
  specialistId: string,
  overlaysDirOverride?: string,
): string | null {
  const safeProj = sanitizeProjectKey(projectKey);
  if (!safeProj) return null;
  const root = path.join(resolveOverlaysDir(overlaysDirOverride), safeProj);
  const parts: string[] = [];
  for (const fname of ['_shared.md', `${specialistId}.md`]) {
    const p = path.join(root, fname);
    if (fs.existsSync(p)) {
      try {
        const txt = fs.readFileSync(p, 'utf8').trim();
        if (txt) parts.push(txt);
      } catch {
        // ignore unreadable overlay
      }
    }
  }
  if (parts.length === 0) return null;
  const combined = parts.join('\n\n').trim();
  return combined.length <= MAX_PROJECT_OVERLAY_CHARS
    ? combined
    : `${combined.slice(0, MAX_PROJECT_OVERLAY_CHARS - 40)}\n...[overlay capped at ${MAX_PROJECT_OVERLAY_CHARS} chars]`;
}

export function upsertSpecialistProjectOverlay(
  projectKey: string,
  specialistId: string,
  lesson: string,
  overlaysDirOverride?: string,
): { ok: true; filePath: string; totalChars: number; deduplicated: boolean } {
  const safeProj = sanitizeProjectKey(projectKey);
  if (!safeProj) throw new Error('projectKey is required.');
  const safeSpec = specialistId === '_shared' ? '_shared' : sanitizeProjectKey(specialistId);
  if (!safeSpec) throw new Error('specialistId is required.');

  const cleanLesson = String(lesson || '').replace(/\s+/g, ' ').trim();
  if (cleanLesson.length < 8) throw new Error('lesson must be at least 8 characters.');
  if (SECRET_LINE_RE.test(cleanLesson)) {
    throw new Error('Refused: lesson appears to contain a secret or credential.');
  }

  const root = path.join(resolveOverlaysDir(overlaysDirOverride), safeProj);
  fs.mkdirSync(root, { recursive: true });
  const filePath = path.join(root, `${safeSpec}.md`);
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : `# Project Overlay: ${safeProj} / ${safeSpec}\n`;
  const lines = existing.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const bullet = cleanLesson.startsWith('- ') ? cleanLesson : `- ${cleanLesson}`;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const alreadyPresent = lines.some((l) => norm(l) === norm(bullet));

  if (!alreadyPresent) {
    lines.push(bullet);
  }
  // Enforce <= MAX_PROJECT_OVERLAY_CHARS cap by trimming oldest bullets after header (R9)
  let content = `${lines.join('\n')}\n`;
  while (content.length > MAX_PROJECT_OVERLAY_CHARS && lines.length > 2) {
    lines.splice(1, 1);
    content = `${lines.join('\n')}\n`;
  }
  fs.writeFileSync(filePath, content, 'utf8');
  return { ok: true, filePath, totalChars: content.length, deduplicated: alreadyPresent };
}

// ── F40: Live Coordinator Harness & Specialist Manifest ──────────────

export function buildLiveCoordinatorHarnessManifest(opts?: {
  specialistsDir?: string;
  preferredMode?: SpecialistMode;
}): string {
  const loaded = loadSpecialistTemplates(opts?.specialistsDir);
  const enabled = loaded.templates.filter((t) => t.enabled);
  const sorted = [...enabled].sort((a, b) => {
    if (opts?.preferredMode) {
      const am = a.mode === opts.preferredMode ? 0 : 1;
      const bm = b.mode === opts.preferredMode ? 0 : 1;
      if (am !== bm) return am - bm;
    }
    return a.id.localeCompare(b.id);
  });

  const rows: string[] = [];
  for (const t of sorted) {
    const tag = (t.origin ?? 'core') === 'dynamic' ? 'dynamic' : 'core';
    const row = `- \`${t.id}\` [${t.mode}/${tag}/${t.filesystem_access}]: ${t.role.slice(0, 72)}`;
    rows.push(row.slice(0, 110));
  }

  const header = [
    `=== LIVE SPECIALIST ROSTER & META-HARNESS CONTRACT (${enabled.length} active) ===`,
    '1. Team Composition (`dispatch_pod`): Compose `stagesPlan` with 1–4 specialists in ANY order from the roster below (`[{ specialist, stageGoal, ownedPaths, handoffContract }]`); `independent-code-reviewer` is appended automatically.',
    '2. Dynamic Creation (`create_specialist`): ONLY mint a new specialist if NO existing specialist fits. Supply `id`, `mode`, `role`, `skills[]`, `>=2 domainPolicyBullets`, `>=2 verificationRubric`, and `justification`. JEV 1.14 checks overlap first; containment is enforced automatically; 12h Dreaming Hygiene audits dynamic roles.',
    '3. Project Memory (`learn_project_overlay`): Save durable project-specific invariants per `projectKey` + `specialistId` (or `_shared`).',
    '4. Permission Escalation (`grant_pod_permission`): If a worker emits `PERMISSION_REQUEST`, grant bounded per-pod `addReadRoots`, `addAllowedTools`, or `extraToolRounds` (<=28). Canonical repos stay read-only to workers; secrets stay denied.',
    'Active Specialists:',
  ];

  let body = [...header, ...rows].join('\n');
  if (body.length > MAX_COORDINATOR_MANIFEST_CHARS) {
    body = `${body.slice(0, MAX_COORDINATOR_MANIFEST_CHARS - 52)}\n...[manifest capped at ${MAX_COORDINATOR_MANIFEST_CHARS} chars]`;
  }
  return body;
}

// ── F41: Dynamic Pod-Scoped Permission Escalation ────────────────────

export interface PodPermissionGrant {
  podId: string;
  addReadRoots: string[];
  addAllowedTools: string[];
  maxToolRounds?: number;
  history: Array<{
    ts: string;
    reason: string;
    addReadRoots: string[];
    addAllowedTools: string[];
    extraToolRounds?: number;
  }>;
}

function podPermissionsFilePath(podId: string): string {
  const safe = String(podId || '').trim();
  if (!/^[a-zA-Z0-9_-]{3,80}$/.test(safe)) {
    throw new Error(`Invalid podId "${podId}" for pod permissions.`);
  }
  const root = process.env.ALETHEIA_KANBAN_ARTIFACTS_DIR?.trim() || '/srv/aletheia/data/kanban-artifacts';
  return path.join(root, safe, 'pod-permissions.json');
}

export function readPodPermissions(podId: string): PodPermissionGrant | null {
  try {
    const filePath = podPermissionsFilePath(podId);
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as PodPermissionGrant;
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

export function grantPodPermission(input: {
  podId: string;
  addReadRoots?: string[];
  addAllowedTools?: string[];
  extraToolRounds?: number;
  reason: string;
}): { ok: true; grant: PodPermissionGrant; rejected: string[] } {
  const reason = String(input.reason || '').trim();
  if (reason.length < 5) throw new Error('grantPodPermission requires a clear reason (>= 5 chars).');

  const filePath = podPermissionsFilePath(input.podId);
  const existing: PodPermissionGrant = readPodPermissions(input.podId) ?? {
    podId: input.podId,
    addReadRoots: [],
    addAllowedTools: [],
    history: [],
  };

  const rejected: string[] = [];
  const safeReadRoots: string[] = [];
  for (const r of input.addReadRoots || []) {
    const clean = String(r).trim();
    if (!clean) continue;
    if (FORBIDDEN_ESCALATION_PATH_RE.test(clean) || !clean.startsWith('/srv/aletheia/')) {
      rejected.push(`read_root:${clean}`);
      continue;
    }
    safeReadRoots.push(clean);
  }

  const safeTools: string[] = [];
  for (const t of input.addAllowedTools || []) {
    const clean = String(t).trim();
    if (!clean) continue;
    if (clean === 'notify_phone' || clean === 'run_server_cmd' || !SAFE_DYNAMIC_SCOPED_WRITE_TOOLS.has(clean)) {
      rejected.push(`tool:${clean}`);
      continue;
    }
    safeTools.push(clean);
  }

  const nextRounds =
    typeof input.extraToolRounds === 'number' && Number.isFinite(input.extraToolRounds) && input.extraToolRounds > 0
      ? Math.min(MAX_POD_TOOL_ROUNDS_CEILING, Math.max(existing.maxToolRounds ?? 14, 14 + Math.round(input.extraToolRounds)))
      : existing.maxToolRounds;

  const grant: PodPermissionGrant = {
    podId: input.podId,
    addReadRoots: Array.from(new Set([...existing.addReadRoots, ...safeReadRoots])).slice(0, 12),
    addAllowedTools: Array.from(new Set([...existing.addAllowedTools, ...safeTools])).slice(0, 12),
    ...(typeof nextRounds === 'number' ? { maxToolRounds: nextRounds } : {}),
    history: [
      ...existing.history,
      {
        ts: new Date().toISOString(),
        reason: reason.slice(0, 260),
        addReadRoots: safeReadRoots,
        addAllowedTools: safeTools,
        ...(typeof input.extraToolRounds === 'number' ? { extraToolRounds: Math.round(input.extraToolRounds) } : {}),
      },
    ].slice(-20),
  };

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(grant, null, 2), 'utf8');
  return { ok: true, grant, rejected };
}
