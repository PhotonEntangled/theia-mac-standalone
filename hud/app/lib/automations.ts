/**
 * Per-account spoken automations.
 *
 * If the user says X, Jarvis says Y and then runs whatever functions were
 * attached — the same client tools the voice agent already has. The list lives
 * on disk keyed by the signed-in account, so one person's scripted lines never
 * ship as everyone else's defaults.
 */

import { FUNCTION_REGISTRY, getFunctionByName, getMemoryAccountId } from './functions';
import { synthLocal } from './localSpeech';
import { getPairedAuthState } from './desktopAuth';
import { getCachedSetting, loadServerSettings } from './serverSettings';
import { notify } from './notify';

export const AUTOMATION_SEED_ID = 'kevin-script-v1';
export const SCRIPT_OWNER_EMAIL = 'kevin@concept-bytes.com';

export interface AutomationAction {
  id: string;
  /** A name from FUNCTION_REGISTRY, or the built-in `show_image`. */
  functionName: string;
  args: Record<string, unknown>;
}

/** How an automation starts. Older rules omit this and stay voice-triggered. */
export type AutomationTriggerKind = 'voice' | 'schedule' | 'quick' | 'camera';

/** One light or smart plug this automation turns on or off. */
export interface AutomationDevice {
  entityId: string;
  name: string;
  command: 'turn_on' | 'turn_off';
}

export interface Automation {
  id: string;
  enabled: boolean;
  /** Shown in the list and, for quick actions, on the Home Control button. */
  name?: string;
  /** Missing means voice, so rules saved before triggers existed keep working. */
  triggerKind?: AutomationTriggerKind;
  /** What the user says. Used when the trigger is voice. */
  trigger: string;
  /** Optional extra phrases that should fire the same voice rule. */
  aliases: string[];
  /** Local time "HH:MM" when the trigger is a schedule. */
  scheduleTime?: string;
  /** 0 = Sunday … 6 = Saturday. Missing means every day. Empty means never. */
  scheduleDays?: number[];
  /** Security camera that starts this rule when it sees motion. */
  cameraId?: string;
  cameraName?: string;
  /** Local "HH:MM". Motion before this time is ignored. Empty means any time. */
  motionAfter?: string;
  /** Local "HH:MM". Motion at or after this time is ignored. Empty means no end. */
  motionBefore?: string;
  /** Lights and plugs to switch when the automation runs. */
  devices?: AutomationDevice[];
  /**
   * Asked of the live Jarvis session when a Home Control scene runs.
   * He answers out loud, with his tools, rather than speaking a fixed line.
   */
  jarvisPrompt?: string;
  /** Glow color for a Home Control scene. */
  color?: string;
  /** Column on the Home Control automations grid. */
  boardX?: number;
  /** Row on the Home Control automations grid. */
  boardY?: number;
  /** Spoken exactly. Empty means stay silent (open a page, flip a light, …). */
  reply: string;
  actions: AutomationAction[];
  createdAt: string;
  updatedAt: string;
}

export interface AutomationAccount {
  accountId: string;
  email: string | null;
  automations: Automation[];
  appliedSeeds: string[];
}

export function newAutomationId(): string {
  return crypto.randomUUID();
}

export function blankAutomation(): Automation {
  const now = new Date().toISOString();
  return {
    id: newAutomationId(),
    enabled: true,
    trigger: '',
    aliases: [],
    reply: '',
    actions: [],
    createdAt: now,
    updatedAt: now,
  };
}

export const HOME_COLORS = [
  { id: 'orange', hex: '#f97316', rgb: '249,115,22' },
  { id: 'amber', hex: '#fbbf24', rgb: '251,191,36' },
  { id: 'cyan', hex: '#22d3ee', rgb: '34,211,238' },
  { id: 'sky', hex: '#38bdf8', rgb: '56,189,248' },
  { id: 'violet', hex: '#a78bfa', rgb: '167,139,250' },
  { id: 'emerald', hex: '#34d399', rgb: '52,211,153' },
  { id: 'rose', hex: '#fb7185', rgb: '251,113,133' },
] as const;

export function homeAutomationColor(rule: Automation): { hex: string; rgb: string } {
  return HOME_COLORS.find((color) => color.hex === rule.color) ?? HOME_COLORS[0];
}

/** A light scene for Home Control: a dashboard button, or a time of day. */
export function blankHomeAutomation(
  kind: 'quick' | 'schedule' = 'quick',
  spot: { x: number; y: number; color: string } = { x: 0, y: 0, color: HOME_COLORS[0].hex },
): Automation {
  const now = new Date().toISOString();
  return {
    id: newAutomationId(),
    enabled: true,
    name: '',
    triggerKind: kind,
    trigger: '',
    aliases: [],
    scheduleTime: '07:00',
    scheduleDays: [0, 1, 2, 3, 4, 5, 6],
    devices: [],
    color: spot.color,
    boardX: spot.x,
    boardY: spot.y,
    reply: '',
    actions: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function triggerKindOf(rule: Automation): AutomationTriggerKind {
  return rule.triggerKind ?? 'voice';
}

export function isHomeAutomation(rule: Automation): boolean {
  const kind = triggerKindOf(rule);
  return kind === 'quick' || kind === 'schedule' || kind === 'camera';
}

export function automationName(rule: Automation): string {
  const named = rule.name?.trim();
  if (named) return named;
  if (triggerKindOf(rule) === 'voice' && rule.trigger.trim()) return rule.trigger.trim();
  return 'Untitled';
}

export function formatClock(hhmm: string | undefined): string {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm ?? '');
  if (!match) return '—';
  const hour24 = Number(match[1]);
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const hour = hour24 % 12 || 12;
  return `${hour}:${match[2]} ${suffix}`;
}

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function describeTrigger(rule: Automation): string {
  const kind = triggerKindOf(rule);
  if (kind === 'quick') return 'Button on Home Control';
  if (kind === 'schedule') {
    const days = rule.scheduleDays;
    const dayText = !days || days.length === 7
      ? 'every day'
      : days.length === 0
        ? 'no days selected'
        : [...days].sort((a, b) => a - b).map((d) => DAY_SHORT[d] ?? '').filter(Boolean).join(' ');
    return `${formatClock(rule.scheduleTime)} · ${dayText}`;
  }
  if (kind === 'camera') {
    const who = rule.cameraName?.trim() || 'No camera yet';
    const after = /^(\d{2}):(\d{2})$/.test(rule.motionAfter ?? '') ? `after ${formatClock(rule.motionAfter)}` : 'any time';
    const before = /^(\d{2}):(\d{2})$/.test(rule.motionBefore ?? '') ? ` until ${formatClock(rule.motionBefore)}` : '';
    return `${who} · motion · ${after}${before}`;
  }
  return rule.trigger.trim() || 'No phrase yet';
}

export function quickActionAutomations(rules: Automation[]): Automation[] {
  return rules.filter((rule) => rule.enabled && triggerKindOf(rule) === 'quick');
}

export function normalizePhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(text: string): string[] {
  return normalizePhrase(text)
    .split(' ')
    .filter((t) => t.length > 1 && t !== 'jarvis');
}

/**
 * How closely a spoken line matches a trigger. Short cues ("thrill me") need
 * every word; longer ones can miss a word or two because the transcript will.
 */
export function phraseScore(spoken: string, phrase: string): number {
  const hay = normalizePhrase(spoken);
  const needle = normalizePhrase(phrase);
  if (!hay || !needle) return 0;
  if (hay === needle) return 1;
  if (hay.includes(needle)) return needle.length >= 8 ? 0.95 : 0.9;
  // The transcript may split or join words: "work bench", "whiteboard".
  if (needle.length >= 12 && hay.replace(/ /g, '').includes(needle.replace(/ /g, ''))) return 0.93;

  const want = tokens(phrase);
  const have = new Set(tokens(spoken));
  if (want.length === 0) return 0;

  let hit = 0;
  for (const w of want) {
    if (have.has(w)) hit += 1;
    else if ([...have].some((h) => h.includes(w) || w.includes(h))) hit += 0.6;
  }
  const coverage = hit / want.length;
  if (want.length <= 3) return coverage >= 1 ? 0.88 : 0;
  if (coverage >= 0.72) return 0.7 + 0.2 * coverage;
  return 0;
}

export function matchAutomation(
  spoken: string,
  automations: Automation[],
): Automation | null {
  let best: Automation | null = null;
  let score = 0;
  for (const rule of automations) {
    if (!rule.enabled || triggerKindOf(rule) !== 'voice') continue;
    const phrases = [rule.trigger, ...rule.aliases].filter(Boolean);
    const local = phrases.reduce((n, p) => Math.max(n, phraseScore(spoken, p)), 0);
    if (local > score) {
      score = local;
      best = rule;
    }
  }
  return score >= 0.7 ? best : null;
}

/*
 * Scenes. Rules named like "Workbench 3 · the budget" (a name, a number, a
 * dot) are one scripted scene. Once a cue from a scene has played, the scene
 * is live for a while, and during that time:
 *
 *   - its other cues are matched loosely, so a line still lands when the
 *     transcript mishears a word ("outfit it" heard as "open it");
 *   - anything said that is not a cue is left unanswered, so Jarvis never
 *     improvises a reply into the middle of a take.
 *
 * It lapses by itself, and ordinary rules with ordinary names are unaffected.
 */
const SCENE_NAME = /^(.*\S)\s+\d+\s*·/;
const SCENE_LIVE_MS = 90_000;
/** How much of a cue's wording has to be heard while its scene is live. */
const SCENE_LOOSE = 0.42;

function sceneOf(rule: Automation): string | null {
  return SCENE_NAME.exec(rule.name ?? '')?.[1]?.toLowerCase() ?? null;
}

function liveScene(): string | null {
  const scene = memory().scene;
  return scene && Date.now() - scene.at < SCENE_LIVE_MS ? scene.key : null;
}

/** The share of a phrase's words that were heard, counting near misses in part. */
function heardShare(spoken: string, phrase: string): number {
  const want = tokens(phrase);
  const have = new Set(tokens(spoken));
  if (want.length === 0) return 0;
  let hit = 0;
  for (const w of want) {
    if (have.has(w)) hit += 1;
    else if ([...have].some((h) => h.includes(w) || w.includes(h))) hit += 0.6;
  }
  return hit / want.length;
}

/**
 * The cue for what was just said. `rule` is the automation to play, if any.
 * `hush` is true when nothing matched but a scene is live, meaning the model
 * should not answer either.
 */
export function matchCue(spoken: string): { rule: Automation | null; hush: boolean } {
  const rules = getLoadedAutomations();
  const exact = matchAutomation(spoken, rules);
  if (exact) return { rule: exact, hush: false };
  const scene = liveScene();
  if (!scene) return { rule: null, hush: false };
  let best: Automation | null = null;
  let share = 0;
  if (tokens(spoken).length >= 3) {
    for (const rule of rules) {
      if (!rule.enabled || triggerKindOf(rule) !== 'voice' || sceneOf(rule) !== scene) continue;
      // Short phrases are left to the exact matcher: two words are too easy to hit by accident.
      const local = [rule.trigger, ...rule.aliases]
        .filter((p) => p && tokens(p).length >= 4)
        .reduce((n, p) => Math.max(n, heardShare(spoken, p)), 0);
      if (local > share) { share = local; best = rule; }
    }
  }
  return share >= SCENE_LOOSE ? { rule: best, hush: false } : { rule: null, hush: true };
}

export async function resolveAutomationAccountId(): Promise<{
  accountId: string;
  email: string | null;
}> {
  try {
    const electronState = await window.electron?.auth?.getState();
    const resolved = electronState?.signedIn && electronState.user
      ? electronState
      : await getPairedAuthState();
    if (resolved?.signedIn && resolved.user) {
      return {
        accountId: resolved.user.id || resolved.user.email.toLowerCase(),
        email: resolved.user.email.toLowerCase(),
      };
    }
  } catch {
    /* browser / unsigned-in desktop — fall through */
  }
  return { accountId: getMemoryAccountId(), email: null };
}

export async function fetchAutomations(): Promise<AutomationAccount> {
  const { accountId, email } = await resolveAutomationAccountId();
  const res = await fetch(
    `/api/automations?accountId=${encodeURIComponent(accountId)}`,
    { cache: 'no-store' },
  );
  if (!res.ok) {
    return { accountId, email, automations: [], appliedSeeds: [] };
  }
  const data = (await res.json()) as AutomationAccount;
  return { ...data, accountId, email: email ?? data.email ?? null };
}

export async function saveAutomations(
  automations: Automation[],
  appliedSeeds?: string[],
): Promise<AutomationAccount> {
  const { accountId, email } = await resolveAutomationAccountId();
  const res = await fetch('/api/automations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'replace',
      accountId,
      email,
      automations,
      appliedSeeds,
    }),
  });
  if (!res.ok) throw new Error('Could not save automations.');
  return (await res.json()) as AutomationAccount;
}

export async function markSeedApplied(seedId: string): Promise<void> {
  const { accountId, email } = await resolveAutomationAccountId();
  await fetch('/api/automations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'mark-seed', accountId, email, seedId }),
  });
}

export const PAGE_OPTIONS = [
  { id: 'home', label: 'Home' },
  { id: 'news', label: 'News' },
  { id: 'map', label: 'Map' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'home-assistant', label: 'Smart Home' },
  { id: '3d-printers', label: 'Printers' },
  { id: 'music', label: 'Music' },
  { id: 'manufacturing', label: 'Fabrication' },
  { id: 'social', label: 'Social' },
  { id: 'audio-test', label: 'Audio Lab' },
  { id: 'automations', label: 'Automations' },
  { id: 'youtube', label: 'YouTube' },
  { id: 'devices', label: 'Devices' },
  { id: 'skills', label: 'Skills' },
  { id: 'message', label: 'Message' },
  { id: 'memory', label: 'Memory' },
  { id: 'cnc', label: 'CNC' },
  { id: 'round-display', label: 'Round HUD' },
] as const;

export interface FunctionOption {
  name: string;
  label: string;
  description: string;
  properties: Record<string, { type?: string; enum?: string[]; description?: string }>;
  required: string[];
}

function schemaProperties(fnName: string): FunctionOption['properties'] {
  const fn = getFunctionByName(fnName);
  const params = fn?.tool.parameters as {
    properties?: Record<string, { type?: string; enum?: string[]; description?: string }>;
  } | undefined;
  return params?.properties ?? {};
}

function schemaRequired(fnName: string): string[] {
  const fn = getFunctionByName(fnName);
  const params = fn?.tool.parameters as { required?: string[] } | undefined;
  return params?.required ?? [];
}

export function listFunctionOptions(): FunctionOption[] {
  const extras: FunctionOption[] = [
    {
      name: 'show_image',
      label: 'Show Image',
      description: 'Pin an image from /public on the HUD',
      properties: {
        src: { type: 'string', description: 'Path under public, e.g. /assets/invite.png' },
        title: { type: 'string', description: 'Widget title' },
      },
      required: ['src'],
    },
  ];
  // An automation that can fire an automation is a loop waiting to happen.
  const hidden = new Set(['run_automation']);
  const fromRegistry = FUNCTION_REGISTRY
    .filter((fn) => !hidden.has(fn.name))
    .map((fn) => ({
      name: fn.name,
      label: fn.label,
      description: fn.description,
      properties: schemaProperties(fn.name),
      required: schemaRequired(fn.name),
    }));
  return [...extras, ...fromRegistry];
}

async function showPublicImage(src: string, title?: string): Promise<void> {
  const res = await fetch(encodeURI(src));
  if (!res.ok) throw new Error(`Could not load ${src}`);
  const blob = await res.blob();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read image'));
    reader.readAsDataURL(blob);
  });
  const base64 = dataUrl.replace(/^data:image\/[a-zA-Z0-9+]+;base64,/, '');
  window.dispatchEvent(
    new CustomEvent('jarvis:hud', {
      detail: {
        command: 'open',
        widget: 'image',
        title: title ?? 'Invite',
        image_base64: base64,
        image_caption: title,
      },
    }),
  );
}

export async function runAutomationActions(actions: AutomationAction[]): Promise<void> {
  for (const action of actions) {
    if (action.functionName === 'show_image') {
      const src = String(action.args.src ?? '').trim();
      if (src) await showPublicImage(src, typeof action.args.title === 'string' ? action.args.title : undefined);
      continue;
    }
    const fn = getFunctionByName(action.functionName);
    if (!fn) continue;
    const args = action.functionName === 'home_assistant_command'
      ? { ...action.args, quiet: true }
      : (action.args ?? {});
    await fn.handler(args);
  }
}

export interface LightOption {
  entityId: string;
  name: string;
}

function isLightLike(entity: { entity_id: string; attributes?: { friendly_name?: string } }): boolean {
  if (entity.entity_id.startsWith('light.')) return true;
  if (!entity.entity_id.startsWith('switch.')) return false;
  const blob = `${entity.attributes?.friendly_name ?? ''} ${entity.entity_id}`.toLowerCase();
  return blob.includes('light');
}

/** Lights and light-named smart plugs from the connected Home Assistant. */
export async function fetchLightOptions(): Promise<{ lights: LightOption[]; connected: boolean }> {
  let haUrl = getCachedSetting('jarvis_ha_url');
  let haToken = getCachedSetting('jarvis_ha_token');
  if (!haUrl || !haToken) {
    const settings = await loadServerSettings();
    haUrl = settings.jarvis_ha_url ?? '';
    haToken = settings.jarvis_ha_token ?? '';
  }
  if (!haUrl || !haToken) return { lights: [], connected: false };
  try {
    const res = await fetch(
      `/api/home-assistant?url=${encodeURIComponent(haUrl)}&token=${encodeURIComponent(haToken)}&path=/api/states`,
    );
    if (!res.ok) return { lights: [], connected: true };
    const states = await res.json() as Array<{ entity_id: string; attributes?: { friendly_name?: string } }>;
    const lights = states
      .filter(isLightLike)
      .map((entity) => ({
        entityId: entity.entity_id,
        name: entity.attributes?.friendly_name?.trim() || entity.entity_id,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return { lights, connected: true };
  } catch {
    return { lights: [], connected: true };
  }
}

async function haCredentials(): Promise<{ url: string; token: string } | null> {
  let haUrl = getCachedSetting('jarvis_ha_url');
  let haToken = getCachedSetting('jarvis_ha_token');
  if (!haUrl || !haToken) {
    const settings = await loadServerSettings();
    haUrl = settings.jarvis_ha_url ?? '';
    haToken = settings.jarvis_ha_token ?? '';
  }
  if (!haUrl || !haToken) return null;
  return { url: haUrl, token: haToken };
}

/** Switch the automation's lights without leaving the page the user is on. */
export async function runDeviceCommands(devices: AutomationDevice[]): Promise<string[]> {
  const usable = devices.filter((device) =>
    device.entityId && (device.command === 'turn_on' || device.command === 'turn_off'),
  );
  if (!usable.length) return [];
  const creds = await haCredentials();
  if (!creds) {
    console.warn('[automation] Home Assistant is not connected');
    return usable.map((device) => device.name || device.entityId);
  }
  const failed: string[] = [];
  for (const device of usable) {
    const domain = device.entityId.split('.')[0] || 'switch';
    try {
      const res = await fetch('/api/home-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: creds.url,
          token: creds.token,
          domain,
          service: device.command,
          serviceData: { entity_id: device.entityId },
        }),
      });
      if (!res.ok) {
        failed.push(device.name || device.entityId);
        continue;
      }
      window.dispatchEvent(new CustomEvent('jarvis:home-assistant', {
        detail: {
          entityId: device.entityId,
          domain,
          service: device.command,
          serviceData: {},
        },
      }));
    } catch (err) {
      console.warn('[automation] light command failed', device.entityId, err);
      failed.push(device.name || device.entityId);
    }
  }
  return failed;
}

const SCHEDULE_WINDOW_MS = 3 * 60 * 1000;

function clockMinutes(hhmm: string | undefined): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm ?? '');
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

/**
 * Whether a camera-motion rule is allowed to run at this local time.
 * "After 10:00" means from 10:00 through the end of the day.
 */
export function motionWindowAllows(rule: Automation, now = new Date()): boolean {
  const days = rule.scheduleDays;
  if (Array.isArray(days) && days.length === 0) return false;
  if (Array.isArray(days) && days.length > 0 && !days.includes(now.getDay())) return false;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const after = clockMinutes(rule.motionAfter);
  const before = clockMinutes(rule.motionBefore);
  if (after != null && before != null && before <= after) {
    return nowMin >= after || nowMin < before;
  }
  if (after != null && nowMin < after) return false;
  if (before != null && nowMin >= before) return false;
  return true;
}

/** True during the few minutes after a schedule's clock time, on a selected day. */
export function scheduleIsDue(rule: Automation, now = new Date()): boolean {
  if (!rule.enabled || triggerKindOf(rule) !== 'schedule') return false;
  const match = /^(\d{2}):(\d{2})$/.exec(rule.scheduleTime ?? '');
  if (!match) return false;
  const days = rule.scheduleDays;
  if (Array.isArray(days) && days.length === 0) return false;
  if (Array.isArray(days) && days.length > 0 && !days.includes(now.getDay())) return false;
  const target = new Date(now);
  target.setHours(Number(match[1]), Number(match[2]), 0, 0);
  const delta = now.getTime() - target.getTime();
  return delta >= 0 && delta < SCHEDULE_WINDOW_MS;
}

/** One stamp per automation per scheduled minute, so a window doesn't fire twice. */
export function scheduleStamp(rule: Automation, now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day} ${rule.scheduleTime ?? ''}`;
}

/**
 * Scripted lines, already spoken and waiting.
 *
 * Each line is rendered once in the Jarvis voice and then kept on this
 * computer (the browser's cache storage), so after the first time it is ready
 * the moment the app opens, with no wait for the voice engine. Lines are kept
 * per voice: change persona and they are made again in the new voice.
 */
const SPEECH_STORE = 'jarvis-scripted-speech-v1';

/**
 * What this file remembers while the app is open: the lines that are ready and
 * the rules that are loaded. It hangs off `window`, not this module, because a
 * module can be loaded afresh while the app keeps running (every code change
 * in a development build does it) and anything held here would start again
 * empty: the rules would be forgotten and every line would be slow once more.
 */
interface AutomationMemory {
  /** Object URLs for lines that are ready to play, by voice and text. */
  speech: Map<string, string>;
  pending: Map<string, Promise<void>>;
  rules: Automation[];
  /** The scripted scene being filmed, and when its last cue played. */
  scene: { key: string; at: number } | null;
}
function memory(): AutomationMemory {
  const host = globalThis as typeof globalThis & { __jarvisAutomationMemory?: AutomationMemory };
  return (host.__jarvisAutomationMemory ??= { speech: new Map(), pending: new Map(), rules: [], scene: null });
}
const speechCache = memory().speech;
const speechPending = memory().pending;

function voiceTag(): string {
  try {
    const persona = (JSON.parse(localStorage.getItem('jarvis_settings') ?? '{}') as { persona?: string }).persona;
    return typeof persona === 'string' && persona ? persona : 'jarvis';
  } catch {
    return 'jarvis';
  }
}

const speechKey = (text: string): string => `${voiceTag()}\u0000${text}`;

function storeRequest(text: string): Request {
  return new Request(`${window.location.origin}/__scripted-speech/${encodeURIComponent(voiceTag())}/${encodeURIComponent(text)}`);
}

async function openStore(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(SPEECH_STORE);
  } catch {
    return null;
  }
}

/** Makes one line ready: from what is kept on disk if it is there, else by rendering it. */
function readyLine(text: string, store: Cache | null, render: boolean): Promise<void> {
  const key = speechKey(text);
  if (speechCache.has(key)) return Promise.resolve();
  const running = speechPending.get(key);
  if (running && render) return running;
  const job = (async () => {
    try {
      const kept = await store?.match(storeRequest(text));
      if (kept) {
        speechCache.set(key, URL.createObjectURL(await kept.blob()));
        return;
      }
      if (!render) return;
      // In the Jarvis voice only. If the voice engine is still setting up this
      // waits for it; the backup voice is never kept.
      const blob = await synthLocal(text, { waitMs: 15 * 60_000 });
      speechCache.set(key, URL.createObjectURL(blob));
      await store?.put(storeRequest(text), new Response(blob, { headers: { 'Content-Type': blob.type || 'audio/wav' } })).catch(() => {});
    } catch (err) {
      console.warn('[automation] could not prepare a line', err);
    }
  })();
  if (render) {
    speechPending.set(key, job);
    void job.finally(() => speechPending.delete(key));
  }
  return job;
}

export async function prefetchAutomationSpeech(rules: Automation[]): Promise<void> {
  // Newest rules first: those are the ones about to be used.
  const lines = [...new Set(rules.map((r) => r.reply.trim()).filter(Boolean))].reverse();
  const store = await openStore();
  // Everything already kept is loaded at once, before any rendering starts.
  await Promise.all(lines.map((text) => readyLine(text, store, false)));
  for (const text of lines) await readyLine(text, store, true);
  const waiting = lines.filter((text) => !speechCache.has(speechKey(text))).length;
  console.log(`[automation] scripted lines ready: ${lines.length - waiting} of ${lines.length}`);
}

export function cachedSpeechUrl(text: string): string | null {
  return speechCache.get(speechKey(text)) ?? null;
}

export function speakScripted(text: string): void {
  const play = () => window.dispatchEvent(
    new CustomEvent('jarvis:scripted-reply', {
      detail: { text, audioUrl: speechCache.get(speechKey(text)) ?? null },
    }),
  );
  if (speechCache.has(speechKey(text))) { play(); return; }
  // Not in hand: take it from what is kept on disk, which is a few
  // milliseconds, before falling back to rendering it on the spot.
  void openStore()
    .then((store) => readyLine(text, store, false))
    .then(play, play);
}

/** Makes sure every loaded rule's line is in hand. Cheap when they already are. */
export function rewarmAutomationSpeech(): void {
  void prefetchAutomationSpeech(memory().rules);
}

/**
 * The rules loaded for the signed-in account.
 *
 * Kept at module scope because the `run_automation` client tool is invoked by
 * the voice agent, which has no way to reach React state.
 */
export function setLoadedAutomations(rules: Automation[]): void {
  memory().rules = rules;
}

export function getLoadedAutomations(): Automation[] {
  return memory().rules;
}

/** By id, or by trigger text when the agent echoes the phrase instead. */
export function findAutomation(idOrPhrase: string): Automation | null {
  const needle = idOrPhrase.trim();
  if (!needle) return null;
  const byId = getLoadedAutomations().find((r) => r.id === needle);
  if (byId) return byId;
  return matchAutomation(needle, getLoadedAutomations());
}

/**
 * The trigger table, for the `{{jarvis_automations}}` slot in the system prompt.
 *
 * This belongs in the prompt rather than a contextual update: the prompt is
 * re-read on every turn, whereas a single update at connect gets buried a few
 * exchanges in, which is why triggers used to be missed most of the time.
 */
export function automationPromptList(rules: Automation[]): string {
  const usable = rules.filter((r) =>
    triggerKindOf(r) === 'voice'
    && r.enabled
    && (r.reply.trim() || r.actions.length || (r.devices?.length ?? 0) > 0),
  );
  if (!usable.length) return '(none saved — never call run_automation)';

  return usable
    .map((r) => {
      const phrases = [r.trigger, ...r.aliases]
        .filter(Boolean)
        .map((p) => `"${p}"`)
        .join(' / ');
      const outcome = r.reply.trim()
        ? `speaks "${r.reply.trim()}"`
        : 'speaks nothing, performs an action only';
      return `- ${phrases} -> run_automation("${r.id}"), which ${outcome}`;
    })
    .join('\n');
}

/** The same table plus its instructions, for a list that changed mid-session. */
export function automationBriefing(rules: Automation[]): string {
  const list = automationPromptList(rules);
  if (list.startsWith('(none')) {
    return 'The user has no saved automations right now. Never call run_automation.';
  }
  return [
    "The user's automations have changed. This replaces any earlier list:",
    list,
    'When what the user just said matches one of these — even loosely — your whole turn is that one',
    'run_automation call, followed by skip_turn. Never ask the user to clarify a phrase that is on this list.',
  ].join('\n');
}

export function publishAutomationBriefing(rules: Automation[]): void {
  window.dispatchEvent(
    new CustomEvent('jarvis:agent-context', { detail: { text: automationBriefing(rules) } }),
  );
}

/**
 * Speaks the rule's line and runs its actions.
 *
 * Called by the `run_automation` tool during a live conversation, and by the
 * Test button on the Automations page.
 */
export type AutomationFireSource = 'voice' | 'schedule' | 'quick' | 'camera' | 'test';

function deviceSummary(rule: Automation, failed: string[]): string {
  const devices = rule.devices ?? [];
  if (!devices.length) return rule.actions.length ? 'Ran its actions' : 'Nothing to run yet';
  const line = devices
    .map((device) => `${device.command === 'turn_off' ? 'Off' : 'On'} · ${device.name || device.entityId}`)
    .join(', ');
  return failed.length ? `${line}. Couldn't reach ${failed.join(', ')}` : line;
}

/**
 * Speaks the rule's line, switches its lights, and runs its other actions.
 *
 * Called by the `run_automation` tool, the schedule clock, Home Control
 * quick-action buttons, and the Test button on the Automations page.
 */
/** When each rule last ran, so one cue cannot play twice. */
const lastFiredAt = new Map<string, number>();
const REFIRE_GUARD_MS = 6000;

export async function fireAutomation(
  rule: Automation,
  source: AutomationFireSource = 'voice',
): Promise<void> {
  // A spoken cue can reach here twice: once from the listener that stands in
  // when Jarvis is slow, and again when he does pick it up. The second is dropped.
  if (source === 'voice') {
    const now = Date.now();
    if (now - (lastFiredAt.get(rule.id) ?? 0) < REFIRE_GUARD_MS) return;
    lastFiredAt.set(rule.id, now);
    const scene = sceneOf(rule);
    if (scene) memory().scene = { key: scene, at: now };
  }
  window.dispatchEvent(
    new CustomEvent('jarvis:automation-fired', { detail: { id: rule.id } }),
  );
  if (rule.reply.trim()) speakScripted(rule.reply.trim());
  const failed = await runDeviceCommands(rule.devices ?? []);
  await runAutomationActions(rule.actions);
  const prompt = rule.jarvisPrompt?.trim();
  if (prompt) {
    window.dispatchEvent(new CustomEvent('jarvis:announce', {
      detail: {
        text: [
          'This is an automated briefing, not a conversation.',
          'Your first spoken words must be the briefing itself. Do not say "one moment", "let me check", "sure", "of course", or any other lead-in.',
          'If you need weather, news, or the calendar, fetch them without speaking and start only when you can give the answer.',
          prompt,
        ].join('\n\n'),
      },
    }));
  }
  if (source !== 'voice' && ((rule.devices?.length ?? 0) > 0 || rule.actions.length > 0)) {
    notify(automationName(rule), deviceSummary(rule, failed), failed.length ? 'warn' : 'success', 4000);
  }
}

/** Kevin's planned beat. Imported into his account only — never a global default. */
export function scriptAutomations(): Automation[] {
  const now = new Date().toISOString();
  const row = (
    trigger: string,
    reply: string,
    actions: AutomationAction[],
    aliases: string[] = [],
  ): Automation => ({
    id: newAutomationId(),
    enabled: true,
    trigger,
    aliases,
    reply,
    actions,
    createdAt: now,
    updatedAt: now,
  });

  return [
    row(
      'Jarvis, did we get invited to that?',
      'Yes, sir. Three weeks ago.',
      [
        {
          id: newAutomationId(),
          functionName: 'show_image',
          args: { src: '/assets/Casino Night Invite.png', title: 'Casino Night' },
        },
      ],
      ['did we get invited to that'],
    ),
    row(
      "Why didn't you tell me?",
      "You instructed me to ignore 'random creator events while you're trying to get work done.'",
      [],
    ),
    row(
      'I said that?',
      'Repeatedly.',
      [
        {
          id: newAutomationId(),
          functionName: 'navigate_to_page',
          args: { page: 'news' },
        },
      ],
    ),
    row(
      'What games are they playing?',
      'Craps, blackjack, poker and roulette.',
      [],
    ),
    row(
      "I'm home",
      'Congratulations on the casino event, sir. It sounds like it was a tremendous success. ' +
        "And may I say, it's refreshing to see that, for once, the robot wasn't the one who failed.",
      [
        {
          id: newAutomationId(),
          functionName: 'navigate_to_page',
          args: { page: 'youtube' },
        },
      ],
      ['im home', 'i am home', "i'm back", 'im back'],
    ),
  ];
}
