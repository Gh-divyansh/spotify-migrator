import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

const testDir = path.dirname(fileURLToPath(import.meta.url));
const migrationSqlPath = path.resolve(
  testDir,
  '../../../packages/database/prisma/migrations/20261219064834_init/migration.sql',
);
const TEST_KEY = 'c'.repeat(64);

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

describe('capabilities API routes', () => {
  let tempDir: string;
  let prisma: PrismaClient;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'spotify-migrator-cap-test-'));
    const dbPath = path.join(tempDir, 'cap-test.db');
    prisma = createPrismaClient({ databaseUrl: `file:${dbPath}` });
    await connectDatabase(prisma);
    await applyInitialMigration(prisma);
  });

  afterAll(async () => {
    await disconnectDatabase(prisma);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('probes connected SOURCE safely, persists results, and reports disconnected DESTINATION as NOT_YET_TESTED', async () => {
    const source = await upsertAccount(prisma, {
      role: 'SOURCE',
      spotifyUserId: 'src-cap-user',
      displayName: 'Source Cap User',
    });
    await upsertEncryptedCredential(prisma, {
      accountId: source.id,
      encryptedAccessToken: encryptSecret('mock-access-token', TEST_KEY),
      encryptedRefreshToken: encryptSecret('mock-refresh-token', TEST_KEY),
      scope:
        'user-read-private playlist-read-private user-library-read user-follow-read user-read-recently-played',
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    const methodsCalled: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      methodsCalled.push(init?.method ?? 'GET');
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });

    const env = loadEnv({
      NODE_ENV: 'test',
      SPOTIFY_CLIENT_ID: 'client-id',
      TOKEN_ENCRYPTION_KEY: TEST_KEY,
    });
    const app = await buildApp(env, { prisma, fetchFn: fetchMock });

    try {
      const checkRes = await app.inject({
        method: 'POST',
        url: '/capabilities/check',
      });
      expect(checkRes.statusCode).toBe(200);
      const body = checkRes.json();

      expect(body.summary.total).toBeGreaterThan(0);
      expect(body.summary.supported).toBeGreaterThan(0);
      expect(body.summary.unsupported).toBeGreaterThan(0);
      expect(body.summary.notYetTested).toBeGreaterThan(0);
      // Only read-only GET probes may hit Spotify.
      expect(methodsCalled.every((m) => m === 'GET')).toBe(true);

      const callsAfterCheck = fetchMock.mock.calls.length;

      // Reading stored capabilities must NOT trigger new Spotify requests.
      const cachedRes = await app.inject({
        method: 'GET',
        url: '/capabilities?role=destination',
      });
      expect(cachedRes.statusCode).toBe(200);
      const dstBody = cachedRes.json();
      expect(dstBody.summary.notYetTested).toBeGreaterThan(0);
      expect(dstBody.summary.unsupported).toBeGreaterThan(0);
      expect(fetchMock.mock.calls.length).toBe(callsAfterCheck);
    } finally {
      await app.close();
    }
  });
});
