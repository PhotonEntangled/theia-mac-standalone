import { NextRequest, NextResponse } from 'next/server';
import path from 'path';
import { resolveJarvisDataDir } from '@/app/lib/server/dataDir';
import { DamagedStateFile, isPlainObject, readJsonFile, writeJsonAtomic } from '@/app/lib/server/jsonFile';
import { upgradeOwnerSettingsPrompt } from '@/app/lib/theiaBranding';
import { isStockPrompt } from '@/app/lib/theme';

function getSettingsPath(): string {
  return path.join(resolveJarvisDataDir(), 'jarvis-server-settings.json');
}

/**
 * Throws `DamagedStateFile` when the file is there but cannot be read. It must
 * not come back as `{}`: the next save would then replace every stored setting
 * (Home Assistant token included) with just the keys being saved.
 */
function readSettings(): Record<string, unknown> {
  return readJsonFile<Record<string, unknown>>(getSettingsPath(), {}, isPlainObject);
}

function writeSettings(data: Record<string, unknown>): void {
  writeJsonAtomic(getSettingsPath(), data);
}

function damagedResponse(err: DamagedStateFile) {
  console.error('[settings]', err.message);
  return NextResponse.json(
    {
      error:
        'The settings file on this computer is damaged, so nothing was read or changed. It has been left as it is.',
      code: 'settings_file_damaged',
    },
    { status: 500 },
  );
}

/** AI keys the app used to ask users for. Nothing reads them any more. */
const RETIRED_CREDENTIALS = ['apiKey', 'elevenLabsApiKey', 'elevenLabsAgentId'] as const;

/**
 * Strips the AI credentials this file used to carry.
 *
 * Upgrading does not empty the file, so a machine that ran an older Jarvis still
 * has a real OpenAI key sitting in `jarvis_settings` — and this route is
 * unauthenticated by design, because the phones and tablets on the LAN read
 * their settings through it. Removing the keys on the way past means they stop
 * being served, and the next save drops them from disk for good.
 */
function withoutRetiredCredentials(settings: Record<string, unknown>): {
  cleaned: Record<string, unknown>;
  changed: boolean;
} {
  const raw = settings.jarvis_settings;
  if (typeof raw !== 'string') return { cleaned: settings, changed: false };

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const present = RETIRED_CREDENTIALS.filter((key) => key in parsed);
    if (present.length === 0) return { cleaned: settings, changed: false };

    for (const key of present) delete parsed[key];
    return {
      cleaned: { ...settings, jarvis_settings: JSON.stringify(parsed) },
      changed: true,
    };
  } catch {
    return { cleaned: settings, changed: false };
  }
}

export async function GET() {
  let stored: Record<string, unknown>;
  try {
    stored = readSettings();
  } catch (err) {
    if (err instanceof DamagedStateFile) return damagedResponse(err);
    throw err;
  }
  const { cleaned, changed: credentialsRemoved } = withoutRetiredCredentials(stored);
  let finalSettings = cleaned;
  let promptUpgraded = false;
  if (process.env.JARVIS_LOCAL_OWNER_MODE === 'true' && typeof cleaned.jarvis_settings === 'string' && cleaned.jarvis_settings.trim()) {
    const result = upgradeOwnerSettingsPrompt(cleaned, isStockPrompt);
    finalSettings = result.upgraded;
    promptUpgraded = result.changed;
  }
  if (credentialsRemoved || promptUpgraded) {
    try {
      writeSettings(finalSettings);
      if (credentialsRemoved) {
        console.warn('[settings] Removed retired AI credentials from the settings file.');
      }
      if (promptUpgraded) {
        console.info('[settings] Auto-upgraded THEIA default system prompt in settings file.');
      }
    } catch {
      // Serving the cleaned copy matters more than rewriting the file.
    }
  }
  return NextResponse.json(finalSettings);
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!isPlainObject(parsed)) throw new Error('settings must be a JSON object');
    body = parsed;
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 400 });
  }
  try {
    // Merge with existing so partial updates (e.g. just HA creds) don't wipe everything
    const existing = readSettings();
    const merged = { ...existing, ...body };
    const cleaned = withoutRetiredCredentials(merged).cleaned;
    const finalSettings =
      process.env.JARVIS_LOCAL_OWNER_MODE === 'true'
        ? upgradeOwnerSettingsPrompt(cleaned, isStockPrompt).upgraded
        : cleaned;
    writeSettings(finalSettings);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof DamagedStateFile) return damagedResponse(err);
    console.error('[settings] Could not save:', err);
    return NextResponse.json({ error: 'Could not save settings.' }, { status: 500 });
  }
}
