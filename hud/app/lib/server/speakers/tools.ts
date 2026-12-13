import fs from 'fs';
import path from 'path';
import { CONTROLLABLE_DOMAINS, HA_ENTITY_ID, resolveHaTargets, type HaStateEntity } from '@/app/lib/haTargets';

/**
 * The voice tools a speaker can use when the server holds the conversation.
 *
 * The app's own tools run in the browser: they fire window events, read
 * localStorage and fetch relative URLs. These do the same jobs from the server,
 * mostly by calling the same API routes over loopback. Anything that needs a
 * screen, a camera or the desktop app says so instead of failing silently.
 */

export interface ToolContext {
  /** The speaker holding the conversation. */
  speakerId: string;
  /** Plays the speaker's chime, for timers. */
  chime: (speakerId: string) => void;
  endSession: () => void;
}

type ToolResult = Record<string, unknown>;

const loopback = () => `http://127.0.0.1:${process.env.PORT || 3000}`;

function serverSettings(): Record<string, unknown> {
  try {
    const file = path.join(process.env.JARVIS_DATA_DIR || process.cwd(), 'jarvis-server-settings.json');
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Same rule as the app: Settings → memoryAccountId, else the shared bucket. */
export function memoryAccountId(): string {
  const raw = serverSettings().jarvis_settings;
  if (typeof raw === 'string') {
    try {
      const id = (JSON.parse(raw) as { memoryAccountId?: unknown }).memoryAccountId;
      if (typeof id === 'string' && id.trim()) return id.trim().toLowerCase();
    } catch { /* fall through */ }
  }
  return 'default';
}

async function api(route: string, body?: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${loopback()}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data };
}

async function homeAssistant(args: Record<string, unknown>): Promise<ToolResult> {
  const settings = serverSettings();
  const haUrl = typeof settings.jarvis_ha_url === 'string' ? settings.jarvis_ha_url : '';
  const haToken = typeof settings.jarvis_ha_token === 'string' ? settings.jarvis_ha_token : '';
  if (!haUrl || !haToken) {
    return { success: false, message: 'Home Assistant is not configured. Connect it on the Home Assistant page first.' };
  }
  const command = String(args.command ?? '');
  const entityId = args.entity_id as string | undefined;
  const friendlyName = args.friendly_name as string | undefined;
  const domain = args.domain as string | undefined;
  const source = args.source as string | undefined;
  const brightness = args.brightness as number | undefined;
  const temperature = args.temperature as number | undefined;

  const statesRes = await fetch(
    `${loopback()}/api/home-assistant?url=${encodeURIComponent(haUrl)}&token=${encodeURIComponent(haToken)}&path=/api/states`,
    { cache: 'no-store' },
  ).catch(() => null);
  const states = statesRes?.ok ? ((await statesRes.json()) as HaStateEntity[]) : null;

  if (command === 'list_devices') {
    if (!states) return { success: false, message: 'Could not fetch the device list from Home Assistant.' };
    const filter = domain?.toLowerCase();
    const summary = states
      .filter((e) => (filter ? e.entity_id.startsWith(`${filter}.`) : CONTROLLABLE_DOMAINS.has(e.entity_id.split('.')[0]) || /^(sensor|binary_sensor)\./.test(e.entity_id)))
      .map((e) => `${e.attributes.friendly_name ?? e.entity_id} (${e.entity_id}): ${e.state}${e.attributes.unit_of_measurement ? ` ${e.attributes.unit_of_measurement}` : ''}`)
      .join('\n');
    return { success: true, devices: summary };
  }

  let targets = states ? resolveHaTargets(states, entityId, friendlyName, command === 'select_source' ? undefined : domain) : [];
  if (command === 'select_source' && !targets.length && !entityId && !friendlyName && states) {
    const tvs = states.filter((e) => e.entity_id.startsWith('media_player.'));
    if (tvs.length !== 1) {
      return { success: false, message: tvs.length ? `Multiple TVs found: ${tvs.map((e) => e.attributes.friendly_name ?? e.entity_id).join(', ')}.` : 'No TV found in Home Assistant.' };
    }
    targets = tvs;
  }
  if (!targets.length && entityId && HA_ENTITY_ID.test(entityId.trim().toLowerCase()) && !states) {
    targets = [{ entity_id: entityId.trim(), state: 'unknown', attributes: {} }];
  }
  if (!targets.length) {
    return { success: false, message: `Could not find "${friendlyName || entityId || domain || 'that device'}".` };
  }

  const service = command === 'set_brightness' ? 'turn_on' : command;
  const done: string[] = [];
  const failed: string[] = [];
  for (const target of targets) {
    const serviceData: Record<string, unknown> = { entity_id: target.entity_id };
    if (command === 'set_brightness') serviceData.brightness = Math.round(((brightness ?? 100) / 100) * 255);
    if (command === 'set_temperature') serviceData.temperature = temperature;
    if (command === 'select_source') serviceData.source = source;
    const label = target.attributes.friendly_name ?? target.entity_id;
    const res = await api('/api/home-assistant', {
      url: haUrl, token: haToken, domain: target.entity_id.split('.')[0], service, serviceData,
    }).catch(() => null);
    (res?.ok ? done : failed).push(label);
  }
  if (!done.length) return { success: false, message: `Home Assistant refused: ${failed.join(', ')}.` };
  return { success: true, message: `${command} done for ${done.join(', ')}.${failed.length ? ` Failed: ${failed.join(', ')}.` : ''}` };
}

async function printers(args: Record<string, unknown>): Promise<ToolResult> {
  const command = String(args.command ?? 'status');
  const name = typeof args.printer_name === 'string' ? args.printer_name.toLowerCase() : '';
  const [list, tel] = await Promise.all([api('/api/bambu/printers'), api('/api/bambu/telemetry')]);
  if (!list.ok) return { success: false, message: 'Could not reach the 3D printer service. Connect Bambu Cloud on the 3D Printers page.' };
  const all = (Array.isArray(list.data) ? list.data : []) as Array<{ deviceId: string; name: string }>;
  const telemetry = (tel.ok ? tel.data : {}) as Record<string, { gcode_state?: string; subtask_name?: string; mc_percent?: number; mc_remaining_time?: number }>;
  const stateOf = (id: string) => (telemetry[id]?.gcode_state ?? '').toUpperCase();

  if (command === 'status') {
    if (!all.length) return { success: true, message: 'No printers found.' };
    return {
      success: true,
      details: all.map((p) => {
        const t = telemetry[p.deviceId] ?? {};
        const left = t.mc_remaining_time ? `, ${Math.floor(t.mc_remaining_time / 3600)}h ${Math.floor((t.mc_remaining_time % 3600) / 60)}m left` : '';
        return `${p.name}: ${t.gcode_state ?? 'Unknown'}${t.subtask_name && t.subtask_name !== '-' ? `, printing ${t.subtask_name}` : ''}${t.mc_percent != null ? ` at ${t.mc_percent}%` : ''}${left}`;
      }).join('\n'),
    };
  }
  const active = all.filter((p) => (command === 'resume' ? stateOf(p.deviceId) === 'PAUSE' : ['RUNNING', 'PAUSE'].includes(stateOf(p.deviceId))));
  const target = (name && active.find((p) => p.name.toLowerCase().includes(name))) || active[0];
  if (!target) return { success: false, message: `No printer can be ${command}d right now.` };
  const res = await api('/api/bambu/command', { deviceId: target.deviceId, command });
  return res.ok ? { success: true, printer: target.name, command } : { success: false, message: String(res.data.error ?? 'Command failed') };
}

const timers = new Map<string, { label: string; endsAt: number; timer: NodeJS.Timeout }>();

function setTimer(args: Record<string, unknown>, ctx: ToolContext): ToolResult {
  const action = String(args.action ?? 'start');
  const label = typeof args.label === 'string' ? args.label.trim() : '';

  if (action === 'cancel') {
    const hit = [...timers].find(([, t]) => !label || t.label.toLowerCase().includes(label.toLowerCase()));
    if (!hit) return { success: false, message: timers.size ? `No timer matching "${label}" found.` : 'There are no active timers.' };
    clearTimeout(hit[1].timer);
    timers.delete(hit[0]);
    return { success: true, message: 'Timer cancelled.' };
  }
  if (action === 'list') {
    if (!timers.size) return { success: true, message: 'No timers are running.' };
    return {
      success: true,
      timers: [...timers.values()].map((t) => `${t.label}: about ${Math.max(0, Math.round((t.endsAt - Date.now()) / 60_000))} minutes remaining`).join('; '),
    };
  }

  const minutes = Number(args.minutes);
  if (!minutes || minutes <= 0) return { error: 'A positive number of minutes is required.' };
  const id = `${Date.now()}`;
  const speakerId = ctx.speakerId;
  const timer = setTimeout(() => {
    timers.delete(id);
    // Three chimes, a beat apart, so a single one is not missed.
    for (let i = 0; i < 3; i++) setTimeout(() => ctx.chime(speakerId), i * 2500);
  }, minutes * 60_000);
  timers.set(id, { label: label || `${minutes} minute timer`, endsAt: Date.now() + minutes * 60_000, timer });
  return { success: true, message: `Timer started. This speaker will chime in ${minutes} minute${minutes === 1 ? '' : 's'}.` };
}

const HEADLESS: Record<string, (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult> | ToolResult> = {
  get_date: () => ({ date: new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) }),
  get_time: () => ({ time: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) }),
  web_search: async (args) => (await api('/api/web-search', { query: String(args.query ?? '') })).data,
  control_music: async (args) => {
    const res = await api('/api/music', args);
    return res.data.error ? { error: res.data.error } : { success: true, command: args.command };
  },
  get_now_playing: async () => {
    const { data } = await api('/api/music');
    return data.error ? { error: data.error } : { title: data.title, artist: data.artist, album: data.album, isPlaying: data.isPlaying, app: data.app };
  },
  run_shell_command: async (args) => (await api('/api/shell', { command: String(args.command ?? '') })).data,
  open_application: async (args) => (await api('/api/apps', { name: String(args.name ?? '') })).data,
  find_applications: async (args) => (await api(`/api/apps?q=${encodeURIComponent(String(args.query ?? ''))}&refresh=1`)).data,
  home_assistant_command: homeAssistant,
  printer_command: printers,
  set_timer: setTimer,
  remember: async (args) => {
    const res = await api('/api/memory', { action: 'remember', accountId: memoryAccountId(), text: args.text, category: args.category, importance: args.importance });
    return res.ok && res.data.ok ? { success: true, message: `Noted. ${res.data.total} memories stored.` } : { error: res.data.error ?? 'Could not save that memory.' };
  },
  recall: async (args) => {
    const res = await api('/api/memory', { action: 'recall', accountId: memoryAccountId(), query: args.query, limit: args.limit });
    return res.ok && res.data.ok ? { count: res.data.count ?? 0, memories: res.data.memories ?? [], summary: res.data.summary ?? 'No matching memories.' } : { error: res.data.error ?? 'Could not search memories.' };
  },
  forget: async (args) => {
    const res = await api('/api/memory', { action: 'forget', accountId: memoryAccountId(), query: args.query });
    if (!res.ok || !res.data.ok) return { error: res.data.error ?? 'Could not forget that.' };
    return res.data.removed ? { success: true, message: `Forgotten: ${((res.data.forgot as string[]) ?? []).join('; ')}` } : { success: false, message: res.data.message ?? 'No matching memory found.' };
  },
  jarvis_disconnect: (_args, ctx) => {
    setTimeout(ctx.endSession, 1500);
    return { success: true };
  },
};

export async function runSpeakerTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<{ result: unknown; isError: boolean }> {
  const handler = HEADLESS[name];
  if (!handler) {
    return {
      result: { error: `${name} needs a screen, so it is not available when talking through a speaker. Tell the user to ask on the computer instead.` },
      isError: true,
    };
  }
  try {
    const result = await handler(args, ctx);
    return { result, isError: Boolean(result && typeof result === 'object' && 'error' in result && result.error) };
  } catch (err) {
    return { result: { error: String(err) }, isError: true };
  }
}
