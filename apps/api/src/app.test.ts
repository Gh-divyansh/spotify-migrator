import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';

describe('API bootstrap', () => {
  it('responds with ok status on GET /health without leaking secrets', async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      SPOTIFY_CLIENT_ID: 'test-client-id',
      SPOTIFY_CLIENT_SECRET: 'super-secret-value',
      TOKEN_ENCRYPTION_KEY: '0'.repeat(64),
    });

    const app = await buildApp(env);
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/health',
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.status).toBe('ok');
      expect(body.service).toBe('spotify-migrator-api');
      expect(body.config).toEqual({
        spotifyConfigured: true,
        encryptionKeyConfigured: true,
      });
      expect(response.body).not.toContain('super-secret-value');
      expect(response.body).not.toContain('test-client-id');
    } finally {
      await app.close();
    }
  });

  it('rejects malformed TOKEN_ENCRYPTION_KEY values', () => {
    expect(() =>
      loadEnv({
        NODE_ENV: 'test',
        TOKEN_ENCRYPTION_KEY: 'too-short',
      }),
    ).toThrow(/TOKEN_ENCRYPTION_KEY/);
  });

  it('restricts CORS to APP_BASE_URL', async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      APP_BASE_URL: 'http://localhost:3000',
    });

    const app = await buildApp(env);
    try {
      const allowed = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { origin: 'http://localhost:3000' },
      });
      expect(allowed.headers['access-control-allow-origin']).toBe(
        'http://localhost:3000',
      );

      const disallowed = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { origin: 'https://evil.example.com' },
      });
      expect(disallowed.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});
