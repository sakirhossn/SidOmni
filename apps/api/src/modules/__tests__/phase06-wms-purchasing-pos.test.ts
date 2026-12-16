import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { PosService } from '../pos/pos.service.js';
import { PurchasingService } from '../purchasing/purchasing.service.js';
import { WmsService } from '../wms/wms.service.js';

const cashierAuth = {
  userId: 'user-cashier',
  organizationId: 'org-1',
  role: 'CASHIER' as const,
  permissions: ['pos:operate' as const],
  email: 'cashier@test.com',
  aal: 'aal2' as const,
  stepUpVerifiedAt: new Date(),
  sessionId: 'sess-1',
  providerSessionId: 'ps-1',
  accessToken: 'tok',
};

const otherCashierAuth = {
  ...cashierAuth,
  userId: 'user-other-cashier',
  email: 'other@test.com',
};

const warehouseStaffAuth = {
  userId: 'user-wh',
  organizationId: 'org-1',
  role: 'WAREHOUSE_STAFF' as const,
  permissions: ['warehouse:operate' as const, 'inventory:read' as const],
  email: 'wh@test.com',
  aal: 'aal2' as const,
  stepUpVerifiedAt: new Date(),
  sessionId: 'sess-2',
  providerSessionId: 'ps-2',
  accessToken: 'tok',
};

const opsManagerAuth = {
  userId: 'user-ops',
  organizationId: 'org-1',
  role: 'OPS_MANAGER' as const,
  permissions: ['warehouse:operate' as const, 'inventory:adjust' as const, 'purchasing:approve' as const],
  email: 'ops@test.com',
  aal: 'aal2' as const,
  stepUpVerifiedAt: new Date(),
  sessionId: 'sess-3',
  providerSessionId: 'ps-3',
  accessToken: 'tok',
};

describe('Phase 06.1 Security & Integrity Controls', () => {
  it('POS checkout rejects raw 16-digit PAN in payment referenceNumber', async () => {
    const pos = new PosService({} as unknown as PrismaService);
    await expect(
      pos.checkout(
        cashierAuth,
        {
          sessionId: 'sess-pos-1',
          idempotencyKey: 'pos-idem-1',
          items: [{ variantId: 'var-1', quantity: 1 }],
          payments: [{ paymentMethod: 'CARD_REF', amountPaise: 10000, referenceNumber: '4111222233334444' }],
        },
        'corr-1',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('POS checkout blocks discounts above 20% for CASHIER without pos:manage', async () => {
    const mockTx = {
      omsIdempotencyKey: { findUnique: vi.fn().mockResolvedValue(null) },
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'sess-pos-1' }]),
      posSession: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'sess-pos-1',
          organizationId: 'org-1',
          locationId: 'loc-1',
          openedByUserId: 'user-cashier',
          status: 'OPEN',
          register: { code: 'POS-01' },
        }),
      },
      orgMembership: { findUnique: vi.fn().mockResolvedValue({ isActive: true, locationScope: 'ALL_LOCATIONS' }) },
      productVariant: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'var-1',
          masterSku: 'SKU-1',
          variantName: 'Default',
          sellingPricePaise: 10000n,
          status: 'ACTIVE',
          product: { name: 'Item', status: 'ACTIVE', hsnCode: '1234', gstRateBps: 1800 },
        }),
      },
    };
    const prismaMock = {
      runInTenant: vi.fn((_o: string, fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const pos = new PosService(prismaMock);

    await expect(
      pos.checkout(
        cashierAuth,
        {
          sessionId: 'sess-pos-1',
          idempotencyKey: 'pos-idem-2',
          items: [{ variantId: 'var-1', quantity: 1, discountPaise: 3000 }],
          payments: [{ paymentMethod: 'CASH', amountPaise: 8260 }],
        },
        'corr-2',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('POS checkout validates warehouse & cashier ownership BEFORE returning idempotent replay', async () => {
    const idemFind = vi.fn();
    const mockTx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'sess-pos-1' }]),
      posSession: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'sess-pos-1',
          organizationId: 'org-1',
          locationId: 'loc-1',
          openedByUserId: 'user-cashier',
          status: 'OPEN',
          register: { code: 'POS-01' },
        }),
      },
      orgMembership: { findUnique: vi.fn().mockResolvedValue({ isActive: true, locationScope: 'ALL_LOCATIONS' }) },
      omsIdempotencyKey: { findUnique: idemFind },
    };
    const prismaMock = {
      runInTenant: vi.fn((_o: string, fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const pos = new PosService(prismaMock);

    await expect(
      pos.checkout(
        otherCashierAuth,
        {
          sessionId: 'sess-pos-1',
          idempotencyKey: 'pos-idem-replay',
          items: [{ variantId: 'var-1', quantity: 1 }],
          payments: [{ paymentMethod: 'CASH', amountPaise: 10000 }],
        },
        'corr-replay',
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(idemFind).not.toHaveBeenCalled();
  });

  it('Purchasing GRN QC rejects missing or duplicate GRN item lines', async () => {
    const mockTx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'grn-1' }]),
      goodsReceiptNote: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'grn-1',
          grnNumber: 'GRN-1',
          purchaseOrderId: null,
          locationId: 'loc-1',
          status: 'QC_PENDING',
          items: [
            { id: 'gi-1', variantId: 'var-1', receivedQty: 5, unitCostPaise: 5000n },
            { id: 'gi-2', variantId: 'var-2', receivedQty: 5, unitCostPaise: 5000n },
          ],
        }),
      },
      orgMembership: { findUnique: vi.fn().mockResolvedValue({ isActive: true, locationScope: 'ALL_LOCATIONS' }) },
    };
    const prismaMock = {
      runInTenant: vi.fn((_o: string, fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const purchasing = new PurchasingService(prismaMock);

    // Missing gi-2
    await expect(
      purchasing.completeGrnQc(
        warehouseStaffAuth,
        'grn-1',
        { items: [{ grnItemId: 'gi-1', acceptedQty: 5, damagedQty: 0, rejectedQty: 0 }] },
        'corr-3a',
      ),
    ).rejects.toThrow(BadRequestException);

    // Duplicate gi-1
    await expect(
      purchasing.completeGrnQc(
        warehouseStaffAuth,
        'grn-1',
        {
          items: [
            { grnItemId: 'gi-1', acceptedQty: 5, damagedQty: 0, rejectedQty: 0 },
            { grnItemId: 'gi-1', acceptedQty: 5, damagedQty: 0, rejectedQty: 0 },
          ],
        },
        'corr-3b',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('Purchasing payment blocks payment against CANCELLED supplier invoice', async () => {
    const mockTx = {
      supplierPayment: { findUnique: vi.fn().mockResolvedValue(null) },
      supplier: { findFirst: vi.fn().mockResolvedValue({ id: 'sup-1' }) },
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'inv-1' }]),
      supplierInvoice: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'inv-1',
          supplierId: 'sup-1',
          status: 'CANCELLED',
          totalPaise: 10000n,
          paidPaise: 0n,
        }),
      },
    };
    const prismaMock = {
      runInTenant: vi.fn((_o: string, fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const purchasing = new PurchasingService(prismaMock);

    await expect(
      purchasing.recordSupplierPayment(
        opsManagerAuth,
        {
          supplierId: 'sup-1',
          supplierInvoiceId: 'inv-1',
          amountPaise: 5000,
          paymentMethod: 'BANK_TRANSFER',
          idempotencyKey: 'pay-cancel-1',
        },
        'corr-pay-1',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('WMS cycle count approval requires inventory:adjust, PENDING_APPROVAL state, and detects stale snapshot', async () => {
    const wmsNoPerm = new WmsService({} as unknown as PrismaService);
    await expect(wmsNoPerm.approveCycleCount(warehouseStaffAuth, 'cc-1', 'corr-4')).rejects.toThrow(ForbiddenException);

    const mockTxNotSubmitted = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'cc-1' }]),
      cycleCountSession: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'cc-1',
          locationId: 'loc-1',
          status: 'OPEN',
          lines: [],
        }),
      },
      orgMembership: { findUnique: vi.fn().mockResolvedValue({ isActive: true, locationScope: 'ALL_LOCATIONS' }) },
    };
    const wmsNotSubmitted = new WmsService({
      runInTenant: vi.fn((_o: string, fn: (tx: typeof mockTxNotSubmitted) => Promise<unknown>) => fn(mockTxNotSubmitted)),
    } as unknown as PrismaService);
    await expect(wmsNotSubmitted.approveCycleCount(opsManagerAuth, 'cc-1', 'corr-4b')).rejects.toThrow(ConflictException);

    const mockTxStale = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM public.inventory_balances')) {
          return Promise.resolve([{ id: 'bal-1', physical_qty: 99, reserved_qty: 0, damaged_qty: 0, in_transit_qty: 0, avg_cost_paise: 100n, avg_cost_exact: '1', total_value_paise: 9900n }]);
        }
        return Promise.resolve([{ id: 'cc-1' }]);
      }),
      cycleCountSession: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'cc-1',
          countNumber: 'CC-1',
          locationId: 'loc-1',
          status: 'PENDING_APPROVAL',
          lines: [{ id: 'line-1', variantId: 'var-1', binId: null, expectedQty: 10, countedQty: 8, varianceQty: -2 }],
        }),
      },
      orgMembership: { findUnique: vi.fn().mockResolvedValue({ isActive: true, locationScope: 'ALL_LOCATIONS' }) },
    };
    const wmsStale = new WmsService({
      runInTenant: vi.fn((_o: string, fn: (tx: typeof mockTxStale) => Promise<unknown>) => fn(mockTxStale)),
    } as unknown as PrismaService);
    await expect(wmsStale.approveCycleCount(opsManagerAuth, 'cc-1', 'corr-4c')).rejects.toThrow(ConflictException);
  });

  it('POS getCheckoutStatus rejects cross-session checkout record and unauthorized warehouse', async () => {
    const mockTxCrossSession = {
      posSession: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'sess-1',
          organizationId: 'org-1',
          locationId: 'loc-1',
          openedByUserId: 'user-cashier',
        }),
      },
      orgMembership: { findUnique: vi.fn().mockResolvedValue({ isActive: true, locationScope: 'ALL_LOCATIONS' }) },
      omsIdempotencyKey: {
        findUnique: vi.fn().mockResolvedValue({
          operation: 'POS_CHECKOUT',
          resourceId: 'ord-from-sess-2',
          locationId: 'loc-1',
          responseJson: { order: { id: 'ord-from-sess-2' } },
        }),
      },
      order: { findFirst: vi.fn().mockResolvedValue(null) }, // does not belong to sess-1
    };
    const posCross = new PosService({
      runInTenant: vi.fn((_o: string, fn: (tx: typeof mockTxCrossSession) => Promise<unknown>) => fn(mockTxCrossSession)),
    } as unknown as PrismaService);

    await expect(posCross.getCheckoutStatus(cashierAuth, 'sess-1', 'key-from-sess-2')).rejects.toThrow(ForbiddenException);

    // Warehouse authorization failure
    const mockTxNoLoc = {
      posSession: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'sess-1',
          organizationId: 'org-1',
          locationId: 'loc-2',
          openedByUserId: 'user-cashier',
        }),
      },
      orgMembership: { findUnique: vi.fn().mockResolvedValue({ isActive: true, locationScope: 'ASSIGNED_LOCATIONS' }) },
      userLocationAccess: { findMany: vi.fn().mockResolvedValue([{ locationId: 'loc-1' }]) },
    };
    const posNoLoc = new PosService({
      runInTenant: vi.fn((_o: string, fn: (tx: typeof mockTxNoLoc) => Promise<unknown>) => fn(mockTxNoLoc)),
    } as unknown as PrismaService);

    await expect(posNoLoc.getCheckoutStatus(cashierAuth, 'sess-1', 'any-key')).rejects.toThrow(ForbiddenException);
  });

  it('WMS reopenPickList resets packedQty and reconciles item and header statuses', async () => {
    const itemUpdate = vi.fn().mockResolvedValue({});
    const plUpdate = vi.fn().mockResolvedValue({ id: 'pl-1', status: 'PICKED' });
    const mockTx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'pl-1' }]),
      pickList: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'pl-1',
          pickListNumber: 'PL-1',
          locationId: 'loc-1',
          status: 'PACKED',
          items: [{ id: 'pli-1', requiredQty: 2, pickedQty: 2, packedQty: 2, status: 'PACKED' }],
        }),
        update: plUpdate,
      },
      orgMembership: { findUnique: vi.fn().mockResolvedValue({ isActive: true, locationScope: 'ALL_LOCATIONS' }) },
      pickListItem: { update: itemUpdate },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const wms = new WmsService({
      runInTenant: vi.fn((_o: string, fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService);

    await wms.reopenPickList(warehouseStaffAuth, 'pl-1', 'corr-reopen');

    expect(itemUpdate).toHaveBeenCalledWith({
      where: { id: 'pli-1' },
      data: { packedQty: 0, status: 'PICKED' },
    });
    expect(plUpdate).toHaveBeenCalledWith({
      where: { id: 'pl-1' },
      data: { status: 'PICKED', packedAt: null },
      include: { items: { orderBy: { id: 'asc' } } },
    });
  });
});
