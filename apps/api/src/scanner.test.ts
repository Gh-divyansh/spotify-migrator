import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  connectDatabase,
  createPrismaClient,
  disconnectDatabase,
  upsertAccount,
  upsertEncryptedCredential,
  type PrismaClient,
} from '@spotify-migrator/database';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { encryptSecret } from './services/crypto.js';
import { resolveSafeFilePath } from './services/safe-path.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const migrationSqlPath = path.resolve(
  testDir,
  '../../../packages/database/prisma/migrations/20261219064834_init/migration.sql',
);
const TEST_KEY = 'd'.repeat(64);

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

describe('source scanner, snapshot export, and history import', () => {
  let tempDir: string;
  let exportsDir: string;
  let reportsDir: string;
  let prisma: PrismaClient;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'spotify-migrator-scan-test-'));
    exportsDir = path.join(tempDir, 'exports');
    reportsDir = path.join(tempDir, 'reports');
    const dbPath = path.join(tempDir, 'scan-test.db');
    prisma = createPrismaClient({ databaseUrl: `file:${dbPath}` });
    await connectDatabase(prisma);
    await applyInitialMigration(prisma);
  });

  afterAll(async () => {
    await disconnectDatabase(prisma);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('scans SOURCE library read-only, deduplicates tracks, preserves repeated positions, and writes JSON export', async () => {
    const source = await upsertAccount(prisma, {
      role: 'SOURCE',
      spotifyUserId: 'src-scan-user',
      displayName: 'Source Scanner',
    });
    await upsertEncryptedCredential(prisma, {
      accountId: source.id,
      encryptedAccessToken: encryptSecret('mock-scan-token', TEST_KEY),
      encryptedRefreshToken: encryptSecret('mock-scan-refresh', TEST_KEY),
      scope: 'playlist-read-private user-library-read user-follow-read',
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    const sharedTrack = {
      id: 'trk-shared',
      uri: 'spotify:track:trk-shared',
      name: 'Shared Song',
      artists: [{ id: 'art-1', name: 'Artist One' }],
      album: { id: 'alb-1', name: 'Album One' },
      duration_ms: 210_000,
      external_ids: { isrc: 'USXXX2600001' },
      explicit: false,
    };

    const methodsCalled: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      methodsCalled.push(init?.method ?? 'GET');
      const urlStr = String(url);

      if (urlStr.includes('/me/playlists')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'pl-1',
                name: 'Roadtrip',
                description: 'Favorites',
                public: true,
                collaborative: false,
                owner: { id: 'src-scan-user', display_name: 'Source Scanner' },
                snapshot_id: 'snap-1',
                items: { total: 4 },
              },
            ],
            next: null,
          }),
          { status: 200 },
        );
      }

      if (urlStr.includes('/playlists/pl-1/items')) {
        return new Response(
          JSON.stringify({
            items: [
              { added_at: '2026-01-01T00:00:00Z', item: sharedTrack },
              {
                added_at: '2026-01-02T00:00:00Z',
                track: sharedTrack, // repeated track in legacy `track` key
              },
              { added_at: '2026-01-03T00:00:00Z', item: null }, // unavailable entry
              {
                added_at: '2026-01-04T00:00:00Z',
                is_local: true,
                item: {
                  id: null,
                  name: 'Local Demo',
                  artists: [{ id: null, name: 'Me' }],
                  duration_ms: 120_000,
                  is_local: true,
                },
              },
            ],
            next: null,
          }),
          { status: 200 },
        );
      }

      if (urlStr.includes('/me/tracks')) {
        return new Response(
          JSON.stringify({
            items: [
              { added_at: '2026-02-01T00:00:00Z', track: sharedTrack },
              {
                added_at: '2026-02-02T00:00:00Z',
                track: {
                  id: 'trk-liked-2',
                  uri: 'spotify:track:trk-liked-2',
                  name: 'Liked Only',
                  artists: [{ id: 'art-2', name: 'Artist Two' }],
                  duration_ms: 180_000,
                },
              },
            ],
            next: null,
          }),
          { status: 200 },
        );
      }

      if (urlStr.includes('/me/albums')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                added_at: '2026-03-01T00:00:00Z',
                album: {
                  id: 'alb-1',
                  name: 'Album One',
                  artists: [{ id: 'art-1', name: 'Artist One' }],
                  total_tracks: 10,
                  release_date: '2025-01-01',
                },
              },
            ],
            next: null,
          }),
          { status: 200 },
        );
      }

      if (urlStr.includes('/me/following')) {
        return new Response(
          JSON.stringify({
            artists: {
              items: [
                { id: 'art-1', name: 'Artist One', genres: ['indie'] },
                { id: 'art-2', name: 'Artist Two', genres: ['electronic'] },
              ],
              cursors: { after: null },
              next: null,
            },
          }),
          { status: 200 },
        );
      }

      return new Response('Not found', { status: 404 });
    });

    const env = loadEnv({
      NODE_ENV: 'test',
      SPOTIFY_CLIENT_ID: 'client-id',
      TOKEN_ENCRYPTION_KEY: TEST_KEY,
    });

    const app = await buildApp(env, {
      prisma,
      fetchFn: fetchMock,
      exportsDir,
      reportsDir,
    });

    try {
      const scanRes = await app.inject({
        method: 'POST',
        url: '/migration/scan',
      });
      expect(scanRes.statusCode).toBe(200);
      const scan = scanRes.json();

      // Strictly read-only against Spotify.
      expect(methodsCalled.every((m) => m === 'GET')).toBe(true);
      expect(scan.warnings).toEqual([]);
      expect(scan.counts).toEqual({
        playlists: 1,
        likedTracks: 2,
        savedAlbums: 1,
        followedArtists: 2,
        uniqueTracks: 4, // shared + unavailable + local + liked-2
      });

      // Repeated playlist items preserve all 4 positions.
      const playlistItems = await prisma.playlistTrackItem.findMany({
        orderBy: { position: 'asc' },
      });
      expect(playlistItems).toHaveLength(4);
      expect(playlistItems[0]?.trackSnapshotId).toBe(
        playlistItems[1]?.trackSnapshotId,
      );
      expect(playlistItems[2]?.isUnavailable).toBe(true);
      expect(playlistItems[3]?.isLocal).toBe(true);

      // Exported JSON backup exists and contains no secrets.
      expect(existsSync(scan.exportPath)).toBe(true);
      const exported = readFileSync(scan.exportPath, 'utf8');
      expect(exported).not.toContain('mock-scan-token');
      expect(exported).not.toContain('mock-scan-refresh');

      // Inventory endpoint returns latest snapshot.
      const invRes = await app.inject({
        method: 'GET',
        url: '/migration/snapshots/latest',
      });
      expect(invRes.statusCode).toBe(200);
      expect(invRes.json().uniqueTrackCount).toBe(4);
      expect(invRes.json().playlists).toHaveLength(1);

      // Listening-history export import produces local archival report only.
      const historyRes = await app.inject({
        method: 'POST',
        url: '/history/import',
        payload: {
          label: '../evil/attempt',
          entries: [
            {
              endTime: '2026-01-01 12:00',
              artistName: 'Artist One',
              trackName: 'Shared Song',
              msPlayed: 210_000,
            },
            {
              ts: '2026-01-02T12:00:00Z',
              ms_played: 180_000,
              master_metadata_track_name: 'Liked Only',
              master_metadata_album_artist_name: 'Artist Two',
            },
          ],
        },
      });
      expect(historyRes.statusCode).toBe(200);
      const history = historyRes.json();
      expect(history.importedIntoSpotify).toBe(false);
      expect(history.totalEntries).toBe(2);
      expect(history.totalListeningMs).toBe(390_000);
      expect(history.reportPath.startsWith(path.resolve(reportsDir))).toBe(true);
      expect(existsSync(history.reportPath)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('guards output paths against traversal', () => {
    const safe = resolveSafeFilePath(exportsDir, '../../etc/passwd');
    expect(safe.startsWith(path.resolve(exportsDir))).toBe(true);
    expect(path.basename(safe)).toBe('passwd');
  });
});
