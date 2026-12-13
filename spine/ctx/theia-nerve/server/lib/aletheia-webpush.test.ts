import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ensureVapidKeys,
  getVapidPublicKey,
  listPushSubscriptions,
  removePushSubscription,
  sendWebPushToAll,
  upsertPushSubscription,
} from './aletheia-webpush.js';
import { isPhoneNotifyConfigured, sendPhoneNotification } from './aletheia-notify.js';

describe('aletheia-webpush (VAPID native Web Push)', () => {
  const tmpDirs: string[] = [];

  function makeTmpPaths() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-webpush-'));
    tmpDirs.push(dir);
    return {
      keysPath: path.join(dir, 'vapid-keys.json'),
      subscriptionsPath: path.join(dir, 'push-subscriptions.json'),
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auto-generates and persists VAPID keys across calls', () => {
    const paths = makeTmpPaths();
    const first = ensureVapidKeys(paths);
    expect(first.publicKey.length).toBeGreaterThan(20);
    expect(first.privateKey.length).toBeGreaterThan(20);
    expect(fs.existsSync(paths.keysPath)).toBe(true);

    const second = getVapidPublicKey(paths);
    expect(second).toBe(first.publicKey);
  });

  it('upserts, deduplicates by endpoint, and removes subscriptions', () => {
    const paths = makeTmpPaths();
    const endpoint = 'https://web.push.apple.com/QTestEndpoint1';

    const first = upsertPushSubscription(
      {
        endpoint,
        keys: { p256dh: 'key-p256dh-1', auth: 'key-auth-1' },
        label: 'iPhone',
      },
      paths,
    );
    expect(first.totalCount).toBe(1);

    const updated = upsertPushSubscription(
      {
        endpoint,
        keys: { p256dh: 'key-p256dh-2', auth: 'key-auth-2' },
        label: 'iPhone Pro',
      },
      paths,
    );
    expect(updated.totalCount).toBe(1);
    expect(listPushSubscriptions(paths)[0].keys.p256dh).toBe('key-p256dh-2');

    const removed = removePushSubscription(endpoint, paths);
    expect(removed).toEqual({ removed: true, totalCount: 0 });
    expect(listPushSubscriptions(paths)).toHaveLength(0);
  });

  it('delivers notifications to all subscribers and prunes HTTP 410 expired endpoints', async () => {
    const paths = makeTmpPaths();
    upsertPushSubscription(
      {
        endpoint: 'https://web.push.apple.com/alive',
        keys: { p256dh: 'alive-p256dh', auth: 'alive-auth' },
      },
      paths,
    );
    upsertPushSubscription(
      {
        endpoint: 'https://web.push.apple.com/expired',
        keys: { p256dh: 'expired-p256dh', auth: 'expired-auth' },
      },
      paths,
    );

    const sender = vi.fn(async (sub: { endpoint: string }, body: string) => {
      const parsed = JSON.parse(body) as { title: string; body: string; url: string };
      expect(parsed.title).toBe('Morning Brief');
      expect(parsed.url).toBe('/?view=hud');
      if (sub.endpoint.endsWith('/expired')) {
        const err = new Error('Gone') as Error & { statusCode: number };
        err.statusCode = 410;
        throw err;
      }
      return { statusCode: 201 };
    });

    const result = await sendWebPushToAll(
      {
        title: 'Morning Brief',
        body: 'Top leads ready.',
        url: '/?view=hud',
      },
      { ...paths, sender },
    );

    expect(result.ok).toBe(true);
    expect(result.attempted).toBe(2);
    expect(result.sent).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.pruned).toBe(1);
    expect(listPushSubscriptions(paths)).toHaveLength(1);
    expect(listPushSubscriptions(paths)[0].endpoint).toBe('https://web.push.apple.com/alive');
  });

  it('wires isPhoneNotifyConfigured and sendPhoneNotification with Web Push when ntfy is unset', async () => {
    const paths = makeTmpPaths();
    const prevUrl = process.env.ALETHEIA_NTFY_URL;
    const prevTopic = process.env.NTFY_TOPIC;
    delete process.env.ALETHEIA_NTFY_URL;
    delete process.env.NTFY_TOPIC;

    try {
      expect(isPhoneNotifyConfigured({ webPushOptions: paths })).toBe(false);

      upsertPushSubscription(
        {
          endpoint: 'https://web.push.apple.com/device-1',
          keys: { p256dh: 'k1', auth: 'a1' },
        },
        paths,
      );
      expect(isPhoneNotifyConfigured({ webPushOptions: paths })).toBe(true);

      const sender = vi.fn(async () => ({ statusCode: 201 }));
      const res = await sendPhoneNotification({
        title: 'Stop-Briefing Ready',
        message: 'Gate A review requested.',
        webPushOptions: { ...paths, sender },
        ntfyUrl: '',
      });
      expect(res.ok).toBe(true);
      expect(res.sent).toBe(true);
      expect(res.webPush?.attempted).toBe(1);
      expect(res.webPush?.sent).toBe(1);
      expect(sender).toHaveBeenCalledTimes(1);
    } finally {
      if (prevUrl !== undefined) process.env.ALETHEIA_NTFY_URL = prevUrl;
      if (prevTopic !== undefined) process.env.NTFY_TOPIC = prevTopic;
    }
  });
});
