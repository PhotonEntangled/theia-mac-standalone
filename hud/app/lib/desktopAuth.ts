/**
 * Account access that works in both Electron and a LAN browser.
 *
 * Electron talks to the main process over IPC. A phone or projector tab on
 * :3443 has no IPC, so it asks Next, and Next asks the same main process on
 * loopback. The account token never reaches either client.
 */

import type {
  JarvisAuthState,
  JarvisCloudResult,
  JarvisCreditStatus,
  JarvisVoiceConnectRequest,
  JarvisVoiceLocalRequest,
  JarvisVoiceUsage,
} from '../window-electron';

export type PairedAuthState = JarvisAuthState & {
  credits?: JarvisCreditStatus | null;
};

const OPEN_DESKTOP =
  'Open Jarvis on this machine and sign in.';

function asCloudResult(value: unknown, status: number): JarvisCloudResult | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as { ok?: unknown; status?: unknown; data?: unknown; error?: unknown };
  if (typeof record.ok !== 'boolean') return null;
  return {
    ok: record.ok,
    status: typeof record.status === 'number' ? record.status : status,
    data: record.data ?? null,
    error: typeof record.error === 'string' ? record.error : undefined,
  };
}

export async function getPairedAuthState(): Promise<PairedAuthState | null> {
  try {
    const response = await fetch('/api/auth/state', { cache: 'no-store' });
    if (!response.ok) return null;
    const data = (await response.json()) as PairedAuthState;
    if (!data || typeof data.signedIn !== 'boolean') return null;
    return data;
  } catch {
    return null;
  }
}

/** The /api/desktop/status call, wrapped like the other cloud results. */
export async function fetchAccessStatus(): Promise<JarvisCloudResult> {
  const electron = typeof window !== 'undefined' ? window.electron?.cloud : undefined;
  if (electron?.status) return electron.status();

  try {
    const response = await fetch('/api/auth/status', { cache: 'no-store' });
    const parsed = asCloudResult(await response.json().catch(() => null), response.status);
    if (parsed) return parsed;
    return { ok: false, status: response.status, data: null, error: OPEN_DESKTOP };
  } catch {
    return { ok: false, status: 0, data: null, error: OPEN_DESKTOP };
  }
}

/** Opens an OpenAI backup call. `data.sdp` is the answer, `data.call_id` the call. */
export async function connectOpenAIVoice(request: JarvisVoiceConnectRequest): Promise<JarvisCloudResult> {
  const electron = typeof window !== 'undefined' ? window.electron?.cloud : undefined;
  if (electron?.voiceConnect) return electron.voiceConnect(request);

  try {
    const response = await fetch('/api/auth/voice-connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    const parsed = asCloudResult(await response.json().catch(() => null), response.status);
    if (parsed) return parsed;
    return { ok: false, status: response.status, data: null, error: OPEN_DESKTOP };
  } catch {
    return { ok: false, status: 0, data: null, error: OPEN_DESKTOP };
  }
}

/**
 * Starts a call that runs on this computer. `data.instructions` is Jarvis's
 * persona, `data.call_id` is what the heartbeat is billed against.
 *
 * Electron only: the local voice helper lives beside the desktop app, so a LAN
 * browser has nothing to run this call on.
 */
export async function startLocalVoiceCall(request: JarvisVoiceLocalRequest): Promise<JarvisCloudResult> {
  const electron = typeof window !== 'undefined' ? window.electron?.cloud : undefined;
  if (electron?.voiceLocal) return electron.voiceLocal(request);
  return { ok: false, status: 0, data: null, error: OPEN_DESKTOP };
}

export async function sendVoiceHeartbeat(
  minutes = 1,
  conversationId?: string,
  usage?: JarvisVoiceUsage,
): Promise<JarvisCloudResult | null> {
  if (process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE === 'true') {
    return { ok: true, status: 200, data: { ok: true } };
  }
  const electron = typeof window !== 'undefined' ? window.electron?.cloud : undefined;
  if (electron?.voiceHeartbeat) return electron.voiceHeartbeat(minutes, conversationId, usage);

  try {
    const response = await fetch('/api/auth/voice-heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minutes, conversation_id: conversationId, ...(usage ? { usage } : {}) }),
    });
    return asCloudResult(await response.json().catch(() => null), response.status);
  } catch {
    return { ok: false, status: 0, data: null, error: OPEN_DESKTOP };
  }
}
