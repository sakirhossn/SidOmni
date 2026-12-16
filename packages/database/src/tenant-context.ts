import type { Prisma, PrismaClient } from '@prisma/client';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertValidOrgId(organizationId: string): string {
  if (!UUID_REGEX.test(organizationId)) {
    throw new Error('Invalid organizationId format for tenant context');
  }
  return organizationId;
}

/**
 * Executes a callback inside an explicit PostgreSQL transaction with
 * transaction-local `app.current_org_id` set via `set_config(..., true)`.
 * Prevents tenant state leakage across pooled connections.
 */
export async function runInTenantTransaction<T>(
  prisma: PrismaClient,
  organizationId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const validOrgId = assertValidOrgId(organizationId);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org_id', ${validOrgId}, true)`;
    return fn(tx);
  });
}
