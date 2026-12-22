import type { SpotifyClient } from './client.js';
import { SPOTIFY_ENDPOINTS } from './endpoints.js';

export const LIBRARY_BATCH_SIZE = 40;

function assertBatchSize(uris: readonly string[]): void {
  if (uris.length > LIBRARY_BATCH_SIZE) {
    throw new Error(
      `Spotify /me/library accepts at most ${LIBRARY_BATCH_SIZE} URIs per request (received ${uris.length}).`,
    );
  }
}

/**
 * Saves up to 40 tracks, albums, artists, shows, episodes, or audiobooks
 * via the unified 2026 PUT /me/library endpoint.
 */
export async function saveLibraryItems(
  client: SpotifyClient,
  uris: readonly string[],
): Promise<void> {
  if (uris.length === 0) return;
  assertBatchSize(uris);

  await client.request<void>(SPOTIFY_ENDPOINTS.myLibrary, {
    method: 'PUT',
    query: { uris: uris.join(',') },
  });
}

/**
 * Checks whether up to 40 Spotify URIs are already saved/followed
 * via the unified 2026 GET /me/library/contains endpoint.
 */
export async function checkLibraryContains(
  client: SpotifyClient,
  uris: readonly string[],
): Promise<boolean[]> {
  if (uris.length === 0) return [];
  assertBatchSize(uris);

  const result = await client.request<boolean[]>(
    SPOTIFY_ENDPOINTS.myLibraryContains,
    {
      method: 'GET',
      query: { uris: uris.join(',') },
    },
  );
  return Array.isArray(result) ? result : [];
}
