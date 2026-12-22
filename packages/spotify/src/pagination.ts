import type { SpotifyClient } from './client.js';
import { SPOTIFY_ENDPOINTS } from './endpoints.js';
import type {
  SpotifyArtistRef,
  SpotifyCursorPagingResponse,
  SpotifyFollowedArtistsResponse,
  SpotifyPagingResponse,
  SpotifyPlaylistEntry,
  SpotifyPlaylistSummary,
  SpotifySavedAlbumEntry,
  SpotifySavedTrackEntry,
} from './types.js';

export interface PaginationOptions {
  limit?: number;
  maxPages?: number;
  query?: Record<string, string | number | boolean | undefined>;
}

const DEFAULT_MAX_PAGES = 500;

export async function paginateOffset<T>(
  client: SpotifyClient,
  initialPath: string,
  options: PaginationOptions = {},
): Promise<T[]> {
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  const collected: T[] = [];
  const seenUrls = new Set<string>();

  let nextTarget: string | null = initialPath;
  let isFirstPage = true;

  for (let pageIndex = 0; pageIndex < maxPages && nextTarget; pageIndex += 1) {
    if (seenUrls.has(nextTarget)) {
      break;
    }
    seenUrls.add(nextTarget);

    const page: SpotifyPagingResponse<T> = await client.request<
      SpotifyPagingResponse<T>
    >(nextTarget, {
      method: 'GET',
      query: isFirstPage
        ? {
            ...(options.query ?? {}),
            ...(options.limit !== undefined ? { limit: options.limit } : {}),
          }
        : undefined,
    });

    if (Array.isArray(page?.items)) {
      collected.push(...page.items);
    }

    nextTarget = page?.next ?? null;
    isFirstPage = false;
  }

  return collected;
}

export async function paginateCursor<T, TEnvelope = SpotifyCursorPagingResponse<T>>(
  client: SpotifyClient,
  path: string,
  extractPage: (envelope: TEnvelope) => SpotifyCursorPagingResponse<T> | undefined,
  options: PaginationOptions = {},
): Promise<T[]> {
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  const collected: T[] = [];
  const seenCursors = new Set<string>();
  let after: string | undefined;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const envelope: TEnvelope = await client.request<TEnvelope>(path, {
      method: 'GET',
      query: {
        ...(options.query ?? {}),
        ...(options.limit !== undefined ? { limit: options.limit } : {}),
        ...(after ? { after } : {}),
      },
    });

    const page = extractPage(envelope);
    if (!page) {
      break;
    }

    if (Array.isArray(page.items)) {
      collected.push(...page.items);
    }

    const nextAfter = page.cursors?.after ?? null;
    if (!nextAfter || seenCursors.has(nextAfter) || page.items.length === 0) {
      break;
    }
    seenCursors.add(nextAfter);
    after = nextAfter;
  }

  return collected;
}

export async function fetchAllMyPlaylists(
  client: SpotifyClient,
): Promise<SpotifyPlaylistSummary[]> {
  return paginateOffset<SpotifyPlaylistSummary>(
    client,
    SPOTIFY_ENDPOINTS.myPlaylists,
    { limit: 50 },
  );
}

export async function fetchAllPlaylistItems(
  client: SpotifyClient,
  playlistId: string,
): Promise<SpotifyPlaylistEntry[]> {
  return paginateOffset<SpotifyPlaylistEntry>(
    client,
    SPOTIFY_ENDPOINTS.playlistItems(playlistId),
    { limit: 50 },
  );
}

export async function fetchAllSavedTracks(
  client: SpotifyClient,
): Promise<SpotifySavedTrackEntry[]> {
  return paginateOffset<SpotifySavedTrackEntry>(
    client,
    SPOTIFY_ENDPOINTS.myTracks,
    { limit: 50 },
  );
}

export async function fetchAllSavedAlbums(
  client: SpotifyClient,
): Promise<SpotifySavedAlbumEntry[]> {
  return paginateOffset<SpotifySavedAlbumEntry>(
    client,
    SPOTIFY_ENDPOINTS.myAlbums,
    { limit: 50 },
  );
}

export async function fetchAllFollowedArtists(
  client: SpotifyClient,
): Promise<SpotifyArtistRef[]> {
  return paginateCursor<SpotifyArtistRef, SpotifyFollowedArtistsResponse>(
    client,
    SPOTIFY_ENDPOINTS.myFollowing,
    (envelope) => envelope?.artists,
    { limit: 50, query: { type: 'artist' } },
  );
}
