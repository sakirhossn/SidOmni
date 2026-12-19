import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { FinanceService } from '../finance/finance.service';
import type { AuthContext } from '../../security/auth.guard';

function makeFinanceAuth(): AuthContext {
  return {
    userId: '11111111-1111-4111-8111-111111111111',
    email: 'owner@bharatcraft.in',
    organizationId: '34d87181-277f-46af-9188-d05853badedb',
    role: 'ORG_OWNER',
    permissions: [],
    aal: 'aal2',
    sessionId: '22222222-2222-4222-8222-222222222222',
    providerSessionId: '33333333-3333-4333-8333-333333333333',
    accessToken: 'tok',
    stepUpVerifiedAt: new Date(),
  };
}

describe('FinanceService settlement preview binding (Phase 10.2.1)', () => {
  it('rejects importSettlement when requirePreviewToken is true and token is missing or altered', async () => {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      marketplaceSettlement: { findFirst: vi.fn().mockResolvedValue(null), findUnique: vi.fn().mockResolvedValue(null) },
      channelAccount: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(1) },
      order: { findMany: vi.fn().mockResolvedValue([]) },
      marketplaceSettlementLine: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const prisma = {
      runInTenant: vi.fn((_orgId: string, fn: (t: typeof tx) => unknown) => fn(tx)),
    } as unknown as ConstructorParameters<typeof FinanceService>[0];

    const svc = new FinanceService(prisma);
    const csvText =
      'external_order_id,gross_sales_inr,commission_inr,shipping_fee_inr,collection_fee_inr,ad_deduction_inr,refund_deduction_inr,tcs_inr,tds_inr,other_adjustment_inr\nORD-1,100.00,10.00,0,0,0,0,0,0,0';

    const preview = (await svc.previewSettlement(makeFinanceAuth(), {
      platform: 'AMAZON',
      settlementRef: 'SET-PREV-1',
      settlementDate: '2026-12-18',
      actualPaidPaise: 9000,
      csvText,
    })) as { valid: boolean; previewToken: string | null };

    expect(preview.valid).toBe(true);
    expect(typeof preview.previewToken).toBe('string');
    expect((preview.previewToken ?? '').length).toBeGreaterThanOrEqual(32);

    // Altered actualPaidPaise with original previewToken must be rejected
    await expect(
      svc.importSettlement(
        makeFinanceAuth(),
        {
          platform: 'AMAZON',
          settlementRef: 'SET-PREV-1',
          settlementDate: '2026-12-18',
          actualPaidPaise: 9500,
          csvText,
          previewToken: preview.previewToken ?? undefined,
        },
        'corr-1',
        { requirePreviewToken: true },
      ),
    ).rejects.toThrow(BadRequestException);

    // Missing previewToken when required must be rejected
    await expect(
      svc.importSettlement(
        makeFinanceAuth(),
        {
          platform: 'AMAZON',
          settlementRef: 'SET-PREV-1',
          settlementDate: '2026-12-18',
          actualPaidPaise: 9000,
          csvText,
        },
        'corr-2',
        { requirePreviewToken: true },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('generates platform-specific CSV and XLSX settlement templates for AMAZON, FLIPKART, and MEESHO', async () => {
    const prisma = {} as unknown as ConstructorParameters<typeof FinanceService>[0];
    const svc = new FinanceService(prisma);

    const meeshoCsv = await svc.getSettlementTemplate(makeFinanceAuth(), { platform: 'MEESHO', format: 'csv' });
    expect(meeshoCsv.fileName).toBe('sidomni-meesho-settlement-template.csv');
    expect(meeshoCsv.csv).toContain('MSH-SUB-9001001');
    expect(meeshoCsv.csv).not.toContain('AMZ-');

    const flipkartCsv = await svc.getSettlementTemplate(makeFinanceAuth(), { platform: 'FLIPKART', format: 'csv' });
    expect(flipkartCsv.fileName).toBe('sidomni-flipkart-settlement-template.csv');
    expect(flipkartCsv.csv).toContain('OD42910000123456');

    const amazonXlsx = await svc.getSettlementTemplate(makeFinanceAuth(), { platform: 'AMAZON', format: 'xlsx' });
    expect(amazonXlsx.fileName).toBe('sidomni-amazon-settlement-template.xlsx');
    expect(typeof amazonXlsx.base64Data).toBe('string');
    expect(Buffer.from(amazonXlsx.base64Data ?? '', 'base64').subarray(0, 2).toString('utf8')).toBe('PK');
  });
});
