import { randomUUID } from 'node:crypto';
import {
  listResumableJobs,
  resetStaleInProgressOperations,
  transitionJobStatus,
  updateJobHeartbeat,
  updateTaskProgress,
  type MigrationJob,
  type PrismaClient,
} from '@spotify-migrator/database';
import type { FetchLike, SpotifyClient } from '@spotify-migrator/spotify';
import {
  migrateFollowedArtists,
  migrateLikedTracks,
  migrateSavedAlbums,
} from '../processors/library-migrator.js';
import { migratePlaylist } from '../processors/playlist-migrator.js';
import { createDestinationSpotifyClient } from '../services/destination-auth.js';

export interface WorkerJobRunnerOptions {
  prisma: PrismaClient;
  clientId?: string;
  encryptionKey?: string;
  workerId?: string;
  pollIntervalMs?: number;
  staleHeartbeatMs?: number;
  fetchFn?: FetchLike;
  createDestinationClient?: () => SpotifyClient;
}

export class WorkerJobRunner {
  private readonly prisma: PrismaClient;
  private readonly workerId: string;
  private readonly pollIntervalMs: number;
  private readonly staleHeartbeatMs: number;
  private readonly clientFactory: () => SpotifyClient;

  private timer: NodeJS.Timeout | undefined;
  private active = false;
  private stopRequested = false;

  constructor(options: WorkerJobRunnerOptions) {
    this.prisma = options.prisma;
    this.workerId = options.workerId ?? `worker-${randomUUID().slice(0, 8)}`;
    this.pollIntervalMs = options.pollIntervalMs ?? 2_000;
    this.staleHeartbeatMs = options.staleHeartbeatMs ?? 30_000;

    if (options.createDestinationClient) {
      this.clientFactory = options.createDestinationClient;
    } else if (options.clientId && options.encryptionKey) {
      const { clientId, encryptionKey, fetchFn, prisma } = options;
      this.clientFactory = () =>
        createDestinationSpotifyClient({
          prisma,
          clientId,
          encryptionKey,
          fetchFn,
        });
    } else {
      throw new Error(
        'WorkerJobRunner requires createDestinationClient or (clientId + encryptionKey).',
      );
    }
  }

  /**
   * Recovers operations left IN_PROGRESS by a previous crashed worker process.
   */
  async recoverStaleJobs(forceAllRunning = false): Promise<number> {
    const now = Date.now();
    const runningJobs = await this.prisma.migrationJob.findMany({
      where: { status: 'RUNNING' },
    });

    let resetOperations = 0;
    for (const job of runningJobs) {
      const lastBeat = job.heartbeatAt?.getTime() ?? 0;
      const isStale = forceAllRunning || now - lastBeat >= this.staleHeartbeatMs;
      if (!isStale) continue;

      resetOperations += await resetStaleInProgressOperations(
        this.prisma,
        job.id,
      );
      await this.prisma.migrationTask.updateMany({
        where: { jobId: job.id, status: 'RUNNING' },
        data: { status: 'PENDING' },
      });
      await this.prisma.migrationJob.update({
        where: { id: job.id },
        data: { workerId: null, heartbeatAt: null },
      });
    }

    return resetOperations;
  }

  async runJob(jobId: string): Promise<MigrationJob | null> {
    const job = await this.prisma.migrationJob.findUnique({
      where: { id: jobId },
      include: { tasks: { orderBy: { sortOrder: 'asc' } } },
    });
    if (!job) return null;

    if (
      job.status === 'PAUSED' ||
      job.status === 'CANCELLED' ||
      job.status === 'COMPLETED' ||
      job.status === 'PARTIALLY_COMPLETED'
    ) {
      return job;
    }

    if (!job.sourceSnapshotId) {
      return transitionJobStatus(this.prisma, job.id, 'FAILED', {
        currentStage: 'MISSING_SNAPSHOT',
      });
    }

    await transitionJobStatus(this.prisma, job.id, 'RUNNING', {
      workerId: this.workerId,
      currentStage: 'STARTING',
    });

    const destinationClient = this.clientFactory();

    const readStopSignal = async (): Promise<'PAUSED' | 'CANCELLED' | null> => {
      if (this.stopRequested) return 'PAUSED';
      const current = await this.prisma.migrationJob.findUnique({
        where: { id: job.id },
        select: { status: true },
      });
      if (current?.status === 'PAUSED') return 'PAUSED';
      if (current?.status === 'CANCELLED') return 'CANCELLED';
      return null;
    };

    const shouldPause = async (): Promise<boolean> => {
      return (await readStopSignal()) !== null;
    };

    let completedTasks = 0;
    let failedTasks = 0;
    let skippedTasks = 0;

    for (const task of job.tasks) {
      const stopSignal = await readStopSignal();
      if (stopSignal === 'CANCELLED') {
        await this.prisma.migrationTask.updateMany({
          where: {
            jobId: job.id,
            status: { in: ['PENDING', 'PAUSED', 'RUNNING'] },
          },
          data: { status: 'CANCELLED', completedAt: new Date() },
        });
        return this.prisma.migrationJob.findUnique({ where: { id: job.id } });
      }
      if (stopSignal === 'PAUSED') {
        if (this.stopRequested) {
          await transitionJobStatus(this.prisma, job.id, 'PAUSED', {
            currentStage: task.type,
          });
        }
        return this.prisma.migrationJob.findUnique({ where: { id: job.id } });
      }

      if (task.status === 'COMPLETED') {
        completedTasks += 1;
        continue;
      }
      if (task.status === 'SKIPPED') {
        skippedTasks += 1;
        continue;
      }

      await updateJobHeartbeat(
        this.prisma,
        job.id,
        this.workerId,
        JSON.stringify({ currentTaskId: task.id, currentTaskType: task.type }),
      );
      await this.prisma.migrationJob.update({
        where: { id: job.id },
        data: { currentStage: task.type },
      });

      let status: 'COMPLETED' | 'PAUSED' | 'FAILED' = 'COMPLETED';

      if (task.type === 'MIGRATE_PLAYLIST' && task.referenceId) {
        const res = await migratePlaylist({
          prisma: this.prisma,
          destinationClient,
          jobId: job.id,
          taskId: task.id,
          playlistSnapshotId: task.referenceId,
          shouldPause,
        });
        status = res.status;
      } else if (task.type === 'MIGRATE_LIKED_TRACKS') {
        const res = await migrateLikedTracks({
          prisma: this.prisma,
          destinationClient,
          jobId: job.id,
          taskId: task.id,
          snapshotId: job.sourceSnapshotId,
          shouldPause,
        });
        status = res.status;
      } else if (task.type === 'MIGRATE_SAVED_ALBUMS') {
        const res = await migrateSavedAlbums({
          prisma: this.prisma,
          destinationClient,
          jobId: job.id,
          taskId: task.id,
          snapshotId: job.sourceSnapshotId,
          shouldPause,
        });
        status = res.status;
      } else if (task.type === 'MIGRATE_FOLLOWED_ARTISTS') {
        const res = await migrateFollowedArtists({
          prisma: this.prisma,
          destinationClient,
          jobId: job.id,
          taskId: task.id,
          snapshotId: job.sourceSnapshotId,
          shouldPause,
        });
        status = res.status;
      } else {
        await updateTaskProgress(this.prisma, task.id, { status: 'SKIPPED' });
        skippedTasks += 1;
        continue;
      }

      if (status === 'PAUSED') {
        const signal = await readStopSignal();
        if (signal === 'CANCELLED') {
          await this.prisma.migrationTask.updateMany({
            where: {
              jobId: job.id,
              status: { in: ['PENDING', 'PAUSED', 'RUNNING'] },
            },
            data: { status: 'CANCELLED', completedAt: new Date() },
          });
        } else if (this.stopRequested) {
          await transitionJobStatus(this.prisma, job.id, 'PAUSED', {
            currentStage: task.type,
          });
        }
        return this.prisma.migrationJob.findUnique({ where: { id: job.id } });
      }

      if (status === 'COMPLETED') {
        completedTasks += 1;
      } else {
        failedTasks += 1;
      }

      await this.prisma.migrationJob.update({
        where: { id: job.id },
        data: {
          completedTasks,
          failedTasks,
          skippedTasks,
          heartbeatAt: new Date(),
        },
      });
    }

    const finalJobStatus =
      failedTasks === 0
        ? 'COMPLETED'
        : completedTasks > 0
          ? 'PARTIALLY_COMPLETED'
          : 'FAILED';

    return transitionJobStatus(this.prisma, job.id, finalJobStatus, {
      currentStage: 'DONE',
      workerId: null,
    });
  }

  async pollOnce(): Promise<boolean> {
    if (this.active || this.stopRequested) return false;
    this.active = true;
    try {
      await this.recoverStaleJobs(false);
      const resumable = await listResumableJobs(this.prisma);
      const candidate = resumable.find(
        (job) => job.workerId === null || job.workerId === this.workerId,
      );
      if (!candidate) return false;

      await this.runJob(candidate.id);
      return true;
    } finally {
      this.active = false;
    }
  }

  start(): void {
    this.stopRequested = false;
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.pollOnce().catch((error: unknown) => {
        console.error('[worker] poll error:', error);
      });
    }, this.pollIntervalMs);
  }

  stop(): void {
    this.stopRequested = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
