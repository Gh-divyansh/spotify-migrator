import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  checkDatabaseHealth,
  connectDatabase,
  createMigrationJob,
  createMigrationTasks,
  createPrismaClient,
  disconnectAccount,
  disconnectDatabase,
  enqueueOperations,
  getAccountByRole,
  getEncryptedCredentialByRole,
  getMigrationJobById,
  getOperationByIdempotencyKey,
  InvalidJobTransitionError,
  JobConflictError,
  listAccounts,
  listPendingOperations,
  listResumableJobs,
  markOperationStatus,
  recordMigrationError,
  resetStaleInProgressOperations,
  transitionJobStatus,
  upsertAccount,
  upsertEncryptedCredential,
  withTransaction,
  buildOperationIdempotencyKey,
  type PrismaClient,
} from './index.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const migrationSqlPath = path.resolve(
  testDir,
  '../prisma/migrations/20261219064834_init/migration.sql',
);

async function applyInitialMigration(prisma: PrismaClient): Promise<void> {
  const rawSql = readFileSync(migrationSqlPath, 'utf8');
  const withoutComments = rawSql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
  const statements = withoutComments
    .split(';')
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt.length > 0);

  for (const statement of statements) {
    await prisma.$executeRawUnsafe(`${statement};`);
  }
}

describe('database persistence layer', () => {
  let tempDir: string;
  let prisma: PrismaClient;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'spotify-migrator-db-test-'));
    const dbPath = path.join(tempDir, 'test.db');
    prisma = createPrismaClient({ databaseUrl: `file:${dbPath}` });
    await connectDatabase(prisma);
    await applyInitialMigration(prisma);
  });

  afterAll(async () => {
    await disconnectDatabase(prisma);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('connects to SQLite and reports healthy status with foreign keys enabled', async () => {
    const health = await checkDatabaseHealth(prisma);
    expect(health.ok).toBe(true);
    expect(health.foreignKeysEnabled).toBe(true);
    expect(health.journalMode).toBe('wal');

    const indexes = await prisma.$queryRawUnsafe<
      Array<{ name: string; unique: bigint | number }>
    >("PRAGMA index_list('TrackMatch');");
    expect(
      indexes.some(
        (idx) =>
          idx.name === 'TrackMatch_snapshotId_sourceTrackSnapshotId_key' &&
          Number(idx.unique) === 1,
      ),
    ).toBe(true);
  });

  it('creates and retrieves SOURCE and DESTINATION accounts without exposing tokens', async () => {
    const source = await upsertAccount(prisma, {
      role: 'SOURCE',
      spotifyUserId: 'spotify-src-1',
      displayName: 'Source User',
      country: 'US',
      product: 'premium',
    });
    const destination = await upsertAccount(prisma, {
      role: 'DESTINATION',
      spotifyUserId: 'spotify-dst-1',
      displayName: 'Destination User',
      country: 'US',
      product: 'free',
    });

    await upsertEncryptedCredential(prisma, {
      accountId: source.id,
      encryptedAccessToken: 'enc:v1:iv:tag:access-src',
      encryptedRefreshToken: 'enc:v1:iv:tag:refresh-src',
      scope: 'playlist-read-private user-library-read',
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    const fetchedSource = await getAccountByRole(prisma, 'SOURCE');
    expect(fetchedSource?.spotifyUserId).toBe('spotify-src-1');
    expect(fetchedSource?.hasCredential).toBe(true);
    expect(JSON.stringify(fetchedSource)).not.toContain('enc:v1:');

    const allAccounts = await listAccounts(prisma);
    expect(allAccounts).toHaveLength(2);
    expect(allAccounts.map((a) => a.role)).toEqual(['DESTINATION', 'SOURCE']);
    expect(destination.id).not.toBe(source.id);

    const internalCred = await getEncryptedCredentialByRole(prisma, 'SOURCE');
    expect(internalCred?.encryptedAccessToken).toBe('enc:v1:iv:tag:access-src');
  });

  it('enforces unique constraints and foreign-key constraints', async () => {
    const source = await getAccountByRole(prisma, 'SOURCE');
    expect(source).not.toBeNull();

    // Same spotifyUserId cannot be bound to both SOURCE and DESTINATION.
    await expect(
      upsertAccount(prisma, {
        role: 'DESTINATION',
        spotifyUserId: 'spotify-src-1',
      }),
    ).rejects.toThrow();

    // Invalid foreign key on OAuthCredential must fail.
    await expect(
      upsertEncryptedCredential(prisma, {
        accountId: 'non-existent-account-id',
        encryptedAccessToken: 'enc:v1:dummy',
        scope: 'user-read-private',
        expiresAt: new Date(),
      }),
    ).rejects.toThrow();
  });

  it('creates migration jobs, prevents active conflicts, and enforces valid state transitions', async () => {
    const source = await getAccountByRole(prisma, 'SOURCE');
    const destination = await getAccountByRole(prisma, 'DESTINATION');
    expect(source && destination).toBeTruthy();

    // Restore destination spotifyUserId in case previous test touched nothing
    const job = await createMigrationJob(prisma, {
      sourceAccountId: source!.id,
      destinationAccountId: destination!.id,
      currentStage: 'INIT',
    });
    expect(job.status).toBe('PENDING');

    // Second active job for the same destination must be rejected.
    await expect(
      createMigrationJob(prisma, {
        sourceAccountId: source!.id,
        destinationAccountId: destination!.id,
      }),
    ).rejects.toBeInstanceOf(JobConflictError);

    // Invalid direct transition PENDING -> COMPLETED must fail.
    await expect(
      transitionJobStatus(prisma, job.id, 'COMPLETED'),
    ).rejects.toBeInstanceOf(InvalidJobTransitionError);

    const running = await transitionJobStatus(prisma, job.id, 'RUNNING', {
      workerId: 'worker-1',
      currentStage: 'MIGRATE_PLAYLISTS',
    });
    expect(running.status).toBe('RUNNING');
    expect(running.startedAt).not.toBeNull();

    const paused = await transitionJobStatus(prisma, job.id, 'PAUSED');
    expect(paused.status).toBe('PAUSED');
    expect(paused.pausedAt).not.toBeNull();

    const resumed = await transitionJobStatus(prisma, job.id, 'RUNNING', {
      workerId: 'worker-2',
    });
    expect(resumed.status).toBe('RUNNING');
    expect(resumed.pausedAt).toBeNull();

    const resumable = await listResumableJobs(prisma);
    expect(resumable.some((item) => item.id === job.id)).toBe(true);
  });

  it('manages tasks, idempotent operations, error records, and stale recovery', async () => {
    const source = await getAccountByRole(prisma, 'SOURCE');
    const destination = await getAccountByRole(prisma, 'DESTINATION');
    const job = (await listResumableJobs(prisma))[0];
    expect(source && destination && job).toBeTruthy();

    const tasks = await createMigrationTasks(prisma, job!.id, [
      { type: 'MIGRATE_PLAYLIST', referenceId: 'pl-1', totalItems: 2 },
      { type: 'MIGRATE_PLAYLIST', referenceId: 'pl-1', totalItems: 2 }, // duplicate should be ignored
      { type: 'MIGRATE_LIKED_TRACKS', totalItems: 1 },
    ]);
    expect(tasks).toHaveLength(3);

    const hydratedJob = await getMigrationJobById(prisma, job!.id);
    expect(hydratedJob?.totalTasks).toBe(2);

    const opKey = buildOperationIdempotencyKey({
      jobId: job!.id,
      operationType: 'CREATE_PLAYLIST',
      entityType: 'PLAYLIST',
      sourceEntityId: 'pl-1',
    });

    await enqueueOperations(prisma, [
      {
        jobId: job!.id,
        taskId: tasks[0]!.id,
        idempotencyKey: opKey,
        operationType: 'CREATE_PLAYLIST',
        entityType: 'PLAYLIST',
        sourceEntityId: 'pl-1',
      },
      {
        jobId: job!.id,
        taskId: tasks[0]!.id,
        idempotencyKey: opKey,
        operationType: 'CREATE_PLAYLIST',
        entityType: 'PLAYLIST',
        sourceEntityId: 'pl-1',
      },
    ]);

    const op = await getOperationByIdempotencyKey(prisma, opKey);
    expect(op).not.toBeNull();
    expect(op?.status).toBe('PENDING');

    const inProgress = await markOperationStatus(prisma, op!.id, {
      status: 'IN_PROGRESS',
      incrementAttempt: true,
    });
    expect(inProgress.status).toBe('IN_PROGRESS');
    expect(inProgress.attemptCount).toBe(1);

    // Simulate worker restart recovery.
    const resetCount = await resetStaleInProgressOperations(prisma, job!.id);
    expect(resetCount).toBe(1);

    const pending = await listPendingOperations(prisma, job!.id);
    expect(pending).toHaveLength(1);

    const err = await recordMigrationError(prisma, {
      jobId: job!.id,
      taskId: tasks[0]!.id,
      operationId: op!.id,
      category: 'RATE_LIMIT',
      httpStatus: 429,
      endpoint: 'POST /me/playlists',
      message: 'Rate limited by Spotify API',
      retryable: true,
    });
    expect(err.category).toBe('RATE_LIMIT');
    expect(err.retryable).toBe(true);

    const succeeded = await markOperationStatus(prisma, op!.id, {
      status: 'SUCCEEDED',
      destinationEntityId: 'dst-pl-1',
      httpStatus: 201,
      incrementAttempt: true,
    });
    expect(succeeded.status).toBe('SUCCEEDED');
    expect(succeeded.attemptCount).toBe(2);
    expect(succeeded.executedAt).not.toBeNull();

    await transitionJobStatus(prisma, job!.id, 'COMPLETED');
  });

  it('rolls back failed transactions cleanly', async () => {
    const beforeCount = await prisma.librarySnapshot.count();
    const source = await getAccountByRole(prisma, 'SOURCE');
    expect(source).not.toBeNull();

    await expect(
      withTransaction(prisma, async (tx) => {
        await tx.librarySnapshot.create({
          data: {
            accountId: source!.id,
            roleSnapshot: 'SOURCE',
            status: 'SCANNING',
          },
        });
        throw new Error('Simulated failure for rollback');
      }),
    ).rejects.toThrow('Simulated failure for rollback');

    const afterCount = await prisma.librarySnapshot.count();
    expect(afterCount).toBe(beforeCount);
  });

  it('deletes credentials on disconnect while preserving historical jobs', async () => {
    const disconnected = await disconnectAccount(prisma, 'SOURCE');
    expect(disconnected).toBe(true);

    const source = await getAccountByRole(prisma, 'SOURCE');
    expect(source?.isConnected).toBe(false);
    expect(source?.hasCredential).toBe(false);

    const cred = await getEncryptedCredentialByRole(prisma, 'SOURCE');
    expect(cred).toBeNull();

    const jobCount = await prisma.migrationJob.count();
    expect(jobCount).toBeGreaterThan(0);
  });
});
