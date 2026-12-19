import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../../security/auth.guard';
import { ChannelsService } from '../channels/channels.service';
import { AdminController } from '../admin/admin.controller';

function makeAuth(role: AuthContext['role'] = 'ORG_OWNER'): AuthContext {
  return {
    userId: '11111111-1111-4111-8111-111111111111',
    email: 'owner@sidomni.in',
    organizationId: '22222222-2222-4222-8222-222222222222',
    role,
    permissions: [],
    aal: 'aal2',
    sessionId: '33333333-3333-4333-8333-333333333333',
    providerSessionId: 'prov-session-1',
    accessToken: 'test-access-token',
    stepUpVerifiedAt: new Date(),
  };
}

describe('Phase 10.3 Regression Tests — Dead-Letter Preflight & Admin MFA Status', () => {
  it('blocks retryDeadLetterJob for FILE_BASED Meesho accounts', async () => {
    const prisma = {
      runInTenant: vi.fn().mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          channelSyncJob: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'job-meesho-1',
              status: 'DEAD_LETTER',
              jobType: 'ORDER_PULL',
              account: {
                id: 'acc-meesho-1',
                organizationId: '22222222-2222-4222-8222-222222222222',
                platform: 'MEESHO',
                status: 'FILE_BASED',
                integrationMode: 'FILE_BASED',
                encryptedCredentialsJson: null,
                defaultLocationId: null,
              },
            }),
            update: vi.fn(),
          },
        }),
      ),
    } as unknown as ConstructorParameters<typeof ChannelsService>[0];

    const svc = new ChannelsService(prisma);
    await expect(svc.retryDeadLetterJob(makeAuth('OPS_MANAGER'), 'job-meesho-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('blocks retryDeadLetterJob when API account is missing encrypted credentials', async () => {
    const prisma = {
      runInTenant: vi.fn().mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          channelSyncJob: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'job-amz-1',
              status: 'DEAD_LETTER',
              jobType: 'ORDER_PULL',
              account: {
                id: 'acc-amz-1',
                organizationId: '22222222-2222-4222-8222-222222222222',
                platform: 'AMAZON',
                status: 'API_ACCESS_PENDING',
                integrationMode: 'API',
                encryptedCredentialsJson: null,
                defaultLocationId: null,
              },
            }),
            update: vi.fn(),
          },
        }),
      ),
    } as unknown as ConstructorParameters<typeof ChannelsService>[0];

    const svc = new ChannelsService(prisma);
    await expect(svc.retryDeadLetterJob(makeAuth('OPS_MANAGER'), 'job-amz-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('reports accurate MFA enrollment, session AAL2, and step-up freshness in AdminController.listUsers', async () => {
    const now = new Date();
    const prisma = {
      runInTenant: vi.fn().mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          orgMembership: {
            findMany: vi.fn().mockResolvedValue([
              {
                id: 'mem-1',
                userId: '11111111-1111-4111-8111-111111111111',
                isActive: true,
                locationScope: 'ALL_LOCATIONS',
                createdAt: now,
                user: {
                  id: '11111111-1111-4111-8111-111111111111',
                  email: 'owner@sidomni.in',
                  fullName: 'Owner',
                  mfaEnrolled: false,
                  isActive: true,
                },
                role: { code: 'ORG_OWNER', name: 'Organization Owner', requiresMfa: true },
              },
            ]),
          },
          userLocationAccess: { findMany: vi.fn().mockResolvedValue([]) },
          userSession: {
            findMany: vi.fn().mockResolvedValue([
              {
                userId: '11111111-1111-4111-8111-111111111111',
                status: 'ACTIVE',
                aal: 'aal2',
                stepUpVerifiedAt: now,
                expiresAt: new Date(now.getTime() + 3600_000),
                lastActivityAt: now,
              },
            ]),
          },
        }),
      ),
    } as unknown as ConstructorParameters<typeof AdminController>[0];

    const ctrl = new AdminController(prisma);
    const req = { auth: makeAuth('ORG_OWNER') } as unknown as Parameters<AdminController['listUsers']>[0];
    const rows = (await ctrl.listUsers(req)) as Array<{
      mfaEnrolled: boolean;
      sessionAssuranceLevel: string | null;
      stepUpFresh: boolean;
      invitationStatus: string;
    }>;

    expect(rows).toHaveLength(1);
    expect(rows[0]?.mfaEnrolled).toBe(true);
    expect(rows[0]?.sessionAssuranceLevel).toBe('aal2');
    expect(rows[0]?.stepUpFresh).toBe(true);
    expect(rows[0]?.invitationStatus).toBe('ACTIVE');
  });
});
