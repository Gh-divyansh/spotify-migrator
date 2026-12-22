import { SPOTIFY_API_BASE_URL, SPOTIFY_ENDPOINTS } from './endpoints.js';
import type { FetchLike } from './oauth.js';
import type {
  SpotifyApiErrorPayload,
  SpotifyErrorCategory,
  SpotifyUserProfile,
} from './types.js';

export class SpotifyApiError extends Error {
  readonly status: number;
  readonly endpoint: string;
  readonly category: SpotifyErrorCategory;
  readonly retryable: boolean;
  readonly retryAfterMs: number | null;

  constructor(options: {
    message: string;
    status: number;
    endpoint: string;
    category: SpotifyErrorCategory;
    retryable: boolean;
    retryAfterMs?: number | null;
  }) {
    super(options.message);
    this.name = 'SpotifyApiError';
    this.status = options.status;
    this.endpoint = options.endpoint;
    this.category = options.category;
    this.retryable = options.retryable;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }
}

export interface SpotifyClientOptions {
  getAccessToken: () => Promise<string>;
  onUnauthorized?: () => Promise<string | null>;
  fetchFn?: FetchLike;
  baseUrl?: string;
  maxRetries?: number;
  baseRetryDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
}

export interface SpotifyRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function categorizeStatus(status: number): {
  category: SpotifyErrorCategory;
  retryable: boolean;
} {
  if (status === 429) return { category: 'RATE_LIMIT', retryable: true };
  if (status === 401) return { category: 'AUTH', retryable: false };
  if (status === 403) return { category: 'PERMISSION', retryable: false };
  if (status === 404) return { category: 'NOT_FOUND', retryable: false };
  if (status === 400) return { category: 'VALIDATION', retryable: false };
  if (status >= 500) return { category: 'INTERNAL', retryable: true };
  return { category: 'UNKNOWN', retryable: false };
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const parsedDate = Date.parse(headerValue);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, parsedDate - Date.now());
  }
  return null;
}

async function extractErrorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as SpotifyApiErrorPayload;
    if (typeof payload.error === 'object' && payload.error?.message) {
      return payload.error.message;
    }
    if (typeof payload.error === 'string') {
      return payload.error_description ?? payload.error;
    }
  } catch {
    // Non-JSON error body.
  }
  return `Spotify API request failed with HTTP ${response.status}`;
}

export class SpotifyClient {
  private readonly getAccessToken: () => Promise<string>;
  private readonly onUnauthorized?: () => Promise<string | null>;
  private readonly fetchFn: FetchLike;
  private readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(options: SpotifyClientOptions) {
    this.getAccessToken = options.getAccessToken;
    this.onUnauthorized = options.onUnauthorized;
    this.fetchFn = options.fetchFn ?? fetch;
    this.baseUrl = options.baseUrl ?? SPOTIFY_API_BASE_URL;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 500;
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  async request<T>(
    path: string,
    options: SpotifyRequestOptions = {},
  ): Promise<T> {
    const method = options.method ?? 'GET';
    const url = this.buildUrl(path, options.query);
    let accessToken = await this.getAccessToken();
    let refreshedAfter401 = false;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetchFn(url, {
          method,
          headers: {
            Authorization: `Bearer ${accessToken}`,
            ...(options.body !== undefined
              ? { 'Content-Type': 'application/json' }
              : {}),
          },
          ...(options.body !== undefined
            ? { body: JSON.stringify(options.body) }
            : {}),
        });
      } catch (error) {
        if (attempt < this.maxRetries) {
          await this.sleepFn(this.computeBackoffMs(attempt));
          continue;
        }
        throw new SpotifyApiError({
          message:
            error instanceof Error
              ? `Network error contacting Spotify API: ${error.message}`
              : 'Network error contacting Spotify API',
          status: 0,
          endpoint: `${method} ${path}`,
          category: 'NETWORK',
          retryable: true,
        });
      }

      if (response.ok) {
        if (response.status === 204) {
          return undefined as T;
        }
        const text = await response.text();
        if (!text) {
          return undefined as T;
        }
        return JSON.parse(text) as T;
      }

      if (
        response.status === 401 &&
        !refreshedAfter401 &&
        this.onUnauthorized
      ) {
        refreshedAfter401 = true;
        const newToken = await this.onUnauthorized();
        if (newToken) {
          accessToken = newToken;
          continue;
        }
      }

      const { category, retryable } = categorizeStatus(response.status);
      const retryAfterMs =
        response.status === 429
          ? parseRetryAfterMs(response.headers.get('retry-after'))
          : null;

      if (retryable && attempt < this.maxRetries) {
        const delayMs = retryAfterMs ?? this.computeBackoffMs(attempt);
        await this.sleepFn(delayMs);
        continue;
      }

      const message = await extractErrorMessage(response);
      throw new SpotifyApiError({
        message,
        status: response.status,
        endpoint: `${method} ${path}`,
        category,
        retryable,
        retryAfterMs,
      });
    }

    throw new SpotifyApiError({
      message: 'Spotify API retry limit exceeded',
      status: 0,
      endpoint: `${method} ${path}`,
      category: 'UNKNOWN',
      retryable: false,
    });
  }

  async getCurrentUserProfile(): Promise<SpotifyUserProfile> {
    return this.request<SpotifyUserProfile>(SPOTIFY_ENDPOINTS.me);
  }

  private buildUrl(
    path: string,
    query?: Record<string, string | number | boolean | undefined>,
  ): string {
    const normalizedPath = path.startsWith('http')
      ? path
      : `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    if (!query) return normalizedPath;

    const url = new URL(normalizedPath);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  private computeBackoffMs(attempt: number): number {
    return this.baseRetryDelayMs * 2 ** attempt;
  }
}
