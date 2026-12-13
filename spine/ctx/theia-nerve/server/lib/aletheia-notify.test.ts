import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isPhoneNotifyConfigured,
  normalizePriority,
  resolveNtfyUrl,
  sendPhoneNotification,
} from './aletheia-notify.js';
import { normalizeToolArguments } from './aletheia-tool-middleware.js';
import { executeTheiaTool, getAdvertisedTheiaTools } from './aletheia-tools.js';

describe('aletheia-notify (ntfy.sh phone push)', () => {
  const prevUrl = process.env.ALETHEIA_NTFY_URL;
  const prevTopic = process.env.NTFY_TOPIC;

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevUrl === undefined) delete process.env.ALETHEIA_NTFY_URL;
    else process.env.ALETHEIA_NTFY_URL = prevUrl;
    if (prevTopic === undefined) delete process.env.NTFY_TOPIC;
    else process.env.NTFY_TOPIC = prevTopic;
  });

  it('resolves ntfy URL from env, topic, or fallback .env file', () => {
    delete process.env.ALETHEIA_NTFY_URL;
    delete process.env.NTFY_TOPIC;
    expect(isPhoneNotifyConfigured()).toBe(false);

    process.env.NTFY_TOPIC = 'theia-nz-test1234';
    expect(resolveNtfyUrl()).toBe('https://ntfy.sh/theia-nz-test1234');

    delete process.env.NTFY_TOPIC;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-notify-'));
    const envPath = path.join(tmpDir, '.env');
    fs.writeFileSync(envPath, 'ALETHEIA_NTFY_URL=https://ntfy.sh/theia-nz-fromfile\n', 'utf8');
    expect(resolveNtfyUrl({ envFilePaths: [envPath] })).toBe('https://ntfy.sh/theia-nz-fromfile');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('normalizes priorities and sends Title, Priority, Tags, and Click headers', async () => {
    expect(normalizePriority('critical')).toBe('urgent');
    expect(normalizePriority('4')).toBe('high');
    expect(normalizePriority('unknown')).toBe('default');

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok', { status: 200 }));

    const res = await sendPhoneNotification({
      title: 'THEIA Online',
      message: 'Phone push alerts connected.',
      priority: 'high',
      tags: ['bell', 'aletheia'],
      clickUrl: 'https://aletheia.local/cockpit',
      ntfyUrl: 'https://ntfy.sh/theia-nz-unit',
    });

    expect(res).toEqual({ ok: true, sent: true, statusCode: 200 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://ntfy.sh/theia-nz-unit');
    expect(init?.method).toBe('POST');
    const headers = init?.headers as Record<string, string>;
    expect(headers.Title).toBe('THEIA Online');
    expect(headers.Priority).toBe('high');
    expect(headers.Tags).toBe('bell,aletheia');
    expect(headers.Click).toBe('https://aletheia.local/cockpit');
    expect(init?.body).toBe('Phone push alerts connected.');
  });

  it('advertises notify_phone, repairs argument aliases, and executes via executeTheiaTool', async () => {
    const names = getAdvertisedTheiaTools().map((t) => t.function.name);
    expect(names).toContain('notify_phone');

    const repaired = normalizeToolArguments('notify_phone', {
      subject: 'Reminder',
      body: 'Call Dave at 2pm',
      click_url: 'https://example.com',
    });
    expect(repaired.ok).toBe(true);
    expect(repaired.normalizedArgs.title).toBe('Reminder');
    expect(repaired.normalizedArgs.message).toBe('Call Dave at 2pm');
    expect(repaired.normalizedArgs.clickUrl).toBe('https://example.com');

    process.env.ALETHEIA_NTFY_URL = 'https://ntfy.sh/theia-nz-tooltest';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));

    const outcome = await executeTheiaTool(
      'notify_phone',
      JSON.stringify({ subject: 'Ping', body: 'Check Stop-Briefing' }),
      { sessionKey: 'test-session', runId: 'run-1' },
    );
    expect(outcome.ok).toBe(true);
    const parsed = JSON.parse(outcome.output) as Record<string, unknown>;
    expect(parsed.ok).toBe(true);
    expect(parsed.sent).toBe(true);
    expect(parsed.statusCode).toBe(200);
  });
});
