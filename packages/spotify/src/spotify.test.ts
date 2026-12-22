import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  generateCodeChallenge,
  generateCodeVerifier,
  generateOAuthState,
  OAuthError,
  refreshAccessToken,
  SpotifyApiError,
  SpotifyClient,
} from './index.js';

describe('Spotify OAuth PKCE helpers', () => {
  it('generates RFC 7636 PKCE verifier, S256 challenge, and state', () => {
    const verifier = generateCodeVerifier();
    const challenge = generateCodeChallenge(verifier);
    const state = generateOAuthState();

    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(verifier.length).toBeLessThanOrEqual(128);
    expect(state.length).toBeGreaterThanOrEqual(32);

    const expected = createHash('sha256')
      .update(verifier, 'ascii')
      .digest('base64url');
    expect(challenge).toBe(expected);
  });

  it('builds authorization URL with PKCE S256 and show_dialog=true', () => {
    const url = new URL(
      buildAuthorizationUrl({
        clientId: 'client-123',
        redirectUri: 'http://127.0.0.1:4000/auth/spotify/callback',
        state: 'state-xyz',
        codeChallenge: 'challenge-abc',
        scopes: ['user-read-private', 'playlist-read-private'],
      }),
    );

    expect(url.origin + url.pathname).toBe('https://accounts.spotify.com/authorize');
    expect(url.searchParams.get('client_id')).toBe('client-123');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-abc');
    expect(url.searchParams.get('state')).toBe('state-xyz');
    expect(url.searchParams.get('scope')).toBe(
      'user-read-private playlist-read-private',
    );
    expect(url.searchParams.get('show_dialog')).toBe('true');
  });

  it('exchanges authorization code without Basic auth header', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          access_token: 'acc-1',
          refresh_token: 'ref-1',
          token_type: 'Bearer',
          scope: 'user-read-private',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const tokens = await exchangeAuthorizationCode({
      clientId: 'client-123',
      code: 'auth-code',
      redirectUri: 'http://127.0.0.1:4000/auth/spotify/callback',
      codeVerifier: 'verifier-123',
      fetchFn: fetchMock,
    });

    expect(tokens.access_token).toBe('acc-1');
    expect(tokens.refresh_token).toBe('ref-1');

    const [, init] = fetchMock.mock.calls[0]!;
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    const body = new URLSearchParams(String(init?.body));
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code_verifier')).toBe('verifier-123');
    expect(body.get('client_id')).toBe('client-123');
  });

  it('refreshes access token and raises OAuthError on failure', async () => {
    const okFetch = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          access_token: 'acc-2',
          token_type: 'Bearer',
          expires_in: 3600,
        }),
        { status: 200 },
      ),
    );
    const refreshed = await refreshAccessToken({
      clientId: 'client-123',
      refreshToken: 'ref-1',
      fetchFn: okFetch,
    });
    expect(refreshed.access_token).toBe('acc-2');

    const failFetch = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          error: 'invalid_grant',
          error_description: 'Refresh token revoked',
        }),
        { status: 400 },
      ),
    );
    await expect(
      refreshAccessToken({
        clientId: 'client-123',
        refreshToken: 'revoked',
        fetchFn: failFetch,
      }),
    ).rejects.toBeInstanceOf(OAuthError);
  });
});

describe('SpotifyClient', () => {
  it('retries HTTP 429 respecting Retry-After header', async () => {
    const sleepCalls: number[] = [];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { status: 429, message: 'Slow down' } }), {
          status: 429,
          headers: { 'retry-after': '2' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'user-1', display_name: 'Tester' }), {
          status: 200,
        }),
      );

    const client = new SpotifyClient({
      getAccessToken: async () => 'token-1',
      fetchFn: fetchMock,
      sleepFn: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    const profile = await client.getCurrentUserProfile();
    expect(profile.id).toBe('user-1');
    expect(sleepCalls).toEqual([2000]);
  });

  it('refreshes once on HTTP 401 and succeeds on retry', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'user-2' }), { status: 200 }),
      );
    const onUnauthorized = vi.fn(async () => 'token-refreshed');

    const client = new SpotifyClient({
      getAccessToken: async () => 'token-expired',
      onUnauthorized,
      fetchFn: fetchMock,
    });

    const profile = await client.getCurrentUserProfile();
    expect(profile.id).toBe('user-2');
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    const secondHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Record<string, string>;
    expect(secondHeaders.Authorization).toBe('Bearer token-refreshed');
  });

  it('does not retry permanent HTTP 403 errors', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({ error: { status: 403, message: 'Forbidden' } }),
        { status: 403 },
      ),
    );
    const sleepFn = vi.fn(async () => {});

    const client = new SpotifyClient({
      getAccessToken: async () => 'token-1',
      fetchFn: fetchMock,
      sleepFn,
    });

    await expect(client.getCurrentUserProfile()).rejects.toMatchObject({
      name: SpotifyApiError.name,
      status: 403,
      category: 'PERMISSION',
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleepFn).not.toHaveBeenCalled();
  });
});
