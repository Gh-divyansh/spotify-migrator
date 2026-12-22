import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  connectDatabase,
  createLibrarySnapshot,
  createMigrationJob,
  createPrismaClient,
  disconnectDatabase,
  encryptSecret,
  enqueueOperations,
  finalizeLibrarySnapshot,
  markOperationStatus,
  recordMigrationError,
  saveAlbums,
  saveArtists,
  saveLikedTracks,
  savePlaylistWithItems,
  transitionJobStatus,
  upsertAccount,
  upsertEncryptedCredential,
  upsertTrackMatch,
  type PrismaClient,
} from '@spotify-migrator/database';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const migrationSqlPath = path.resolve(
  testDir,
  '../../../packages/database/prisma/migrations/20261219064834_init/migration.sql',
);
const TEST_KEY = '1'.repeat(64);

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

describe('migration verification and reports API', () => {
  let tempDir: string;
  let reportsDir: string;
  let prisma: PrismaClient;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'spotify-migrator-report-test-'));
    reportsDir = path.join(tempDir, 'reports');
    const dbPath = path.join(tempDir, 'report-test.db');
    prisma = createPrismaClient({ databaseUrl: `file:${dbPath}` });
    await connectDatabase(prisma);
    await applyInitialMigration(prisma);
  });

  afterAll(async () => {
    await disconnectDatabase(prisma);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('generates verified report, detects mismatches, and exports JSON and CSV', async () => {
    const src = await upsertAccount(prisma, { role: 'SOURCE', spotifyUserId: 'src-rep' });
    const dst = await upsertAccount(prisma, { role: 'DESTINATION', spotifyUserId: 'dst-rep' });
    await upsertEncryptedCredential(prisma, {
      accountId: dst.id,
      encryptedAccessToken: encryptSecret('dst-tok', TEST_KEY),
      encryptedRefreshToken: encryptSecret('dst-ref', TEST_KEY),
      scope: 'playlist-read-private user-library-read user-follow-read',
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    const snap = await createLibrarySnapshot(prisma, {
      accountId: src.id,
      roleSnapshot: 'SOURCE',
    });

    const pl = await savePlaylistWithItems(
      prisma,
      snap.id,
      { spotifyPlaylistId: 'pl-r', name: 'My, "Quoted" List', totalItems: 2 },
      [
        {
          position: 0,
          track: {
            trackKey: 'spotify:t-miss',
            spotifyTrackId: 't-miss',
            title: 'Missing, Song',
            artistNames: ['Artist A'],
          },
        },
        {
          position: 1,
          track: {
            trackKey: 'spotify:t-ok',
            spotifyTrackId: 't-ok',
            title: 'OK Song',
            artistNames: ['Artist B'],
          },
        },
      ],
    );
    await prisma.playlistSnapshot.update({
      where: { id: pl.id },
      data: { destinationPlaylistId: 'dst-pl-r' },
    });

    await saveLikedTracks(prisma, snap.id, [
      {
        position: 0,
        track: {
          trackKey: 'spotify:t-ok',
          spotifyTrackId: 't-ok',
          title: 'OK Song',
          artistNames: ['Artist B'],
        },
      },
    ]);
    const missTrack = await prisma.trackSnapshot.findFirstOrThrow({
      where: { snapshotId: snap.id, trackKey: 'spotify:t-miss' },
    });
    const okTrack = await prisma.trackSnapshot.findFirstOrThrow({
      where: { snapshotId: snap.id, trackKey: 'spotify:t-ok' },
    });

    await upsertTrackMatch(prisma, {
      snapshotId: snap.id,
      sourceTrackSnapshotId: missTrack.id,
      matchMethod: 'NONE',
      confidenceScore: 0,
      status: 'UNMATCHED',
      failureReason: 'Not found in destination catalog',
    });
    await upsertTrackMatch(prisma, {
      snapshotId: snap.id,
      sourceTrackSnapshotId: okTrack.id,
      destinationSpotifyTrackId: 't-ok',
      destinationTrackUri: 'spotify:track:t-ok',
      matchMethod: 'EXACT_ID',
      confidenceScore: 1,
      status: 'ALREADY_EXISTS',
    });

    await saveAlbums(prisma, snap.id, [
      { spotifyAlbumId: 'alb-miss', name: 'Lost Album', artistNames: ['Artist C'] },
    ]);
    await saveArtists(prisma, snap.id, [
      { spotifyArtistId: 'art-miss', name: 'Ghost Artist' },
    ]);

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
    await transitionJobStatus(prisma, job.id, 'RUNNING');
    const [op] = await enqueueOperations(prisma, [
      {
        jobId: job.id,
        idempotencyKey: `${job.id}:CREATE_PLAYLIST:PLAYLIST:pl-r`,
        operationType: 'CREATE_PLAYLIST',
        entityType: 'PLAYLIST',
        sourceEntityId: 'pl-r',
      },
    ]);
    await markOperationStatus(prisma, op!.id, {
      status: 'SUCCEEDED',
      destinationEntityId: 'dst-pl-r',
    });
    await recordMigrationError(prisma, {
      jobId: job.id,
      category: 'RATE_LIMIT',
      httpStatus: 429,
      endpoint: 'POST /playlists/dst-pl-r/items',
      message: 'Rate limited briefly',
      retryable: true,
    });
    await transitionJobStatus(prisma, job.id, 'PARTIALLY_COMPLETED');

    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const u = new URL(String(url));
      if (u.pathname === '/v1/me/playlists') {
        return new Response(
          JSON.stringify({ items: [{ id: 'dst-pl-r', name: 'My List' }], next: null }),
          { status: 200 },
        );
      }
      if (u.pathname === '/v1/playlists/dst-pl-r/items') {
        // Only 1 item actually landed instead of 2 -> mismatch detected honestly!
        return new Response(JSON.stringify({ items: [{ item: { id: 't-ok' } }], next: null }), {
          status: 200,
        });
      }
      if (u.pathname === '/v1/me/tracks') {
        return new Response(JSON.stringify({ items: [{ track: { id: 't-ok' } }], next: null }), {
          status: 200,
        });
      }
      if (u.pathname === '/v1/me/albums') {
        return new Response(JSON.stringify({ items: [], next: null }), { status: 200 });
      }
      if (u.pathname === '/v1/me/following') {
        return new Response(
          JSON.stringify({ artists: { items: [], cursors: { after: null }, next: null } }),
          { status: 200 },
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const env = loadEnv({
      NODE_ENV: 'test',
      SPOTIFY_CLIENT_ID: 'cid',
      TOKEN_ENCRYPTION_KEY: TEST_KEY,
    });
    const app = await buildApp(env, { prisma, fetchFn: fetchMock, reportsDir });

    try {
      const reportRes = await app.inject({
        method: 'GET',
        url: '/migration/report?verify=true',
      });
      expect(reportRes.statusCode).toBe(200);
      const report = reportRes.json();

      expect(report.verification.status).toBe('VERIFIED_WITH_WARNINGS');
      expect(report.verification.playlistCountMismatches).toHaveLength(1);
      expect(report.counts.missingTracksCount).toBe(1);
      expect(report.counts.unmatchedAlbumsCount).toBe(1);
      expect(report.counts.unmatchedArtistsCount).toBe(1);
      expect(report.counts.duplicatesDetectedCount).toBe(1);
      expect(existsSync(report.jsonExportPath)).toBe(true);
      expect(existsSync(report.csvExportPath)).toBe(true);

      const jsonRes = await app.inject({
        method: 'GET',
        url: '/migration/export/json',
      });
      expect(jsonRes.statusCode).toBe(200);
      expect(jsonRes.headers['content-disposition']).toContain('attachment;');

      const csvRes = await app.inject({
        method: 'GET',
        url: '/migration/export/csv',
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');
      expect(csvRes.body).toContain('"Missing, Song"');
      expect(csvRes.body).toContain('Lost Album');
      expect(csvRes.body).toContain('Ghost Artist');
    } finally {
      await app.close();
    }
  });
});
