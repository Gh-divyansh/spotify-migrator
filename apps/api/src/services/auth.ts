import {
  disconnectAccount,
  getAccountByRole,
  getEncryptedCredentialByRole,
  listAccounts,
  upsertAccount,
  upsertEncryptedCredential,
  withTransaction,
  type AccountRole,
  type PrismaClient,
  type PublicSpotifyAccount,
} from '@spotify-migrator/database';
import {
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  generateCodeChallenge,
  generateCodeVerifier,
  generateOAuthState,
  OAuthError,
  refreshAccessToken,
  SpotifyApiError,
  SpotifyClient,
  type FetchLike,
} from '@spotify-migrator/spotify';
import type { AppEnv } from '../config/env.js';
import { decryptSecret, encryptSecret } from './crypto.js';
import { OAuthStateStore } from './oauth-state.js';

const TOKEN_REFRESH_BUFFER_MS = 60_000;

export class AuthServiceError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = 'AuthServiceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface AuthServiceOptions {
  env: AppEnv;
  prisma: PrismaClient;
  stateStore?: OAuthStateStore;
  fetchFn?: FetchLike;
  nowFn?: () => number;
}

export class AuthService {
  private readonly env: AppEnv;
  private readonly prisma: PrismaClient;
  private readonly stateStore: OAuthStateStore;
  private readonly fetchFn?: FetchLike;
  private readonly nowFn: () => number;
  private readonly refreshInFlight = new Map<AccountRole, Promise<string>>();

  constructor(options: AuthServiceOptions) {
    this.env = options.env;
    this.prisma = options.prisma;
    this.stateStore = options.stateStore ?? new OAuthStateStore();
    this.fetchFn = options.fetchFn;
    this.nowFn = options.nowFn ?? Date.now;
  }

  startAuthorization(role: AccountRole): { authorizationUrl: string; role: AccountRole } {
    const clientId = this.requireClientId();
    this.requireEncryptionKey();

    const state = generateOAuthState();
    const codeVerifier = generateCodeVerifier();
    const codeChallenge = generateCodeChallenge(codeVerifier);

    this.stateStore.set(state, role, codeVerifier);

    const authorizationUrl = buildAuthorizationUrl({
      clientId,
      redirectUri: this.env.SPOTIFY_REDIRECT_URI,
      state,
      codeChallenge,
      showDialog: true,
    });

    return { authorizationUrl, role };
  }

  async completeCallback(input: {
    code?: string;
    state?: string;
    error?: string;
  }): Promise<PublicSpotifyAccount> {
    if (!input.state) {
      throw new AuthServiceError('Missing OAuth state parameter.', 400, 'missing_state');
    }

    const pending = this.stateStore.consume(input.state);
    if (!pending) {
      throw new AuthServiceError(
        'Invalid or expired OAuth state parameter.',
        400,
        'invalid_state',
      );
    }

    if (input.error) {
      throw new AuthServiceError(
        `Spotify authorization was denied (${input.error}).`,
        400,
        'authorization_denied',
      );
    }

    if (!input.code) {
      throw new AuthServiceError(
        'Missing Spotify authorization code.',
        400,
        'missing_code',
      );
    }

    const clientId = this.requireClientId();
    const encryptionKey = this.requireEncryptionKey();

    let tokenResponse;
    try {
      tokenResponse = await exchangeAuthorizationCode({
        clientId,
        code: input.code,
        redirectUri: this.env.SPOTIFY_REDIRECT_URI,
        codeVerifier: pending.codeVerifier,
        fetchFn: this.fetchFn,
      });
    } catch (error) {
      if (error instanceof OAuthError) {
        throw new AuthServiceError(
          'Failed to exchange Spotify authorization code.',
          error.status >= 400 && error.status < 500 ? 400 : 502,
          error.code,
        );
      }
      throw error;
    }

    const tempClient = new SpotifyClient({
      getAccessToken: async () => tokenResponse.access_token,
      fetchFn: this.fetchFn,
      maxRetries: 1,
    });

    let profile;
    try {
      profile = await tempClient.getCurrentUserProfile();
    } catch (error) {
      if (error instanceof SpotifyApiError) {
        throw new AuthServiceError(
          'Failed to verify connected Spotify account identity.',
          error.status === 403 ? 403 : 502,
          error.category.toLowerCase(),
        );
      }
      throw error;
    }

    const oppositeRole: AccountRole =
      pending.role === 'SOURCE' ? 'DESTINATION' : 'SOURCE';
    const oppositeAccount = await getAccountByRole(this.prisma, oppositeRole);
    if (
      oppositeAccount?.isConnected &&
      oppositeAccount.spotifyUserId === profile.id
    ) {
      throw new AuthServiceError(
        `This Spotify account is already connected as ${oppositeRole}. Connect a different account for ${pending.role}.`,
        409,
        'duplicate_account_role',
      );
    }

    const now = new Date(this.nowFn());
    const expiresAt = new Date(now.getTime() + tokenResponse.expires_in * 1000);
    const encryptedAccessToken = encryptSecret(
      tokenResponse.access_token,
      encryptionKey,
    );
    const encryptedRefreshToken = tokenResponse.refresh_token
      ? encryptSecret(tokenResponse.refresh_token, encryptionKey)
      : null;

    const savedAccount = await withTransaction(this.prisma, async (tx) => {
      // If the same Spotify user was previously bound to the opposite disconnected slot, clear it safely?
      // Better: enforce distinctness explicitly with 409 if another row already owns this spotifyUserId.
      const existingBySpotifyId = await tx.spotifyAccount.findUnique({
        where: { spotifyUserId: profile.id },
        select: { role: true },
      });
      if (existingBySpotifyId && existingBySpotifyId.role !== pending.role) {
        throw new AuthServiceError(
          `This Spotify account is already recorded under ${existingBySpotifyId.role}.`,
          409,
          'spotify_account_conflict',
        );
      }

      const account = await upsertAccount(tx, {
        role: pending.role,
        spotifyUserId: profile.id,
        displayName: profile.display_name ?? null,
        country: profile.country ?? null,
        product: profile.product ?? null,
        profileImageUrl: profile.images?.[0]?.url ?? null,
        externalUrl: profile.external_urls?.spotify ?? null,
        isConnected: true,
        lastVerifiedAt: now,
      });

      await upsertEncryptedCredential(tx, {
        accountId: account.id,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenType: tokenResponse.token_type,
        scope: tokenResponse.scope ?? '',
        expiresAt,
        lastRefreshedAt: now,
      });

      return getAccountByRole(tx, pending.role);
    });

    if (!savedAccount) {
      throw new AuthServiceError(
        'Failed to persist connected Spotify account.',
        500,
        'persistence_error',
      );
    }

    return savedAccount;
  }

  async getValidAccessToken(
    role: AccountRole,
    options: { forceRefresh?: boolean } = {},
  ): Promise<string> {
    const encryptionKey = this.requireEncryptionKey();
    const credential = await getEncryptedCredentialByRole(this.prisma, role);
    if (!credential) {
      throw new AuthServiceError(
        `No connected Spotify credential found for ${role}.`,
        404,
        'account_not_connected',
      );
    }

    const expiresMs = credential.expiresAt.getTime();
    const needsRefresh =
      options.forceRefresh === true ||
      expiresMs - TOKEN_REFRESH_BUFFER_MS <= this.nowFn();

    if (!needsRefresh) {
      return decryptSecret(credential.encryptedAccessToken, encryptionKey);
    }

    const existingRefresh = this.refreshInFlight.get(role);
    if (existingRefresh) {
      return existingRefresh;
    }

    const refreshPromise = this.performTokenRefresh(
      role,
      credential.accountId,
      credential.encryptedRefreshToken,
      credential.scope,
      encryptionKey,
    ).finally(() => {
      this.refreshInFlight.delete(role);
    });

    this.refreshInFlight.set(role, refreshPromise);
    return refreshPromise;
  }

  createSpotifyClient(role: AccountRole): SpotifyClient {
    return new SpotifyClient({
      getAccessToken: () => this.getValidAccessToken(role),
      onUnauthorized: async () => {
        try {
          return await this.getValidAccessToken(role, { forceRefresh: true });
        } catch {
          return null;
        }
      },
      fetchFn: this.fetchFn,
    });
  }

  async listConnectedAccounts(): Promise<PublicSpotifyAccount[]> {
    return listAccounts(this.prisma);
  }

  async disconnect(role: AccountRole): Promise<boolean> {
    return disconnectAccount(this.prisma, role);
  }

  private async performTokenRefresh(
    role: AccountRole,
    accountId: string,
    encryptedRefreshToken: string | null,
    existingScope: string,
    encryptionKey: string,
  ): Promise<string> {
    if (!encryptedRefreshToken) {
      throw new AuthServiceError(
        `Stored credential for ${role} has expired and has no refresh token.`,
        401,
        'missing_refresh_token',
      );
    }

    const clientId = this.requireClientId();
    const refreshToken = decryptSecret(encryptedRefreshToken, encryptionKey);

    let refreshed;
    try {
      refreshed = await refreshAccessToken({
        clientId,
        refreshToken,
        fetchFn: this.fetchFn,
      });
    } catch (error) {
      if (error instanceof OAuthError) {
        throw new AuthServiceError(
          `Failed to refresh Spotify token for ${role}. Please reconnect.`,
          401,
          error.code,
        );
      }
      throw error;
    }

    const now = new Date(this.nowFn());
    const expiresAt = new Date(now.getTime() + refreshed.expires_in * 1000);

    await upsertEncryptedCredential(this.prisma, {
      accountId,
      encryptedAccessToken: encryptSecret(refreshed.access_token, encryptionKey),
      encryptedRefreshToken: refreshed.refresh_token
        ? encryptSecret(refreshed.refresh_token, encryptionKey)
        : encryptedRefreshToken,
      tokenType: refreshed.token_type,
      scope: refreshed.scope && refreshed.scope.length > 0 ? refreshed.scope : existingScope,
      expiresAt,
      lastRefreshedAt: now,
    });

    return refreshed.access_token;
  }

  private requireClientId(): string {
    if (!this.env.SPOTIFY_CLIENT_ID) {
      throw new AuthServiceError(
        'SPOTIFY_CLIENT_ID is not configured on the server.',
        503,
        'spotify_not_configured',
      );
    }
    return this.env.SPOTIFY_CLIENT_ID;
  }

  private requireEncryptionKey(): string {
    if (!this.env.TOKEN_ENCRYPTION_KEY) {
      throw new AuthServiceError(
        'TOKEN_ENCRYPTION_KEY is not configured on the server.',
        503,
        'encryption_key_missing',
      );
    }
    return this.env.TOKEN_ENCRYPTION_KEY;
  }
}
