import { SpotifyApiError, type SpotifyClient } from './client.js';
import { SPOTIFY_ENDPOINTS } from './endpoints.js';
import type { AccountRole, CapabilityStatus } from './types.js';

export type CapabilityCategory =
  | 'PROFILE'
  | 'PLAYLISTS'
  | 'LIBRARY'
  | 'FOLLOWING'
  | 'SEARCH'
  | 'HISTORY'
  | 'UNSUPPORTED';

export type CapabilityProbeMode = 'READ_PROBE' | 'SCOPE_CHECK' | 'UNSUPPORTED';

export interface CapabilityDefinition {
  key: string;
  label: string;
  category: CapabilityCategory;
  endpoint: string;
  httpMethod: string;
  requiredScope: string | null;
  roles: readonly AccountRole[];
  probeMode: CapabilityProbeMode;
  probePath?: string;
  probeQuery?: Record<string, string | number | boolean>;
  notes?: string;
}

export interface CapabilityProbeResult {
  capabilityKey: string;
  label: string;
  category: CapabilityCategory;
  endpoint: string;
  httpMethod: string;
  requiredScope: string | null;
  status: CapabilityStatus;
  httpStatus: number | null;
  details: string | null;
  testedAt: Date;
}

/**
 * Verified Spotify Web API capability registry reflecting 2026 Personal Tier rules
 * and unified /me/library & /playlists/{id}/items endpoints.
 */
export const CAPABILITY_REGISTRY: readonly CapabilityDefinition[] = [
  {
    key: 'profile.read',
    label: 'Read user profile',
    category: 'PROFILE',
    endpoint: 'GET /me',
    httpMethod: 'GET',
    requiredScope: 'user-read-private',
    roles: ['SOURCE', 'DESTINATION'],
    probeMode: 'READ_PROBE',
    probePath: SPOTIFY_ENDPOINTS.me,
  },
  {
    key: 'playlists.read',
    label: 'Read user playlists',
    category: 'PLAYLISTS',
    endpoint: 'GET /me/playlists',
    httpMethod: 'GET',
    requiredScope: 'playlist-read-private',
    roles: ['SOURCE', 'DESTINATION'],
    probeMode: 'READ_PROBE',
    probePath: SPOTIFY_ENDPOINTS.myPlaylists,
    probeQuery: { limit: 1 },
  },
  {
    key: 'playlists.create',
    label: 'Create playlists',
    category: 'PLAYLISTS',
    endpoint: 'POST /me/playlists',
    httpMethod: 'POST',
    requiredScope: 'playlist-modify-private',
    roles: ['DESTINATION'],
    probeMode: 'SCOPE_CHECK',
    notes:
      'Scope check only; not mutated during capability probe. Legacy POST /users/{user_id}/playlists is removed.',
  },
  {
    key: 'playlists.create_public',
    label: 'Create public playlists',
    category: 'PLAYLISTS',
    endpoint: 'POST /me/playlists',
    httpMethod: 'POST',
    requiredScope: 'playlist-modify-public',
    roles: ['DESTINATION'],
    probeMode: 'SCOPE_CHECK',
    notes: 'Scope check only; required when recreating public playlist visibility.',
  },
  {
    key: 'playlists.items.add',
    label: 'Add items to playlists',
    category: 'PLAYLISTS',
    endpoint: 'POST /playlists/{playlist_id}/items',
    httpMethod: 'POST',
    requiredScope: 'playlist-modify-private',
    roles: ['DESTINATION'],
    probeMode: 'SCOPE_CHECK',
    notes: 'Scope check only; not mutated during capability probe.',
  },
  {
    key: 'library.tracks.read',
    label: 'Read Liked Songs',
    category: 'LIBRARY',
    endpoint: 'GET /me/tracks',
    httpMethod: 'GET',
    requiredScope: 'user-library-read',
    roles: ['SOURCE', 'DESTINATION'],
    probeMode: 'READ_PROBE',
    probePath: SPOTIFY_ENDPOINTS.myTracks,
    probeQuery: { limit: 1 },
  },
  {
    key: 'library.albums.read',
    label: 'Read Saved Albums',
    category: 'LIBRARY',
    endpoint: 'GET /me/albums',
    httpMethod: 'GET',
    requiredScope: 'user-library-read',
    roles: ['SOURCE', 'DESTINATION'],
    probeMode: 'READ_PROBE',
    probePath: SPOTIFY_ENDPOINTS.myAlbums,
    probeQuery: { limit: 1 },
  },
  {
    key: 'library.items.write',
    label: 'Save tracks/albums/artists via unified library',
    category: 'LIBRARY',
    endpoint: 'PUT /me/library',
    httpMethod: 'PUT',
    requiredScope: 'user-library-modify',
    roles: ['DESTINATION'],
    probeMode: 'SCOPE_CHECK',
    notes:
      'Unified 2026 endpoint (max 40 URIs per request). Scope check only; not mutated during probe.',
  },
  {
    key: 'following.artists.read',
    label: 'Read Followed Artists',
    category: 'FOLLOWING',
    endpoint: 'GET /me/following?type=artist',
    httpMethod: 'GET',
    requiredScope: 'user-follow-read',
    roles: ['SOURCE', 'DESTINATION'],
    probeMode: 'READ_PROBE',
    probePath: SPOTIFY_ENDPOINTS.myFollowing,
    probeQuery: { type: 'artist', limit: 1 },
  },
  {
    key: 'following.artists.write',
    label: 'Follow Artists',
    category: 'FOLLOWING',
    endpoint: 'PUT /me/library',
    httpMethod: 'PUT',
    requiredScope: 'user-follow-modify',
    roles: ['DESTINATION'],
    probeMode: 'SCOPE_CHECK',
    notes: 'Scope check only; not mutated during capability probe.',
  },
  {
    key: 'catalog.search',
    label: 'Search Spotify catalog',
    category: 'SEARCH',
    endpoint: 'GET /search',
    httpMethod: 'GET',
    requiredScope: null,
    roles: ['SOURCE', 'DESTINATION'],
    probeMode: 'READ_PROBE',
    probePath: SPOTIFY_ENDPOINTS.search,
    probeQuery: { q: 'track:test', type: 'track', limit: 1 },
    notes: 'Personal Tier may cap page size (e.g., max 10 items per request).',
  },
  {
    key: 'history.recent.read',
    label: 'Read recently played tracks',
    category: 'HISTORY',
    endpoint: 'GET /me/player/recently-played',
    httpMethod: 'GET',
    requiredScope: 'user-read-recently-played',
    roles: ['SOURCE'],
    probeMode: 'READ_PROBE',
    probePath: SPOTIFY_ENDPOINTS.recentlyPlayed,
    probeQuery: { limit: 1 },
    notes: 'Returns up to 50 recent plays only; cannot import history into Spotify.',
  },
  {
    key: 'history.full.import',
    label: 'Import full listening history into Spotify',
    category: 'UNSUPPORTED',
    endpoint: 'N/A',
    httpMethod: 'NONE',
    requiredScope: null,
    roles: ['DESTINATION'],
    probeMode: 'UNSUPPORTED',
    notes:
      'Unsupported by Spotify Web API. Use local account-data JSON export import for archival reports only.',
  },
  {
    key: 'social.followers.migrate',
    label: 'Migrate followers',
    category: 'UNSUPPORTED',
    endpoint: 'N/A',
    httpMethod: 'NONE',
    requiredScope: null,
    roles: ['SOURCE', 'DESTINATION'],
    probeMode: 'UNSUPPORTED',
    notes: 'Spotify does not expose an API to list or transfer account followers.',
  },
  {
    key: 'account.recommendations.migrate',
    label: 'Migrate personalized recommendations & playback stats',
    category: 'UNSUPPORTED',
    endpoint: 'N/A',
    httpMethod: 'NONE',
    requiredScope: null,
    roles: ['SOURCE', 'DESTINATION'],
    probeMode: 'UNSUPPORTED',
    notes: 'Not exposed or writable via Spotify Web API.',
  },
  {
    key: 'account.identity.migrate',
    label: 'Migrate account identity, subscription, or offline downloads',
    category: 'UNSUPPORTED',
    endpoint: 'N/A',
    httpMethod: 'NONE',
    requiredScope: null,
    roles: ['SOURCE', 'DESTINATION'],
    probeMode: 'UNSUPPORTED',
    notes: 'Managed exclusively by Spotify accounts and client apps.',
  },
];

export function parseGrantedScopes(scopeString: string | null | undefined): Set<string> {
  if (!scopeString) return new Set();
  return new Set(
    scopeString
      .split(/\s+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );
}

function classifyError(error: unknown): {
  status: CapabilityStatus;
  httpStatus: number | null;
  details: string;
} {
  if (!(error instanceof SpotifyApiError)) {
    return {
      status: 'TEMPORARILY_UNAVAILABLE',
      httpStatus: null,
      details: error instanceof Error ? error.message : 'Unexpected probe error',
    };
  }

  if (error.status === 429 || error.status >= 500 || error.category === 'NETWORK') {
    return {
      status: 'TEMPORARILY_UNAVAILABLE',
      httpStatus: error.status || null,
      details: error.message,
    };
  }

  if (error.status === 404 || error.status === 410) {
    return {
      status: 'UNSUPPORTED',
      httpStatus: error.status,
      details: error.message,
    };
  }

  if (error.status === 403) {
    const lower = error.message.toLowerCase();
    const looksTierRestricted =
      lower.includes('tier') ||
      lower.includes('premium') ||
      lower.includes('allowlist') ||
      lower.includes('development mode') ||
      lower.includes('not registered') ||
      lower.includes('personal') ||
      lower.includes('restricted') ||
      lower.includes('extended quota');

    return {
      status: looksTierRestricted ? 'RESTRICTED_BY_TIER' : 'PERMISSION_DENIED',
      httpStatus: 403,
      details: error.message,
    };
  }

  if (error.status === 401) {
    return {
      status: 'PERMISSION_DENIED',
      httpStatus: 401,
      details: error.message,
    };
  }

  return {
    status: 'UNSUPPORTED',
    httpStatus: error.status,
    details: error.message,
  };
}

export interface ProbeAccountCapabilitiesInput {
  role: AccountRole;
  grantedScope: string | null | undefined;
  client: SpotifyClient;
  registry?: readonly CapabilityDefinition[];
  nowFn?: () => Date;
}

/**
 * Safely inspects API capabilities for one account role without mutating
 * any Spotify playlists, library items, or follow relationships.
 */
export async function probeAccountCapabilities(
  input: ProbeAccountCapabilitiesInput,
): Promise<CapabilityProbeResult[]> {
  const registry = input.registry ?? CAPABILITY_REGISTRY;
  const grantedScopes = parseGrantedScopes(input.grantedScope);
  const nowFn = input.nowFn ?? (() => new Date());
  const results: CapabilityProbeResult[] = [];

  for (const def of registry) {
    if (!def.roles.includes(input.role)) {
      continue;
    }

    const base = {
      capabilityKey: def.key,
      label: def.label,
      category: def.category,
      endpoint: def.endpoint,
      httpMethod: def.httpMethod,
      requiredScope: def.requiredScope,
      testedAt: nowFn(),
    };

    if (def.probeMode === 'UNSUPPORTED') {
      results.push({
        ...base,
        status: 'UNSUPPORTED',
        httpStatus: null,
        details: def.notes ?? 'Unsupported by Spotify Web API.',
      });
      continue;
    }

    if (def.requiredScope && !grantedScopes.has(def.requiredScope)) {
      results.push({
        ...base,
        status: 'PERMISSION_DENIED',
        httpStatus: null,
        details: `Missing OAuth scope: ${def.requiredScope}`,
      });
      continue;
    }

    if (def.probeMode === 'SCOPE_CHECK') {
      results.push({
        ...base,
        status: 'SUPPORTED',
        httpStatus: null,
        details:
          def.notes ??
          `Required scope "${def.requiredScope ?? 'none'}" is granted; write endpoint not mutated during probe.`,
      });
      continue;
    }

    try {
      await input.client.request<unknown>(def.probePath!, {
        method: 'GET',
        query: def.probeQuery,
      });
      results.push({
        ...base,
        status: 'SUPPORTED',
        httpStatus: 200,
        details: def.notes ?? null,
      });
    } catch (error) {
      const classified = classifyError(error);
      results.push({
        ...base,
        ...classified,
      });
    }
  }

  return results;
}
