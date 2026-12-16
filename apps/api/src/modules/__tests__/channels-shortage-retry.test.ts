import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { ChannelsService } from '../channels/channels.service.js';
import { DomainError } from '@sidomni/database';
import { API_ERROR_CODES } from '@sidomni/shared';

interface ResolveResult {
  resolved: boolean;
  partialResolution: boolean;
  reservedLinesCount: number;
  remainingShortageLinesCount: number;
  reservedQtyNow: number;
}

const authCtx = {
  userId: 'user-1',
  organizationId: 'org-1',
  role: 'ORG_OWNER' as const,
  permissions: ['order:manage' as const],
  email: 'a@b.com',
  aal: 'aal2' as const,
  stepUpVerifiedAt: new Date(),
  sessionId: 's1',
  providerSessionId: 'ps1',
  accessToken: 'tok',
};

describe('ChannelsService STOCK_SHORTAGE retry & partial resolution', () => {
  it('returns partialResolution=true when one line reserves and another still has shortage', async () => {
    let itemCall = 0;
    const excUpdate = vi.fn();
    const mockTx = {
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM public.inventory_balances')) {
          itemCall++;
          if (itemCall === 1) {
            return Promise.resolve([
              {
                id: 'bal-1',
                physical_qty: 1,
                reserved_qty: 0,
                damaged_qty: 0,
                in_transit_qty: 0,
                avg_cost_paise: 1000n,
                avg_cost_exact: '10.000000',
                total_value_paise: 1000n,
              },
            ]);
          }
          return Promise.resolve([
            {
              id: 'bal-1',
              physical_qty: 1,
              reserved_qty: 1,
              damaged_qty: 0,
              in_transit_qty: 0,
              avg_cost_paise: 1000n,
              avg_cost_exact: '10.000000',
              total_value_paise: 1000n,
            },
          ]);
        }
        if (sql.includes('FROM public.location_safety_stocks')) {
          return Promise.resolve([{ safety_qty: 0 }]);
        }
        return Promise.resolve([{ id: 'exc-1' }]);
      }),
      $executeRaw: vi.fn().mockResolvedValue(1),
      channelOrderException: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'exc-1',
          organizationId: 'org-1',
          exceptionType: 'STOCK_SHORTAGE',
          status: 'OPEN',
          resolvedOrderId: 'ord-1',
          externalSku: 'SKU-1',
          account: { defaultLocationId: 'loc-1' },
        }),
        update: excUpdate,
      },
      order: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ord-1',
          orderNumber: 'ORD-100',
          status: 'CONFIRMED',
          allocatedLocationId: null,
          items: [
            {
              id: 'item-1',
              variantId: 'var-1',
              skuSnapshot: 'SKU-1',
              quantity: 1,
              reservedQty: 0,
              shippedQty: 0,
              cancelledQty: 0,
              allocatedLocationId: null,
              componentSnapshotsJson: null,
            },
            {
              id: 'item-2',
              variantId: 'var-1',
              skuSnapshot: 'SKU-1',
              quantity: 5,
              reservedQty: 0,
              shippedQty: 0,
              cancelledQty: 0,
              allocatedLocationId: null,
              componentSnapshotsJson: null,
            },
          ],
          reservations: [],
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      productVariant: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'var-1',
          product: { productType: 'SIMPLE', bundleMode: null, isArchived: false },
          bundleComponents: [],
        }),
      },
      location: { findFirst: vi.fn().mockResolvedValue({ id: 'loc-1', isActive: true, type: 'WAREHOUSE' }) },
      inventoryMovement: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'mov-1' }),
      },
      inventoryBalance: { findUnique: vi.fn(), update: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      orderReservation: { create: vi.fn().mockResolvedValue({ id: 'res-1' }), count: vi.fn().mockResolvedValue(0) },
      orderItem: {
        update: vi.fn().mockResolvedValue({}),
        findMany: vi.fn().mockResolvedValue([
          { id: 'item-1', skuSnapshot: 'SKU-1', quantity: 1, reservedQty: 1, shippedQty: 0, cancelledQty: 0 },
          { id: 'item-2', skuSnapshot: 'SKU-1', quantity: 5, reservedQty: 0, shippedQty: 0, cancelledQty: 0 },
        ]),
      },
    };

    const prismaMock = {
      runInTenant: vi.fn((_orgId: string, fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const svc = new ChannelsService(prismaMock);

    const res = (await svc.resolveException(authCtx, 'exc-1', undefined, 'corr-1')) as ResolveResult;

    expect(res.resolved).toBe(false);
    expect(res.partialResolution).toBe(true);
    expect(res.reservedLinesCount).toBe(1);
    expect(res.remainingShortageLinesCount).toBe(1);
    expect(res.reservedQtyNow).toBe(1);
    expect(excUpdate).not.toHaveBeenCalled();
  });

  it('returns resolved=true and partialResolution=false when all lines reserve', async () => {
    const excUpdate = vi.fn().mockResolvedValue({});
    const mockTx = {
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM public.inventory_balances')) {
          return Promise.resolve([
            {
              id: 'bal-1',
              physical_qty: 5,
              reserved_qty: 0,
              damaged_qty: 0,
              in_transit_qty: 0,
              avg_cost_paise: 1000n,
              avg_cost_exact: '10.000000',
              total_value_paise: 5000n,
            },
          ]);
        }
        if (sql.includes('FROM public.location_safety_stocks')) {
          return Promise.resolve([{ safety_qty: 0 }]);
        }
        return Promise.resolve([{ id: 'exc-2' }]);
      }),
      $executeRaw: vi.fn().mockResolvedValue(1),
      channelOrderException: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'exc-2',
          organizationId: 'org-1',
          exceptionType: 'STOCK_SHORTAGE',
          status: 'OPEN',
          resolvedOrderId: 'ord-2',
          externalSku: 'SKU-1',
          account: { defaultLocationId: 'loc-1' },
        }),
        update: excUpdate,
      },
      order: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ord-2',
          orderNumber: 'ORD-101',
          status: 'CONFIRMED',
          allocatedLocationId: null,
          items: [
            {
              id: 'item-1',
              variantId: 'var-1',
              skuSnapshot: 'SKU-1',
              quantity: 2,
              reservedQty: 0,
              shippedQty: 0,
              cancelledQty: 0,
              allocatedLocationId: null,
              componentSnapshotsJson: null,
            },
          ],
          reservations: [],
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      productVariant: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'var-1',
          product: { productType: 'SIMPLE', bundleMode: null, isArchived: false },
          bundleComponents: [],
        }),
      },
      location: { findFirst: vi.fn().mockResolvedValue({ id: 'loc-1', isActive: true, type: 'WAREHOUSE' }) },
      inventoryMovement: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'mov-2' }),
      },
      inventoryBalance: { update: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      orderReservation: { create: vi.fn().mockResolvedValue({ id: 'res-2' }), count: vi.fn().mockResolvedValue(0) },
      orderItem: {
        update: vi.fn().mockResolvedValue({}),
        findMany: vi.fn().mockResolvedValue([
          { id: 'item-1', skuSnapshot: 'SKU-1', quantity: 2, reservedQty: 2, shippedQty: 0, cancelledQty: 0 },
        ]),
      },
    };

    const prismaMock = {
      runInTenant: vi.fn((_orgId: string, fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const svc = new ChannelsService(prismaMock);

    const res = (await svc.resolveException(authCtx, 'exc-2', undefined, 'corr-2')) as ResolveResult;

    expect(res.resolved).toBe(true);
    expect(res.partialResolution).toBe(false);
    expect(res.reservedLinesCount).toBe(1);
    expect(res.remainingShortageLinesCount).toBe(0);
    expect(res.reservedQtyNow).toBe(2);
    expect(excUpdate).toHaveBeenCalledTimes(1);
    const updateArg = excUpdate.mock.calls[0]?.[0] as { where: { id: string }; data: { status: string } };
    expect(updateArg.where.id).toBe('exc-2');
    expect(updateArg.data.status).toBe('RESOLVED');
  });

  it('uses distinct idempotency keys across retries so reservation expiry followed by retry succeeds', async () => {
    const seenKeys: string[] = [];
    const mockTx = {
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM public.inventory_balances')) {
          return Promise.resolve([
            {
              id: 'bal-1',
              physical_qty: 2,
              reserved_qty: 0,
              damaged_qty: 0,
              in_transit_qty: 0,
              avg_cost_paise: 1000n,
              avg_cost_exact: '10.000000',
              total_value_paise: 2000n,
            },
          ]);
        }
        if (sql.includes('FROM public.location_safety_stocks')) {
          return Promise.resolve([{ safety_qty: 0 }]);
        }
        return Promise.resolve([{ id: 'exc-3' }]);
      }),
      $executeRaw: vi.fn().mockResolvedValue(1),
      channelOrderException: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'exc-3',
          organizationId: 'org-1',
          exceptionType: 'STOCK_SHORTAGE',
          status: 'OPEN',
          resolvedOrderId: 'ord-3',
          externalSku: 'SKU-1',
          account: { defaultLocationId: 'loc-1' },
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      order: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ord-3',
          orderNumber: 'ORD-102',
          status: 'CONFIRMED',
          allocatedLocationId: null,
          items: [
            {
              id: 'item-1',
              variantId: 'var-1',
              skuSnapshot: 'SKU-1',
              quantity: 1,
              reservedQty: 0,
              shippedQty: 0,
              cancelledQty: 0,
              allocatedLocationId: null,
              componentSnapshotsJson: null,
            },
          ],
          reservations: [],
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      productVariant: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'var-1',
          product: { productType: 'SIMPLE', bundleMode: null, isArchived: false },
          bundleComponents: [],
        }),
      },
      location: { findFirst: vi.fn().mockResolvedValue({ id: 'loc-1', isActive: true, type: 'WAREHOUSE' }) },
      inventoryMovement: {
        findUnique: vi.fn((args: { where: { organizationId_idempotencyKey: { idempotencyKey: string } } }) => {
          seenKeys.push(args.where.organizationId_idempotencyKey.idempotencyKey);
          return Promise.resolve(null);
        }),
        create: vi.fn().mockResolvedValue({ id: 'mov-3' }),
      },
      inventoryBalance: { update: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      orderReservation: { create: vi.fn().mockResolvedValue({ id: 'res-3' }), count: vi.fn().mockResolvedValue(0) },
      orderItem: {
        update: vi.fn().mockResolvedValue({}),
        findMany: vi.fn().mockResolvedValue([
          { id: 'item-1', skuSnapshot: 'SKU-1', quantity: 1, reservedQty: 1, shippedQty: 0, cancelledQty: 0 },
        ]),
      },
    };

    const prismaMock = {
      runInTenant: vi.fn((_orgId: string, fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const svc = new ChannelsService(prismaMock);

    await svc.resolveException(authCtx, 'exc-3', undefined, 'corr-3a');
    await svc.resolveException(authCtx, 'exc-3', undefined, 'corr-3b');

    expect(seenKeys).toHaveLength(2);
    expect(seenKeys[0]).not.toBe(seenKeys[1]);
    expect(API_ERROR_CODES.CONFLICT).toBe('CONFLICT');
    expect(new DomainError(409, API_ERROR_CODES.CONFLICT, 'x').statusCode).toBe(409);
  });
});
