import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { SettingsService } from '../settings/settings.service';
import type { AuthContext } from '../../security/auth.guard';

function makeAuth(role: AuthContext['role']): AuthContext {
  return {
    userId: '11111111-1111-4111-8111-111111111111',
    email: 'owner@bharatcraft.in',
    organizationId: '34d87181-277f-46af-9188-d05853badedb',
    role,
    permissions: [],
    aal: 'aal2',
    sessionId: '22222222-2222-4222-8222-222222222222',
    providerSessionId: '33333333-3333-4333-8333-333333333333',
    accessToken: 'test-token',
    stepUpVerifiedAt: new Date(),
  };
}

describe('SettingsService (Phase 10.2)', () => {
  it('blocks updateSettings for roles without org:settings:update permission', async () => {
    const prisma = { runInTenant: vi.fn() } as unknown as ConstructorParameters<typeof SettingsService>[0];
    const svc = new SettingsService(prisma);

    await expect(
      svc.updateSettings(makeAuth('WAREHOUSE_STAFF'), { invoicePrefix: 'BCR' }, 'corr-1'),
    ).rejects.toThrow(ForbiddenException);
    expect((prisma as unknown as { runInTenant: ReturnType<typeof vi.fn> }).runInTenant).not.toHaveBeenCalled();
  });

  it('persists organization settings and writes an immutable audit log for ORG_OWNER', async () => {
    const auditCreate = vi.fn().mockResolvedValue({});
    const settingsUpdate = vi.fn().mockResolvedValue({
      id: 'set-1',
      organizationId: '34d87181-277f-46af-9188-d05853badedb',
      gstin: '29AABCB1234F1Z5',
      invoicePrefix: 'BCR',
      reservationExpiryHours: 12,
    });
    const orgUpdate = vi.fn().mockResolvedValue({
      id: '34d87181-277f-46af-9188-d05853badedb',
      name: 'BharatCraft Retail Pvt Ltd',
      slug: 'bharatcraft-uat-rc3',
      isActive: true,
    });

    const tx = {
      organization: {
        findFirst: vi.fn().mockResolvedValue({
          id: '34d87181-277f-46af-9188-d05853badedb',
          name: 'Old Name',
          slug: 'bharatcraft-uat-rc3',
          isActive: true,
        }),
        update: orgUpdate,
      },
      organizationSettings: {
        findFirst: vi.fn().mockResolvedValue({ id: 'set-1' }),
        update: settingsUpdate,
      },
      auditLog: { create: auditCreate },
    };

    const prisma = {
      runInTenant: vi.fn((_orgId: string, fn: (t: typeof tx) => unknown) => fn(tx)),
    } as unknown as ConstructorParameters<typeof SettingsService>[0];

    const svc = new SettingsService(prisma);
    const res = await svc.updateSettings(
      makeAuth('ORG_OWNER'),
      {
        displayName: 'BharatCraft Retail Pvt Ltd',
        gstin: '29aabcb1234f1z5',
        invoicePrefix: 'bcr',
        reservationExpiryHours: 12,
      },
      'corr-settings-1',
    );

    expect(orgUpdate).toHaveBeenCalledTimes(1);
    const settingsCall = settingsUpdate.mock.calls[0]?.[0] as { data: Record<string, unknown> } | undefined;
    expect(settingsCall?.data).toMatchObject({
      gstin: '29AABCB1234F1Z5',
      invoicePrefix: 'BCR',
      reservationExpiryHours: 12,
    });
    const auditCall = auditCreate.mock.calls[0]?.[0] as { data: Record<string, unknown> } | undefined;
    expect(auditCall?.data).toMatchObject({
      action: 'ORG_SETTINGS_UPDATED',
      resourceType: 'organization_settings',
    });
    expect((res as { organization: { name: string } }).organization.name).toBe('BharatCraft Retail Pvt Ltd');
  });
});
