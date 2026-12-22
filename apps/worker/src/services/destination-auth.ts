import {
  decryptSecret,
  encryptSecret,
  getEncryptedCredentialByRole,
  upsertEncryptedCredential,
  type PrismaClient,
} from '@spotify-migrator/database';
import {
  refreshAccessToken,
  SpotifyClient,
  type FetchLike,
} from '@spotify-migrator/spotify';

const REFRESH_BUFFER_MS = 60_000;

export function createDestinationSpotifyClient(options: {
  prisma: PrismaClient;
  clientId: string;
  encryptionKey: string;
  fetchFn?: FetchLike;
  nowFn?: () => number;
}): SpotifyClient {
  const nowFn = options.nowFn ?? Date.now;

  const getValidToken = async (forceRefresh = false): Promise<string> => {
    const credential = await getEncryptedCredentialByRole(
      options.prisma,
      'DESTINATION',
    );
    if (!credential) {
      throw new Error('DESTINATION Spotify account is not connected.');
    }

    const needsRefresh =
      forceRefresh ||
      credential.expiresAt.getTime() - REFRESH_BUFFER_MS <= nowFn();

    if (!needsRefresh) {
      return decryptSecret(
        credential.encryptedAccessToken,
        options.encryptionKey,
      );
    }

    if (!credential.encryptedRefreshToken) {
      throw new Error(
        'DESTINATION credential expired and has no refresh token.',
      );
    }

    const refreshToken = decryptSecret(
      credential.encryptedRefreshToken,
      options.encryptionKey,
    );
    const refreshed = await refreshAccessToken({
      clientId: options.clientId,
      refreshToken,
      fetchFn: options.fetchFn,
    });

    const now = new Date(nowFn());
    await upsertEncryptedCredential(options.prisma, {
      accountId: credential.accountId,
      encryptedAccessToken: encryptSecret(
        refreshed.access_token,
        options.encryptionKey,
      ),
      encryptedRefreshToken: refreshed.refresh_token
        ? encryptSecret(refreshed.refresh_token, options.encryptionKey)
        : credential.encryptedRefreshToken,
      tokenType: refreshed.token_type,
      scope:
        refreshed.scope && refreshed.scope.length > 0
          ? refreshed.scope
          : credential.scope,
      expiresAt: new Date(now.getTime() + refreshed.expires_in * 1000),
      lastRefreshedAt: now,
    });

    return refreshed.access_token;
  };

  return new SpotifyClient({
    getAccessToken: () => getValidToken(false),
    onUnauthorized: async () => {
      try {
        return await getValidToken(true);
      } catch {
        return null;
      }
    },
    fetchFn: options.fetchFn,
  });
}
