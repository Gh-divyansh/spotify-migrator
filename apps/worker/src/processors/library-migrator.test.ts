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
  saveAlbums,
  saveArtists,
  saveLikedTracks,
  transitionJobStatus,
  updateAlbumMatchResult,
  updateArtistMatchResult,
  upsertAccount,
  upsertTrackMatch,
  type PrismaClient,
  type SavedTrackSaveInput,
} from '@spotify-migrator/database';
import { SpotifyClient } from '@spotify-migrator/spotify';
import {
  migrateFollowedArtists,
  migrateLikedTracks,
  migrateSavedAlbums,
} from './library-migrator.js';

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

describe('library migrator processors', () => {
  let tempDir: string;
  let prisma: PrismaClient;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'spotify-migrator-lib-test-'));
    const dbPath = path.join(tempDir, 'lib-test.db');
    prisma = createPrismaClient({ databaseUrl: `file:${dbPath}` });
    await connectDatabase(prisma);
    await applyInitialMigration(prisma);
  });

  afterAll(async () => {
    await disconnectDatabase(prisma);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('migrates liked tracks in batches of 40, filters pre-existing via contains, skips ambiguous, and is idempotent', async () => {
    const src = await upsertAccount(prisma, {
      role: 'SOURCE',
      spotifyUserId: 'src-lib-user',
    });
    const dst = await upsertAccount(prisma, {
      role: 'DESTINATION',
      spotifyUserId: 'dst-lib-user',
    });
    const snap = await createLibrarySnapshot(prisma, {
      accountId: src.id,
      roleSnapshot: 'SOURCE',
    });

    // 45 matched tracks + 1 ambiguous + 1 already exists = 47
    const savedInputs: SavedTrackSaveInput[] = Array.from({ length: 45 }, (_, i) => ({
      position: i,
      track: {
        trackKey: `spotify:lt-${i}`,
        spotifyTrackId: `lt-${i}`,
        spotifyUri: `spotify:track:lt-${i}`,
        title: `Liked ${i}`,
        artistNames: ['Artist'],
      },
    }));
    savedInputs.push({
      position: 45,
      track: {
        trackKey: 'spotify:lt-amb',
        spotifyTrackId: 'lt-amb',
        title: 'Ambiguous Liked',
        artistNames: ['Artist'],
      },
    });
    savedInputs.push({
      position: 46,
      track: {
        trackKey: 'spotify:lt-exists',
        spotifyTrackId: 'lt-exists',
        title: 'Existing Liked',
        artistNames: ['Artist'],
      },
    });

    await saveLikedTracks(prisma, snap.id, savedInputs);

    const trackRows = await prisma.trackSnapshot.findMany({ where: { snapshotId: snap.id } });
    for (const row of trackRows) {
      if (row.trackKey === 'spotify:lt-amb') {
        await upsertTrackMatch(prisma, {
          snapshotId: snap.id,
          sourceTrackSnapshotId: row.id,
          matchMethod: 'NORMALIZED_TITLE_ARTIST',
          confidenceScore: 0.72,
          status: 'AMBIGUOUS',
        });
      } else if (row.trackKey === 'spotify:lt-exists') {
        await upsertTrackMatch(prisma, {
          snapshotId: snap.id,
          sourceTrackSnapshotId: row.id,
          destinationSpotifyTrackId: 'lt-exists',
          destinationTrackUri: 'spotify:track:lt-exists',
          matchMethod: 'EXACT_ID',
          confidenceScore: 1,
          status: 'ALREADY_EXISTS',
        });
      } else {
        await upsertTrackMatch(prisma, {
          snapshotId: snap.id,
          sourceTrackSnapshotId: row.id,
          destinationSpotifyTrackId: row.spotifyTrackId,
          destinationTrackUri: row.spotifyUri,
          matchMethod: 'EXACT_ID',
          confidenceScore: 1,
          status: 'MATCHED',
        });
      }
    }

    await saveAlbums(prisma, snap.id, [
      { spotifyAlbumId: 'alb-ok', name: 'Good Album', artistNames: ['A'] },
      { spotifyAlbumId: 'alb-miss', name: 'Missing Album', artistNames: ['B'] },
    ]);
    const albumRows = await prisma.albumSnapshot.findMany({ where: { snapshotId: snap.id } });
    for (const alb of albumRows) {
      if (alb.spotifyAlbumId === 'alb-ok') {
        await updateAlbumMatchResult(prisma, alb.id, {
          destinationAlbumId: 'dst-alb-ok',
          matchStatus: 'MATCHED',
          matchConfidence: 0.96,
        });
      }
    }

    await saveArtists(prisma, snap.id, [
      { spotifyArtistId: 'art-ok', name: 'Clear Artist' },
      { spotifyArtistId: 'art-amb', name: 'Phoenix' },
    ]);
    const artistRows = await prisma.artistSnapshot.findMany({ where: { snapshotId: snap.id } });
    for (const art of artistRows) {
      if (art.spotifyArtistId === 'art-ok') {
        await updateArtistMatchResult(prisma, art.id, {
          destinationArtistId: 'dst-art-ok',
          matchStatus: 'MATCHED',
          matchConfidence: 1,
        });
      } else {
        await updateArtistMatchResult(prisma, art.id, {
          destinationArtistId: 'maybe-wrong-phoenix',
          matchStatus: 'AMBIGUOUS',
          matchConfidence: 0.7,
        });
      }
    }

    const job = await createMigrationJob(prisma, {
      sourceAccountId: src.id,
      destinationAccountId: dst.id,
      sourceSnapshotId: snap.id,
    });
    const tasks = await createMigrationTasks(prisma, job.id, [
      { type: 'MIGRATE_LIKED_TRACKS' },
      { type: 'MIGRATE_SAVED_ALBUMS' },
      { type: 'MIGRATE_FOLLOWED_ARTISTS' },
    ]);

    const savedUrisCalls: string[][] = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const u = new URL(String(url));
      const uris = (u.searchParams.get('uris') ?? '').split(',').filter(Boolean);

      if (u.pathname === '/v1/me/library/contains' && (init?.method ?? 'GET') === 'GET') {
        // Pretend lt-0 was added manually after preview.
        return new Response(
          JSON.stringify(uris.map((uri) => uri === 'spotify:track:lt-0')),
          { status: 200 },
        );
      }

      if (u.pathname === '/v1/me/library' && init?.method === 'PUT') {
        expect(uris.length).toBeLessThanOrEqual(40);
        savedUrisCalls.push(uris);
        return new Response(null, { status: 200 });
      }

      return new Response('Not found', { status: 404 });
    });

    const destinationClient = new SpotifyClient({
      getAccessToken: async () => 'dst-token',
      fetchFn: fetchMock,
    });

    // Liked Tracks
    const trackRes = await migrateLikedTracks({
      prisma,
      destinationClient,
      jobId: job.id,
      taskId: tasks[0]!.id,
      snapshotId: snap.id,
    });
    expect(trackRes.status).toBe('COMPLETED');
    expect(trackRes.succeededItems).toBe(44); // 45 - lt-0 (already present via contains)
    expect(trackRes.skippedItems).toBe(3); // ambiguous + already_exists + lt-0
    expect(savedUrisCalls[0]).toHaveLength(39); // batch 0 minus lt-0
    expect(savedUrisCalls[1]).toHaveLength(5);

    // Rerun must be idempotent (no additional PUT calls).
    const putCountAfterFirst = savedUrisCalls.length;
    await migrateLikedTracks({
      prisma,
      destinationClient,
      jobId: job.id,
      taskId: tasks[0]!.id,
      snapshotId: snap.id,
    });
    expect(savedUrisCalls.length).toBe(putCountAfterFirst);

    // Saved Albums
    const albumRes = await migrateSavedAlbums({
      prisma,
      destinationClient,
      jobId: job.id,
      taskId: tasks[1]!.id,
      snapshotId: snap.id,
    });
    expect(albumRes.status).toBe('COMPLETED');
    expect(albumRes.succeededItems).toBe(1);
    expect(albumRes.skippedItems).toBe(1);

    // Followed Artists — AMBIGUOUS artist must NEVER be followed!
    const artistRes = await migrateFollowedArtists({
      prisma,
      destinationClient,
      jobId: job.id,
      taskId: tasks[2]!.id,
      snapshotId: snap.id,
    });
    expect(artistRes.status).toBe('COMPLETED');
    expect(artistRes.succeededItems).toBe(1);
    expect(artistRes.skippedItems).toBe(1);

    const allSaved = savedUrisCalls.flat();
    expect(allSaved).toContain('spotify:album:dst-alb-ok');
    expect(allSaved).toContain('spotify:artist:dst-art-ok');
    expect(allSaved).not.toContain('spotify:artist:maybe-wrong-phoenix');

    await transitionJobStatus(prisma, job.id, 'RUNNING');
    await transitionJobStatus(prisma, job.id, 'COMPLETED');
  });

  it('halts on permanent 403 permission failure and records structured error', async () => {
    const src = await prisma.spotifyAccount.findUnique({ where: { role: 'SOURCE' } });
    const dst = await prisma.spotifyAccount.findUnique({ where: { role: 'DESTINATION' } });
    const snap = await createLibrarySnapshot(prisma, {
      accountId: src!.id,
      roleSnapshot: 'SOURCE',
    });

    await saveArtists(prisma, snap.id, [
      { spotifyArtistId: 'a1', name: 'One' },
      { spotifyArtistId: 'a2', name: 'Two' },
    ]);
    const rows = await prisma.artistSnapshot.findMany({ where: { snapshotId: snap.id } });
    for (const r of rows) {
      await updateArtistMatchResult(prisma, r.id, {
        destinationArtistId: r.spotifyArtistId,
        matchStatus: 'MATCHED',
        matchConfidence: 1,
      });
    }

    const job = await createMigrationJob(prisma, {
      sourceAccountId: src!.id,
      destinationAccountId: dst!.id,
      sourceSnapshotId: snap.id,
    });
    const [task] = await createMigrationTasks(prisma, job.id, [
      { type: 'MIGRATE_FOLLOWED_ARTISTS' },
    ]);

    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ error: { status: 403, message: 'Missing scope' } }), {
        status: 403,
      }),
    );

    const destinationClient = new SpotifyClient({
      getAccessToken: async () => 'dst-token',
      fetchFn: fetchMock,
      maxRetries: 0,
    });

    const res = await migrateFollowedArtists({
      prisma,
      destinationClient,
      jobId: job.id,
      taskId: task!.id,
      snapshotId: snap.id,
      verifyBeforeWrite: false,
    });
    expect(res.status).toBe('FAILED');
    const errs = await prisma.migrationError.findMany({ where: { jobId: job.id } });
    expect(errs).toHaveLength(1);
    expect(errs[0]?.category).toBe('PERMISSION');
  });
});
