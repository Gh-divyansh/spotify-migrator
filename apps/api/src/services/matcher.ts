import {
  getAccountByRole,
  getLatestCompletedSnapshot,
  getMatchStatusCounts,
  listTrackMatches,
  updateAlbumMatchResult,
  updateArtistMatchResult,
  updateTrackMatchReview,
  upsertTrackMatch,
  type MatchStatus,
  type PrismaClient,
} from '@spotify-migrator/database';
import {
  fetchAllFollowedArtists,
  fetchAllMyPlaylists,
  fetchAllSavedAlbums,
  fetchAllSavedTracks,
  matchAlbum,
  matchArtist,
  matchTrack,
  SPOTIFY_ENDPOINTS,
  type AlbumMatchCandidate,
  type ArtistMatchCandidate,
  type SpotifyAlbumRef,
  type SpotifyArtistRef,
  type SpotifyTrackObject,
  type TrackMatchCandidate,
} from '@spotify-migrator/spotify';
import { AuthServiceError, type AuthService } from './auth.js';

interface SearchResponsePayload {
  tracks?: { items?: SpotifyTrackObject[] };
  albums?: { items?: SpotifyAlbumRef[] };
  artists?: { items?: SpotifyArtistRef[] };
}

export interface DestinationInventorySummary {
  playlists: number;
  likedTracks: number;
  savedAlbums: number;
  followedArtists: number;
}

export const UNSUPPORTED_OPERATIONS = [
  'Followers list and transfer',
  'Importing full listening history into Spotify (local archival JSON report only)',
  'Personalized recommendations and playback statistics',
  'Account identity, subscription ownership, and offline downloads',
  'Automatic recreation of collaborative playlist state',
] as const;

function safeParseStringArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

export class MatcherService {
  private readonly prisma: PrismaClient;
  private readonly authService: AuthService;

  constructor(options: { prisma: PrismaClient; authService: AuthService }) {
    this.prisma = options.prisma;
    this.authService = options.authService;
  }

  private async resolveSnapshotId(snapshotId?: string): Promise<string> {
    if (snapshotId) return snapshotId;
    const latest = await getLatestCompletedSnapshot(this.prisma, 'SOURCE');
    if (!latest) {
      throw new AuthServiceError(
        'No completed SOURCE library snapshot exists. Run /migration/scan first.',
        404,
        'snapshot_not_found',
      );
    }
    return latest.id;
  }

  private async loadDestinationSets(): Promise<{
    summary: DestinationInventorySummary;
    likedTrackIds: Set<string>;
    savedAlbumIds: Set<string>;
    followedArtistIds: Set<string>;
    warnings: string[];
  } | null> {
    const dstAccount = await getAccountByRole(this.prisma, 'DESTINATION');
    if (!dstAccount || !dstAccount.isConnected || !dstAccount.hasCredential) {
      return null;
    }

    const client = this.authService.createSpotifyClient('DESTINATION');
    const warnings: string[] = [];
    const likedTrackIds = new Set<string>();
    const savedAlbumIds = new Set<string>();
    const followedArtistIds = new Set<string>();
    let playlists = 0;

    try {
      const dstPlaylists = await fetchAllMyPlaylists(client);
      playlists = dstPlaylists.length;
    } catch (error) {
      warnings.push(
        error instanceof Error ? error.message : 'Could not read destination playlists',
      );
    }

    try {
      const dstTracks = await fetchAllSavedTracks(client);
      for (const entry of dstTracks) {
        if (entry.track?.id) likedTrackIds.add(entry.track.id);
      }
    } catch (error) {
      warnings.push(
        error instanceof Error ? error.message : 'Could not read destination Liked Songs',
      );
    }

    try {
      const dstAlbums = await fetchAllSavedAlbums(client);
      for (const entry of dstAlbums) {
        if (entry.album?.id) savedAlbumIds.add(entry.album.id);
      }
    } catch (error) {
      warnings.push(
        error instanceof Error ? error.message : 'Could not read destination Saved Albums',
      );
    }

    try {
      const dstArtists = await fetchAllFollowedArtists(client);
      for (const artist of dstArtists) {
        if (artist.id) followedArtistIds.add(artist.id);
      }
    } catch (error) {
      warnings.push(
        error instanceof Error ? error.message : 'Could not read destination Followed Artists',
      );
    }

    return {
      summary: {
        playlists,
        likedTracks: likedTrackIds.size,
        savedAlbums: savedAlbumIds.size,
        followedArtists: followedArtistIds.size,
      },
      likedTrackIds,
      savedAlbumIds,
      followedArtistIds,
      warnings,
    };
  }

  async runMatching(options: { snapshotId?: string; force?: boolean } = {}) {
    const snapshotId = await this.resolveSnapshotId(options.snapshotId);
    const dstAccount = await getAccountByRole(this.prisma, 'DESTINATION');
    const srcAccount = await getAccountByRole(this.prisma, 'SOURCE');

    // Search catalog using DESTINATION client when connected (preferred for market accuracy),
    // falling back to SOURCE client if only SOURCE is connected.
    const searchRole =
      dstAccount?.isConnected && dstAccount.hasCredential
        ? 'DESTINATION'
        : srcAccount?.isConnected && srcAccount.hasCredential
          ? 'SOURCE'
          : null;

    if (!searchRole) {
      throw new AuthServiceError(
        'Connect at least one Spotify account to run catalog matching.',
        409,
        'no_connected_account',
      );
    }

    const searchClient = this.authService.createSpotifyClient(searchRole);
    const dstState = await this.loadDestinationSets();
    const warnings = dstState ? [...dstState.warnings] : [];
    const searchCache = new Map<string, SearchResponsePayload>();

    const cachedSearch = async (
      type: 'track' | 'album' | 'artist',
      query: string,
    ): Promise<SearchResponsePayload> => {
      const cacheKey = `${type}:${query.toLowerCase()}`;
      const existing = searchCache.get(cacheKey);
      if (existing) return existing;

      // Personal Tier caps search limit at 10.
      const res = await searchClient.request<SearchResponsePayload>(
        SPOTIFY_ENDPOINTS.search,
        {
          method: 'GET',
          query: { q: query, type, limit: 10 },
        },
      );
      searchCache.set(cacheKey, res ?? {});
      return res ?? {};
    };

    const [tracks, albums, artists, existingMatches] = await Promise.all([
      this.prisma.trackSnapshot.findMany({ where: { snapshotId } }),
      this.prisma.albumSnapshot.findMany({ where: { snapshotId } }),
      this.prisma.artistSnapshot.findMany({ where: { snapshotId } }),
      this.prisma.trackMatch.findMany({
        where: { snapshotId },
        select: { sourceTrackSnapshotId: true, status: true },
      }),
    ]);

    const existingMatchSet = new Set(
      options.force
        ? []
        : existingMatches
            .filter((m) => m.status !== 'UNMATCHED')
            .map((m) => m.sourceTrackSnapshotId),
    );

    const isSpotifyId = (id: string | null | undefined): id is string =>
      typeof id === 'string' && /^[A-Za-z0-9]{15,30}$/.test(id);

    // 1. Track matching
    for (const track of tracks) {
      if (existingMatchSet.has(track.id)) continue;

      const isEmptyStub =
        track.title === 'Untitled track' && (track.durationMs ?? 0) === 0;

      if (track.isLocal || track.isUnavailable || isEmptyStub) {
        await upsertTrackMatch(this.prisma, {
          snapshotId,
          sourceTrackSnapshotId: track.id,
          sourceSpotifyTrackId: track.spotifyTrackId,
          matchMethod: 'NONE',
          confidenceScore: 0,
          status: 'UNAVAILABLE',
          failureReason: track.isLocal
            ? 'Local track cannot be migrated via Spotify Web API.'
            : 'Source track is unavailable, removed, or has empty metadata.',
        });
        continue;
      }

      const artistNames = safeParseStringArray(track.artistNamesJson);

      if (
        track.spotifyTrackId &&
        dstState?.likedTrackIds.has(track.spotifyTrackId)
      ) {
        await upsertTrackMatch(this.prisma, {
          snapshotId,
          sourceTrackSnapshotId: track.id,
          sourceSpotifyTrackId: track.spotifyTrackId,
          destinationSpotifyTrackId: track.spotifyTrackId,
          destinationTrackUri:
            track.spotifyUri ?? `spotify:track:${track.spotifyTrackId}`,
          destinationTitle: track.title,
          destinationArtists: artistNames.join(', '),
          matchMethod: 'EXACT_ID',
          confidenceScore: 1.0,
          status: 'ALREADY_EXISTS',
          failureReason: null,
        });
        continue;
      }

      // Spotify track IDs are global across accounts; prefer exact ID directly
      // instead of hammering GET /search thousands of times sequentially.
      if (isSpotifyId(track.spotifyTrackId)) {
        await upsertTrackMatch(this.prisma, {
          snapshotId,
          sourceTrackSnapshotId: track.id,
          sourceSpotifyTrackId: track.spotifyTrackId,
          destinationSpotifyTrackId: track.spotifyTrackId,
          destinationTrackUri:
            track.spotifyUri ?? `spotify:track:${track.spotifyTrackId}`,
          destinationTitle: track.title,
          destinationArtists: artistNames.join(', '),
          matchMethod: 'EXACT_ID',
          confidenceScore: 1.0,
          status: 'MATCHED',
          failureReason: null,
        });
        continue;
      }

      const primaryArtist = track.primaryArtist ?? artistNames[0] ?? '';
      let candidates: TrackMatchCandidate[] = [];

      try {
        const searchQuery = track.isrc
          ? `isrc:${track.isrc}`
          : primaryArtist
            ? `track:${track.title} artist:${primaryArtist}`
            : track.title;
        let payload = await cachedSearch('track', searchQuery);
        let rawItems = payload.tracks?.items ?? [];

        // Fallback to title + artist if ISRC search returned nothing.
        if (rawItems.length === 0 && track.isrc && primaryArtist) {
          payload = await cachedSearch(
            'track',
            `track:${track.title} artist:${primaryArtist}`,
          );
          rawItems = payload.tracks?.items ?? [];
        }

        candidates = rawItems
          .filter((item): item is SpotifyTrackObject & { id: string } => Boolean(item?.id))
          .map((item) => ({
            id: item.id,
            uri: item.uri ?? `spotify:track:${item.id}`,
            isrc: item.external_ids?.isrc ?? null,
            title: item.name,
            artists: (item.artists ?? []).map((a) => a.name),
            albumName: item.album?.name ?? null,
            durationMs: item.duration_ms ?? null,
            explicit: item.explicit ?? null,
          }));
      } catch (error) {
        warnings.push(
          `Track search failed for "${track.title}": ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }

      const result = matchTrack(
        {
          id: track.spotifyTrackId,
          isrc: track.isrc,
          title: track.title,
          artists: artistNames,
          albumName: track.albumName,
          durationMs: track.durationMs,
          explicit: track.explicit,
          isLocal: track.isLocal,
          isUnavailable: track.isUnavailable,
        },
        candidates,
      );

      await upsertTrackMatch(this.prisma, {
        snapshotId,
        sourceTrackSnapshotId: track.id,
        sourceSpotifyTrackId: track.spotifyTrackId,
        destinationSpotifyTrackId: result.destination?.id ?? null,
        destinationTrackUri: result.destination?.uri ?? null,
        destinationTitle: result.destination?.title ?? null,
        destinationArtists: result.destination?.artists.join(', ') ?? null,
        matchMethod: result.method,
        confidenceScore: result.confidenceScore,
        status: result.status,
        failureReason: result.failureReason,
        candidatesJson: JSON.stringify(result.candidates),
      });
    }

    // 2. Album matching
    for (const album of albums) {
      if (dstState?.savedAlbumIds.has(album.spotifyAlbumId)) {
        await updateAlbumMatchResult(this.prisma, album.id, {
          destinationAlbumId: album.spotifyAlbumId,
          matchStatus: 'ALREADY_EXISTS',
          matchConfidence: 1.0,
        });
        continue;
      }

      // Spotify album IDs are global across accounts.
      if (isSpotifyId(album.spotifyAlbumId)) {
        await updateAlbumMatchResult(this.prisma, album.id, {
          destinationAlbumId: album.spotifyAlbumId,
          matchStatus: 'MATCHED',
          matchConfidence: 1.0,
        });
        continue;
      }

      const artistNames = safeParseStringArray(album.artistNamesJson);
      let candidates: AlbumMatchCandidate[] = [];
      try {
        const query = album.upc
          ? `upc:${album.upc}`
          : artistNames[0]
            ? `album:${album.name} artist:${artistNames[0]}`
            : album.name;
        const payload = await cachedSearch('album', query);
        candidates = (payload.albums?.items ?? [])
          .filter((item): item is SpotifyAlbumRef & { id: string } => Boolean(item?.id))
          .map((item) => ({
            id: item.id,
            uri: item.uri ?? `spotify:album:${item.id}`,
            upc: item.external_ids?.upc ?? null,
            name: item.name,
            artists: (item.artists ?? []).map((a) => a.name),
            releaseDate: item.release_date ?? null,
            totalTracks: item.total_tracks ?? null,
          }));
      } catch (error) {
        warnings.push(
          `Album search failed for "${album.name}": ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }

      const result = matchAlbum(
        {
          id: album.spotifyAlbumId,
          upc: album.upc,
          name: album.name,
          artists: artistNames,
          releaseDate: album.releaseDate,
          totalTracks: album.totalTracks,
        },
        candidates,
      );

      await updateAlbumMatchResult(this.prisma, album.id, {
        destinationAlbumId: result.destination?.id ?? null,
        matchStatus: result.status,
        matchConfidence: result.confidenceScore,
      });
    }

    // 3. Artist matching (strictly conservative)
    for (const artist of artists) {
      if (dstState?.followedArtistIds.has(artist.spotifyArtistId)) {
        await updateArtistMatchResult(this.prisma, artist.id, {
          destinationArtistId: artist.spotifyArtistId,
          matchStatus: 'ALREADY_EXISTS',
          matchConfidence: 1.0,
        });
        continue;
      }

      // Spotify artist IDs are global across accounts.
      if (isSpotifyId(artist.spotifyArtistId)) {
        await updateArtistMatchResult(this.prisma, artist.id, {
          destinationArtistId: artist.spotifyArtistId,
          matchStatus: 'MATCHED',
          matchConfidence: 1.0,
        });
        continue;
      }

      let candidates: ArtistMatchCandidate[] = [];
      try {
        const payload = await cachedSearch('artist', `artist:${artist.name}`);
        candidates = (payload.artists?.items ?? [])
          .filter((item): item is SpotifyArtistRef & { id: string } => Boolean(item?.id))
          .map((item) => ({
            id: item.id,
            uri: item.uri ?? `spotify:artist:${item.id}`,
            name: item.name,
          }));
      } catch (error) {
        warnings.push(
          `Artist search failed for "${artist.name}": ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }

      const result = matchArtist(
        { id: artist.spotifyArtistId, name: artist.name },
        candidates,
      );

      await updateArtistMatchResult(this.prisma, artist.id, {
        destinationArtistId: result.destination?.id ?? null,
        matchStatus: result.status,
        matchConfidence: result.confidenceScore,
      });
    }

    const preview = await this.getPreview(snapshotId, dstState?.summary ?? null);
    return {
      ...preview,
      warnings,
    };
  }

  async getPreview(
    snapshotIdInput?: string,
    destinationCountsOverride?: DestinationInventorySummary | null,
  ) {
    const snapshotId = await this.resolveSnapshotId(snapshotIdInput);
    const snapshot = await this.prisma.librarySnapshot.findUnique({
      where: { id: snapshotId },
    });
    if (!snapshot) {
      throw new AuthServiceError('Snapshot not found.', 404, 'snapshot_not_found');
    }

    const [uniqueTracks, counts, ambiguousSamples] = await Promise.all([
      this.prisma.trackSnapshot.count({ where: { snapshotId } }),
      getMatchStatusCounts(this.prisma, snapshotId),
      listTrackMatches(this.prisma, snapshotId, {
        status: 'AMBIGUOUS',
        limit: 25,
      }),
    ]);

    const destinationCounts =
      destinationCountsOverride !== undefined
        ? destinationCountsOverride
        : (await this.loadDestinationSets())?.summary ?? null;

    return {
      snapshotId,
      sourceCounts: {
        playlists: snapshot.playlistCount,
        likedTracks: snapshot.likedTrackCount,
        savedAlbums: snapshot.savedAlbumCount,
        followedArtists: snapshot.followedArtistCount,
        uniqueTracks,
      },
      destinationCounts,
      tracks: {
        matched: counts.tracks.MATCHED,
        alreadyExists: counts.tracks.ALREADY_EXISTS,
        newItems: counts.tracks.MATCHED + counts.tracks.APPROVED,
        ambiguous: counts.tracks.AMBIGUOUS,
        unmatched: counts.tracks.UNMATCHED,
        unavailable: counts.tracks.UNAVAILABLE,
        approved: counts.tracks.APPROVED,
        rejected: counts.tracks.REJECTED,
      },
      albums: {
        matched: counts.albums.MATCHED,
        alreadyExists: counts.albums.ALREADY_EXISTS,
        ambiguous: counts.albums.AMBIGUOUS,
        unmatched: counts.albums.UNMATCHED,
      },
      artists: {
        matched: counts.artists.MATCHED,
        alreadyExists: counts.artists.ALREADY_EXISTS,
        ambiguous: counts.artists.AMBIGUOUS,
        unmatched: counts.artists.UNMATCHED,
      },
      ambiguousSamples,
      unsupportedOperations: UNSUPPORTED_OPERATIONS,
    };
  }

  async listMatches(
    snapshotIdInput: string | undefined,
    options: { status?: MatchStatus; limit?: number; offset?: number },
  ) {
    const snapshotId = await this.resolveSnapshotId(snapshotIdInput);
    const items = await listTrackMatches(this.prisma, snapshotId, options);
    return { snapshotId, items };
  }

  async reviewMatch(
    matchId: string,
    decision: {
      status: 'APPROVED' | 'REJECTED';
      destinationSpotifyTrackId?: string;
      destinationTrackUri?: string;
      destinationTitle?: string;
      destinationArtists?: string;
    },
  ) {
    return updateTrackMatchReview(this.prisma, matchId, decision);
  }
}
