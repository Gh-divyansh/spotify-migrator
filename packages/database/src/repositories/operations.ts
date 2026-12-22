import type {
  EntityType,
  ErrorCategory,
  MigrationError,
  MigrationOperation,
  OperationStatus,
  OperationType,
  PrismaClient,
} from '@prisma/client';
import type { DbClient } from '../transactions.js';
import { withTransaction } from '../transactions.js';

export interface EnqueueOperationInput {
  jobId: string;
  taskId?: string | null;
  idempotencyKey: string;
  operationType: OperationType;
  entityType: EntityType;
  sourceEntityId: string;
  destinationEntityId?: string | null;
  destinationUri?: string | null;
  batchIndex?: number | null;
  itemPosition?: number | null;
  payloadJson?: string | null;
}

export interface MarkOperationStatusInput {
  status: OperationStatus;
  destinationEntityId?: string | null;
  destinationUri?: string | null;
  httpStatus?: number | null;
  resultJson?: string | null;
  nextRetryAt?: Date | null;
  incrementAttempt?: boolean;
}

export interface RecordMigrationErrorInput {
  jobId: string;
  taskId?: string | null;
  operationId?: string | null;
  category: ErrorCategory;
  httpStatus?: number | null;
  errorCode?: string | null;
  endpoint?: string | null;
  message: string;
  detailsJson?: string | null;
  retryable?: boolean;
}

export function buildOperationIdempotencyKey(parts: {
  jobId: string;
  operationType: OperationType;
  entityType: EntityType;
  sourceEntityId: string;
  itemPosition?: number | null;
}): string {
  const positionSuffix =
    parts.itemPosition !== undefined && parts.itemPosition !== null
      ? `:pos:${parts.itemPosition}`
      : '';
  return `${parts.jobId}:${parts.operationType}:${parts.entityType}:${parts.sourceEntityId}${positionSuffix}`;
}

/**
 * Inserts operations idempotently using upsert on the unique idempotencyKey.
 * Existing operations keep their current status and results untouched.
 */
export async function enqueueOperations(
  prisma: PrismaClient,
  operations: EnqueueOperationInput[],
): Promise<MigrationOperation[]> {
  return withTransaction(prisma, async (tx) => {
    const rows: MigrationOperation[] = [];
    for (const op of operations) {
      const saved = await tx.migrationOperation.upsert({
        where: { idempotencyKey: op.idempotencyKey },
        create: {
          jobId: op.jobId,
          taskId: op.taskId ?? null,
          idempotencyKey: op.idempotencyKey,
          operationType: op.operationType,
          entityType: op.entityType,
          sourceEntityId: op.sourceEntityId,
          destinationEntityId: op.destinationEntityId ?? null,
          destinationUri: op.destinationUri ?? null,
          batchIndex: op.batchIndex ?? null,
          itemPosition: op.itemPosition ?? null,
          payloadJson: op.payloadJson ?? null,
        },
        update: {},
      });
      rows.push(saved);
    }
    return rows;
  });
}

export async function getOperationByIdempotencyKey(
  db: DbClient,
  idempotencyKey: string,
): Promise<MigrationOperation | null> {
  return db.migrationOperation.findUnique({ where: { idempotencyKey } });
}

export async function listPendingOperations(
  db: DbClient,
  jobId: string,
  options: { taskId?: string; limit?: number; now?: Date } = {},
): Promise<MigrationOperation[]> {
  const now = options.now ?? new Date();
  return db.migrationOperation.findMany({
    where: {
      jobId,
      ...(options.taskId ? { taskId: options.taskId } : {}),
      status: 'PENDING',
      OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
    },
    orderBy: [{ batchIndex: 'asc' }, { itemPosition: 'asc' }, { createdAt: 'asc' }],
    take: options.limit ?? 100,
  });
}

export async function markOperationStatus(
  db: DbClient,
  operationId: string,
  patch: MarkOperationStatusInput,
): Promise<MigrationOperation> {
  const now = new Date();
  const isTerminal =
    patch.status === 'SUCCEEDED' ||
    patch.status === 'SKIPPED' ||
    patch.status === 'CANCELLED';

  return db.migrationOperation.update({
    where: { id: operationId },
    data: {
      status: patch.status,
      destinationEntityId: patch.destinationEntityId,
      destinationUri: patch.destinationUri,
      httpStatus: patch.httpStatus,
      resultJson: patch.resultJson,
      nextRetryAt: patch.nextRetryAt,
      lastAttemptAt:
        patch.status === 'IN_PROGRESS' || patch.incrementAttempt ? now : undefined,
      executedAt: isTerminal ? now : undefined,
      ...(patch.incrementAttempt ? { attemptCount: { increment: 1 } } : {}),
    },
  });
}

export async function resetStaleInProgressOperations(
  db: DbClient,
  jobId: string,
): Promise<number> {
  const result = await db.migrationOperation.updateMany({
    where: { jobId, status: 'IN_PROGRESS' },
    data: { status: 'PENDING', nextRetryAt: null },
  });
  return result.count;
}

export async function recordMigrationError(
  db: DbClient,
  input: RecordMigrationErrorInput,
): Promise<MigrationError> {
  return db.migrationError.create({
    data: {
      jobId: input.jobId,
      taskId: input.taskId ?? null,
      operationId: input.operationId ?? null,
      category: input.category,
      httpStatus: input.httpStatus ?? null,
      errorCode: input.errorCode ?? null,
      endpoint: input.endpoint ?? null,
      message: input.message,
      detailsJson: input.detailsJson ?? null,
      retryable: input.retryable ?? false,
    },
  });
}
