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
  savePlaylistWithItems,
  transitionJobStatus,
  upsertAccount,
  upsertTrackMatch,
  type PlaylistItemSaveInput,
  type PrismaClient,
} from '@spotify-migrator/database';
import { SpotifyClient } from '@spotify-migrator/spotify';
import { migratePlaylist } from './playlist-migrator.js';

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

describe('migratePlaylist processor', () => {
  let tempDir: string;
  let prisma: PrismaClient;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'spotify-migrator-pl-test-'));
    const dbPath = path.join(tempDir, 'pl-test.db');
    prisma = createPrismaClient({ databaseUrl: `file:${dbPath}` });
    await connectDatabase(prisma);
    await applyInitialMigration(prisma);
  });

  afterAll(async () => {
    await disconnectDatabase(prisma);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('creates playlist via POST /me/playlists, preserves order & duplicates in batches of 100, skips unmatched, and is idempotent on rerun', async () => {
    const src = await upsertAccount(prisma, {
      role: 'SOURCE',
      spotifyUserId: 'src-pl-user',
    });
    const dst = await upsertAccount(prisma, {
      role: 'DESTINATION',
      spotifyUserId: 'dst-pl-user',
    });

    const snap = await createLibrarySnapshot(prisma, {
      accountId: src.id,
      roleSnapshot: 'SOURCE',
    });

    // Build 125 valid tracks (with track-0 repeated at position 124) + 2 skipped tracks = 127 items.
    const items: PlaylistItemSaveInput[] = [];
    for (let i = 0; i < 124; i += 1) {
      items.push({
        position: i,
        track: {
          trackKey: `spotify:t-${i}`,
          spotifyTrackId: `t-${i}`,
          spotifyUri: `spotify:track:t-${i}`,
          title: `Track ${i}`,
          artistNames: ['Artist'],
        },
      });
    }
    items.push({
      position: 124,
      track: {
        trackKey: 'spotify:t-0',
        spotifyTrackId: 't-0',
        spotifyUri: 'spotify:track:t-0',
        title: 'Track 0',
        artistNames: ['Artist'],
      },
    });
    items.push({
      position: 125,
      track: {
        trackKey: 'spotify:t-amb',
        spotifyTrackId: 't-amb',
        title: 'Ambiguous Track',
        artistNames: ['Artist'],
      },
    });
    items.push({
      position: 126,
      track: {
        trackKey: 'local:demo',
        title: 'Local Demo',
        artistNames: ['Me'],
        isLocal: true,
      },
    });

    const playlist = await savePlaylistWithItems(
      prisma,
      snap.id,
      {
        spotifyPlaylistId: 'src-pl-1',
        name: 'Big Collaborative List',
        description: 'Testing order and batches',
        isPublic: true,
        isCollaborative: true,
        totalItems: items.length,
      },
      items,
    );

    const tracks = await prisma.trackSnapshot.findMany({
      where: { snapshotId: snap.id },
    });
    for (const track of tracks) {
      if (track.trackKey.startsWith('spotify:t-') && track.trackKey !== 'spotify:t-amb') {
        await upsertTrackMatch(prisma, {
          snapshotId: snap.id,
          sourceTrackSnapshotId: track.id,
          sourceSpotifyTrackId: track.spotifyTrackId,
          destinationSpotifyTrackId: `dst-${track.spotifyTrackId}`,
          destinationTrackUri: `spotify:track:dst-${track.spotifyTrackId}`,
          matchMethod: 'EXACT_ID',
          confidenceScore: 1,
          status: 'MATCHED',
        });
      } else if (track.trackKey === 'spotify:t-amb') {
        await upsertTrackMatch(prisma, {
          snapshotId: snap.id,
          sourceTrackSnapshotId: track.id,
          matchMethod: 'NORMALIZED_TITLE_ARTIST',
          confidenceScore: 0.74,
          status: 'AMBIGUOUS',
          failureReason: 'Explicit/clean version differs',
        });
      } else {
        await upsertTrackMatch(prisma, {
          snapshotId: snap.id,
          sourceTrackSnapshotId: track.id,
          matchMethod: 'NONE',
          confidenceScore: 0,
          status: 'UNAVAILABLE',
          failureReason: 'Local track',
        });
      }
    }

    const job = await createMigrationJob(prisma, {
      sourceAccountId: src.id,
      destinationAccountId: dst.id,
      sourceSnapshotId: snap.id,
    });
    const [task] = await createMigrationTasks(prisma, job.id, [
      {
        type: 'MIGRATE_PLAYLIST',
        referenceId: playlist.id,
        totalItems: items.length,
        batchSize: 100,
      },
    ]);

    const addedBatches: string[][] = [];
    let createCalls = 0;

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname === '/v1/me/playlists' && init?.method === 'POST') {
        createCalls += 1;
        const body = JSON.parse(String(init.body));
        expect(body.collaborative).toBe(false);
        expect(body.public).toBe(false); // collaborative downgraded to private safely
        return new Response(
          JSON.stringify({
            id: 'dst-pl-1',
            uri: 'spotify:playlist:dst-pl-1',
            name: body.name,
          }),
          { status: 201 },
        );
      }

      if (u.pathname === '/v1/playlists/dst-pl-1/items' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        addedBatches.push(body.uris);
        return new Response(JSON.stringify({ snapshot_id: `s-${addedBatches.length}` }), {
          status: 201,
        });
      }

      return new Response('Not found', { status: 404 });
    });

    const destinationClient = new SpotifyClient({
      getAccessToken: async () => 'dst-token',
      fetchFn: fetchMock,
    });

    // First run
    const result = await migratePlaylist({
      prisma,
      destinationClient,
      jobId: job.id,
      taskId: task!.id,
      playlistSnapshotId: playlist.id,
    });

    expect(result.status).toBe('COMPLETED');
    expect(result.destinationPlaylistId).toBe('dst-pl-1');
    expect(result.addedItems).toBe(125);
    expect(result.skippedItems).toBe(2);
    expect(result.failedItems).toBe(0);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/collaborative/i);

    expect(createCalls).toBe(1);
    expect(addedBatches).toHaveLength(2);
    expect(addedBatches[0]).toHaveLength(100);
    expect(addedBatches[1]).toHaveLength(25);
    expect(addedBatches[0]![0]).toBe('spotify:track:dst-t-0');
    expect(addedBatches[1]![24]).toBe('spotify:track:dst-t-0'); // repeated track preserved in order!

    const mapped = await prisma.playlistSnapshot.findUnique({
      where: { id: playlist.id },
    });
    expect(mapped?.destinationPlaylistId).toBe('dst-pl-1');

    // Second run must be completely idempotent (0 new creates, 0 new add calls).
    const rerun = await migratePlaylist({
      prisma,
      destinationClient,
      jobId: job.id,
      taskId: task!.id,
      playlistSnapshotId: playlist.id,
    });
    expect(rerun.status).toBe('COMPLETED');
    expect(rerun.addedItems).toBe(125);
    expect(createCalls).toBe(1);
    expect(addedBatches).toHaveLength(2);

    await transitionJobStatus(prisma, job.id, 'RUNNING');
    await transitionJobStatus(prisma, job.id, 'COMPLETED');
  });

  it('stops on failed batch so original ordering is preserved and records structured error', async () => {
    const src = await prisma.spotifyAccount.findUnique({ where: { role: 'SOURCE' } });
    const dst = await prisma.spotifyAccount.findUnique({ where: { role: 'DESTINATION' } });
    const snap = await createLibrarySnapshot(prisma, {
      accountId: src!.id,
      roleSnapshot: 'SOURCE',
    });

    const items: PlaylistItemSaveInput[] = Array.from({ length: 105 }, (_, i) => ({
      position: i,
      track: {
        trackKey: `spotify:f-${i}`,
        spotifyTrackId: `f-${i}`,
        spotifyUri: `spotify:track:f-${i}`,
        title: `Fail Track ${i}`,
        artistNames: ['Artist'],
      },
    }));

    const playlist = await savePlaylistWithItems(
      prisma,
      snap.id,
      { spotifyPlaylistId: 'src-pl-fail', name: 'Ordering Guard', totalItems: 105 },
      items,
    );

    const tracks = await prisma.trackSnapshot.findMany({ where: { snapshotId: snap.id } });
    for (const track of tracks) {
      await upsertTrackMatch(prisma, {
        snapshotId: snap.id,
        sourceTrackSnapshotId: track.id,
        destinationSpotifyTrackId: track.spotifyTrackId,
        destinationTrackUri: track.spotifyUri,
        matchMethod: 'EXACT_ID',
        confidenceScore: 1,
        status: 'MATCHED',
      });
    }

    const job = await createMigrationJob(prisma, {
      sourceAccountId: src!.id,
      destinationAccountId: dst!.id,
      sourceSnapshotId: snap.id,
    });
    const [task] = await createMigrationTasks(prisma, job.id, [
      { type: 'MIGRATE_PLAYLIST', referenceId: playlist.id, totalItems: 105 },
    ]);

    let batchCalls = 0;
    const fetchMock = vi.fn<typeof fetch>(async (url, _init) => {
      const u = new URL(String(url));
      if (u.pathname === '/v1/me/playlists') {
        return new Response(
          JSON.stringify({ id: 'dst-pl-fail', uri: 'spotify:playlist:dst-pl-fail', name: 'Ordering Guard' }),
          { status: 201 },
        );
      }
      if (u.pathname === '/v1/playlists/dst-pl-fail/items') {
        batchCalls += 1;
        return new Response(
          JSON.stringify({ error: { status: 403, message: 'Forbidden write' } }),
          { status: 403 },
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const destinationClient = new SpotifyClient({
      getAccessToken: async () => 'dst-token',
      fetchFn: fetchMock,
      maxRetries: 0,
    });

    const result = await migratePlaylist({
      prisma,
      destinationClient,
      jobId: job.id,
      taskId: task!.id,
      playlistSnapshotId: playlist.id,
    });

    expect(result.status).toBe('FAILED');
    expect(batchCalls).toBe(1); // stopped before batch 2!
    const errors = await prisma.migrationError.findMany({ where: { jobId: job.id } });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.category).toBe('PERMISSION');
    expect(errors[0]?.retryable).toBe(false);
  });
});
