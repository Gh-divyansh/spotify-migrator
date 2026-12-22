import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  getAccountByRole,
  getLatestMigrationJob,
  getMigrationJobById,
  type PrismaClient,
  type VerificationStatus,
} from '@spotify-migrator/database';
import {
  fetchAllMyPlaylists,
  fetchAllPlaylistItems,
  fetchAllSavedAlbums,
  fetchAllSavedTracks,
  fetchAllFollowedArtists,
} from '@spotify-migrator/spotify';
import { AuthServiceError, type AuthService } from './auth.js';
import { resolveSafeFilePath, writeJsonSafely } from './safe-path.js';

export interface VerificationResult {
  status: VerificationStatus;
  verifiedAt: string;
  playlistsChecked: number;
  playlistsFound: number;
  playlistCountMismatches: Array<{
    name: string;
    destinationPlaylistId: string;
    expectedItems: number;
    actualItems: number;
  }>;
  destinationCounts: {
    playlists: number;
    likedTracks: number;
    savedAlbums: number;
    followedArtists: number;
  } | null;
  notes: string[];
}

export interface MigrationReportPayload {
  jobId: string;
  jobStatus: string;
  generatedAt: string;
  verification: VerificationResult;
  counts: {
    totalOperations: number;
    succeededCount: number;
    failedCount: number;
    skippedCount: number;
    missingTracksCount: number;
    ambiguousMatchesCount: number;
    unmatchedAlbumsCount: number;
    unmatchedArtistsCount: number;
    duplicatesDetectedCount: number;
  };
  missingTracks: Array<{
    title: string;
    artists: string;
    status: string;
    failureReason: string | null;
  }>;
  unmatchedAlbums: Array<{
    name: string;
    artists: string;
    matchStatus: string;
  }>;
  unmatchedArtists: Array<{
    name: string;
    matchStatus: string;
  }>;
  errors: Array<{
    category: string;
    httpStatus: number | null;
    endpoint: string | null;
    message: string;
    retryable: boolean;
    occurredAt: string;
  }>;
  jsonExportPath: string;
  csvExportPath: string;
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatJsonArray(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.join('; ') : String(parsed);
  } catch {
    return raw;
  }
}

export function buildReportCsv(payload: MigrationReportPayload): string {
  const headers = ['section', 'name', 'artists', 'status', 'detail'];
  const rows: string[][] = [headers];

  for (const track of payload.missingTracks) {
    rows.push([
      'missing_track',
      track.title,
      track.artists,
      track.status,
      track.failureReason ?? '',
    ]);
  }
  for (const album of payload.unmatchedAlbums) {
    rows.push(['unmatched_album', album.name, album.artists, album.matchStatus, '']);
  }
  for (const artist of payload.unmatchedArtists) {
    rows.push(['unmatched_artist', artist.name, '', artist.matchStatus, '']);
  }
  for (const err of payload.errors) {
    rows.push([
      'error',
      err.endpoint ?? '',
      '',
      err.category,
      `${err.httpStatus ?? ''} ${err.message}`.trim(),
    ]);
  }

  return rows.map((row) => row.map(escapeCsvCell).join(',')).join('\n') + '\n';
}

export class ReportService {
  private readonly prisma: PrismaClient;
  private readonly authService: AuthService;
  private readonly reportsDir: string;

  constructor(options: {
    prisma: PrismaClient;
    authService: AuthService;
    reportsDir: string;
  }) {
    this.prisma = options.prisma;
    this.authService = options.authService;
    this.reportsDir = options.reportsDir;
  }

  async generateReport(
    jobIdInput?: string,
    options: { verifyDestination?: boolean } = {},
  ): Promise<MigrationReportPayload> {
    const job = jobIdInput
      ? await getMigrationJobById(this.prisma, jobIdInput)
      : await getLatestMigrationJob(this.prisma);

    if (!job) {
      throw new AuthServiceError(
        'No migration job exists yet.',
        404,
        'job_not_found',
      );
    }

    const [opGroups, errors, snapshotData] = await Promise.all([
      this.prisma.migrationOperation.groupBy({
        by: ['status'],
        where: { jobId: job.id },
        _count: { status: true },
      }),
      this.prisma.migrationError.findMany({
        where: { jobId: job.id },
        orderBy: { occurredAt: 'desc' },
        take: 100,
      }),
      job.sourceSnapshotId
        ? Promise.all([
            this.prisma.trackMatch.findMany({
              where: {
                snapshotId: job.sourceSnapshotId,
                status: { in: ['UNMATCHED', 'UNAVAILABLE', 'AMBIGUOUS', 'REJECTED'] },
              },
              include: {
                sourceTrackSnapshot: {
                  select: { title: true, artistNamesJson: true },
                },
              },
              take: 500,
            }),
            this.prisma.trackMatch.count({
              where: {
                snapshotId: job.sourceSnapshotId,
                status: 'ALREADY_EXISTS',
              },
            }),
            this.prisma.albumSnapshot.findMany({
              where: {
                snapshotId: job.sourceSnapshotId,
                matchStatus: { in: ['UNMATCHED', 'AMBIGUOUS', 'REJECTED'] },
              },
              take: 200,
            }),
            this.prisma.artistSnapshot.findMany({
              where: {
                snapshotId: job.sourceSnapshotId,
                matchStatus: { in: ['UNMATCHED', 'AMBIGUOUS', 'REJECTED'] },
              },
              take: 200,
            }),
            this.prisma.playlistSnapshot.findMany({
              where: { snapshotId: job.sourceSnapshotId },
            }),
          ])
        : Promise.resolve([[], 0, [], [], []] as const),
    ]);

    const [missingMatches, alreadyExistsTracks, unmatchedAlbumRows, unmatchedArtistRows, playlists] =
      snapshotData;

    const opCounts = {
      SUCCEEDED: 0,
      FAILED: 0,
      SKIPPED: 0,
      PENDING: 0,
      IN_PROGRESS: 0,
      CANCELLED: 0,
    };
    let totalOperations = 0;
    for (const group of opGroups) {
      opCounts[group.status] = group._count.status;
      totalOperations += group._count.status;
    }

    const duplicatesDetectedCount =
      alreadyExistsTracks +
      (await this.prisma.migrationOperation.count({
        where: {
          jobId: job.id,
          status: 'SKIPPED',
          resultJson: { contains: 'Duplicate' },
        },
      }));

    const verification = options.verifyDestination
      ? await this.verifyDestination(playlists)
      : {
          status: 'NOT_VERIFIED' as const,
          verifiedAt: new Date().toISOString(),
          playlistsChecked: 0,
          playlistsFound: 0,
          playlistCountMismatches: [],
          destinationCounts: null,
          notes: ['Run with verify=true to probe destination account counts.'],
        };

    const ambiguousMatchesCount = missingMatches.filter(
      (m) => m.status === 'AMBIGUOUS',
    ).length;

    const counts = {
      totalOperations,
      succeededCount: opCounts.SUCCEEDED,
      failedCount: opCounts.FAILED,
      skippedCount: opCounts.SKIPPED,
      missingTracksCount: missingMatches.length,
      ambiguousMatchesCount,
      unmatchedAlbumsCount: unmatchedAlbumRows.length,
      unmatchedArtistsCount: unmatchedArtistRows.length,
      duplicatesDetectedCount,
    };

    const missingTracks = missingMatches.map((m) => ({
      title: m.sourceTrackSnapshot.title,
      artists: formatJsonArray(m.sourceTrackSnapshot.artistNamesJson),
      status: m.status,
      failureReason: m.failureReason,
    }));

    const unmatchedAlbums = unmatchedAlbumRows.map((a) => ({
      name: a.name,
      artists: formatJsonArray(a.artistNamesJson),
      matchStatus: a.matchStatus,
    }));

    const unmatchedArtists = unmatchedArtistRows.map((a) => ({
      name: a.name,
      matchStatus: a.matchStatus,
    }));

    const serializedErrors = errors.map((e) => ({
      category: e.category,
      httpStatus: e.httpStatus,
      endpoint: e.endpoint,
      message: e.message,
      retryable: e.retryable,
      occurredAt: e.occurredAt.toISOString(),
    }));

    const generatedAt = new Date().toISOString();
    const jsonFilename = `migration-report-${job.id}.json`;
    const csvFilename = `migration-report-${job.id}.csv`;

    const draftPayload: MigrationReportPayload = {
      jobId: job.id,
      jobStatus: job.status,
      generatedAt,
      verification,
      counts,
      missingTracks,
      unmatchedAlbums,
      unmatchedArtists,
      errors: serializedErrors,
      jsonExportPath: '',
      csvExportPath: '',
    };

    const jsonExportPath = writeJsonSafely(
      this.reportsDir,
      jsonFilename,
      draftPayload,
    );
    mkdirSync(path.resolve(this.reportsDir), { recursive: true });
    const csvExportPath = resolveSafeFilePath(this.reportsDir, csvFilename);
    writeFileSync(csvExportPath, buildReportCsv(draftPayload), 'utf8');

    const finalPayload: MigrationReportPayload = {
      ...draftPayload,
      jsonExportPath,
      csvExportPath,
    };

    await this.prisma.migrationReport.upsert({
      where: { jobId: job.id },
      create: {
        jobId: job.id,
        summaryJson: JSON.stringify(finalPayload),
        ...counts,
        verificationStatus: verification.status,
        jsonExportPath,
        csvExportPath,
        generatedAt: new Date(generatedAt),
      },
      update: {
        summaryJson: JSON.stringify(finalPayload),
        ...counts,
        verificationStatus: verification.status,
        jsonExportPath,
        csvExportPath,
        generatedAt: new Date(generatedAt),
      },
    });

    return finalPayload;
  }

  private async verifyDestination(
    playlists: ReadonlyArray<{
      name: string;
      destinationPlaylistId: string | null;
      totalItems: number;
    }>,
  ): Promise<VerificationResult> {
    const notes: string[] = [];
    const dstAccount = await getAccountByRole(this.prisma, 'DESTINATION');
    if (!dstAccount?.isConnected || !dstAccount.hasCredential) {
      return {
        status: 'NOT_VERIFIED',
        verifiedAt: new Date().toISOString(),
        playlistsChecked: 0,
        playlistsFound: 0,
        playlistCountMismatches: [],
        destinationCounts: null,
        notes: ['DESTINATION account is not connected; verification skipped.'],
      };
    }

    const client = this.authService.createSpotifyClient('DESTINATION');
    const [dstPlaylists, dstTracks, dstAlbums, dstArtists] = await Promise.all([
      fetchAllMyPlaylists(client).catch((e: unknown) => {
        notes.push(`Playlists check failed: ${e instanceof Error ? e.message : 'unknown'}`);
        return [];
      }),
      fetchAllSavedTracks(client).catch((e: unknown) => {
        notes.push(`Liked tracks check failed: ${e instanceof Error ? e.message : 'unknown'}`);
        return [];
      }),
      fetchAllSavedAlbums(client).catch((e: unknown) => {
        notes.push(`Saved albums check failed: ${e instanceof Error ? e.message : 'unknown'}`);
        return [];
      }),
      fetchAllFollowedArtists(client).catch((e: unknown) => {
        notes.push(`Followed artists check failed: ${e instanceof Error ? e.message : 'unknown'}`);
        return [];
      }),
    ]);

    const dstPlaylistIds = new Set(dstPlaylists.map((p) => p.id));
    const mappedPlaylists = playlists.filter(
      (p): p is typeof p & { destinationPlaylistId: string } =>
        Boolean(p.destinationPlaylistId),
    );
    let playlistsFound = 0;
    const mismatches: VerificationResult['playlistCountMismatches'] = [];

    for (const pl of mappedPlaylists) {
      if (!dstPlaylistIds.has(pl.destinationPlaylistId)) {
        notes.push(
          `Destination playlist "${pl.name}" (${pl.destinationPlaylistId}) was not found.`,
        );
        continue;
      }
      playlistsFound += 1;

      try {
        const actualItems = await fetchAllPlaylistItems(
          client,
          pl.destinationPlaylistId,
        );
        if (actualItems.length !== pl.totalItems) {
          mismatches.push({
            name: pl.name,
            destinationPlaylistId: pl.destinationPlaylistId,
            expectedItems: pl.totalItems,
            actualItems: actualItems.length,
          });
        }
      } catch (error) {
        notes.push(
          `Could not inspect items for "${pl.name}": ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }

    const hasWarnings =
      notes.length > 0 ||
      mismatches.length > 0 ||
      playlistsFound < mappedPlaylists.length;

    return {
      status: hasWarnings ? 'VERIFIED_WITH_WARNINGS' : 'VERIFIED',
      verifiedAt: new Date().toISOString(),
      playlistsChecked: mappedPlaylists.length,
      playlistsFound,
      playlistCountMismatches: mismatches,
      destinationCounts: {
        playlists: dstPlaylists.length,
        likedTracks: dstTracks.length,
        savedAlbums: dstAlbums.length,
        followedArtists: dstArtists.length,
      },
      notes,
    };
  }
}
