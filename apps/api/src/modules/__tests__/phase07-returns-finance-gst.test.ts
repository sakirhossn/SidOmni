import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { FinanceService } from '../finance/finance.service.js';
import { OrdersService } from '../orders/orders.service.js';

const auditorAuth = {
  userId: 'user-auditor',
  organizationId: 'org-1',
  role: 'AUDITOR' as const,
  permissions: ['finance:read' as const],
  email: 'auditor@test.com',
  aal: 'aal2' as const,
  stepUpVerifiedAt: new Date(),
  sessionId: 'sess-aud',
  providerSessionId: 'ps-aud',
  accessToken: 'tok',
};

const accountantAuth = {
  userId: 'user-acc',
  organizationId: 'org-1',
  role: 'ACCOUNTANT' as const,
  permissions: ['finance:read' as const, 'refund:approve' as const, 'export:financial' as const],
  email: 'acc@test.com',
  aal: 'aal2' as const,
  stepUpVerifiedAt: new Date(),
  sessionId: 'sess-acc',
  providerSessionId: 'ps-acc',
  accessToken: 'tok',
};

describe('Phase 07 Finance, GST & Returns Security Controls', () => {
  it('blocks AUDITOR (read-only) from importing or reconciling marketplace settlements', async () => {
    const finance = new FinanceService({} as unknown as PrismaService);
    await expect(
      finance.importSettlement(
        auditorAuth,
        {
          platform: 'AMAZON',
          settlementRef: 'SET-1',
          settlementDate: new Date().toISOString(),
          actualPaidPaise: 10000,
          rows: [
            {
              externalOrderId: 'EXT-1',
              grossSalesPaise: 10000,
              commissionPaise: 1000,
              shippingFeePaise: 500,
              collectionFeePaise: 0,
              adsDeductionPaise: 0,
              refundDeductionPaise: 0,
              tdsPaise: 100,
              tcsPaise: 100,
              otherAdjustmentPaise: 0,
            },
          ],
        },
        'corr-1',
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(finance.reconcileSettlement(auditorAuth, 'set-1', {}, 'corr-2')).rejects.toThrow(ForbiddenException);
  });

  it('blocks GST CSV export without export:financial permission', async () => {
    const finance = new FinanceService({} as unknown as PrismaService);
    await expect(finance.exportGstCsv(auditorAuth, { financialYear: '2026-27' })).rejects.toThrow(ForbiddenException);
  });

  it('neutralizes CSV formula injection in GST HSN export', async () => {
    const mockTx = {
      invoice: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'inv-1',
            documentType: 'TAX_INVOICE',
            subtotalPaise: 10000n,
            discountPaise: 0n,
            cgstPaise: 900n,
            sgstPaise: 900n,
            igstPaise: 0n,
            issuedAt: new Date(),
            itemsSnapshotJson: [
              {
                hsnCode: '=CMD|calc',
                gstRateBps: 1800,
                taxablePaise: '10000',
                cgstPaise: '900',
                sgstPaise: '900',
                igstPaise: '0',
              },
            ],
          },
        ]),
      },
      orgMembership: {
        findUnique: vi.fn().mockResolvedValue({ isActive: true, locationScope: 'ALL_LOCATIONS' }),
      },
      supplierInvoice: { aggregate: vi.fn().mockResolvedValue({ _sum: { taxPaise: 0n } }) },
      marketplaceSettlement: { aggregate: vi.fn().mockResolvedValue({ _sum: { tcsPaise: 0n, tdsPaise: 0n } }) },
    };
    const finance = new FinanceService({
      runInTenant: vi.fn((_o: string, fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService);

    const csv = await finance.exportGstCsv(accountantAuth, { financialYear: '2026-27' });
    expect(csv).toContain("'=CMD|calc");
    expect(csv).not.toContain('\n=CMD');
  });

  it('rejects split return inspection when restock + damaged + rejected !== returned quantity', async () => {
    const mockTx = {
      omsIdempotencyKey: { findUnique: vi.fn().mockResolvedValue(null) },
      orderReturn: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({ id: 'ret-1', orderId: 'ord-1', locationId: 'loc-1' })
          .mockResolvedValueOnce({
            id: 'ret-1',
            returnNumber: 'RET-1',
            orderId: 'ord-1',
            locationId: 'loc-1',
            status: 'REQUESTED',
            disposition: 'RESTOCK',
            items: [{ id: 'ri-1', orderItemId: 'oi-1', variantId: 'var-1', quantity: 5 }],
            order: {
              id: 'ord-1',
              allocatedLocationId: 'loc-1',
              items: [{ id: 'oi-1', skuSnapshot: 'SKU-1', shippedQty: 5, returnedQty: 0, componentSnapshotsJson: [] }],
            },
          }),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'ord-1' }]),
      orgMembership: { findUnique: vi.fn().mockResolvedValue({ isActive: true, locationScope: 'ALL_LOCATIONS' }) },
    };
    const orders = new OrdersService({
      runInTenant: vi.fn((_o: string, fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService);

    await expect(
      orders.approveAndReceiveReturn(accountantAuth, 'ret-1', 'corr-ret', undefined, {
        items: [{ returnItemId: 'ri-1', restockQty: 3, damagedQty: 1, rejectedQty: 0 }], // sums to 4 != 5
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
