import { describe, expect, it, vi } from 'vitest';
import {
  probeAccountCapabilities,
  SpotifyClient,
  type CapabilityDefinition,
} from './index.js';

describe('probeAccountCapabilities', () => {
  it('classifies HTTP 200, 403 permission, 403 tier restriction, 404, and 503 accurately without mutating writes', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const method = init?.method ?? 'GET';
      expect(method).toBe('GET'); // never mutates Spotify during probing

      const urlStr = String(url);
      if (urlStr.includes('/me/playlists')) {
        return new Response('{}', { status: 200 });
      }
      if (urlStr.includes('/me/tracks')) {
        return new Response(
          JSON.stringify({
            error: {
              status: 403,
              message: 'User not registered in Personal tier allowlist',
            },
          }),
          { status: 403 },
        );
      }
      if (urlStr.includes('/me/albums')) {
        return new Response(
          JSON.stringify({
            error: { status: 403, message: 'Insufficient client scope' },
          }),
          { status: 403 },
        );
      }
      if (urlStr.includes('/legacy-endpoint')) {
        return new Response('{}', { status: 404 });
      }
      if (urlStr.includes('/search')) {
        return new Response('{}', { status: 503 });
      }
      return new Response('{}', { status: 200 });
    });

    const client = new SpotifyClient({
      getAccessToken: async () => 'token-1',
      fetchFn: fetchMock,
      maxRetries: 0,
    });

    const registry: CapabilityDefinition[] = [
      {
        key: 'playlists.read',
        label: 'Read playlists',
        category: 'PLAYLISTS',
        endpoint: 'GET /me/playlists',
        httpMethod: 'GET',
        requiredScope: 'playlist-read-private',
        roles: ['SOURCE'],
        probeMode: 'READ_PROBE',
        probePath: '/me/playlists',
      },
      {
        key: 'library.tracks.read',
        label: 'Read tracks',
        category: 'LIBRARY',
        endpoint: 'GET /me/tracks',
        httpMethod: 'GET',
        requiredScope: 'user-library-read',
        roles: ['SOURCE'],
        probeMode: 'READ_PROBE',
        probePath: '/me/tracks',
      },
      {
        key: 'library.albums.read',
        label: 'Read albums',
        category: 'LIBRARY',
        endpoint: 'GET /me/albums',
        httpMethod: 'GET',
        requiredScope: 'user-library-read',
        roles: ['SOURCE'],
        probeMode: 'READ_PROBE',
        probePath: '/me/albums',
      },
      {
        key: 'legacy.read',
        label: 'Legacy endpoint',
        category: 'LIBRARY',
        endpoint: 'GET /legacy-endpoint',
        httpMethod: 'GET',
        requiredScope: null,
        roles: ['SOURCE'],
        probeMode: 'READ_PROBE',
        probePath: '/legacy-endpoint',
      },
      {
        key: 'catalog.search',
        label: 'Search',
        category: 'SEARCH',
        endpoint: 'GET /search',
        httpMethod: 'GET',
        requiredScope: null,
        roles: ['SOURCE'],
        probeMode: 'READ_PROBE',
        probePath: '/search',
      },
      {
        key: 'missing.scope',
        label: 'Write missing scope',
        category: 'PLAYLISTS',
        endpoint: 'POST /me/playlists',
        httpMethod: 'POST',
        requiredScope: 'playlist-modify-private',
        roles: ['SOURCE'],
        probeMode: 'SCOPE_CHECK',
      },
      {
        key: 'granted.write',
        label: 'Write granted scope',
        category: 'LIBRARY',
        endpoint: 'PUT /me/library',
        httpMethod: 'PUT',
        requiredScope: 'user-library-modify',
        roles: ['SOURCE'],
        probeMode: 'SCOPE_CHECK',
      },
      {
        key: 'followers.migrate',
        label: 'Migrate followers',
        category: 'UNSUPPORTED',
        endpoint: 'N/A',
        httpMethod: 'NONE',
        requiredScope: null,
        roles: ['SOURCE'],
        probeMode: 'UNSUPPORTED',
      },
    ];

    const results = await probeAccountCapabilities({
      role: 'SOURCE',
      grantedScope: 'playlist-read-private user-library-read user-library-modify',
      client,
      registry,
    });

    const byKey = new Map(results.map((r) => [r.capabilityKey, r]));
    expect(byKey.get('playlists.read')?.status).toBe('SUPPORTED');
    expect(byKey.get('library.tracks.read')?.status).toBe('RESTRICTED_BY_TIER');
    expect(byKey.get('library.albums.read')?.status).toBe('PERMISSION_DENIED');
    expect(byKey.get('legacy.read')?.status).toBe('UNSUPPORTED');
    expect(byKey.get('catalog.search')?.status).toBe('TEMPORARILY_UNAVAILABLE');
    expect(byKey.get('missing.scope')?.status).toBe('PERMISSION_DENIED');
    expect(byKey.get('granted.write')?.status).toBe('SUPPORTED');
    expect(byKey.get('followers.migrate')?.status).toBe('UNSUPPORTED');
  });
});
