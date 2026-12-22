import {
  createMigrationJob,
  createMigrationTasks,
  getAccountByRole,
  getLatestCompletedSnapshot,
  getLatestMigrationJob,
  getMigrationJobById,
  InvalidJobTransitionError,
  JobConflictError,
  transitionJobStatus,
  type CreateMigrationTaskInput,
  type PrismaClient,
} from '@spotify-migrator/database';
import { AuthServiceError } from './auth.js';

export interface StartMigrationOptions {
  snapshotId?: string;
  includePlaylists?: boolean;
  includeLikedTracks?: boolean;
  includeSavedAlbums?: boolean;
  includeFollowedArtists?: boolean;
}

export class JobControlService {
  private readonly prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  async startMigration(options: StartMigrationOptions = {}) {
    const [source, destination] = await Promise.all([
      getAccountByRole(this.prisma, 'SOURCE'),
      getAccountByRole(this.prisma, 'DESTINATION'),
    ]);

    if (!source?.isConnected || !source.hasCredential) {
      throw new AuthServiceError(
        'SOURCE Spotify account must be connected before starting migration.',
        409,
        'source_not_connected',
      );
    }
    if (!destination?.isConnected || !destination.hasCredential) {
      throw new AuthServiceError(
        'DESTINATION Spotify account must be connected before starting migration.',
        409,
        'destination_not_connected',
      );
    }

    const snapshot = options.snapshotId
      ? await this.prisma.librarySnapshot.findUnique({
          where: { id: options.snapshotId },
        })
      : await getLatestCompletedSnapshot(this.prisma, 'SOURCE');

    if (!snapshot || snapshot.status !== 'COMPLETED') {
      throw new AuthServiceError(
        'No completed SOURCE library snapshot found. Run /migration/scan first.',
        404,
        'snapshot_not_found',
      );
    }

    const [uniqueTracks, trackMatchCount] = await Promise.all([
      this.prisma.trackSnapshot.count({ where: { snapshotId: snapshot.id } }),
      this.prisma.trackMatch.count({ where: { snapshotId: snapshot.id } }),
    ]);
    if (uniqueTracks > 0 && trackMatchCount < uniqueTracks) {
      throw new AuthServiceError(
        `Matching is incomplete (${trackMatchCount}/${uniqueTracks} tracks matched). Run /migration/match before starting migration.`,
        409,
        'matching_incomplete',
      );
    }

    let job;
    try {
      job = await createMigrationJob(this.prisma, {
        sourceAccountId: source.id,
        destinationAccountId: destination.id,
        sourceSnapshotId: snapshot.id,
        currentStage: 'QUEUED',
      });
    } catch (error) {
      if (error instanceof JobConflictError) {
        throw new AuthServiceError(error.message, 409, 'job_conflict');
      }
      throw error;
    }

    const tasks: CreateMigrationTaskInput[] = [];
    let sortOrder = 0;

    if (options.includePlaylists !== false) {
      const playlists = await this.prisma.playlistSnapshot.findMany({
        where: { snapshotId: snapshot.id },
        orderBy: { name: 'asc' },
        select: { id: true, totalItems: true },
      });
      for (const pl of playlists) {
        tasks.push({
          type: 'MIGRATE_PLAYLIST',
          referenceId: pl.id,
          sortOrder: sortOrder++,
          batchSize: 100,
          totalItems: pl.totalItems,
        });
      }
    }

    if (options.includeLikedTracks !== false && snapshot.likedTrackCount > 0) {
      tasks.push({
        type: 'MIGRATE_LIKED_TRACKS',
        sortOrder: sortOrder++,
        batchSize: 40,
        totalItems: snapshot.likedTrackCount,
      });
    }

    if (options.includeSavedAlbums !== false && snapshot.savedAlbumCount > 0) {
      tasks.push({
        type: 'MIGRATE_SAVED_ALBUMS',
        sortOrder: sortOrder++,
        batchSize: 40,
        totalItems: snapshot.savedAlbumCount,
      });
    }

    if (
      options.includeFollowedArtists !== false &&
      snapshot.followedArtistCount > 0
    ) {
      tasks.push({
        type: 'MIGRATE_FOLLOWED_ARTISTS',
        sortOrder: sortOrder++,
        batchSize: 40,
        totalItems: snapshot.followedArtistCount,
      });
    }

    await createMigrationTasks(this.prisma, job.id, tasks);
    return this.getStatus(job.id);
  }

  async pauseMigration(jobId?: string) {
    return this.transitionTargetJob(jobId, 'PAUSED');
  }

  async resumeMigration(jobId?: string) {
    return this.transitionTargetJob(jobId, 'PENDING', {
      currentStage: 'QUEUED_FOR_RESUME',
      workerId: null,
    });
  }

  async cancelMigration(jobId?: string) {
    return this.transitionTargetJob(jobId, 'CANCELLED');
  }

  async getStatus(jobId?: string) {
    const job = jobId
      ? await getMigrationJobById(this.prisma, jobId)
      : await getLatestMigrationJob(this.prisma);

    if (!job) {
      return {
        job: null,
        progress: null,
        recentErrors: [],
      };
    }

    const totalItems = job.tasks.reduce((sum, t) => sum + t.totalItems, 0);
    const processedItems = job.tasks.reduce(
      (sum, t) => sum + t.processedItems,
      0,
    );
    const succeededItems = job.tasks.reduce(
      (sum, t) => sum + t.succeededItems,
      0,
    );
    const failedItems = job.tasks.reduce((sum, t) => sum + t.failedItems, 0);
    const skippedItems = job.tasks.reduce((sum, t) => sum + t.skippedItems, 0);
    const progressPercent =
      totalItems > 0
        ? Math.min(100, Math.round((processedItems / totalItems) * 100))
        : job.status === 'COMPLETED'
          ? 100
          : 0;

    const recentErrors = await this.prisma.migrationError.findMany({
      where: { jobId: job.id },
      orderBy: { occurredAt: 'desc' },
      take: 20,
      select: {
        id: true,
        category: true,
        httpStatus: true,
        endpoint: true,
        message: true,
        retryable: true,
        occurredAt: true,
      },
    });

    const playlistIds = job.tasks
      .filter((t) => t.type === 'MIGRATE_PLAYLIST' && t.referenceId)
      .map((t) => t.referenceId!);
    const playlistMeta =
      playlistIds.length > 0
        ? await this.prisma.playlistSnapshot.findMany({
            where: { id: { in: playlistIds } },
            select: { id: true, name: true, destinationPlaylistId: true },
          })
        : [];
    const playlistById = new Map(playlistMeta.map((p) => [p.id, p]));

    const enrichedTasks = job.tasks.map((task) => {
      if (task.type === 'MIGRATE_PLAYLIST' && task.referenceId) {
        const pl = playlistById.get(task.referenceId);
        return {
          ...task,
          taskLabel: pl?.name ?? 'Playlist',
          destinationPlaylistId: pl?.destinationPlaylistId ?? null,
        };
      }
      const labelMap: Record<string, string> = {
        MIGRATE_LIKED_TRACKS: 'Liked Songs',
        MIGRATE_SAVED_ALBUMS: 'Saved Albums',
        MIGRATE_FOLLOWED_ARTISTS: 'Followed Artists',
      };
      return {
        ...task,
        taskLabel: labelMap[task.type] ?? task.type,
        destinationPlaylistId: null,
      };
    });

    return {
      job: {
        ...job,
        tasks: enrichedTasks,
      },
      progress: {
        progressPercent,
        totalItems,
        processedItems,
        succeededItems,
        failedItems,
        skippedItems,
        // Never display fake ETAs when rate-limit timing cannot be reliably predicted.
        estimatedRemainingSeconds: null,
      },
      recentErrors,
    };
  }

  private async transitionTargetJob(
    jobId: string | undefined,
    nextStatus: 'PAUSED' | 'PENDING' | 'CANCELLED',
    patch: { currentStage?: string; workerId?: string | null } = {},
  ) {
    const job = jobId
      ? await getMigrationJobById(this.prisma, jobId)
      : await getLatestMigrationJob(this.prisma);

    if (!job) {
      throw new AuthServiceError(
        'No migration job found.',
        404,
        'job_not_found',
      );
    }

    try {
      await transitionJobStatus(this.prisma, job.id, nextStatus, patch);
    } catch (error) {
      if (error instanceof InvalidJobTransitionError) {
        throw new AuthServiceError(
          error.message,
          409,
          'invalid_job_transition',
        );
      }
      throw error;
    }

    return this.getStatus(job.id);
  }
}
