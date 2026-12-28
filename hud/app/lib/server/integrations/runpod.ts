import { resolveConnectorSecret } from './apiConnectors';

export interface RunpodApiResult<T = unknown> {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  data?: T;
}

const RUNPOD_V2_BASE_URL = 'https://api.runpod.io/v2';
const RUNPOD_GRAPHQL_URL = 'https://api.runpod.io/graphql';

function getRunpodToken(): string | null {
  return resolveConnectorSecret('RUNPOD_API_KEY');
}

export async function runpodRequest<T = Record<string, unknown>>(
  endpointPath: string,
  opts: {
    method?: 'GET' | 'POST' | 'DELETE';
    body?: unknown;
    timeoutMs?: number;
  } = {},
): Promise<RunpodApiResult<T>> {
  const token = getRunpodToken();
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'MISSING_API_KEY',
      error: 'RUNPOD_API_KEY is not set. Add it to jarvis-aletheia-dev/.env.local.',
    };
  }

  const url = `${RUNPOD_V2_BASE_URL}${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`;

  try {
    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
    const data = (await res.json().catch(() => null)) as T | null;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: `HTTP_${res.status}`,
        error: `RunPod API v2 returned HTTP ${res.status}.`,
        data: data ?? undefined,
      };
    }
    return { ok: true, status: res.status, data: data ?? undefined };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'NETWORK_ERROR',
      error: err instanceof Error ? err.message : 'Failed to reach RunPod API v2.',
    };
  }
}

export function runpodListPods() {
  return runpodRequest('/pods', { method: 'GET' });
}

export function runpodGetPod(podId: string) {
  return runpodRequest(`/pods/${encodeURIComponent(podId)}`, { method: 'GET' });
}

export interface RunpodGpuType {
  id: string;
  displayName?: string | null;
  memoryInGb?: number | null;
  communityCloud?: boolean | null;
  secureCloud?: boolean | null;
  communityPrice?: number | null;
  securePrice?: number | null;
  lowestPrice?: {
    uninterruptablePrice?: number | null;
    stockStatus?: string | null;
  } | null;
}

export async function runpodListGpuTypes(
  filter?: string,
  timeoutMs = 15_000,
): Promise<RunpodApiResult<{ gpuTypes: RunpodGpuType[] }>> {
  const token = getRunpodToken();
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'MISSING_API_KEY',
      error: 'RUNPOD_API_KEY is not set. Add it to jarvis-aletheia-dev/.env.local.',
    };
  }

  const query =
    'query { gpuTypes { id displayName memoryInGb communityCloud secureCloud communityPrice securePrice lowestPrice(input: { gpuCount: 1 }) { uninterruptablePrice stockStatus } } }';

  try {
    const res = await fetch(RUNPOD_GRAPHQL_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json().catch(() => null)) as {
      data?: { gpuTypes?: RunpodGpuType[] };
      errors?: Array<{ message?: string }>;
    } | null;
    if (!res.ok || json?.errors?.length) {
      return {
        ok: false,
        status: res.status || 502,
        code: `HTTP_${res.status || 502}`,
        error: json?.errors?.[0]?.message || `RunPod GraphQL returned HTTP ${res.status}.`,
        data: undefined,
      };
    }
    const allTypes = json?.data?.gpuTypes ?? [];
    const needle = filter?.trim().toLowerCase();
    const filtered = needle
      ? allTypes.filter(
          (g) =>
            g.id.toLowerCase().includes(needle) ||
            (g.displayName ? g.displayName.toLowerCase().includes(needle) : false),
        )
      : allTypes;
    return { ok: true, status: res.status, data: { gpuTypes: filtered } };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'NETWORK_ERROR',
      error: err instanceof Error ? err.message : 'Failed to reach RunPod GraphQL API.',
    };
  }
}

export function runpodCreatePod(input: {
  name: string;
  image: string;
  gpuId: string;
  gpuCount?: number;
  diskGb?: number;
  cloud?: 'COMMUNITY' | 'SECURE';
  ports?: string[];
  volumeGb?: number;
  volumeMountPath?: string;
  cmd?: string[];
  env?: Record<string, string>;
}) {
  const body: Record<string, unknown> = {
    name: input.name,
    image: input.image,
    gpu: {
      id: input.gpuId,
      count: input.gpuCount ?? 1,
    },
    disk: input.diskGb ?? 50,
    ...(input.cloud ? { cloud: input.cloud } : {}),
    ...(input.ports?.length ? { ports: input.ports } : {}),
    ...(input.volumeGb && input.volumeGb > 0
      ? {
          mounts: {
            persistent: {
              path: input.volumeMountPath || '/workspace',
              size: input.volumeGb,
            },
          },
        }
      : {}),
    ...(input.cmd?.length ? { cmd: input.cmd } : {}),
    ...(input.env ? { env: input.env } : {}),
  };
  return runpodRequest('/pods', {
    method: 'POST',
    body,
  });
}

export function runpodPodAction(
  podId: string,
  action: 'start' | 'stop' | 'restart' | 'terminate',
) {
  return runpodRequest(`/pods/${encodeURIComponent(podId)}/action`, {
    method: 'POST',
    body: { action },
  });
}

export function runpodServerlessRun(endpointId: string, input: Record<string, unknown>) {
  return runpodRequest(`/${encodeURIComponent(endpointId)}/run`, {
    method: 'POST',
    body: { input },
  });
}

export function runpodServerlessStatus(endpointId: string, jobId: string) {
  return runpodRequest(
    `/${encodeURIComponent(endpointId)}/status/${encodeURIComponent(jobId)}`,
    { method: 'GET' },
  );
}
