export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:4000';

const responseCache = new Map<string, unknown>();

export function getCached<T>(key: string): T | undefined {
  return responseCache.get(key) as T | undefined;
}

export function setCached<T>(key: string, value: T): T {
  responseCache.set(key, value);
  return value;
}

export function invalidateCache(...keys: string[]): void {
  if (keys.length === 0) {
    responseCache.clear();
    return;
  }
  for (const key of keys) {
    responseCache.delete(key);
  }
}

export class ApiRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
  }
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const payload = (await response.json()) as { message?: string; error?: string };
      message = payload.message ?? payload.error ?? message;
    } catch {
      // Non-JSON error body.
    }
    throw new ApiRequestError(message, response.status);
  }

  return (await response.json()) as T;
}

export function getConnectUrl(role: 'source' | 'destination'): string {
  return `${API_BASE_URL}/auth/spotify/connect?role=${role}`;
}

export function getExportUrl(format: 'json' | 'csv', jobId?: string): string {
  const suffix = jobId ? `?jobId=${encodeURIComponent(jobId)}` : '';
  return `${API_BASE_URL}/migration/export/${format}${suffix}`;
}
