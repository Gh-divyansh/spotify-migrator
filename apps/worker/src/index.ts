import {
  connectDatabase,
  createPrismaClient,
  disconnectDatabase,
} from '@spotify-migrator/database';
import { WorkerJobRunner } from './jobs/runner.js';

async function main(): Promise<void> {
  const databaseUrl =
    process.env.DATABASE_URL ?? 'file:../../../data/spotify-migrator.db';
  const clientId = process.env.SPOTIFY_CLIENT_ID?.trim();
  const encryptionKey = process.env.TOKEN_ENCRYPTION_KEY?.trim();
  const pollIntervalMs = Number(process.env.WORKER_POLL_INTERVAL_MS ?? '2000');

  if (!clientId || !encryptionKey) {
    console.warn(
      '[worker] SPOTIFY_CLIENT_ID or TOKEN_ENCRYPTION_KEY is missing; waiting in idle mode until configured.',
    );
  }

  const prisma = createPrismaClient({ databaseUrl });
  await connectDatabase(prisma);

  let runner: WorkerJobRunner | undefined;
  if (clientId && encryptionKey) {
    runner = new WorkerJobRunner({
      prisma,
      clientId,
      encryptionKey,
      pollIntervalMs: Number.isFinite(pollIntervalMs) ? pollIntervalMs : 2_000,
    });
    const recovered = await runner.recoverStaleJobs(true);
    if (recovered > 0) {
      console.log(`[worker] recovered ${recovered} stale in-progress operation(s)`);
    }
    runner.start();
    console.log('[worker] polling database job queue');
  }

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[worker] received ${signal}, shutting down`);
    runner?.stop();
    await disconnectDatabase(prisma);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error: unknown) => {
  console.error('[worker] fatal startup error:', error);
  process.exit(1);
});
