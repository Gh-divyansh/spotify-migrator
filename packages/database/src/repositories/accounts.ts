import type { AccountRole, PrismaClient } from '@prisma/client';
import type { DbClient } from '../transactions.js';
import { withTransaction } from '../transactions.js';

export interface PublicSpotifyAccount {
  id: string;
  role: AccountRole;
  spotifyUserId: string;
  displayName: string | null;
  country: string | null;
  product: string | null;
  profileImageUrl: string | null;
  externalUrl: string | null;
  isConnected: boolean;
  lastVerifiedAt: Date | null;
  hasCredential: boolean;
  tokenExpiresAt: Date | null;
  grantedScope: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertAccountInput {
  role: AccountRole;
  spotifyUserId: string;
  displayName?: string | null;
  country?: string | null;
  product?: string | null;
  profileImageUrl?: string | null;
  externalUrl?: string | null;
  isConnected?: boolean;
  lastVerifiedAt?: Date | null;
}

export interface UpsertEncryptedCredentialInput {
  accountId: string;
  encryptedAccessToken: string;
  encryptedRefreshToken?: string | null;
  tokenType?: string;
  scope: string;
  expiresAt: Date;
  encryptionAlgorithm?: string;
  keyVersion?: number;
  lastRefreshedAt?: Date | null;
}

const accountSelect = {
  id: true,
  role: true,
  spotifyUserId: true,
  displayName: true,
  country: true,
  product: true,
  profileImageUrl: true,
  externalUrl: true,
  isConnected: true,
  lastVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
  credential: {
    select: {
      expiresAt: true,
      scope: true,
    },
  },
} as const;

type SelectedAccountRow = {
  id: string;
  role: AccountRole;
  spotifyUserId: string;
  displayName: string | null;
  country: string | null;
  product: string | null;
  profileImageUrl: string | null;
  externalUrl: string | null;
  isConnected: boolean;
  lastVerifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  credential: { expiresAt: Date; scope: string } | null;
};

function toPublicAccount(row: SelectedAccountRow): PublicSpotifyAccount {
  return {
    id: row.id,
    role: row.role,
    spotifyUserId: row.spotifyUserId,
    displayName: row.displayName,
    country: row.country,
    product: row.product,
    profileImageUrl: row.profileImageUrl,
    externalUrl: row.externalUrl,
    isConnected: row.isConnected,
    lastVerifiedAt: row.lastVerifiedAt,
    hasCredential: row.credential !== null,
    tokenExpiresAt: row.credential?.expiresAt ?? null,
    grantedScope: row.credential?.scope ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function upsertAccount(
  db: DbClient,
  input: UpsertAccountInput,
): Promise<PublicSpotifyAccount> {
  const row = await db.spotifyAccount.upsert({
    where: { role: input.role },
    create: {
      role: input.role,
      spotifyUserId: input.spotifyUserId,
      displayName: input.displayName ?? null,
      country: input.country ?? null,
      product: input.product ?? null,
      profileImageUrl: input.profileImageUrl ?? null,
      externalUrl: input.externalUrl ?? null,
      isConnected: input.isConnected ?? true,
      lastVerifiedAt: input.lastVerifiedAt ?? new Date(),
    },
    update: {
      spotifyUserId: input.spotifyUserId,
      displayName: input.displayName ?? null,
      country: input.country ?? null,
      product: input.product ?? null,
      profileImageUrl: input.profileImageUrl ?? null,
      externalUrl: input.externalUrl ?? null,
      isConnected: input.isConnected ?? true,
      lastVerifiedAt: input.lastVerifiedAt ?? new Date(),
    },
    select: accountSelect,
  });

  return toPublicAccount(row);
}

export async function getAccountByRole(
  db: DbClient,
  role: AccountRole,
): Promise<PublicSpotifyAccount | null> {
  const row = await db.spotifyAccount.findUnique({
    where: { role },
    select: accountSelect,
  });
  return row ? toPublicAccount(row) : null;
}

export async function listAccounts(
  db: DbClient,
): Promise<PublicSpotifyAccount[]> {
  const rows = await db.spotifyAccount.findMany({
    select: accountSelect,
    orderBy: { role: 'asc' },
  });
  return rows.map(toPublicAccount);
}

export async function upsertEncryptedCredential(
  db: DbClient,
  input: UpsertEncryptedCredentialInput,
): Promise<{ accountId: string; expiresAt: Date; scope: string }> {
  const saved = await db.oAuthCredential.upsert({
    where: { accountId: input.accountId },
    create: {
      accountId: input.accountId,
      encryptedAccessToken: input.encryptedAccessToken,
      encryptedRefreshToken: input.encryptedRefreshToken ?? null,
      tokenType: input.tokenType ?? 'Bearer',
      scope: input.scope,
      expiresAt: input.expiresAt,
      encryptionAlgorithm: input.encryptionAlgorithm ?? 'aes-256-gcm',
      keyVersion: input.keyVersion ?? 1,
      lastRefreshedAt: input.lastRefreshedAt ?? null,
    },
    update: {
      encryptedAccessToken: input.encryptedAccessToken,
      encryptedRefreshToken: input.encryptedRefreshToken ?? undefined,
      tokenType: input.tokenType ?? 'Bearer',
      scope: input.scope,
      expiresAt: input.expiresAt,
      encryptionAlgorithm: input.encryptionAlgorithm ?? 'aes-256-gcm',
      keyVersion: input.keyVersion ?? 1,
      lastRefreshedAt: input.lastRefreshedAt ?? new Date(),
    },
    select: {
      accountId: true,
      expiresAt: true,
      scope: true,
    },
  });

  return saved;
}

/**
 * Internal server/worker use only. Never expose the returned ciphertext via HTTP APIs or logs.
 */
export async function getEncryptedCredentialByRole(
  db: DbClient,
  role: AccountRole,
) {
  return db.oAuthCredential.findFirst({
    where: { account: { role, isConnected: true } },
    include: {
      account: {
        select: {
          id: true,
          role: true,
          spotifyUserId: true,
          isConnected: true,
        },
      },
    },
  });
}

/**
 * Deletes stored OAuth credentials and marks the account disconnected while
 * keeping historical migration jobs and reports intact.
 */
export async function disconnectAccount(
  prisma: PrismaClient,
  role: AccountRole,
): Promise<boolean> {
  return withTransaction(prisma, async (tx) => {
    const account = await tx.spotifyAccount.findUnique({
      where: { role },
      select: { id: true },
    });
    if (!account) {
      return false;
    }

    await tx.oAuthCredential.deleteMany({
      where: { accountId: account.id },
    });

    await tx.spotifyAccount.update({
      where: { id: account.id },
      data: { isConnected: false },
    });

    return true;
  });
}
