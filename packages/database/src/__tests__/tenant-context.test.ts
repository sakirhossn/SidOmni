import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { assertValidOrgId, runInTenantTransaction } from '../tenant-context';

describe('Tenant context UUID validation and transaction scoping', () => {
  it('accepts valid UUIDs and rejects SQL-injection or malformed org IDs', () => {
    const valid = '123e4567-e89b-12d3-a456-426614174000';
    expect(assertValidOrgId(valid)).toBe(valid);
    expect(() => assertValidOrgId("'; DROP TABLE organizations; --")).toThrow();
    expect(() => assertValidOrgId('')).toThrow();
    expect(() => assertValidOrgId('not-a-uuid')).toThrow();
  });

  it('executes set_config inside $transaction before running callback', async () => {
    const executeRaw = vi.fn().mockResolvedValue(1);
    const mockTx = { $executeRaw: executeRaw };
    const mockPrisma = {
      $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(mockTx)),
    } as unknown as PrismaClient;

    const orgId = '123e4567-e89b-12d3-a456-426614174000';
    const res = await runInTenantTransaction(mockPrisma, orgId, () => Promise.resolve('ok'));

    expect(res).toBe('ok');
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });
});
