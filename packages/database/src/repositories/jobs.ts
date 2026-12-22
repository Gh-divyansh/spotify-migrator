import type {
  MigrationJob,
  MigrationJobStatus,
  MigrationTask,
  MigrationTaskStatus,
  MigrationTaskType,
  PrismaClient,
} from '@prisma/client';
import type { DbClient } from '../transactions.js';
import { withTransaction } from '../transactions.js';

const ACTIVE_JOB_STATUSES: MigrationJobStatus[] = [
  'PENDING',
  'RUNNING',
  'PAUSED',
];

const ALLOWED_JOB_TRANSITIONS: Record<
  MigrationJobStatus,
  readonly MigrationJobStatus[]
> = {
  PENDING: ['RUNNING', 'PAUSED', 'CANCELLED', 'FAILED'],
  RUNNING: [
    'PAUSED',
    'COMPLETED',
    'PARTIALLY_COMPLETED',
    'FAILED',
    'CANCELLED',
  ],
  PAUSED: ['PENDING', 'RUNNING', 'CANCELLED', 'FAILED'],
  COMPLETED: [],
  PARTIALLY_COMPLETED: [],
  FAILED: ['PENDING', 'RUNNING'],
  CANCELLED: [],
};

export interface CreateMigrationJobInput {
  sourceAccountId: string;
  destinationAccountId: string;
  sourceSnapshotId?: string | null;
  currentStage?: string | null;
  checkpointJson?: string | null;
}

export interface CreateMigrationTaskInput {
  type: MigrationTaskType;
  referenceKey?: string;
  referenceId?: string | null;
  sortOrder?: number;
  batchSize?: number;
  totalItems?: number;
}

export interface UpdateTaskProgressInput {
  status?: MigrationTaskStatus;
  batchCursor?: string | null;
  processedItems?: number;
  succeededItems?: number;
  failedItems?: number;
  skippedItems?: number;
  attempts?: number;
  nextRetryAt?: Date | null;
  lastError?: string | null;
}

export class JobConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JobConflictError';
  }
}

export class InvalidJobTransitionError extends Error {
  constructor(from: MigrationJobStatus, to: MigrationJobStatus) {
    super(`Invalid migration job status transition: ${from} -> ${to}`);
    this.name = 'InvalidJobTransitionError';
  }
}

export async function createMigrationJob(
  prisma: PrismaClient,
  input: CreateMigrationJobInput,
): Promise<MigrationJob> {
  if (input.sourceAccountId === input.destinationAccountId) {
    throw new JobConflictError(
      'Source and destination accounts must be different.',
    );
  }

  return withTransaction(prisma, async (tx) => {
    const conflicting = await tx.migrationJob.findFirst({
      where: {
        destinationAccountId: input.destinationAccountId,
        status: { in: ACTIVE_JOB_STATUSES },
      },
      select: { id: true, status: true },
    });

    if (conflicting) {
      throw new JobConflictError(
        `Destination account already has an active migration job (${conflicting.id}, ${conflicting.status}).`,
      );
    }

    return tx.migrationJob.create({
      data: {
        sourceAccountId: input.sourceAccountId,
        destinationAccountId: input.destinationAccountId,
        sourceSnapshotId: input.sourceSnapshotId ?? null,
        currentStage: input.currentStage ?? null,
        checkpointJson: input.checkpointJson ?? null,
        status: 'PENDING',
      },
    });
  });
}

export async function getMigrationJobById(db: DbClient, jobId: string) {
  return db.migrationJob.findUnique({
    where: { id: jobId },
    include: {
      tasks: { orderBy: { sortOrder: 'asc' } },
      report: true,
    },
  });
}

export async function getLatestMigrationJob(db: DbClient) {
  return db.migrationJob.findFirst({
    orderBy: { createdAt: 'desc' },
    include: {
      tasks: { orderBy: { sortOrder: 'asc' } },
      report: true,
    },
  });
}

export async function listResumableJobs(
  db: DbClient,
): Promise<MigrationJob[]> {
  return db.migrationJob.findMany({
    where: { status: { in: ['PENDING', 'RUNNING'] } },
    orderBy: { createdAt: 'asc' },
  });
}

export async function transitionJobStatus(
  prisma: PrismaClient,
  jobId: string,
  nextStatus: MigrationJobStatus,
  patch: {
    currentStage?: string | null;
    workerId?: string | null;
    checkpointJson?: string | null;
  } = {},
): Promise<MigrationJob> {
  return withTransaction(prisma, async (tx) => {
    const job = await tx.migrationJob.findUnique({
      where: { id: jobId },
      select: { id: true, status: true, startedAt: true },
    });
    if (!job) {
      throw new Error(`Migration job not found: ${jobId}`);
    }

    if (
      job.status !== nextStatus &&
      !ALLOWED_JOB_TRANSITIONS[job.status].includes(nextStatus)
    ) {
      throw new InvalidJobTransitionError(job.status, nextStatus);
    }

    const now = new Date();
    return tx.migrationJob.update({
      where: { id: jobId },
      data: {
        status: nextStatus,
        currentStage: patch.currentStage,
        workerId:
          patch.workerId !== undefined
            ? patch.workerId
            : nextStatus === 'RUNNING'
              ? undefined
              : null,
        checkpointJson: patch.checkpointJson,
        heartbeatAt: nextStatus === 'RUNNING' ? now : undefined,
        startedAt:
          nextStatus === 'RUNNING' && job.startedAt === null ? now : undefined,
        pausedAt: nextStatus === 'PAUSED' ? now : nextStatus === 'RUNNING' ? null : undefined,
        completedAt:
          nextStatus === 'COMPLETED' || nextStatus === 'PARTIALLY_COMPLETED'
            ? now
            : undefined,
        cancelledAt: nextStatus === 'CANCELLED' ? now : undefined,
      },
    });
  });
}

export async function updateJobHeartbeat(
  db: DbClient,
  jobId: string,
  workerId: string,
  checkpointJson?: string,
): Promise<void> {
  await db.migrationJob.update({
    where: { id: jobId },
    data: {
      workerId,
      heartbeatAt: new Date(),
      ...(checkpointJson !== undefined ? { checkpointJson } : {}),
    },
  });
}

export async function createMigrationTasks(
  prisma: PrismaClient,
  jobId: string,
  tasks: CreateMigrationTaskInput[],
): Promise<MigrationTask[]> {
  return withTransaction(prisma, async (tx) => {
    const created: MigrationTask[] = [];
    for (const [index, task] of tasks.entries()) {
      const referenceKey = task.referenceKey ?? task.referenceId ?? '';
      const row = await tx.migrationTask.upsert({
        where: {
          jobId_type_referenceKey: {
            jobId,
            type: task.type,
            referenceKey,
          },
        },
        create: {
          jobId,
          type: task.type,
          referenceKey,
          referenceId: task.referenceId ?? null,
          sortOrder: task.sortOrder ?? index,
          batchSize: task.batchSize ?? 40,
          totalItems: task.totalItems ?? 0,
        },
        update: {},
      });
      created.push(row);
    }

    const totalTasks = await tx.migrationTask.count({ where: { jobId } });
    await tx.migrationJob.update({
      where: { id: jobId },
      data: { totalTasks },
    });

    return created;
  });
}

export async function updateTaskProgress(
  db: DbClient,
  taskId: string,
  patch: UpdateTaskProgressInput,
): Promise<MigrationTask> {
  const now = new Date();
  return db.migrationTask.update({
    where: { id: taskId },
    data: {
      ...patch,
      startedAt: patch.status === 'RUNNING' ? now : undefined,
      completedAt:
        patch.status === 'COMPLETED' ||
        patch.status === 'FAILED' ||
        patch.status === 'SKIPPED' ||
        patch.status === 'CANCELLED'
          ? now
          : undefined,
    },
  });
}
