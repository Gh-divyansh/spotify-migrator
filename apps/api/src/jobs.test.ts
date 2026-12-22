import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connectDatabase,
  createLibrarySnapshot,
  createPrismaClient,
  disconnectDatabase,
  encryptSecret,
  finalizeLibrarySnapshot,
  upsertAccount,
  upsertEncryptedCredential,
  type PrismaClient,
} from '@spotify-migrator/database';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const migrationSqlPath = path.resolve(
  testDir,
  '../../../packages/database/prisma/migrations/20261219064834_init/migration.sql',
);
const TEST_KEY = 'f'.repeat(64);

async function applyInitialMigration(prisma: PrismaClient): Promise<void> {
  const rawSql = readFileSync(migrationSqlPath, 'utf8');
  const statements = rawSql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt.length > 0);

  for (const statement of statements) {
    await prisma.$executeRawUnsafe(`${statement};`);
  }
}

describe('migration job control API', () => {
  let tempDir: string;
  let prisma: PrismaClient;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'spotify-migrator-jobs-api-'));
    const dbPath = path.join(tempDir, 'jobs-api.db');
    prisma = createPrismaClient({ databaseUrl: `file:${dbPath}` });
    await connectDatabase(prisma);
    await applyInitialMigration(prisma);
  });

  afterAll(async () => {
    await disconnectDatabase(prisma);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('starts a job, rejects conflicts, pauses, resumes, checks status, and cancels', async () => {
    const src = await upsertAccount(prisma, { role: 'SOURCE', spotifyUserId: 's-job' });
    const dst = await upsertAccount(prisma, { role: 'DESTINATION', spotifyUserId: 'd-job' });
    for (const acc of [src, dst]) {
      await upsertEncryptedCredential(prisma, {
        accountId: acc.id,
        encryptedAccessToken: encryptSecret('tok', TEST_KEY),
        encryptedRefreshToken: encryptSecret('ref', TEST_KEY),
        scope: 'user-library-read user-library-modify',
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    }

    const snap = await createLibrarySnapshot(prisma, {
      accountId: src.id,
      roleSnapshot: 'SOURCE',
    });
    await finalizeLibrarySnapshot(prisma, snap.id, {
      playlistCount: 0,
      likedTrackCount: 10,
      savedAlbumCount: 2,
      followedArtistCount: 1,
    });

    const env = loadEnv({
      NODE_ENV: 'test',
      SPOTIFY_CLIENT_ID: 'cid',
      TOKEN_ENCRYPTION_KEY: TEST_KEY,
    });
    const app = await buildApp(env, { prisma });

    try {
      const startRes = await app.inject({
        method: 'POST',
        url: '/migration/start',
        payload: { snapshotId: snap.id },
      });
      expect(startRes.statusCode).toBe(201);
      const started = startRes.json();
      expect(started.job.status).toBe('PENDING');
      expect(started.job.tasks).toHaveLength(3);
      expect(started.progress.estimatedRemainingSeconds).toBeNull();

      // Second concurrent start must fail with 409.
      const dupRes = await app.inject({
        method: 'POST',
        url: '/migration/start',
        payload: { snapshotId: snap.id },
      });
      expect(dupRes.statusCode).toBe(409);
      expect(dupRes.json().error).toBe('job_conflict');

      const pauseRes = await app.inject({ method: 'POST', url: '/migration/pause' });
      expect(pauseRes.statusCode).toBe(200);
      expect(pauseRes.json().job.status).toBe('PAUSED');

      const resumeRes = await app.inject({ method: 'POST', url: '/migration/resume' });
      expect(resumeRes.statusCode).toBe(200);
      expect(resumeRes.json().job.status).toBe('PENDING');

      const statusRes = await app.inject({ method: 'GET', url: '/migration/status' });
      expect(statusRes.statusCode).toBe(200);
      expect(statusRes.json().job.id).toBe(started.job.id);

      const cancelRes = await app.inject({ method: 'POST', url: '/migration/cancel' });
      expect(cancelRes.statusCode).toBe(200);
      expect(cancelRes.json().job.status).toBe('CANCELLED');
    } finally {
      await app.close();
    }
  });
});
