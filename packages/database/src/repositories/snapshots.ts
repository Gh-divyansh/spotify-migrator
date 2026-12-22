import type {
  AccountRole,
  LibrarySnapshot,
  PlaylistSnapshot,
  PrismaClient,
} from '@prisma/client';
import type { DbClient } from '../transactions.js';
import { withTransaction } from '../transactions.js';

export interface TrackSnapshotInput {
  trackKey: string;
  spotifyTrackId?: string | null;
  spotifyUri?: string | null;
  isrc?: string | null;
  title: string;
  artistNames: string[];
  primaryArtist?: string | null;
  albumName?: string | null;
  albumSpotifyId?: string | null;
  durationMs?: number | null;
  explicit?: boolean | null;
  isLocal?: boolean;
  isUnavailable?: boolean;
}

export interface PlaylistSnapshotInput {
  spotifyPlaylistId: string;
  name: string;
  description?: string | null;
  isPublic?: boolean | null;
  isCollaborative?: boolean;
  ownerSpotifyId?: string | null;
  ownerDisplayName?: string | null;
  isOwnedByAccount?: boolean;
  totalItems: number;
  spotifySnapshotId?: string | null;
  rawMetadataJson?: string | null;
}

export interface PlaylistItemSaveInput {
  position: number;
  addedAt?: Date | null;
  addedBySpotifyId?: string | null;
  isLocal?: boolean;
  isUnavailable?: boolean;
  track: TrackSnapshotInput;
}

export interface SavedTrackSaveInput {
  position: number;
  addedAt?: Date | null;
  track: TrackSnapshotInput;
}

export interface AlbumSnapshotInput {
  spotifyAlbumId: string;
  spotifyUri?: string | null;
  name: string;
  artistNames: string[];
  upc?: string | null;
  releaseDate?: string | null;
  totalTracks?: number | null;
  albumType?: string | null;
  addedAt?: Date | null;
}

export interface ArtistSnapshotInput {
  spotifyArtistId: string;
  spotifyUri?: string | null;
  name: string;
  genres?: string[];
  imageUrl?: string | null;
}

export async function createLibrarySnapshot(
  db: DbClient,
  input: { accountId: string; roleSnapshot: AccountRole },
): Promise<LibrarySnapshot> {
  return db.librarySnapshot.create({
    data: {
      accountId: input.accountId,
      roleSnapshot: input.roleSnapshot,
      status: 'SCANNING',
      startedAt: new Date(),
    },
  });
}

export async function finalizeLibrarySnapshot(
  db: DbClient,
  snapshotId: string,
  input: {
    playlistCount: number;
    likedTrackCount: number;
    savedAlbumCount: number;
    followedArtistCount: number;
    exportPath?: string | null;
    errorMessage?: string | null;
  },
): Promise<LibrarySnapshot> {
  return db.librarySnapshot.update({
    where: { id: snapshotId },
    data: {
      status: 'COMPLETED',
      playlistCount: input.playlistCount,
      likedTrackCount: input.likedTrackCount,
      savedAlbumCount: input.savedAlbumCount,
      followedArtistCount: input.followedArtistCount,
      exportPath: input.exportPath ?? null,
      errorMessage: input.errorMessage ?? null,
      completedAt: new Date(),
    },
  });
}

export async function failLibrarySnapshot(
  db: DbClient,
  snapshotId: string,
  errorMessage: string,
): Promise<LibrarySnapshot> {
  return db.librarySnapshot.update({
    where: { id: snapshotId },
    data: {
      status: 'FAILED',
      errorMessage,
      completedAt: new Date(),
    },
  });
}

async function upsertSingleTrack(
  tx: DbClient,
  snapshotId: string,
  track: TrackSnapshotInput,
): Promise<string> {
  const row = await tx.trackSnapshot.upsert({
    where: {
      snapshotId_trackKey: {
        snapshotId,
        trackKey: track.trackKey,
      },
    },
    create: {
      snapshotId,
      trackKey: track.trackKey,
      spotifyTrackId: track.spotifyTrackId ?? null,
      spotifyUri: track.spotifyUri ?? null,
      isrc: track.isrc ?? null,
      title: track.title,
      artistNamesJson: JSON.stringify(track.artistNames),
      primaryArtist: track.primaryArtist ?? track.artistNames[0] ?? null,
      albumName: track.albumName ?? null,
      albumSpotifyId: track.albumSpotifyId ?? null,
      durationMs: track.durationMs ?? null,
      explicit: track.explicit ?? null,
      isLocal: track.isLocal ?? false,
      isUnavailable: track.isUnavailable ?? false,
    },
    update: {
      ...(track.isrc ? { isrc: track.isrc } : {}),
      ...(track.albumName ? { albumName: track.albumName } : {}),
    },
    select: { id: true },
  });
  return row.id;
}

export async function savePlaylistWithItems(
  prisma: PrismaClient,
  snapshotId: string,
  playlist: PlaylistSnapshotInput,
  items: PlaylistItemSaveInput[],
): Promise<PlaylistSnapshot> {
  return withTransaction(prisma, async (tx) => {
    const savedPlaylist = await tx.playlistSnapshot.upsert({
      where: {
        snapshotId_spotifyPlaylistId: {
          snapshotId,
          spotifyPlaylistId: playlist.spotifyPlaylistId,
        },
      },
      create: {
        snapshotId,
        spotifyPlaylistId: playlist.spotifyPlaylistId,
        name: playlist.name,
        description: playlist.description ?? null,
        isPublic: playlist.isPublic ?? null,
        isCollaborative: playlist.isCollaborative ?? false,
        ownerSpotifyId: playlist.ownerSpotifyId ?? null,
        ownerDisplayName: playlist.ownerDisplayName ?? null,
        isOwnedByAccount: playlist.isOwnedByAccount ?? true,
        totalItems: playlist.totalItems,
        spotifySnapshotId: playlist.spotifySnapshotId ?? null,
        rawMetadataJson: playlist.rawMetadataJson ?? null,
      },
      update: {
        name: playlist.name,
        description: playlist.description ?? null,
        isPublic: playlist.isPublic ?? null,
        isCollaborative: playlist.isCollaborative ?? false,
        ownerSpotifyId: playlist.ownerSpotifyId ?? null,
        ownerDisplayName: playlist.ownerDisplayName ?? null,
        isOwnedByAccount: playlist.isOwnedByAccount ?? true,
        totalItems: playlist.totalItems,
        spotifySnapshotId: playlist.spotifySnapshotId ?? null,
        rawMetadataJson: playlist.rawMetadataJson ?? null,
      },
    });

    await tx.playlistTrackItem.deleteMany({
      where: { playlistSnapshotId: savedPlaylist.id },
    });

    const trackIdCache = new Map<string, string>();
    for (const item of items) {
      let trackSnapshotId = trackIdCache.get(item.track.trackKey);
      if (!trackSnapshotId) {
        trackSnapshotId = await upsertSingleTrack(tx, snapshotId, item.track);
        trackIdCache.set(item.track.trackKey, trackSnapshotId);
      }

      await tx.playlistTrackItem.create({
        data: {
          playlistSnapshotId: savedPlaylist.id,
          trackSnapshotId,
          position: item.position,
          addedAt: item.addedAt ?? null,
          addedBySpotifyId: item.addedBySpotifyId ?? null,
          isLocal: item.isLocal ?? false,
          isUnavailable: item.isUnavailable ?? false,
        },
      });
    }

    return savedPlaylist;
  });
}

export async function saveLikedTracks(
  prisma: PrismaClient,
  snapshotId: string,
  items: SavedTrackSaveInput[],
): Promise<number> {
  return withTransaction(prisma, async (tx) => {
    await tx.savedTrackItem.deleteMany({ where: { snapshotId } });

    const seenTrackIds = new Set<string>();
    const trackIdCache = new Map<string, string>();
    let savedCount = 0;

    for (const item of items) {
      let trackSnapshotId = trackIdCache.get(item.track.trackKey);
      if (!trackSnapshotId) {
        trackSnapshotId = await upsertSingleTrack(tx, snapshotId, item.track);
        trackIdCache.set(item.track.trackKey, trackSnapshotId);
      }

      if (seenTrackIds.has(trackSnapshotId)) {
        continue;
      }
      seenTrackIds.add(trackSnapshotId);

      await tx.savedTrackItem.create({
        data: {
          snapshotId,
          trackSnapshotId,
          position: item.position,
          addedAt: item.addedAt ?? null,
        },
      });
      savedCount += 1;
    }

    return savedCount;
  });
}

export async function saveAlbums(
  prisma: PrismaClient,
  snapshotId: string,
  albums: AlbumSnapshotInput[],
): Promise<number> {
  return withTransaction(prisma, async (tx) => {
    for (const album of albums) {
      await tx.albumSnapshot.upsert({
        where: {
          snapshotId_spotifyAlbumId: {
            snapshotId,
            spotifyAlbumId: album.spotifyAlbumId,
          },
        },
        create: {
          snapshotId,
          spotifyAlbumId: album.spotifyAlbumId,
          spotifyUri: album.spotifyUri ?? null,
          name: album.name,
          artistNamesJson: JSON.stringify(album.artistNames),
          upc: album.upc ?? null,
          releaseDate: album.releaseDate ?? null,
          totalTracks: album.totalTracks ?? null,
          albumType: album.albumType ?? null,
          addedAt: album.addedAt ?? null,
        },
        update: {
          name: album.name,
          artistNamesJson: JSON.stringify(album.artistNames),
          upc: album.upc ?? null,
          releaseDate: album.releaseDate ?? null,
          totalTracks: album.totalTracks ?? null,
          albumType: album.albumType ?? null,
          addedAt: album.addedAt ?? null,
        },
      });
    }
    return albums.length;
  });
}

export async function saveArtists(
  prisma: PrismaClient,
  snapshotId: string,
  artists: ArtistSnapshotInput[],
): Promise<number> {
  return withTransaction(prisma, async (tx) => {
    for (const artist of artists) {
      await tx.artistSnapshot.upsert({
        where: {
          snapshotId_spotifyArtistId: {
            snapshotId,
            spotifyArtistId: artist.spotifyArtistId,
          },
        },
        create: {
          snapshotId,
          spotifyArtistId: artist.spotifyArtistId,
          spotifyUri: artist.spotifyUri ?? null,
          name: artist.name,
          genresJson: artist.genres ? JSON.stringify(artist.genres) : null,
          imageUrl: artist.imageUrl ?? null,
        },
        update: {
          name: artist.name,
          genresJson: artist.genres ? JSON.stringify(artist.genres) : null,
          imageUrl: artist.imageUrl ?? null,
        },
      });
    }
    return artists.length;
  });
}

export async function getLatestCompletedSnapshot(
  db: DbClient,
  roleSnapshot?: AccountRole,
): Promise<LibrarySnapshot | null> {
  return db.librarySnapshot.findFirst({
    where: {
      status: 'COMPLETED',
      ...(roleSnapshot ? { roleSnapshot } : {}),
    },
    orderBy: { completedAt: 'desc' },
  });
}

export async function getSnapshotInventory(db: DbClient, snapshotId: string) {
  const [snapshot, playlists, uniqueTrackCount] = await Promise.all([
    db.librarySnapshot.findUnique({ where: { id: snapshotId } }),
    db.playlistSnapshot.findMany({
      where: { snapshotId },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        spotifyPlaylistId: true,
        name: true,
        description: true,
        isPublic: true,
        isCollaborative: true,
        ownerSpotifyId: true,
        ownerDisplayName: true,
        isOwnedByAccount: true,
        totalItems: true,
        destinationPlaylistId: true,
      },
    }),
    db.trackSnapshot.count({ where: { snapshotId } }),
  ]);

  if (!snapshot) return null;

  return {
    snapshot,
    uniqueTrackCount,
    playlists,
  };
}
