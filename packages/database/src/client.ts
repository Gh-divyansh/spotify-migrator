import { PrismaClient } from '@prisma/client';

export interface CreatePrismaClientOptions {
  databaseUrl?: string;
}

export interface DatabaseHealth {
  ok: boolean;
  latencyMs: number;
  foreignKeysEnabled: boolean;
  journalMode: string | null;
  error?: string;
}

let sharedClient: PrismaClient | undefined;

function withSqliteConnectionLimit(databaseUrl: string): string {
  if (!databaseUrl.startsWith('file:') || databaseUrl.includes('connection_limit=')) {
    return databaseUrl;
  }
  return databaseUrl.includes('?')
    ? `${databaseUrl}&connection_limit=1`
    : `${databaseUrl}?connection_limit=1`;
}

export function createPrismaClient(
  options: CreatePrismaClientOptions = {},
): PrismaClient {
  return new PrismaClient({
    datasources: options.databaseUrl
      ? { db: { url: withSqliteConnectionLimit(options.databaseUrl) } }
      : undefined,
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });
}

export function getPrismaClient(
  options: CreatePrismaClientOptions = {},
): PrismaClient {
  if (!sharedClient) {
    sharedClient = createPrismaClient(options);
  }
  return sharedClient;
}

export async function connectDatabase(client: PrismaClient): Promise<void> {
  await client.$connect();
  // Enable WAL mode and a busy timeout so API and worker can share SQLite safely.
  await client.$queryRawUnsafe('PRAGMA foreign_keys = ON;');
  await client.$queryRawUnsafe('PRAGMA journal_mode = WAL;');
  await client.$queryRawUnsafe('PRAGMA busy_timeout = 5000;');
}

export async function disconnectDatabase(
  client: PrismaClient = getPrismaClient(),
): Promise<void> {
  await client.$disconnect();
  if (client === sharedClient) {
    sharedClient = undefined;
  }
}

export async function checkDatabaseHealth(
  client: PrismaClient,
): Promise<DatabaseHealth> {
  const startedAt = Date.now();
  try {
    await client.$queryRawUnsafe('SELECT 1;');
    const fkRows = await client.$queryRawUnsafe<Array<{ foreign_keys: bigint | number }>>(
      'PRAGMA foreign_keys;',
    );
    const modeRows = await client.$queryRawUnsafe<Array<{ journal_mode: string }>>(
      'PRAGMA journal_mode;',
    );

    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      foreignKeysEnabled: Number(fkRows[0]?.foreign_keys ?? 0) === 1,
      journalMode: modeRows[0]?.journal_mode ?? null,
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      foreignKeysEnabled: false,
      journalMode: null,
      error: error instanceof Error ? error.message : 'Unknown database error',
    };
  }
}
