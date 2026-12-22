import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  connectDatabase,
  createLibrarySnapshot,
  createPrismaClient,
  disconnectDatabase,
  finalizeLibrarySnapshot,
  saveAlbums,
  saveArtists,
  saveLikedTracks,
  upsertAccount,
  upsertEncryptedCredential,
  type PrismaClient,
} from '@spotify-migrator/database';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { encryptSecret } from './services/crypto.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const migrationSqlPath = path.resolve(
  testDir,
  '../../../packages/database/prisma/migrations/20261219064834_init/migration.sql',
);
const TEST_KEY = 'e'.repeat(64);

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

describe('matcher service and preview routes', () => {
  let tempDir: string;
  let prisma: PrismaClient;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'spotify-migrator-match-test-'));
    const dbPath = path.join(tempDir, 'match-test.db');
    prisma = createPrismaClient({ databaseUrl: `file:${dbPath}` });
    await connectDatabase(prisma);
    await applyInitialMigration(prisma);
  });

  afterAll(async () => {
    await disconnectDatabase(prisma);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('matches tracks, albums, and artists against DESTINATION inventory and supports manual review', async () => {
    const src = await upsertAccount(prisma, {
      role: 'SOURCE',
      spotifyUserId: 'src-match-user',
    });
    const dst = await upsertAccount(prisma, {
      role: 'DESTINATION',
      spotifyUserId: 'dst-match-user',
    });
    for (const acc of [src, dst]) {
      await upsertEncryptedCredential(prisma, {
        accountId: acc.id,
        encryptedAccessToken: encryptSecret('mock-token', TEST_KEY),
        encryptedRefreshToken: encryptSecret('mock-refresh', TEST_KEY),
        scope: 'user-library-read user-follow-read playlist-read-private',
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    }

    const snap = await createLibrarySnapshot(prisma, {
      accountId: src.id,
      roleSnapshot: 'SOURCE',
    });

    await saveLikedTracks(prisma, snap.id, [
      {
        position: 0,
        track: {
          trackKey: 'spotify:trk-exists',
          spotifyTrackId: 'trk-exists',
          spotifyUri: 'spotify:track:trk-exists',
          title: 'Already Liked',
          artistNames: ['Alpha'],
          durationMs: 200_000,
        },
      },
      {
        position: 1,
        track: {
          trackKey: 'spotify:trk-isrc',
          spotifyTrackId: 'trk-isrc',
          spotifyUri: 'spotify:track:trk-isrc',
          isrc: 'USISRC000001',
          title: 'Match By ISRC',
          artistNames: ['Beta'],
          durationMs: 210_000,
        },
      },
      {
        position: 2,
        track: {
          trackKey: 'spotify:trk-amb',
          spotifyTrackId: 'trk-amb',
          spotifyUri: 'spotify:track:trk-amb',
          title: 'Dual Version',
          artistNames: ['Gamma'],
          durationMs: 180_000,
          explicit: true,
        },
      },
      {
        position: 3,
        track: {
          trackKey: 'local:my-demo',
          title: 'My Demo',
          artistNames: ['Me'],
          isLocal: true,
        },
      },
      {
        position: 4,
        track: {
          trackKey: 'spotify:000RDCYioLteXcutOjeweY',
          spotifyTrackId: '000RDCYioLteXcutOjeweY',
          spotifyUri: 'spotify:track:000RDCYioLteXcutOjeweY',
          title: 'Global ID Song',
          artistNames: ['Delta'],
          durationMs: 195_000,
        },
      },
    ]);

    await saveAlbums(prisma, snap.id, [
      {
        spotifyAlbumId: 'alb-exists',
        name: 'Saved Album',
        artistNames: ['Alpha'],
      },
    ]);

    await saveArtists(prisma, snap.id, [
      {
        spotifyArtistId: 'art-amb',
        name: 'Phoenix',
      },
    ]);

    await finalizeLibrarySnapshot(prisma, snap.id, {
      playlistCount: 0,
      likedTrackCount: 5,
      savedAlbumCount: 1,
      followedArtistCount: 1,
    });

    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const u = new URL(String(url));
      if (u.pathname === '/v1/me/playlists') {
        return new Response(JSON.stringify({ items: [], next: null }), { status: 200 });
      }
      if (u.pathname === '/v1/me/tracks') {
        return new Response(
          JSON.stringify({
            items: [{ track: { id: 'trk-exists', name: 'Already Liked' } }],
            next: null,
          }),
          { status: 200 },
        );
      }
      if (u.pathname === '/v1/me/albums') {
        return new Response(
          JSON.stringify({
            items: [{ album: { id: 'alb-exists', name: 'Saved Album' } }],
            next: null,
          }),
          { status: 200 },
        );
      }
      if (u.pathname === '/v1/me/following') {
        return new Response(
          JSON.stringify({ artists: { items: [], cursors: { after: null }, next: null } }),
          { status: 200 },
        );
      }
      if (u.pathname === '/v1/search') {
        const q = u.searchParams.get('q') ?? '';
        const type = u.searchParams.get('type');
        expect(Number(u.searchParams.get('limit'))).toBeLessThanOrEqual(10);

        if (type === 'track' && q.includes('USISRC000001')) {
          return new Response(
            JSON.stringify({
              tracks: {
                items: [
                  {
                    id: 'trk-isrc-dst',
                    uri: 'spotify:track:trk-isrc-dst',
                    name: 'Match By ISRC',
                    artists: [{ id: 'b', name: 'Beta' }],
                    external_ids: { isrc: 'USISRC000001' },
                    duration_ms: 210_000,
                  },
                ],
              },
            }),
            { status: 200 },
          );
        }
        if (type === 'track' && q.includes('Dual Version')) {
          return new Response(
            JSON.stringify({
              tracks: {
                items: [
                  {
                    id: 'trk-clean',
                    uri: 'spotify:track:trk-clean',
                    name: 'Dual Version',
                    artists: [{ id: 'g', name: 'Gamma' }],
                    duration_ms: 180_000,
                    explicit: false,
                  },
                ],
              },
            }),
            { status: 200 },
          );
        }
        if (type === 'artist') {
          return new Response(
            JSON.stringify({
              artists: {
                items: [
                  { id: 'ph-1', name: 'Phoenix' },
                  { id: 'ph-2', name: 'Phoenix' },
                ],
              },
            }),
            { status: 200 },
          );
        }
      }
      return new Response('Not found', { status: 404 });
    });

    const env = loadEnv({
      NODE_ENV: 'test',
      SPOTIFY_CLIENT_ID: 'client-id',
      TOKEN_ENCRYPTION_KEY: TEST_KEY,
    });
    const app = await buildApp(env, { prisma, fetchFn: fetchMock });

    try {
      const matchRes = await app.inject({
        method: 'POST',
        url: '/migration/match',
        payload: { snapshotId: snap.id },
      });
      expect(matchRes.statusCode).toBe(200);
      const preview = matchRes.json();

      expect(preview.sourceCounts.uniqueTracks).toBe(5);
      expect(preview.destinationCounts).toEqual({
        playlists: 0,
        likedTracks: 1,
        savedAlbums: 1,
        followedArtists: 0,
      });
      expect(preview.tracks).toEqual({
        matched: 2, // trk-isrc + global Spotify ID without /search
        alreadyExists: 1,
        newItems: 2,
        ambiguous: 1,
        unmatched: 0,
        unavailable: 1,
        approved: 0,
        rejected: 0,
      });
      const searchedGlobal = fetchMock.mock.calls.some(([url]) =>
        String(url).includes('Global'),
      );
      expect(searchedGlobal).toBe(false);
      expect(preview.albums.alreadyExists).toBe(1);
      expect(preview.artists.ambiguous).toBe(1);
      expect(preview.unsupportedOperations.length).toBeGreaterThan(0);
      expect(preview.ambiguousSamples).toHaveLength(1);

      const ambMatchId = preview.ambiguousSamples[0].id;
      const reviewRes = await app.inject({
        method: 'POST',
        url: `/migration/matches/${ambMatchId}/review`,
        payload: {
          status: 'APPROVED',
          destinationSpotifyTrackId: 'trk-clean',
        },
      });
      expect(reviewRes.statusCode).toBe(200);
      expect(reviewRes.json().match.status).toBe('APPROVED');
      expect(reviewRes.json().match.matchMethod).toBe('MANUAL');

      const afterPreview = await app.inject({
        method: 'GET',
        url: `/migration/preview?snapshotId=${snap.id}`,
      });
      expect(afterPreview.statusCode).toBe(200);
      expect(afterPreview.json().tracks.approved).toBe(1);
      expect(afterPreview.json().tracks.ambiguous).toBe(0);
      expect(afterPreview.json().tracks.newItems).toBe(3);
    } finally {
      await app.close();
    }
  });
});
