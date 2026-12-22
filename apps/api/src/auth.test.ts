import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  connectDatabase,
  createPrismaClient,
  disconnectDatabase,
  getEncryptedCredentialByRole,
  type PrismaClient,
} from '@spotify-migrator/database';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { AuthService } from './services/auth.js';
import { decryptSecret, encryptSecret } from './services/crypto.js';
import { OAuthStateStore } from './services/oauth-state.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const migrationSqlPath = path.resolve(
  testDir,
  '../../../packages/database/prisma/migrations/20261219064834_init/migration.sql',
);
const TEST_KEY = 'a'.repeat(64);
const ALT_KEY = 'b'.repeat(64);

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

describe('credential encryption and OAuth state store', () => {
  it('encrypts and decrypts with AES-256-GCM using unique IVs', () => {
    const c1 = encryptSecret('secret-token-value', TEST_KEY);
    const c2 = encryptSecret('secret-token-value', TEST_KEY);

    expect(c1).not.toBe(c2);
    expect(c1).not.toContain('secret-token-value');
    expect(decryptSecret(c1, TEST_KEY)).toBe('secret-token-value');
    expect(decryptSecret(c2, TEST_KEY)).toBe('secret-token-value');

    const parts = c1.split(':');
    const tamperedCipher = Buffer.from(parts[3]!, 'base64');
    tamperedCipher[0] = (tamperedCipher[0] ?? 0) ^ 0xff;
    const tampered = [parts[0], parts[1], parts[2], tamperedCipher.toString('base64')].join(':');

    expect(() => decryptSecret(c1, ALT_KEY)).toThrow();
    expect(() => decryptSecret(tampered, TEST_KEY)).toThrow();
    expect(() => decryptSecret('malformed', TEST_KEY)).toThrow();
  });

  it('enforces single-use and TTL expiry for CSRF state entries', () => {
    let now = 1_000;
    const store = new OAuthStateStore({ ttlMs: 5_000, nowFn: () => now });

    store.set('state-1', 'SOURCE', 'verifier-1');
    expect(store.consume('wrong-state')).toBeNull();
    expect(store.consume('state-1')?.role).toBe('SOURCE');
    expect(store.consume('state-1')).toBeNull(); // replay blocked

    store.set('state-2', 'DESTINATION', 'verifier-2');
    now += 6_000;
    expect(store.consume('state-2')).toBeNull(); // expired
  });
});

describe('OAuth and account API routes', () => {
  let tempDir: string;
  let prisma: PrismaClient;
  let nowMs = 1_700_000_000_000;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'spotify-migrator-auth-test-'));
    const dbPath = path.join(tempDir, 'auth-test.db');
    prisma = createPrismaClient({ databaseUrl: `file:${dbPath}` });
    await connectDatabase(prisma);
    await applyInitialMigration(prisma);
  });

  afterAll(async () => {
    await disconnectDatabase(prisma);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('connects distinct SOURCE and DESTINATION accounts, encrypts tokens, auto-refreshes, and disconnects cleanly', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const urlStr = String(url);
      if (urlStr === 'https://accounts.spotify.com/api/token') {
        const body = new URLSearchParams(String(init?.body));
        const grantType = body.get('grant_type');
        if (grantType === 'authorization_code') {
          const code = body.get('code');
          return new Response(
            JSON.stringify({
              access_token: `plaintext-access-${code}`,
              refresh_token: `plaintext-refresh-${code}`,
              token_type: 'Bearer',
              scope: 'user-read-private playlist-read-private',
              expires_in: 3600,
            }),
            { status: 200 },
          );
        }
        if (grantType === 'refresh_token') {
          return new Response(
            JSON.stringify({
              access_token: 'plaintext-access-refreshed',
              token_type: 'Bearer',
              scope: 'user-read-private playlist-read-private',
              expires_in: 3600,
            }),
            { status: 200 },
          );
        }
      }

      if (urlStr === 'https://api.spotify.com/v1/me') {
        const auth = (init?.headers as Record<string, string>).Authorization;
        const userId =
          auth === 'Bearer plaintext-access-code-dst'
            ? 'spotify-user-dst'
            : 'spotify-user-src';
        return new Response(
          JSON.stringify({
            id: userId,
            display_name: userId === 'spotify-user-dst' ? 'New Account' : 'Old Account',
            country: 'US',
            product: 'premium',
            images: [{ url: 'https://i.scdn.co/image/test', height: 64, width: 64 }],
          }),
          { status: 200 },
        );
      }

      return new Response('Not found', { status: 404 });
    });

    const env = loadEnv({
      NODE_ENV: 'test',
      SPOTIFY_CLIENT_ID: 'client-id-test',
      SPOTIFY_CLIENT_SECRET: 'client-secret-test',
      SPOTIFY_REDIRECT_URI: 'http://127.0.0.1:4000/auth/spotify/callback',
      TOKEN_ENCRYPTION_KEY: TEST_KEY,
      APP_BASE_URL: 'http://localhost:3000',
    });

    const authService = new AuthService({
      env,
      prisma,
      fetchFn: fetchMock,
      nowFn: () => nowMs,
    });
    const app = await buildApp(env, { prisma, authService });

    try {
      // 1. Start SOURCE OAuth
      const startSource = await app.inject({
        method: 'GET',
        url: '/auth/spotify/connect?role=source&format=json',
      });
      expect(startSource.statusCode).toBe(200);
      const sourceAuthUrl = new URL(startSource.json().authorizationUrl);
      const sourceState = sourceAuthUrl.searchParams.get('state')!;
      expect(sourceAuthUrl.searchParams.get('code_challenge_method')).toBe('S256');

      // 2. Reject invalid CSRF state
      const badCallback = await app.inject({
        method: 'GET',
        url: '/auth/spotify/callback?code=code-src&state=invalid-state&format=json',
      });
      expect(badCallback.statusCode).toBe(400);
      expect(badCallback.json().error).toBe('invalid_state');

      // 3. Complete SOURCE callback
      const srcCallback = await app.inject({
        method: 'GET',
        url: `/auth/spotify/callback?code=code-src&state=${encodeURIComponent(sourceState)}&format=json`,
      });
      expect(srcCallback.statusCode).toBe(200);
      expect(srcCallback.json().account.spotifyUserId).toBe('spotify-user-src');
      expect(srcCallback.body).not.toContain('plaintext-access-code-src');
      expect(srcCallback.body).not.toContain('plaintext-refresh-code-src');

      // 4. Verify replay of consumed state fails
      const replay = await app.inject({
        method: 'GET',
        url: `/auth/spotify/callback?code=code-src&state=${encodeURIComponent(sourceState)}&format=json`,
      });
      expect(replay.statusCode).toBe(400);

      // 5. Verify tokens are encrypted at rest in SQLite
      const storedCred = await getEncryptedCredentialByRole(prisma, 'SOURCE');
      expect(storedCred?.encryptedAccessToken).toMatch(/^v1:/);
      expect(storedCred?.encryptedAccessToken).not.toContain(
        'plaintext-access-code-src',
      );
      expect(storedCred?.encryptedRefreshToken).not.toContain(
        'plaintext-refresh-code-src',
      );

      // 6. Attempt connecting same Spotify account as DESTINATION -> 409 conflict
      const startDupDst = await app.inject({
        method: 'GET',
        url: '/auth/spotify/connect?role=destination&format=json',
      });
      const dupState = new URL(startDupDst.json().authorizationUrl).searchParams.get('state')!;
      const dupCallback = await app.inject({
        method: 'GET',
        url: `/auth/spotify/callback?code=code-src-again&state=${encodeURIComponent(dupState)}&format=json`,
      });
      expect(dupCallback.statusCode).toBe(409);
      expect(dupCallback.json().error).toBe('duplicate_account_role');

      // 7. Connect distinct DESTINATION account
      const startDst = await app.inject({
        method: 'GET',
        url: '/auth/spotify/connect?role=destination&format=json',
      });
      const dstState = new URL(startDst.json().authorizationUrl).searchParams.get('state')!;
      const dstCallback = await app.inject({
        method: 'GET',
        url: `/auth/spotify/callback?code=code-dst&state=${encodeURIComponent(dstState)}&format=json`,
      });
      expect(dstCallback.statusCode).toBe(200);
      expect(dstCallback.json().account.spotifyUserId).toBe('spotify-user-dst');

      // 8. List accounts without leaking secrets
      const accountsRes = await app.inject({ method: 'GET', url: '/accounts' });
      expect(accountsRes.statusCode).toBe(200);
      expect(accountsRes.json().accounts).toHaveLength(2);
      expect(accountsRes.body).not.toContain('plaintext-access');
      expect(accountsRes.body).not.toContain('v1:');

      // 9. Advance clock past expiry and verify automatic token refresh
      nowMs += 3_600_000;
      const refreshedToken = await authService.getValidAccessToken('SOURCE');
      expect(refreshedToken).toBe('plaintext-access-refreshed');

      // 10. Disconnect SOURCE and verify credential deletion
      const disconnectRes = await app.inject({
        method: 'DELETE',
        url: '/accounts/source',
      });
      expect(disconnectRes.statusCode).toBe(200);
      expect(disconnectRes.json()).toEqual({ disconnected: true, role: 'SOURCE' });
      expect(await getEncryptedCredentialByRole(prisma, 'SOURCE')).toBeNull();
    } finally {
      await app.close();
    }
  });
});
