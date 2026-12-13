/**
 * Native iOS & Desktop Web Push (VAPID) manager for THEIA PWA.
 *
 * - Auto-generates and persists VAPID keys in `/srv/aletheia/data/vapid-keys.json`.
 * - Persists PushSubscription objects in `/srv/aletheia/data/push-subscriptions.json`.
 * - Prunes stale/expired subscriptions (HTTP 404 / 410) automatically on delivery.
 * @module
 */

import fs from 'node:fs';
import path from 'node:path';
import * as webpushModule from 'web-push';

const webpush: typeof webpushModule = ((webpushModule as unknown as { default?: typeof webpushModule }).default ?? webpushModule);

export const DEFAULT_VAPID_KEYS_PATH = '/srv/aletheia/data/vapid-keys.json';
export const DEFAULT_PUSH_SUBSCRIPTIONS_PATH = '/srv/aletheia/data/push-subscriptions.json';
export const DEFAULT_VAPID_SUBJECT = 'mailto:theia@aletheia.local';

export interface VapidKeyRecord {
  publicKey: string;
  privateKey: string;
  subject: string;
  createdAt: string;
}

export interface StoredPushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
  userAgent?: string;
  label?: string;
  createdAt: string;
  updatedAt: string;
}

interface PushSubscriptionsFile {
  version: 1;
  subscriptions: StoredPushSubscription[];
}

export interface WebPushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  icon?: string;
  badge?: string;
}

export interface WebPushStoreOptions {
  keysPath?: string;
  subscriptionsPath?: string;
  subject?: string;
  sender?: WebPushSender;
}

export interface WebPushDeliveryResult {
  ok: boolean;
  attempted: number;
  sent: number;
  failed: number;
  pruned: number;
  errors?: string[];
}

export type WebPushSender = (
  subscription: webpushModule.PushSubscription,
  payload: string,
  options: webpushModule.RequestOptions,
) => Promise<unknown>;

function resolveKeysPath(opts?: WebPushStoreOptions): string {
  return opts?.keysPath || process.env.ALETHEIA_VAPID_KEYS_PATH || DEFAULT_VAPID_KEYS_PATH;
}

function resolveSubscriptionsPath(opts?: WebPushStoreOptions): string {
  return (
    opts?.subscriptionsPath ||
    process.env.ALETHEIA_PUSH_SUBSCRIPTIONS_PATH ||
    DEFAULT_PUSH_SUBSCRIPTIONS_PATH
  );
}

function isIsolatedVitest(opts?: WebPushStoreOptions): boolean {
  return Boolean(
    process.env.VITEST &&
      !opts?.subscriptionsPath &&
      !process.env.ALETHEIA_PUSH_SUBSCRIPTIONS_PATH,
  );
}

function atomicWriteJson(filePath: string, data: unknown, mode?: number): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', {
    encoding: 'utf8',
    ...(mode !== undefined ? { mode } : {}),
  });
  fs.renameSync(tmpPath, filePath);
}

export function ensureVapidKeys(opts?: WebPushStoreOptions): VapidKeyRecord {
  const keysPath = resolveKeysPath(opts);
  const subject = opts?.subject || process.env.ALETHEIA_VAPID_SUBJECT || DEFAULT_VAPID_SUBJECT;

  try {
    if (fs.existsSync(keysPath)) {
      const parsed = JSON.parse(fs.readFileSync(keysPath, 'utf8')) as Partial<VapidKeyRecord>;
      if (
        typeof parsed.publicKey === 'string' &&
        parsed.publicKey.length > 20 &&
        typeof parsed.privateKey === 'string' &&
        parsed.privateKey.length > 20
      ) {
        return {
          publicKey: parsed.publicKey,
          privateKey: parsed.privateKey,
          subject: typeof parsed.subject === 'string' && parsed.subject ? parsed.subject : subject,
          createdAt:
            typeof parsed.createdAt === 'string' && parsed.createdAt
              ? parsed.createdAt
              : new Date().toISOString(),
        };
      }
    }
  } catch {
    // Regenerate below if file is corrupt
  }

  const generated = webpush.generateVAPIDKeys();
  const record: VapidKeyRecord = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject,
    createdAt: new Date().toISOString(),
  };
  atomicWriteJson(keysPath, record, 0o600);
  return record;
}

export function getVapidPublicKey(opts?: WebPushStoreOptions): string {
  return ensureVapidKeys(opts).publicKey;
}

function readSubscriptionsFile(opts?: WebPushStoreOptions): PushSubscriptionsFile {
  if (isIsolatedVitest(opts)) {
    return { version: 1, subscriptions: [] };
  }
  const filePath = resolveSubscriptionsPath(opts);
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PushSubscriptionsFile>;
      if (Array.isArray(parsed.subscriptions)) {
        const valid = parsed.subscriptions.filter(
          (s): s is StoredPushSubscription =>
            Boolean(s) &&
            typeof s.endpoint === 'string' &&
            Boolean(s.keys) &&
            typeof s.keys.p256dh === 'string' &&
            typeof s.keys.auth === 'string',
        );
        return { version: 1, subscriptions: valid };
      }
    }
  } catch {
    // Fallback to empty
  }
  return { version: 1, subscriptions: [] };
}

function writeSubscriptionsFile(file: PushSubscriptionsFile, opts?: WebPushStoreOptions): void {
  const filePath = resolveSubscriptionsPath(opts);
  atomicWriteJson(filePath, file, 0o600);
}

export function listPushSubscriptions(opts?: WebPushStoreOptions): StoredPushSubscription[] {
  return readSubscriptionsFile(opts).subscriptions;
}

export function hasPushSubscriptions(opts?: WebPushStoreOptions): boolean {
  return listPushSubscriptions(opts).length > 0;
}

export function upsertPushSubscription(
  input: {
    endpoint: string;
    expirationTime?: number | null;
    keys: { p256dh: string; auth: string };
    userAgent?: string;
    label?: string;
  },
  opts?: WebPushStoreOptions,
): { subscription: StoredPushSubscription; totalCount: number } {
  const endpoint = String(input.endpoint || '').trim();
  const p256dh = String(input.keys?.p256dh || '').trim();
  const auth = String(input.keys?.auth || '').trim();

  if (!/^https?:\/\/.+/i.test(endpoint)) {
    throw new Error('Valid push subscription endpoint URL is required');
  }
  if (!p256dh || !auth) {
    throw new Error('Push subscription keys.p256dh and keys.auth are required');
  }

  const now = new Date().toISOString();
  const file = readSubscriptionsFile(opts);
  const existingIdx = file.subscriptions.findIndex((s) => s.endpoint === endpoint);

  const record: StoredPushSubscription = {
    endpoint,
    expirationTime: input.expirationTime ?? null,
    keys: { p256dh, auth },
    ...(input.userAgent ? { userAgent: String(input.userAgent).slice(0, 240) } : {}),
    ...(input.label ? { label: String(input.label).slice(0, 80) } : {}),
    createdAt: existingIdx >= 0 ? file.subscriptions[existingIdx].createdAt : now,
    updatedAt: now,
  };

  if (existingIdx >= 0) {
    file.subscriptions[existingIdx] = record;
  } else {
    file.subscriptions.push(record);
  }

  writeSubscriptionsFile(file, opts);
  return { subscription: record, totalCount: file.subscriptions.length };
}

export function removePushSubscription(
  endpoint: string,
  opts?: WebPushStoreOptions,
): { removed: boolean; totalCount: number } {
  const cleanEndpoint = String(endpoint || '').trim();
  const file = readSubscriptionsFile(opts);
  const before = file.subscriptions.length;
  file.subscriptions = file.subscriptions.filter((s) => s.endpoint !== cleanEndpoint);
  const removed = file.subscriptions.length < before;
  if (removed) {
    writeSubscriptionsFile(file, opts);
  }
  return { removed, totalCount: file.subscriptions.length };
}

export async function sendWebPushToAll(
  payload: WebPushPayload,
  opts?: WebPushStoreOptions,
): Promise<WebPushDeliveryResult> {
  const file = readSubscriptionsFile(opts);
  const subs = file.subscriptions;
  if (subs.length === 0) {
    return { ok: true, attempted: 0, sent: 0, failed: 0, pruned: 0 };
  }

  const keys = ensureVapidKeys(opts);
  const sendFn: WebPushSender =
    opts?.sender ||
    ((subscription, body, reqOpts) => webpush.sendNotification(subscription, body, reqOpts));

  const bodyJson = JSON.stringify({
    title: String(payload.title || 'THEIA').slice(0, 120),
    body: String(payload.body || '').slice(0, 1000),
    url: payload.url || '/',
    tag: payload.tag || 'theia-alert',
    icon: payload.icon || '/icons/icon-192.png',
    badge: payload.badge || '/icons/icon-192.png',
  });

  const requestOpts: webpushModule.RequestOptions = {
    TTL: 3600,
    vapidDetails: {
      subject: keys.subject,
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
    },
  };

  let sent = 0;
  let failed = 0;
  const expiredEndpoints = new Set<string>();
  const errors: string[] = [];

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await sendFn(
          {
            endpoint: sub.endpoint,
            expirationTime: sub.expirationTime ?? null,
            keys: sub.keys,
          },
          bodyJson,
          requestOpts,
        );
        sent += 1;
      } catch (err) {
        failed += 1;
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode?: unknown }).statusCode)
            : undefined;
        if (statusCode === 404 || statusCode === 410) {
          expiredEndpoints.add(sub.endpoint);
        }
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(statusCode ? `HTTP ${statusCode}: ${msg}` : msg);
      }
    }),
  );

  let pruned = 0;
  if (expiredEndpoints.size > 0) {
    const before = file.subscriptions.length;
    file.subscriptions = file.subscriptions.filter((s) => !expiredEndpoints.has(s.endpoint));
    pruned = before - file.subscriptions.length;
    if (pruned > 0) {
      writeSubscriptionsFile(file, opts);
    }
  }

  return {
    ok: sent > 0,
    attempted: subs.length,
    sent,
    failed,
    pruned,
    ...(errors.length > 0 ? { errors } : {}),
  };
}
