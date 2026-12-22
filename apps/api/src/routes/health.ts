import type { FastifyInstance } from 'fastify';
import type { AppEnv } from '../config/env.js';
import { isSpotifyConfigured } from '../config/env.js';

export function registerHealthRoutes(
  app: FastifyInstance,
  env: AppEnv,
): void {
  app.get('/health', async () => {
    return {
      status: 'ok',
      service: 'spotify-migrator-api',
      timestamp: new Date().toISOString(),
      config: {
        spotifyConfigured: isSpotifyConfigured(env),
        encryptionKeyConfigured: Boolean(env.TOKEN_ENCRYPTION_KEY),
      },
    };
  });
}
