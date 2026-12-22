import type { Prisma, PrismaClient } from '@prisma/client';

export type TransactionClient = Prisma.TransactionClient;
export type DbClient = PrismaClient | TransactionClient;

export interface TransactionOptions {
  maxWait?: number;
  timeout?: number;
}

export async function withTransaction<T>(
  prisma: PrismaClient,
  fn: (tx: TransactionClient) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  return prisma.$transaction(fn, {
    maxWait: options.maxWait ?? 5_000,
    timeout: options.timeout ?? 15_000,
  });
}
