import type { SpotifyClient } from './client.js';
import { SPOTIFY_ENDPOINTS } from './endpoints.js';

export const PLAYLIST_ADD_ITEMS_BATCH_SIZE = 100;

export interface CreatePlaylistInput {
  name: string;
  description?: string | null;
  isPublic?: boolean | null;
  collaborative?: boolean;
}

export interface CreatedPlaylistResponse {
  id: string;
  uri: string;
  name: string;
  snapshot_id?: string;
}

export interface AddPlaylistItemsResponse {
  snapshot_id?: string;
}

export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  if (size <= 0) {
    throw new Error('Chunk size must be positive.');
  }
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Creates a playlist for the currently authenticated user via POST /me/playlists.
 * Per Spotify API rules, collaborative playlists cannot be public.
 */
export async function createPlaylist(
  client: SpotifyClient,
  input: CreatePlaylistInput,
): Promise<CreatedPlaylistResponse> {
  const collaborative = Boolean(input.collaborative);
  const isPublic = collaborative ? false : (input.isPublic ?? false);

  const body: Record<string, unknown> = {
    name: input.name.trim() || 'Migrated Playlist',
    public: isPublic,
    collaborative,
  };
  if (input.description !== undefined && input.description !== null) {
    body.description = input.description;
  }

  return client.request<CreatedPlaylistResponse>(SPOTIFY_ENDPOINTS.myPlaylists, {
    method: 'POST',
    body,
  });
}

/**
 * Adds 1..100 track/episode URIs to a playlist in order via JSON body.
 */
export async function addItemsToPlaylist(
  client: SpotifyClient,
  playlistId: string,
  uris: readonly string[],
  position?: number,
): Promise<AddPlaylistItemsResponse> {
  if (uris.length === 0) {
    return {};
  }
  if (uris.length > PLAYLIST_ADD_ITEMS_BATCH_SIZE) {
    throw new Error(
      `Cannot add more than ${PLAYLIST_ADD_ITEMS_BATCH_SIZE} items in a single playlist request (received ${uris.length}).`,
    );
  }

  const body: Record<string, unknown> = { uris };
  if (position !== undefined) {
    body.position = position;
  }

  return client.request<AddPlaylistItemsResponse>(
    SPOTIFY_ENDPOINTS.playlistItems(playlistId),
    {
      method: 'POST',
      body,
    },
  );
}
