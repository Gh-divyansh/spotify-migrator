import {
  createLibrarySnapshot,
  failLibrarySnapshot,
  finalizeLibrarySnapshot,
  getAccountByRole,
  getLatestCompletedSnapshot,
  getSnapshotInventory,
  saveAlbums,
  saveArtists,
  saveLikedTracks,
  savePlaylistWithItems,
  type AlbumSnapshotInput,
  type ArtistSnapshotInput,
  type PlaylistItemSaveInput,
  type PrismaClient,
  type SavedTrackSaveInput,
  type TrackSnapshotInput,
} from '@spotify-migrator/database';
import {
  fetchAllFollowedArtists,
  fetchAllMyPlaylists,
  fetchAllPlaylistItems,
  fetchAllSavedAlbums,
  fetchAllSavedTracks,
  type SpotifyPlaylistSummary,
  type SpotifyTrackObject,
} from '@spotify-migrator/spotify';
import { AuthServiceError, type AuthService } from './auth.js';
import { writeJsonSafely } from './safe-path.js';

export interface ScanWarning {
  section: 'PLAYLISTS' | 'PLAYLIST_ITEMS' | 'LIKED_TRACKS' | 'SAVED_ALBUMS' | 'FOLLOWED_ARTISTS';
  referenceId?: string;
  message: string;
}

export interface ScanResult {
  snapshotId: string;
  exportPath: string;
  counts: {
    playlists: number;
    likedTracks: number;
    savedAlbums: number;
    followedArtists: number;
    uniqueTracks: number;
  };
  warnings: ScanWarning[];
}

function parseIsoDate(value?: string | null): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function toTrackSnapshotInput(
  track: SpotifyTrackObject | null | undefined,
  fallbackSeed: string,
  entryIsLocal = false,
): TrackSnapshotInput {
  if (!track) {
    return {
      trackKey: `unavailable:${fallbackSeed}`,
      spotifyTrackId: null,
      spotifyUri: null,
      isrc: null,
      title: 'Unavailable item',
      artistNames: [],
      primaryArtist: null,
      albumName: null,
      albumSpotifyId: null,
      durationMs: null,
      explicit: null,
      isLocal: entryIsLocal,
      isUnavailable: true,
    };
  }

  const artistNames = (track.artists ?? [])
    .map((artist) => artist.name)
    .filter((name) => typeof name === 'string' && name.length > 0);
  const isLocal = Boolean(entryIsLocal || track.is_local);

  const trackKey = track.id
    ? `spotify:${track.id}`
    : isLocal
      ? `local:${track.name.toLowerCase()}|${(artistNames[0] ?? '').toLowerCase()}|${track.duration_ms ?? 0}`
      : `unavailable:${fallbackSeed}`;

  return {
    trackKey,
    spotifyTrackId: track.id ?? null,
    spotifyUri: track.uri ?? null,
    isrc: track.external_ids?.isrc ?? null,
    title: track.name || 'Untitled track',
    artistNames,
    primaryArtist: artistNames[0] ?? null,
    albumName: track.album?.name ?? null,
    albumSpotifyId: track.album?.id ?? null,
    durationMs: track.duration_ms ?? null,
    explicit: track.explicit ?? null,
    isLocal,
    isUnavailable:
      !track.id && !isLocal
        ? true
        : !isLocal && !track.name && !track.duration_ms,
  };
}

export class ScannerService {
  private readonly prisma: PrismaClient;
  private readonly authService: AuthService;
  private readonly exportsDir: string;

  constructor(options: {
    prisma: PrismaClient;
    authService: AuthService;
    exportsDir: string;
  }) {
    this.prisma = options.prisma;
    this.authService = options.authService;
    this.exportsDir = options.exportsDir;
  }

  /**
   * Performs a strictly read-only scan of the connected SOURCE account,
   * persists normalized snapshot rows in SQLite, and writes a JSON backup in exports/.
   */
  async scanSourceAccount(): Promise<ScanResult> {
    const sourceAccount = await getAccountByRole(this.prisma, 'SOURCE');
    if (!sourceAccount || !sourceAccount.isConnected || !sourceAccount.hasCredential) {
      throw new AuthServiceError(
        'SOURCE Spotify account is not connected.',
        409,
        'source_not_connected',
      );
    }

    const client = this.authService.createSpotifyClient('SOURCE');
    const snapshot = await createLibrarySnapshot(this.prisma, {
      accountId: sourceAccount.id,
      roleSnapshot: 'SOURCE',
    });

    const warnings: ScanWarning[] = [];
    const exportedPlaylists: Array<Record<string, unknown>> = [];
    let playlistCount = 0;
    let likedTrackCount = 0;
    let savedAlbumCount = 0;
    let followedArtistCount = 0;
    const exportedLikedTracks: Array<Record<string, unknown>> = [];
    const exportedAlbums: AlbumSnapshotInput[] = [];
    const exportedArtists: ArtistSnapshotInput[] = [];

    try {
      // 1. Playlists + items
      let playlists: SpotifyPlaylistSummary[] = [];
      try {
        playlists = await fetchAllMyPlaylists(client);
      } catch (error) {
        warnings.push({
          section: 'PLAYLISTS',
          message: error instanceof Error ? error.message : 'Failed to list playlists',
        });
      }

      for (const playlist of playlists) {
        if (!playlist?.id) continue;
        let items: PlaylistItemSaveInput[] = [];
        try {
          const entries = await fetchAllPlaylistItems(client, playlist.id);
          items = entries.map((entry, index) => {
            const rawTrack = entry.item ?? entry.track ?? null;
            return {
              position: index,
              addedAt: parseIsoDate(entry.added_at),
              addedBySpotifyId: entry.added_by?.id ?? null,
              isLocal: Boolean(entry.is_local || rawTrack?.is_local),
              isUnavailable: !rawTrack,
              track: toTrackSnapshotInput(
                rawTrack,
                `${playlist.id}:${index}`,
                Boolean(entry.is_local),
              ),
            };
          });
        } catch (error) {
          warnings.push({
            section: 'PLAYLIST_ITEMS',
            referenceId: playlist.id,
            message:
              error instanceof Error
                ? error.message
                : `Failed to read items for playlist ${playlist.id}`,
          });
        }

        const totalItems =
          items.length > 0
            ? items.length
            : (playlist.items?.total ?? playlist.tracks?.total ?? 0);

        await savePlaylistWithItems(
          this.prisma,
          snapshot.id,
          {
            spotifyPlaylistId: playlist.id,
            name: playlist.name || 'Untitled playlist',
            description: playlist.description ?? null,
            isPublic: playlist.public ?? null,
            isCollaborative: Boolean(playlist.collaborative),
            ownerSpotifyId: playlist.owner?.id ?? null,
            ownerDisplayName: playlist.owner?.display_name ?? null,
            isOwnedByAccount:
              !playlist.owner?.id ||
              playlist.owner.id === sourceAccount.spotifyUserId,
            totalItems,
            spotifySnapshotId: playlist.snapshot_id ?? null,
            rawMetadataJson: JSON.stringify({
              uri: playlist.uri ?? null,
              snapshot_id: playlist.snapshot_id ?? null,
            }),
          },
          items,
        );

        exportedPlaylists.push({
          spotifyPlaylistId: playlist.id,
          name: playlist.name,
          description: playlist.description ?? null,
          isPublic: playlist.public ?? null,
          isCollaborative: Boolean(playlist.collaborative),
          ownerSpotifyId: playlist.owner?.id ?? null,
          items: items.map((item) => ({
            position: item.position,
            addedAt: item.addedAt?.toISOString() ?? null,
            isLocal: item.isLocal ?? false,
            isUnavailable: item.isUnavailable ?? false,
            track: item.track,
          })),
        });
        playlistCount += 1;
      }

      // 2. Liked Songs
      try {
        const savedEntries = await fetchAllSavedTracks(client);
        const savedItems: SavedTrackSaveInput[] = savedEntries.map((entry, index) => ({
          position: index,
          addedAt: parseIsoDate(entry.added_at),
          track: toTrackSnapshotInput(entry.track, `liked:${index}`),
        }));
        likedTrackCount = await saveLikedTracks(this.prisma, snapshot.id, savedItems);
        for (const item of savedItems) {
          exportedLikedTracks.push({
            position: item.position,
            addedAt: item.addedAt?.toISOString() ?? null,
            track: item.track,
          });
        }
      } catch (error) {
        warnings.push({
          section: 'LIKED_TRACKS',
          message:
            error instanceof Error ? error.message : 'Failed to scan Liked Songs',
        });
      }

      // 3. Saved Albums
      try {
        const albumEntries = await fetchAllSavedAlbums(client);
        const albums: AlbumSnapshotInput[] = albumEntries
          .filter((entry): entry is typeof entry & { album: NonNullable<typeof entry.album> } =>
            Boolean(entry.album?.id),
          )
          .map((entry) => ({
            spotifyAlbumId: entry.album.id!,
            spotifyUri: entry.album.uri ?? null,
            name: entry.album.name || 'Untitled album',
            artistNames: (entry.album.artists ?? []).map((a) => a.name),
            upc: entry.album.external_ids?.upc ?? null,
            releaseDate: entry.album.release_date ?? null,
            totalTracks: entry.album.total_tracks ?? null,
            albumType: entry.album.album_type ?? null,
            addedAt: parseIsoDate(entry.added_at),
          }));
        savedAlbumCount = await saveAlbums(this.prisma, snapshot.id, albums);
        exportedAlbums.push(...albums);
      } catch (error) {
        warnings.push({
          section: 'SAVED_ALBUMS',
          message:
            error instanceof Error ? error.message : 'Failed to scan Saved Albums',
        });
      }

      // 4. Followed Artists
      try {
        const artistEntries = await fetchAllFollowedArtists(client);
        const artists: ArtistSnapshotInput[] = artistEntries
          .filter((artist): artist is typeof artist & { id: string } =>
            Boolean(artist?.id),
          )
          .map((artist) => ({
            spotifyArtistId: artist.id,
            spotifyUri: artist.uri ?? null,
            name: artist.name || 'Unknown artist',
            genres: artist.genres ?? [],
            imageUrl: artist.images?.[0]?.url ?? null,
          }));
        followedArtistCount = await saveArtists(this.prisma, snapshot.id, artists);
        exportedArtists.push(...artists);
      } catch (error) {
        warnings.push({
          section: 'FOLLOWED_ARTISTS',
          message:
            error instanceof Error ? error.message : 'Failed to scan Followed Artists',
        });
      }

      // 5. Local JSON snapshot backup (no credentials stored)
      const exportPath = writeJsonSafely(
        this.exportsDir,
        `snapshot-${snapshot.id}.json`,
        {
          snapshotId: snapshot.id,
          exportedAt: new Date().toISOString(),
          sourceAccount: {
            spotifyUserId: sourceAccount.spotifyUserId,
            displayName: sourceAccount.displayName,
          },
          counts: {
            playlists: playlistCount,
            likedTracks: likedTrackCount,
            savedAlbums: savedAlbumCount,
            followedArtists: followedArtistCount,
          },
          warnings,
          playlists: exportedPlaylists,
          likedTracks: exportedLikedTracks,
          savedAlbums: exportedAlbums,
          followedArtists: exportedArtists,
        },
      );

      await finalizeLibrarySnapshot(this.prisma, snapshot.id, {
        playlistCount,
        likedTrackCount,
        savedAlbumCount,
        followedArtistCount,
        exportPath,
        errorMessage:
          warnings.length > 0 ? `${warnings.length} warning(s) during scan` : null,
      });

      const uniqueTracks = await this.prisma.trackSnapshot.count({
        where: { snapshotId: snapshot.id },
      });

      return {
        snapshotId: snapshot.id,
        exportPath,
        counts: {
          playlists: playlistCount,
          likedTracks: likedTrackCount,
          savedAlbums: savedAlbumCount,
          followedArtists: followedArtistCount,
          uniqueTracks,
        },
        warnings,
      };
    } catch (error) {
      await failLibrarySnapshot(
        this.prisma,
        snapshot.id,
        error instanceof Error ? error.message : 'Snapshot scan failed',
      );
      throw error;
    }
  }

  async getLatestSourceInventory() {
    const latest = await getLatestCompletedSnapshot(this.prisma, 'SOURCE');
    if (!latest) return null;
    return getSnapshotInventory(this.prisma, latest.id);
  }
}
