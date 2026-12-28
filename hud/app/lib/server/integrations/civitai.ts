import { resolveConnectorSecret } from './apiConnectors';

export interface CivitaiApiResult<T = unknown> {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  data?: T;
}

const CIVITAI_BASE_URL = 'https://civitai.com/api/v1';
const CIVITAI_TRPC_URL = 'https://civitai.com/api/trpc';

function getCivitaiToken(): string | null {
  return resolveConnectorSecret('CIVITAI_API_KEY');
}

export async function civitaiRequest<T = Record<string, unknown>>(
  endpointPath: string,
  opts: {
    requireAuth?: boolean;
    query?: Record<string, string | number | boolean | undefined>;
    timeoutMs?: number;
  } = {},
): Promise<CivitaiApiResult<T>> {
  const token = getCivitaiToken();
  if (opts.requireAuth && !token) {
    return {
      ok: false,
      status: 401,
      code: 'MISSING_API_KEY',
      error: 'CIVITAI_API_KEY is not set. Add it to jarvis-aletheia-dev/.env.local.',
    };
  }

  const url = new URL(`${CIVITAI_BASE_URL}${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`);
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
    });
    const data = (await res.json().catch(() => null)) as T | null;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: `HTTP_${res.status}`,
        error: `Civitai API returned HTTP ${res.status}.`,
        data: data ?? undefined,
      };
    }
    return { ok: true, status: res.status, data: data ?? undefined };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'NETWORK_ERROR',
      error: err instanceof Error ? err.message : 'Failed to reach Civitai API.',
    };
  }
}

export function civitaiGetMe() {
  return civitaiRequest('/me', { requireAuth: true });
}

export function civitaiListFavorites(params: {
  limit?: number;
  cursor?: string;
  types?: string;
  baseModels?: string;
  query?: string;
  nsfw?: boolean;
} = {}) {
  return civitaiRequest('/models', {
    requireAuth: true,
    query: {
      favorites: true,
      nsfw: params.nsfw ?? false,
      limit: Math.min(100, Math.max(1, params.limit ?? 20)),
      cursor: params.cursor,
      types: params.types,
      baseModels: params.baseModels,
      query: params.query,
    },
  });
}

export function civitaiListCollections(params: { limit?: number; cursor?: string } = {}) {
  return civitaiRequest('/collections', {
    requireAuth: false,
    query: {
      limit: Math.min(100, Math.max(1, params.limit ?? 20)),
      cursor: params.cursor,
    },
  });
}

export function civitaiGetCollection(collectionId: string | number) {
  return civitaiRequest(`/collections/${encodeURIComponent(String(collectionId))}`, {
    requireAuth: false,
  });
}

export function civitaiGetModel(modelId: string | number) {
  return civitaiRequest(`/models/${encodeURIComponent(String(modelId))}`, {
    requireAuth: false,
  });
}

async function civitaiTrpcRequest<T = Record<string, unknown>>(
  procedure: string,
  input: Record<string, unknown> = {},
  opts: { requireAuth?: boolean; timeoutMs?: number } = {},
): Promise<CivitaiApiResult<T>> {
  const token = getCivitaiToken();
  if (opts.requireAuth && !token) {
    return {
      ok: false,
      status: 401,
      code: 'MISSING_API_KEY',
      error: 'CIVITAI_API_KEY is not set. Add it to jarvis-aletheia-dev/.env.local.',
    };
  }

  const url = new URL(`${CIVITAI_TRPC_URL}/${procedure}`);
  url.searchParams.set('input', JSON.stringify({ json: input }));

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
    });
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: `HTTP_${res.status}`,
        error: `Civitai tRPC returned HTTP ${res.status}.`,
        data: (payload as T) ?? undefined,
      };
    }
    const resultObj = payload as { result?: { data?: { json?: T } } } | null;
    const unwrapped = resultObj?.result?.data?.json ?? (payload as T | null);
    return { ok: true, status: res.status, data: unwrapped ?? undefined };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'NETWORK_ERROR',
      error: err instanceof Error ? err.message : 'Failed to reach Civitai tRPC API.',
    };
  }
}

export function civitaiListMyCollections() {
  return civitaiTrpcRequest('collection.getAllUser', {}, { requireAuth: true });
}

export function civitaiGetCollectionItems(params: {
  collectionId: string | number;
  limit?: number;
  cursor?: string | number;
  browsingLevel?: number;
}) {
  const idNum = Number(params.collectionId);
  if (!Number.isFinite(idNum) || idNum <= 0) {
    return Promise.resolve<CivitaiApiResult<Record<string, unknown>>>({
      ok: false,
      status: 400,
      code: 'INVALID_INPUT',
      error: 'collectionId must be a positive numeric ID.',
    });
  }
  const input: Record<string, unknown> = {
    collectionId: idNum,
    limit: Math.min(100, Math.max(1, params.limit ?? 50)),
    browsingLevel: params.browsingLevel ?? 31,
  };
  if (params.cursor !== undefined && params.cursor !== '') {
    input.cursor = params.cursor;
  }
  return civitaiTrpcRequest('collection.getAllCollectionItems', input, { requireAuth: true });
}
