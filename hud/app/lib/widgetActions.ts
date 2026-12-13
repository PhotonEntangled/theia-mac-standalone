/**
 * What a widget's buttons, sliders and code are allowed to do. Shared by the
 * spec renderer and the sandboxed code-built widgets.
 */

import { getFunctionByName } from './functions';
import { isAbilityDisabled } from './abilities';
import { isInterfaceLocked } from '../components/LockScreen';
import { notify } from './notify';
import { resolveLocation } from './location';
import { getCachedSetting, loadServerSettings } from './serverSettings';
import type { WidgetAction } from './widgets';
import { findSavedWidget } from './widgets';

/**
 * Tools a widget may never trigger on its own. A widget is UI the user taps,
 * or code another model wrote — neither should be able to run shell commands,
 * drive the computer, or send mail in the user's name.
 */
const WIDGET_BLOCKED_TOOLS = new Set([
  'run_shell_command',
  'computer_use',
  // The agent runs commands and edits files; a widget must not be a way in.
  'jarvis_execute_task',
  // Claude edits code and runs commands on the user's account; same rule.
  'claude_agent',
  'coding_agent',
  // The modeler runs in the same engine.
  'cad_agent',
  // Opens a window that can run any command.
  'open_terminal',
  'send_email',
  'forget',
  'lock_interface',
  'build_widget',
]);

let mcpToolServerCache: Map<string, string> | null = null;
let mcpToolCacheAt = 0;
const MCP_CACHE_TTL_MS = 30_000;

async function resolveMcpServerForTool(name: string, forceRefresh = false): Promise<string | null> {
  const now = Date.now();
  if (forceRefresh || !mcpToolServerCache || now - mcpToolCacheAt > MCP_CACHE_TTL_MS) {
    try {
      const res = await fetch('/api/mcp', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { tools?: Array<{ name?: string; serverName?: string }> };
        const next = new Map<string, string>();
        for (const t of data.tools ?? []) {
          if (t?.name && t?.serverName) next.set(t.name, t.serverName);
        }
        mcpToolServerCache = next;
        mcpToolCacheAt = now;
      }
    } catch {
      // keep fallback below
    }
  }
  const hit = mcpToolServerCache?.get(name);
  if (hit) return hit;
  if (name.startsWith('aletheia_')) return 'aletheia-mcp-bridge';
  return null;
}

async function callMcpToolFromWidget(server: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await fetch('/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ server, tool, arguments: args }),
  });
  const data = (await res.json().catch(() => null)) as
    | { error?: unknown; isError?: boolean; content?: Array<{ type?: string; text?: string }> }
    | null;
  if (!res.ok) {
    throw new Error(typeof data?.error === 'string' ? data.error : `MCP tool "${tool}" failed (HTTP ${res.status}).`);
  }
  if (data && typeof data.error === 'string') {
    throw new Error(data.error);
  }
  if (data?.content && Array.isArray(data.content)) {
    const text = data.content
      .filter((c) => c?.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text as string)
      .join('\n');
    if (data.isError) throw new Error(text || `MCP tool "${tool}" returned an error.`);
    return { result: text, raw: data };
  }
  return data;
}

export async function callToolFromWidget(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  if (WIDGET_BLOCKED_TOOLS.has(name)) throw new Error(`Widgets cannot use "${name}".`);
  if (isInterfaceLocked()) throw new Error('The interface is locked.');
  if (isAbilityDisabled(name)) throw new Error(`"${name}" is switched off in Settings → Abilities.`);
  const fn = getFunctionByName(name);
  if (fn) {
    const result = await fn.handler(args);
    const r = result as { error?: unknown } | null;
    if (r && typeof r === 'object' && typeof r.error === 'string') throw new Error(r.error);
    return result;
  }

  let server = await resolveMcpServerForTool(name);
  if (!server) server = await resolveMcpServerForTool(name, true);
  if (!server) throw new Error(`No tool called "${name}" is registered.`);
  return callMcpToolFromWidget(server, name, args);
}

/** Replaces "{value}" (and "{value}" inside nested strings) with the control's value. */
export function substitute<T>(input: T, value: unknown): T {
  if (typeof input === 'string') {
    if (input === '{value}') return value as T;
    return input.replace(/\{value\}/g, String(value)) as T;
  }
  if (Array.isArray(input)) return input.map((v) => substitute(v, value)) as T;
  if (input && typeof input === 'object') {
    return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, substitute(v, value)])) as T;
  }
  return input;
}

export interface WidgetImageAttachment {
  name?: string;
  type?: string;
  dataUrl: string;
}

export function askJarvis(text: string, images?: WidgetImageAttachment[]) {
  window.dispatchEvent(new CustomEvent('jarvis:announce', { detail: { text, images } }));
}

export function tellJarvis(text: string) {
  window.dispatchEvent(new CustomEvent('jarvis:agent-context', { detail: { text } }));
}

export async function runWidgetAction(
  action: WidgetAction | undefined,
  ctx: { moduleId: string; title?: string; value?: unknown },
): Promise<void> {
  if (!action || typeof action !== 'object') return;
  const a = ctx.value === undefined ? action : substitute(action, ctx.value);
  try {
    switch (a.type) {
      case 'ask':
        askJarvis(a.text);
        return;
      case 'tell':
        tellJarvis(a.text);
        return;
      case 'tool':
        await callToolFromWidget(a.name, a.args ?? {});
        return;
      case 'url':
        if (/^https?:\/\//i.test(a.url)) window.open(a.url, '_blank', 'noopener,noreferrer');
        return;
      case 'widget':
        openWidgetByName(a.name);
        return;
      case 'close':
        window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command: 'close_id', id: ctx.moduleId } }));
        return;
    }
  } catch (err) {
    notify(ctx.title ?? 'Widget', (err as Error).message, 'warn', 5000);
    throw err;
  }
}

/** Opens a built-in widget type or a saved custom widget by name. */
export function openWidgetByName(name: string) {
  const norm = name.trim().toLowerCase();
  if (norm === 'jarvis trace' || norm === 'jarvis-trace' || norm === 'trace' || norm === 'comms log' || norm === 'transcript') {
    window.dispatchEvent(new CustomEvent('jarvis:hud', { detail: { command: 'open', widget: 'terminal' } }));
    return;
  }
  const saved = findSavedWidget(name);
  const detail = saved
    ? { command: 'open', widget: 'custom', module_id: saved.id, title: saved.name.toUpperCase(), widget_config: { widgetId: saved.id } }
    : { command: 'open', widget: name };
  window.dispatchEvent(new CustomEvent('jarvis:hud', { detail }));
}

// ── Home Assistant access for widgets ──────────────────────────────────────

async function haCreds(): Promise<{ url: string; token: string }> {
  let url = getCachedSetting('jarvis_ha_url');
  let token = getCachedSetting('jarvis_ha_token');
  if (!url || !token) {
    const s = await loadServerSettings();
    url = s.jarvis_ha_url ?? '';
    token = s.jarvis_ha_token ?? '';
  }
  if (!url || !token) throw new Error('Home Assistant is not connected. Add it in Settings.');
  return { url, token };
}

export async function haStates(filter?: string) {
  const { url, token } = await haCreds();
  const r = await fetch(`/api/home-assistant?url=${encodeURIComponent(url)}&token=${encodeURIComponent(token)}&path=/api/states`);
  if (!r.ok) throw new Error(`Home Assistant answered HTTP ${r.status}.`);
  const all = await r.json() as Array<{ entity_id: string; state: string; attributes: Record<string, unknown> }>;
  const f = filter?.trim().toLowerCase();
  const list = f
    ? all.filter((e) => e.entity_id.toLowerCase().includes(f) || String(e.attributes.friendly_name ?? '').toLowerCase().includes(f))
    : all;
  return list.slice(0, 200).map((e) => ({
    entity_id: e.entity_id,
    state: e.state,
    name: (e.attributes.friendly_name as string) ?? e.entity_id,
    attributes: e.attributes,
  }));
}

export async function haCall(domain: string, service: string, data: Record<string, unknown> = {}) {
  if (!/^[a-z_]+$/.test(domain) || !/^[a-z_]+$/.test(service)) throw new Error('Invalid Home Assistant service.');
  if (['shell_command', 'hassio', 'homeassistant', 'python_script', 'rest_command'].includes(domain)) {
    throw new Error(`Widgets cannot call ${domain} services.`);
  }
  const { url, token } = await haCreds();
  const res = await fetch('/api/home-assistant', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, token, domain, service, serviceData: data }),
  });
  if (!res.ok) throw new Error(`Home Assistant refused ${domain}.${service} (HTTP ${res.status}).`);
  return { ok: true };
}

// ── Local data sources for code-built widgets ──────────────────────────────

async function json(path: string, init?: RequestInit) {
  const r = await fetch(path, init);
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error((data as { error?: string } | null)?.error ?? `HTTP ${r.status}`);
  return data;
}

export async function widgetApi(name: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const q = (k: string) => encodeURIComponent(String(params[k] ?? ''));
  switch (name) {
    case 'weather': {
      let lat = Number(params.lat), lon = Number(params.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || (params.lat == null)) {
        const loc = await resolveLocation();
        if (!loc) throw new Error('No location available for weather.');
        ({ lat, lon } = loc);
      }
      return json(`/api/weather?lat=${lat}&lon=${lon}`);
    }
    case 'location':
      return resolveLocation();
    case 'stocks':
      return json(`/api/stock-quote?symbols=${q('symbols')}${params.range ? `&range=${q('range')}` : ''}`);
    case 'news':
      return json('/api/news-headlines');
    case 'geocode':
      return json(`/api/geocode?q=${q('q')}`);
    case 'search':
      return json('/api/web-search', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: String(params.query ?? '') }),
      });
    case 'hosts':
      return json(`/api/host-check?targets=${q('targets')}`);
    case 'fetch':
      return json('/api/widget-data', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'fetch', url: String(params.url ?? ''), as: params.as }),
      });
    case 'lookup':
      return json('/api/widget-data', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'lookup', query: String(params.query ?? ''), fields: params.fields ? String(params.fields) : undefined }),
      });
    default:
      throw new Error(`Unknown data source "${name}". Use weather, location, stocks, news, geocode, search, hosts, fetch or lookup.`);
  }
}
