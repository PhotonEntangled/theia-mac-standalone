/**
 * The Skills Engine runs declarative procedures for common desktop tasks
 * before falling back to computer use. A skill is data: a list of steps, each
 * naming a tool from the fixed allowlist below, plus one verification that
 * checks the real outcome. Nothing in a skill is ever executed as code.
 *
 * Distinct from the config-file "skills" in jarvis-skills.config.json, which
 * are user-defined tools for the voice agent.
 */

export type SkillPlatform = 'darwin' | 'win32' | 'linux';

export const CAPABILITIES = [
  'launch_app',
  'close_app',
  'focus_app',
  'arrange_windows',
  'switch_monitor',
  'open_url',
  'locate_file',
  'set_volume',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export type ParamType = 'app' | 'url' | 'text' | 'number' | 'display';

export interface SkillParameter {
  name: string;
  type: ParamType;
  required?: boolean;
  min?: number;
  max?: number;
}

/** Which of a step's two routes to take; left out means the first (A61). */
export type StepVia = 'default' | 'alternate';

/** Every step a skill may contain. Arguments name parameters, never values. */
export type SkillStep =
  | { tool: 'resolve_app'; param: string }
  | { tool: 'launch_app'; param: string; via: 'default' | 'alternate' }
  | { tool: 'activate_app'; param: string }
  | { tool: 'quit_app'; param: string; via?: StepVia }
  | { tool: 'tile_windows'; left: string; right: string; via?: StepVia }
  | { tool: 'move_to_display'; param: string; display?: string; via?: StepVia }
  | { tool: 'open_url'; param: string; via?: StepVia }
  | { tool: 'search_files'; param: string; limit?: number }
  | { tool: 'set_volume'; param: string; via?: StepVia }
  | { tool: 'wait'; ms: number };

export type SkillVerification =
  | { check: 'app_running'; param: string }
  | { check: 'app_closed'; param: string }
  | { check: 'app_frontmost'; param: string }
  | { check: 'windows_side_by_side'; left: string; right: string }
  | { check: 'window_on_display'; param: string; display?: string }
  | { check: 'browser_frontmost' }
  | { check: 'files_found' }
  | { check: 'volume_is'; param: string };

export type SkillSource = 'builtin' | 'community' | 'personal';

export interface SkillDefinition {
  slug: string;
  version: number;
  capability: Capability;
  name: string;
  description: string;
  platforms: SkillPlatform[];
  parameters: SkillParameter[];
  steps: SkillStep[];
  verification: SkillVerification;
  source: SkillSource;
}

export type RunOutcome = 'success' | 'failure' | 'unverified';

export type ErrorCategory =
  | 'not_found'
  | 'launch_failed'
  | 'verify_failed'
  | 'timeout'
  | 'unsupported'
  | 'permission'
  | 'cancelled'
  | 'invalid_input'
  | 'internal';

export type SkillParams = Partial<Record<'app' | 'second_app' | 'url' | 'query' | 'level' | 'display', string | number>>;

/** One attempt with one method, as recorded locally. */
export interface SkillRunRecord {
  taskId: string;
  /** slug@version, or "computer_use". */
  method: string;
  capability: Capability;
  outcome: RunOutcome;
  errorCategory?: ErrorCategory;
  detail?: string;
  recovered?: boolean;
  /** The app was waiting on the person (e.g. unsaved work). Kept locally, not uploaded. */
  needsUser?: boolean;
  /** A file search that ran and matched nothing. Kept locally, not uploaded. */
  nothingFound?: boolean;
  /** Nothing changed: the app was already open, or was not open to be closed. Kept locally, not uploaded. */
  noChange?: 'already_open' | 'not_open';
  durationMs: number;
  platform: SkillPlatform;
  osVersion: string;
  /** Installed app name the request resolved to, if any. */
  appIdentity?: string;
  /** Computer use action kinds, for candidate skills. */
  trace?: string[];
  at: string;
}

export interface MethodStats {
  attempts: number;
  successes: number;
  failures: number;
  confidence: number;
  lastFailureAt?: string;
  lastSuccessAt?: string;
}

/** What the engine tells the caller (and through it, the voice agent). */
export interface SkillTaskResult {
  taskId: string;
  capability: Capability;
  /** needs_user: it was asked, and the app is now waiting on the person. Not a failure. */
  status: 'success' | 'unverified' | 'needs_user' | 'failed' | 'no_skill' | 'in_progress';
  method?: string;
  skillName?: string;
  appName?: string;
  message: string;
  /** Set on a success that changed nothing: the app was already open, or was not open to be closed. */
  noChange?: 'already_open' | 'not_open';
  /** Data for the agent, e.g. matching files. Never uploaded. */
  data?: Record<string, unknown>;
  tried: { method: string; outcome: RunOutcome; errorCategory?: ErrorCategory; detail?: string }[];
  /** True when computer use should take over. */
  fallback: boolean;
  /** For the computer-use hint: methods that already failed here. */
  avoid?: string[];
  errorCategory?: ErrorCategory;
}

// ── Validation ──────────────────────────────────────────────────────────────

const SLUG = /^[a-z0-9_.-]{3,64}$/;
const PARAM_NAMES = new Set(['app', 'second_app', 'url', 'query', 'level', 'display']);
const PARAM_TYPES = new Set<ParamType>(['app', 'url', 'text', 'number', 'display']);
const PLATFORMS = new Set<SkillPlatform>(['darwin', 'win32', 'linux']);

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function onlyKeys(o: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(o).every((k) => allowed.includes(k));
}

function validStep(raw: unknown, declared: Set<string>): SkillStep | null {
  if (!isObject(raw) || typeof raw.tool !== 'string') return null;
  const ref = (key: string, optional = false): boolean =>
    optional && raw[key] === undefined ? true : typeof raw[key] === 'string' && declared.has(raw[key] as string);
  const via = (): boolean => raw.via === undefined || raw.via === 'default' || raw.via === 'alternate';

  switch (raw.tool) {
    case 'resolve_app':
    case 'activate_app':
      return onlyKeys(raw, ['tool', 'param']) && ref('param') ? (raw as SkillStep) : null;
    case 'quit_app':
    case 'open_url':
    case 'set_volume':
      return onlyKeys(raw, ['tool', 'param', 'via']) && ref('param') && via() ? (raw as SkillStep) : null;
    case 'launch_app':
      return onlyKeys(raw, ['tool', 'param', 'via']) && ref('param') && (raw.via === 'default' || raw.via === 'alternate')
        ? (raw as SkillStep)
        : null;
    case 'tile_windows':
      return onlyKeys(raw, ['tool', 'left', 'right', 'via']) && ref('left') && ref('right') && via() ? (raw as SkillStep) : null;
    case 'move_to_display':
      return onlyKeys(raw, ['tool', 'param', 'display', 'via']) && ref('param') && ref('display', true) && via() ? (raw as SkillStep) : null;
    case 'search_files':
      return onlyKeys(raw, ['tool', 'param', 'limit']) &&
        ref('param') &&
        (raw.limit === undefined || (Number.isInteger(raw.limit) && (raw.limit as number) >= 1 && (raw.limit as number) <= 25))
        ? (raw as SkillStep)
        : null;
    case 'wait':
      return onlyKeys(raw, ['tool', 'ms']) && Number.isInteger(raw.ms) && (raw.ms as number) >= 0 && (raw.ms as number) <= 3000
        ? (raw as SkillStep)
        : null;
    default:
      return null;
  }
}

function validVerification(raw: unknown, declared: Set<string>): SkillVerification | null {
  if (!isObject(raw) || typeof raw.check !== 'string') return null;
  const ref = (key: string, optional = false): boolean =>
    optional && raw[key] === undefined ? true : typeof raw[key] === 'string' && declared.has(raw[key] as string);
  switch (raw.check) {
    case 'app_running':
    case 'app_closed':
    case 'app_frontmost':
    case 'volume_is':
      return onlyKeys(raw, ['check', 'param']) && ref('param') ? (raw as SkillVerification) : null;
    case 'windows_side_by_side':
      return onlyKeys(raw, ['check', 'left', 'right']) && ref('left') && ref('right') ? (raw as SkillVerification) : null;
    case 'window_on_display':
      return onlyKeys(raw, ['check', 'param', 'display']) && ref('param') && ref('display', true) ? (raw as SkillVerification) : null;
    case 'browser_frontmost':
    case 'files_found':
      return onlyKeys(raw, ['check']) ? (raw as SkillVerification) : null;
    default:
      return null;
  }
}

/**
 * Accepts a skill only if every part of it is something this build knows how
 * to run. Anything unexpected rejects the whole skill rather than a part of it.
 */
export function validateSkill(raw: unknown, source: SkillSource): SkillDefinition | null {
  if (!isObject(raw)) return null;
  const { slug, version, capability, name, description, platforms, parameters, steps, verification } = raw;
  if (typeof slug !== 'string' || !SLUG.test(slug)) return null;
  if (!Number.isInteger(version) || (version as number) < 1) return null;
  if (typeof capability !== 'string' || !(CAPABILITIES as readonly string[]).includes(capability)) return null;
  if (typeof name !== 'string' || !name || name.length > 80) return null;
  if (!Array.isArray(platforms) || !platforms.length || !platforms.every((p) => PLATFORMS.has(p as SkillPlatform))) return null;
  if (!Array.isArray(parameters) || parameters.length > 6) return null;
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 8) return null;

  const params: SkillParameter[] = [];
  for (const p of parameters) {
    if (!isObject(p) || typeof p.name !== 'string' || !PARAM_NAMES.has(p.name)) return null;
    if (typeof p.type !== 'string' || !PARAM_TYPES.has(p.type as ParamType)) return null;
    if (!onlyKeys(p, ['name', 'type', 'required', 'min', 'max'])) return null;
    params.push({
      name: p.name,
      type: p.type as ParamType,
      required: p.required === true,
      ...(typeof p.min === 'number' ? { min: p.min } : {}),
      ...(typeof p.max === 'number' ? { max: p.max } : {}),
    });
  }
  const declared = new Set(params.map((p) => p.name));

  const parsedSteps: SkillStep[] = [];
  for (const s of steps) {
    const step = validStep(s, declared);
    if (!step) return null;
    parsedSteps.push(step);
  }
  const check = validVerification(verification, declared);
  if (!check) return null;

  return {
    slug,
    version: version as number,
    capability: capability as Capability,
    name,
    description: typeof description === 'string' ? description.slice(0, 500) : '',
    platforms: platforms as SkillPlatform[],
    parameters: params,
    steps: parsedSteps,
    verification: check,
    source,
  };
}

export const methodId = (skill: Pick<SkillDefinition, 'slug' | 'version'>) => `${skill.slug}@${skill.version}`;

/** Wilson score lower bound at 95%: a cautious success rate for small samples. */
export function wilsonLowerBound(successes: number, total: number): number {
  if (total <= 0) return 0;
  const z = 1.96;
  const p = successes / total;
  const z2 = z * z;
  return (p + z2 / (2 * total) - z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / (1 + z2 / total);
}
