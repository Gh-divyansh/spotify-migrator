import {
  connectDatabase,
  createPrismaClient,
  disconnectDatabase,
} from '@spotify-migrator/database';
import { loadEnv } from './config/env.js';
import { buildApp } from './app.js';

async function main(): Promise<void> {
  const env = loadEnv(process.env);
  const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL });
  await connectDatabase(prisma);

  const app = await buildApp(env, { prisma });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Shutting down API server');
    await app.close();
    await disconnectDatabase(prisma);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({
    host: env.API_HOST,
    port: env.API_PORT,
  });
}

main().catch((error: unknown) => {
  console.error('Failed to start API server:', error);
  process.exit(1);
});
