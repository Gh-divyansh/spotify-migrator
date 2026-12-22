import type {
  AccountRole,
  ApiCapability,
  CapabilityStatus,
  PrismaClient,
} from '@prisma/client';
import type { DbClient } from '../transactions.js';
import { withTransaction } from '../transactions.js';

export interface UpsertCapabilityInput {
  capabilityKey: string;
  endpoint: string;
  httpMethod: string;
  requiredScope?: string | null;
  status: CapabilityStatus;
  httpStatus?: number | null;
  details?: string | null;
  testedAt?: Date | null;
}

export async function upsertAccountCapabilities(
  prisma: PrismaClient,
  accountId: string | null,
  accountRole: AccountRole,
  capabilities: UpsertCapabilityInput[],
): Promise<ApiCapability[]> {
  return withTransaction(prisma, async (tx) => {
    const saved: ApiCapability[] = [];
    for (const cap of capabilities) {
      const row = await tx.apiCapability.upsert({
        where: {
          accountRole_capabilityKey: {
            accountRole,
            capabilityKey: cap.capabilityKey,
          },
        },
        create: {
          accountId,
          accountRole,
          capabilityKey: cap.capabilityKey,
          endpoint: cap.endpoint,
          httpMethod: cap.httpMethod,
          requiredScope: cap.requiredScope ?? null,
          status: cap.status,
          httpStatus: cap.httpStatus ?? null,
          details: cap.details ?? null,
          testedAt: cap.testedAt ?? new Date(),
        },
        update: {
          accountId,
          endpoint: cap.endpoint,
          httpMethod: cap.httpMethod,
          requiredScope: cap.requiredScope ?? null,
          status: cap.status,
          httpStatus: cap.httpStatus ?? null,
          details: cap.details ?? null,
          testedAt: cap.testedAt ?? new Date(),
        },
      });
      saved.push(row);
    }
    return saved;
  });
}

export async function listCapabilities(
  db: DbClient,
  role?: AccountRole,
): Promise<ApiCapability[]> {
  return db.apiCapability.findMany({
    where: role ? { accountRole: role } : undefined,
    orderBy: [{ accountRole: 'asc' }, { capabilityKey: 'asc' }],
  });
}
