/**
 * Instant Phone Push Notifications via Native Web Push (VAPID) + optional ntfy.sh.
 *
 * Resolves ntfy configuration from:
 *  1. Explicit `ntfyUrl` override
 *  2. `process.env.ALETHEIA_NTFY_URL` or `process.env.NTFY_TOPIC`
 *  3. Fallback env files (`/srv/aletheia/stack/theia-nerve/.env`, `/srv/aletheia/config/.env`)
 *     outside unit tests (or custom `envFilePaths` when provided).
 *
 * Native Web Push delivers to all subscribed PWA devices stored in
 * `/srv/aletheia/data/push-subscriptions.json`.
 *
 * @module
 */

import { readEnvFileKey } from './openrouter-pricing.js';
import {
  hasPushSubscriptions,
  sendWebPushToAll,
  type WebPushDeliveryResult,
  type WebPushStoreOptions,
} from './aletheia-webpush.js';

export type PhoneNotifyPriority = 'min' | 'low' | 'default' | 'high' | 'urgent';

const VALID_PRIORITIES = new Set<PhoneNotifyPriority>([
  'min',
  'low',
  'default',
  'high',
  'urgent',
]);

export const DEFAULT_NTFY_ENV_FILES: readonly string[] = [
  '/srv/aletheia/stack/theia-nerve/.env',
  '/srv/aletheia/config/.env',
];

export interface ResolveNtfyOptions {
  ntfyUrl?: string;
  envFilePaths?: readonly string[];
}

export interface PhoneNotifyParams {
  title?: string;
  message: string;
  priority?: PhoneNotifyPriority | string;
  tags?: string[] | string;
  clickUrl?: string;
  ntfyUrl?: string;
  timeoutMs?: number;
  envFilePaths?: readonly string[];
  webPushOptions?: WebPushStoreOptions;
}

export interface PhoneNotifyResult {
  ok: boolean;
  sent: boolean;
  skipped?: boolean;
  reason?: string;
  statusCode?: number;
  error?: string;
  webPush?: WebPushDeliveryResult;
}

function normalizeNtfyTarget(directUrl: string, topic: string, baseUrl?: string): string {
  const trimmedUrl = directUrl.trim();
  if (/^https?:\/\/.+/i.test(trimmedUrl)) {
    return trimmedUrl;
  }
  const cleanTopic = topic.trim().replace(/^\/+/, '');
  if (cleanTopic) {
    const base = (baseUrl || 'https://ntfy.sh').trim().replace(/\/+$/, '');
    return `${base}/${cleanTopic}`;
  }
  return '';
}

export function resolveNtfyUrl(opts: ResolveNtfyOptions = {}): string {
  if (opts.ntfyUrl !== undefined) {
    return normalizeNtfyTarget(opts.ntfyUrl, '');
  }

  const fromEnv = normalizeNtfyTarget(
    process.env.ALETHEIA_NTFY_URL || '',
    process.env.NTFY_TOPIC || '',
    process.env.NTFY_URL,
  );
  if (fromEnv) return fromEnv;

  const envFiles =
    opts.envFilePaths !== undefined
      ? opts.envFilePaths
      : process.env.VITEST
        ? []
        : DEFAULT_NTFY_ENV_FILES;

  for (const filePath of envFiles) {
    const direct = readEnvFileKey(filePath, 'ALETHEIA_NTFY_URL');
    const topic = readEnvFileKey(filePath, 'NTFY_TOPIC');
    const base = readEnvFileKey(filePath, 'NTFY_URL');
    const resolved = normalizeNtfyTarget(direct, topic, base || undefined);
    if (resolved) return resolved;
  }

  return '';
}

export function isPhoneNotifyConfigured(
  opts: ResolveNtfyOptions & { webPushOptions?: WebPushStoreOptions } = {},
): boolean {
  return (
    /^https?:\/\/.+/i.test(resolveNtfyUrl(opts)) ||
    hasPushSubscriptions(opts.webPushOptions)
  );
}

export function normalizePriority(value?: string): PhoneNotifyPriority {
  const lower = String(value || '').trim().toLowerCase();
  if (VALID_PRIORITIES.has(lower as PhoneNotifyPriority)) return lower as PhoneNotifyPriority;
  if (lower === 'max' || lower === 'critical' || lower === '5') return 'urgent';
  if (lower === '4') return 'high';
  if (lower === '3') return 'default';
  if (lower === '2') return 'low';
  if (lower === '1') return 'min';
  return 'default';
}

function normalizeTags(tags?: string[] | string): string {
  const list = Array.isArray(tags)
    ? tags
    : typeof tags === 'string'
      ? tags.split(',')
      : [];
  return list
    .map((t) => String(t).trim().replace(/[\r\n,]+/g, ''))
    .filter(Boolean)
    .slice(0, 8)
    .join(',');
}

export async function sendPhoneNotification(
  params: PhoneNotifyParams,
): Promise<PhoneNotifyResult> {
  const body = String(params.message || '').trim().slice(0, 2000);
  if (!body) {
    return {
      ok: false,
      sent: false,
      error: 'message is required',
    };
  }

  const cleanTitle = String(params.title || 'THEIA Alert')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 120);

  const clickUrl = typeof params.clickUrl === 'string' ? params.clickUrl.trim() : '';

  const targetUrl = resolveNtfyUrl({
    ntfyUrl: params.ntfyUrl,
    envFilePaths: params.envFilePaths,
  });
  const hasNtfy = /^https?:\/\/.+/i.test(targetUrl);
  const hasWebPush = hasPushSubscriptions(params.webPushOptions);

  if (!hasNtfy && !hasWebPush) {
    return {
      ok: true,
      sent: false,
      skipped: true,
      reason: 'No Web Push subscriptions and ALETHEIA_NTFY_URL is not configured',
    };
  }

  // 1. Native Web Push delivery to all subscribed PWA devices
  let webPushResult: WebPushDeliveryResult | undefined;
  if (hasWebPush) {
    const tagList = normalizeTags(params.tags);
    webPushResult = await sendWebPushToAll(
      {
        title: cleanTitle,
        body,
        url: clickUrl || '/',
        tag: tagList ? `theia-${tagList.split(',')[0]}` : 'theia-alert',
      },
      params.webPushOptions,
    );
  }

  // 2. Optional ntfy.sh delivery if configured
  if (!hasNtfy) {
    return {
      ok: Boolean(webPushResult?.ok),
      sent: (webPushResult?.sent ?? 0) > 0,
      ...(webPushResult ? { webPush: webPushResult } : {}),
      ...(webPushResult && !webPushResult.ok && webPushResult.errors?.length
        ? { error: webPushResult.errors[0] }
        : {}),
    };
  }

  const timeoutMs = Math.max(500, Math.min(10_000, params.timeoutMs ?? 5_000));
  const headers: Record<string, string> = {
    'Content-Type': 'text/plain; charset=utf-8',
    Title: cleanTitle,
    Priority: normalizePriority(params.priority),
  };

  const tagHeader = normalizeTags(params.tags);
  if (tagHeader) {
    headers.Tags = tagHeader;
  }

  if (/^https?:\/\/.+/i.test(clickUrl)) {
    headers.Click = clickUrl.slice(0, 500);
  }

  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const anySent = (webPushResult?.sent ?? 0) > 0;
      return {
        ok: anySent,
        sent: anySent,
        statusCode: res.status,
        error: `ntfy returned HTTP ${res.status}`,
        ...(webPushResult ? { webPush: webPushResult } : {}),
      };
    }

    return {
      ok: true,
      sent: true,
      statusCode: res.status,
      ...(webPushResult ? { webPush: webPushResult } : {}),
    };
  } catch (err) {
    const anySent = (webPushResult?.sent ?? 0) > 0;
    return {
      ok: anySent,
      sent: anySent,
      error: err instanceof Error ? err.message : String(err),
      ...(webPushResult ? { webPush: webPushResult } : {}),
    };
  }
}

export function notifyStopBriefingCreated(briefing: {
  id: string;
  envelope: {
    runId: string;
    taskTitle: string;
    status: string;
    decisions?: Array<{ code?: string; prompt?: string }>;
  };
}): void {
  if (!isPhoneNotifyConfigured()) return;
  const decisions = Array.isArray(briefing.envelope.decisions) ? briefing.envelope.decisions : [];
  const decisionSummary =
    decisions.length > 0
      ? decisions
          .slice(0, 3)
          .map((d) => `${d.code || 'D'}: ${String(d.prompt || '').slice(0, 100)}`)
          .join(' | ')
      : 'Ready for founder review and Gate A decision.';

  void sendPhoneNotification({
    title: `Stop-Briefing: ${briefing.envelope.taskTitle}`,
    message: `Run: ${briefing.envelope.runId} (${briefing.envelope.status})\nBriefing: ${briefing.id}\n${decisionSummary}`,
    priority: 'high',
    tags: ['bell', 'aletheia'],
    clickUrl: '/?view=hud',
  }).catch(() => {});
}
