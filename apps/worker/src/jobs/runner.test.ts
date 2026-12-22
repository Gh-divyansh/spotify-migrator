import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  connectDatabase,
  createLibrarySnapshot,
  createMigrationJob,
  createMigrationTasks,
  createPrismaClient,
  disconnectDatabase,
  enqueueOperations,
  finalizeLibrarySnapshot,
  markOperationStatus,
  saveAlbums,
  saveArtists,
  saveLikedTracks,
  savePlaylistWithItems,
  transitionJobStatus,
  updateAlbumMatchResult,
  updateArtistMatchResult,
  upsertAccount,
  upsertTrackMatch,
  type PrismaClient,
} from '@spotify-migrator/database';
import { SpotifyClient } from '@spotify-migrator/spotify';
import { WorkerJobRunner } from './runner.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const migrationSqlPath = path.resolve(
  testDir,
  '../../../../packages/database/prisma/migrations/20261219064834_init/migration.sql',
);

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

describe('WorkerJobRunner', () => {
  let tempDir: string;
  let prisma: PrismaClient;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'spotify-migrator-runner-test-'));
    const dbPath = path.join(tempDir, 'runner-test.db');
    prisma = createPrismaClient({ databaseUrl: `file:${dbPath}` });
    await connectDatabase(prisma);
    await applyInitialMigration(prisma);
  });

  afterAll(async () => {
    await disconnectDatabase(prisma);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('recovers stale IN_PROGRESS operations and completes full job across playlist and library tasks', async () => {
    const src = await upsertAccount(prisma, { role: 'SOURCE', spotifyUserId: 'src-run' });
    const dst = await upsertAccount(prisma, { role: 'DESTINATION', spotifyUserId: 'dst-run' });
    const snap = await createLibrarySnapshot(prisma, { accountId: src.id, roleSnapshot: 'SOURCE' });

    const pl = await savePlaylistWithItems(
      prisma,
      snap.id,
      { spotifyPlaylistId: 'pl-run', name: 'Run List', totalItems: 1 },
      [
        {
          position: 0,
          track: {
            trackKey: 'spotify:rt-1',
            spotifyTrackId: 'rt-1',
            spotifyUri: 'spotify:track:rt-1',
            title: 'Run Track',
            artistNames: ['Runner'],
          },
        },
      ],
    );
    await saveLikedTracks(prisma, snap.id, [
      {
        position: 0,
        track: {
          trackKey: 'spotify:rt-1',
          spotifyTrackId: 'rt-1',
          spotifyUri: 'spotify:track:rt-1',
          title: 'Run Track',
          artistNames: ['Runner'],
        },
      },
    ]);
    const track = await prisma.trackSnapshot.findFirstOrThrow({
      where: { snapshotId: snap.id },
    });
    await upsertTrackMatch(prisma, {
      snapshotId: snap.id,
      sourceTrackSnapshotId: track.id,
      destinationSpotifyTrackId: 'rt-1',
      destinationTrackUri: 'spotify:track:rt-1',
      matchMethod: 'EXACT_ID',
      confidenceScore: 1,
      status: 'MATCHED',
    });

    await saveAlbums(prisma, snap.id, [
      { spotifyAlbumId: 'ra-1', name: 'Run Album', artistNames: ['Runner'] },
    ]);
    const album = await prisma.albumSnapshot.findFirstOrThrow({
      where: { snapshotId: snap.id },
    });
    await updateAlbumMatchResult(prisma, album.id, {
      destinationAlbumId: 'ra-1',
      matchStatus: 'MATCHED',
      matchConfidence: 1,
    });

    await saveArtists(prisma, snap.id, [{ spotifyArtistId: 'rar-1', name: 'Runner' }]);
    const artist = await prisma.artistSnapshot.findFirstOrThrow({
      where: { snapshotId: snap.id },
    });
    await updateArtistMatchResult(prisma, artist.id, {
      destinationArtistId: 'rar-1',
      matchStatus: 'MATCHED',
      matchConfidence: 1,
    });

    await finalizeLibrarySnapshot(prisma, snap.id, {
      playlistCount: 1,
      likedTrackCount: 1,
      savedAlbumCount: 1,
      followedArtistCount: 1,
    });

    const job = await createMigrationJob(prisma, {
      sourceAccountId: src.id,
      destinationAccountId: dst.id,
      sourceSnapshotId: snap.id,
    });
    const tasks = await createMigrationTasks(prisma, job.id, [
      { type: 'MIGRATE_PLAYLIST', referenceId: pl.id, sortOrder: 0, totalItems: 1 },
      { type: 'MIGRATE_LIKED_TRACKS', sortOrder: 1, totalItems: 1 },
      { type: 'MIGRATE_SAVED_ALBUMS', sortOrder: 2, totalItems: 1 },
      { type: 'MIGRATE_FOLLOWED_ARTISTS', sortOrder: 3, totalItems: 1 },
    ]);

    // Simulate a crashed worker that left job RUNNING and one op IN_PROGRESS.
    await transitionJobStatus(prisma, job.id, 'RUNNING', { workerId: 'dead-worker' });
    const [staleOp] = await enqueueOperations(prisma, [
      {
        jobId: job.id,
        taskId: tasks[0]!.id,
        idempotencyKey: `${job.id}:CREATE_PLAYLIST:PLAYLIST:pl-run`,
        operationType: 'CREATE_PLAYLIST',
        entityType: 'PLAYLIST',
        sourceEntityId: 'pl-run',
      },
    ]);
    await markOperationStatus(prisma, staleOp!.id, { status: 'IN_PROGRESS' });

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname === '/v1/me/playlists' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ id: 'dst-pl-run', uri: 'spotify:playlist:dst-pl-run', name: 'Run List' }),
          { status: 201 },
        );
      }
      if (u.pathname === '/v1/playlists/dst-pl-run/items') {
        return new Response(JSON.stringify({ snapshot_id: 's1' }), { status: 201 });
      }
      if (u.pathname === '/v1/me/library/contains') {
        const uris = (u.searchParams.get('uris') ?? '').split(',').filter(Boolean);
        return new Response(JSON.stringify(uris.map(() => false)), { status: 200 });
      }
      if (u.pathname === '/v1/me/library' && init?.method === 'PUT') {
        return new Response(null, { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    });

    const runner = new WorkerJobRunner({
      prisma,
      workerId: 'recovered-worker',
      createDestinationClient: () =>
        new SpotifyClient({ getAccessToken: async () => 'tok', fetchFn: fetchMock }),
    });

    const resetCount = await runner.recoverStaleJobs(true);
    expect(resetCount).toBe(1);

    const ran = await runner.pollOnce();
    expect(ran).toBe(true);

    const finished = await prisma.migrationJob.findUnique({ where: { id: job.id } });
    expect(finished?.status).toBe('COMPLETED');
    expect(finished?.completedTasks).toBe(4);
    expect(finished?.failedTasks).toBe(0);
  });

  it('transitions job to PARTIALLY_COMPLETED when one task succeeds and another fails', async () => {
    const src = await prisma.spotifyAccount.findUniqueOrThrow({ where: { role: 'SOURCE' } });
    const dst = await prisma.spotifyAccount.findUniqueOrThrow({ where: { role: 'DESTINATION' } });
    const snap = await prisma.librarySnapshot.findFirstOrThrow({
      where: { accountId: src.id, status: 'COMPLETED' },
    });

    const job = await createMigrationJob(prisma, {
      sourceAccountId: src.id,
      destinationAccountId: dst.id,
      sourceSnapshotId: snap.id,
    });
    await createMigrationTasks(prisma, job.id, [
      { type: 'MIGRATE_SAVED_ALBUMS', sortOrder: 0, totalItems: 1 },
      { type: 'MIGRATE_FOLLOWED_ARTISTS', sortOrder: 1, totalItems: 1 },
    ]);

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname === '/v1/me/library/contains') {
        const uris = (u.searchParams.get('uris') ?? '').split(',').filter(Boolean);
        return new Response(JSON.stringify(uris.map(() => false)), { status: 200 });
      }
      if (u.pathname === '/v1/me/library' && init?.method === 'PUT') {
        const uris = u.searchParams.get('uris') ?? '';
        if (uris.includes('spotify:artist:')) {
          return new Response(
            JSON.stringify({ error: { status: 403, message: 'No follow scope' } }),
            { status: 403 },
          );
        }
        return new Response(null, { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    });

    const runner = new WorkerJobRunner({
      prisma,
      createDestinationClient: () =>
        new SpotifyClient({
          getAccessToken: async () => 'tok',
          fetchFn: fetchMock,
          maxRetries: 0,
        }),
    });

    const result = await runner.runJob(job.id);
    expect(result?.status).toBe('PARTIALLY_COMPLETED');
    expect(result?.completedTasks).toBe(1);
    expect(result?.failedTasks).toBe(1);
  });
});
