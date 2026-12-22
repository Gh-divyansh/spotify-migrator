import {
  getAccountByRole,
  listCapabilities,
  upsertAccountCapabilities,
  type AccountRole,
  type ApiCapability,
  type PrismaClient,
} from '@spotify-migrator/database';
import {
  CAPABILITY_REGISTRY,
  probeAccountCapabilities,
  type CapabilityStatus,
} from '@spotify-migrator/spotify';
import type { AuthService } from './auth.js';

export interface CapabilitySummary {
  total: number;
  supported: number;
  unsupported: number;
  permissionDenied: number;
  restrictedByTier: number;
  notYetTested: number;
  temporarilyUnavailable: number;
}

export interface CapabilitiesResponse {
  capabilities: ApiCapability[];
  summary: CapabilitySummary;
}

function summarize(rows: ApiCapability[]): CapabilitySummary {
  const counts: Record<CapabilityStatus, number> = {
    SUPPORTED: 0,
    UNSUPPORTED: 0,
    PERMISSION_DENIED: 0,
    RESTRICTED_BY_TIER: 0,
    NOT_YET_TESTED: 0,
    TEMPORARILY_UNAVAILABLE: 0,
  };
  for (const row of rows) {
    counts[row.status] += 1;
  }

  return {
    total: rows.length,
    supported: counts.SUPPORTED,
    unsupported: counts.UNSUPPORTED,
    permissionDenied: counts.PERMISSION_DENIED,
    restrictedByTier: counts.RESTRICTED_BY_TIER,
    notYetTested: counts.NOT_YET_TESTED,
    temporarilyUnavailable: counts.TEMPORARILY_UNAVAILABLE,
  };
}

export class CapabilityService {
  private readonly prisma: PrismaClient;
  private readonly authService: AuthService;

  constructor(options: { prisma: PrismaClient; authService: AuthService }) {
    this.prisma = options.prisma;
    this.authService = options.authService;
  }

  async getCapabilities(role?: AccountRole): Promise<CapabilitiesResponse> {
    const capabilities = await listCapabilities(this.prisma, role);
    return { capabilities, summary: summarize(capabilities) };
  }

  async checkCapabilities(role?: AccountRole): Promise<CapabilitiesResponse> {
    const roles: AccountRole[] = role ? [role] : ['SOURCE', 'DESTINATION'];

    for (const currentRole of roles) {
      const account = await getAccountByRole(this.prisma, currentRole);
      if (!account || !account.isConnected || !account.hasCredential) {
        const untested = CAPABILITY_REGISTRY.filter((def) =>
          def.roles.includes(currentRole),
        ).map((def) => ({
          capabilityKey: def.key,
          endpoint: def.endpoint,
          httpMethod: def.httpMethod,
          requiredScope: def.requiredScope,
          status:
            def.probeMode === 'UNSUPPORTED'
              ? ('UNSUPPORTED' as const)
              : ('NOT_YET_TESTED' as const),
          httpStatus: null,
          details:
            def.probeMode === 'UNSUPPORTED'
              ? (def.notes ?? 'Unsupported by Spotify Web API.')
              : `${currentRole} account is not connected.`,
          testedAt: null,
        }));

        await upsertAccountCapabilities(
          this.prisma,
          account?.id ?? null,
          currentRole,
          untested,
        );
        continue;
      }

      const client = this.authService.createSpotifyClient(currentRole);
      const probed = await probeAccountCapabilities({
        role: currentRole,
        grantedScope: account.grantedScope,
        client,
      });

      await upsertAccountCapabilities(
        this.prisma,
        account.id,
        currentRole,
        probed.map((item) => ({
          capabilityKey: item.capabilityKey,
          endpoint: item.endpoint,
          httpMethod: item.httpMethod,
          requiredScope: item.requiredScope,
          status: item.status,
          httpStatus: item.httpStatus,
          details: item.details,
          testedAt: item.testedAt,
        })),
      );
    }

    return this.getCapabilities(role);
  }
}
