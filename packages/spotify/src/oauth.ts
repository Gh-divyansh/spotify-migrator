import { createHash, randomBytes } from 'node:crypto';
import {
  SPOTIFY_AUTHORIZE_URL,
  SPOTIFY_OAUTH_SCOPES,
  SPOTIFY_TOKEN_URL,
} from './endpoints.js';
import type { SpotifyApiErrorPayload, SpotifyTokenResponse } from './types.js';

export type FetchLike = typeof fetch;

export class OAuthError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'OAuthError';
    this.status = status;
    this.code = code;
  }
}

export function generateCodeVerifier(byteLength = 64): string {
  // Produces 86 chars of URL-safe random entropy (within RFC 7636 43..128 bounds).
  return randomBytes(byteLength).toString('base64url');
}

export function generateCodeChallenge(codeVerifier: string): string {
  return createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

export function generateOAuthState(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export interface BuildAuthorizationUrlInput {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scopes?: readonly string[];
  showDialog?: boolean;
}

export function buildAuthorizationUrl(
  input: BuildAuthorizationUrlInput,
): string {
  const scopes = input.scopes ?? SPOTIFY_OAUTH_SCOPES;
  const params = new URLSearchParams({
    client_id: input.clientId,
    response_type: 'code',
    redirect_uri: input.redirectUri,
    code_challenge_method: 'S256',
    code_challenge: input.codeChallenge,
    state: input.state,
    scope: scopes.join(' '),
    show_dialog: input.showDialog === false ? 'false' : 'true',
  });

  return `${SPOTIFY_AUTHORIZE_URL}?${params.toString()}`;
}

async function parseTokenResponse(
  response: Response,
  operation: string,
): Promise<SpotifyTokenResponse> {
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const errPayload = (payload ?? {}) as SpotifyApiErrorPayload;
    const code =
      typeof errPayload.error === 'string'
        ? errPayload.error
        : 'oauth_token_error';
    const description =
      errPayload.error_description ??
      (typeof errPayload.error === 'object' ? errPayload.error?.message : undefined) ??
      `Spotify ${operation} failed with HTTP ${response.status}`;
    throw new OAuthError(description, response.status, code);
  }

  const data = payload as Partial<SpotifyTokenResponse>;
  if (
    typeof data.access_token !== 'string' ||
    data.access_token.length === 0 ||
    typeof data.expires_in !== 'number'
  ) {
    throw new OAuthError(
      `Spotify ${operation} returned an invalid token payload`,
      502,
      'invalid_token_payload',
    );
  }

  return {
    access_token: data.access_token,
    token_type: typeof data.token_type === 'string' ? data.token_type : 'Bearer',
    scope: typeof data.scope === 'string' ? data.scope : '',
    expires_in: data.expires_in,
    refresh_token:
      typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
  };
}

export interface ExchangeCodeInput {
  clientId: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  fetchFn?: FetchLike;
}

/**
 * Exchanges a PKCE authorization code for tokens.
 * Per Spotify's PKCE spec, client_secret / Basic auth must NOT be sent here.
 */
export async function exchangeAuthorizationCode(
  input: ExchangeCodeInput,
): Promise<SpotifyTokenResponse> {
  const fetchFn = input.fetchFn ?? fetch;
  const body = new URLSearchParams({
    client_id: input.clientId,
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.codeVerifier,
  });

  const response = await fetchFn(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });

  return parseTokenResponse(response, 'token exchange');
}

export interface RefreshTokenInput {
  clientId: string;
  refreshToken: string;
  fetchFn?: FetchLike;
}

/**
 * Refreshes a PKCE access token using the stored refresh token.
 */
export async function refreshAccessToken(
  input: RefreshTokenInput,
): Promise<SpotifyTokenResponse> {
  const fetchFn = input.fetchFn ?? fetch;
  const body = new URLSearchParams({
    client_id: input.clientId,
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
  });

  const response = await fetchFn(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });

  return parseTokenResponse(response, 'token refresh');
}
