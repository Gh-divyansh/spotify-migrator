import type { MatchMethod, MatchStatus, TrackMatch } from '@prisma/client';
import type { DbClient } from '../transactions.js';

export interface UpsertTrackMatchInput {
  snapshotId: string;
  sourceTrackSnapshotId: string;
  sourceSpotifyTrackId?: string | null;
  destinationSpotifyTrackId?: string | null;
  destinationTrackUri?: string | null;
  destinationTitle?: string | null;
  destinationArtists?: string | null;
  matchMethod: MatchMethod;
  confidenceScore: number;
  status: MatchStatus;
  failureReason?: string | null;
  candidatesJson?: string | null;
}

export async function upsertTrackMatch(
  db: DbClient,
  input: UpsertTrackMatchInput,
): Promise<TrackMatch> {
  return db.trackMatch.upsert({
    where: {
      snapshotId_sourceTrackSnapshotId: {
        snapshotId: input.snapshotId,
        sourceTrackSnapshotId: input.sourceTrackSnapshotId,
      },
    },
    create: {
      snapshotId: input.snapshotId,
      sourceTrackSnapshotId: input.sourceTrackSnapshotId,
      sourceSpotifyTrackId: input.sourceSpotifyTrackId ?? null,
      destinationSpotifyTrackId: input.destinationSpotifyTrackId ?? null,
      destinationTrackUri: input.destinationTrackUri ?? null,
      destinationTitle: input.destinationTitle ?? null,
      destinationArtists: input.destinationArtists ?? null,
      matchMethod: input.matchMethod,
      confidenceScore: input.confidenceScore,
      status: input.status,
      failureReason: input.failureReason ?? null,
      candidatesJson: input.candidatesJson ?? null,
    },
    update: {
      sourceSpotifyTrackId: input.sourceSpotifyTrackId ?? null,
      destinationSpotifyTrackId: input.destinationSpotifyTrackId ?? null,
      destinationTrackUri: input.destinationTrackUri ?? null,
      destinationTitle: input.destinationTitle ?? null,
      destinationArtists: input.destinationArtists ?? null,
      matchMethod: input.matchMethod,
      confidenceScore: input.confidenceScore,
      status: input.status,
      failureReason: input.failureReason ?? null,
      candidatesJson: input.candidatesJson ?? null,
    },
  });
}

export async function listTrackMatches(
  db: DbClient,
  snapshotId: string,
  options: { status?: MatchStatus; limit?: number; offset?: number } = {},
) {
  return db.trackMatch.findMany({
    where: {
      snapshotId,
      ...(options.status ? { status: options.status } : {}),
    },
    include: {
      sourceTrackSnapshot: {
        select: {
          title: true,
          artistNamesJson: true,
          albumName: true,
          durationMs: true,
          isrc: true,
          explicit: true,
        },
      },
    },
    orderBy: [{ status: 'asc' }, { confidenceScore: 'desc' }],
    take: Math.min(options.limit ?? 50, 200),
    skip: options.offset ?? 0,
  });
}

export async function getMatchStatusCounts(
  db: DbClient,
  snapshotId: string,
): Promise<{
  tracks: Record<MatchStatus, number>;
  albums: Record<MatchStatus, number>;
  artists: Record<MatchStatus, number>;
}> {
  const empty = (): Record<MatchStatus, number> => ({
    MATCHED: 0,
    AMBIGUOUS: 0,
    UNMATCHED: 0,
    UNAVAILABLE: 0,
    APPROVED: 0,
    REJECTED: 0,
    ALREADY_EXISTS: 0,
  });

  const [trackGroups, albumGroups, artistGroups] = await Promise.all([
    db.trackMatch.groupBy({
      by: ['status'],
      where: { snapshotId },
      _count: { status: true },
    }),
    db.albumSnapshot.groupBy({
      by: ['matchStatus'],
      where: { snapshotId },
      _count: { matchStatus: true },
    }),
    db.artistSnapshot.groupBy({
      by: ['matchStatus'],
      where: { snapshotId },
      _count: { matchStatus: true },
    }),
  ]);

  const tracks = empty();
  for (const row of trackGroups) {
    tracks[row.status] = row._count.status;
  }
  const albums = empty();
  for (const row of albumGroups) {
    albums[row.matchStatus] = row._count.matchStatus;
  }
  const artists = empty();
  for (const row of artistGroups) {
    artists[row.matchStatus] = row._count.matchStatus;
  }

  return { tracks, albums, artists };
}

export async function updateTrackMatchReview(
  db: DbClient,
  matchId: string,
  decision: {
    status: 'APPROVED' | 'REJECTED';
    destinationSpotifyTrackId?: string | null;
    destinationTrackUri?: string | null;
    destinationTitle?: string | null;
    destinationArtists?: string | null;
  },
): Promise<TrackMatch> {
  return db.trackMatch.update({
    where: { id: matchId },
    data: {
      status: decision.status,
      ...(decision.status === 'APPROVED' && decision.destinationSpotifyTrackId
        ? {
            destinationSpotifyTrackId: decision.destinationSpotifyTrackId,
            destinationTrackUri:
              decision.destinationTrackUri ??
              `spotify:track:${decision.destinationSpotifyTrackId}`,
            destinationTitle: decision.destinationTitle ?? undefined,
            destinationArtists: decision.destinationArtists ?? undefined,
            matchMethod: 'MANUAL',
            failureReason: null,
          }
        : {}),
      ...(decision.status === 'REJECTED'
        ? {
            failureReason: 'Rejected by user during manual review.',
          }
        : {}),
      reviewedAt: new Date(),
    },
  });
}

export async function updateAlbumMatchResult(
  db: DbClient,
  albumSnapshotId: string,
  patch: {
    destinationAlbumId: string | null;
    matchStatus: MatchStatus;
    matchConfidence: number;
  },
): Promise<void> {
  await db.albumSnapshot.update({
    where: { id: albumSnapshotId },
    data: patch,
  });
}

export async function updateArtistMatchResult(
  db: DbClient,
  artistSnapshotId: string,
  patch: {
    destinationArtistId: string | null;
    matchStatus: MatchStatus;
    matchConfidence: number;
  },
): Promise<void> {
  await db.artistSnapshot.update({
    where: { id: artistSnapshotId },
    data: patch,
  });
}
