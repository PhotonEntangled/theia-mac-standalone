import { proxyBridge } from '@/app/lib/aiProxy';
import { cloudFetch as serverCloudFetch } from '@/app/lib/server/speakers/account';

export interface CloudResult {
  ok: boolean;
  status: number;
  data: unknown;
  error?: string;
}

/**
 * Calls the account server as the signed-in user: through the desktop app's
 * bridge when it is running, otherwise as the account linked to this server.
 * `bridgePath` is one of the bridge's fixed companion routes.
 */
export async function skillsCloud(bridgePath: string, apiPath: string, body: unknown): Promise<CloudResult> {
  if (process.env.JARVIS_LOCAL_OWNER_MODE === 'true') {
    return { ok: false, status: 403, data: null, error: 'Cloud skills sync is disabled in local owner mode.' };
  }
  const viaBridge = await proxyBridge(bridgePath, { method: 'POST', body });
  const result = viaBridge.json as Partial<CloudResult> | null;
  if (viaBridge.status !== 503 && result && typeof result.ok === 'boolean') {
    return { ok: result.ok, status: result.status ?? viaBridge.status, data: result.data ?? null, error: result.error };
  }
  return serverCloudFetch(apiPath, body);
}
