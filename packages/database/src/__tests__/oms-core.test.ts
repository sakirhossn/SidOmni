import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { reserveOrderItemInTx, cancelOrderInTx, recalculateOrderFulfilmentStatusInTx } from '../oms-core.js';
import { computeIdempotencyHash, DomainError } from '../inventory-core.js';

describe('oms-core reservation idempotency', () => {
  it('rejects replayed RESERVE inventory movement so it cannot create unsupported OrderReservation', async () => {
    const createReservation = vi.fn();
    const updateOrderItem = vi.fn();
    const findUniqueMovement = vi.fn().mockResolvedValue({
      id: 'mov-1',
      idempotencyOperation: 'MUTATE:RESERVE',
      idempotencyHash: computeIdempotencyHash('MUTATE:RESERVE', {
        variantId: 'var-1',
        locationId: 'loc-1',
        binId: null,
        quantity: 2,
        unitCostPaise: null,
        reason: 'Reserve for order ORD-1',
      }),
    });

    const tx = {
      orgMembership: { findUnique: vi.fn() },
      userLocationAccess: { findMany: vi.fn() },
      inventoryMovement: { findUnique: findUniqueMovement },
      orderReservation: { create: createReservation },
      orderItem: { update: updateOrderItem },
      productVariant: { findFirst: vi.fn().mockResolvedValue(null) },
    } as unknown as Prisma.TransactionClient;

    await expect(
      reserveOrderItemInTx(tx, {
        organizationId: 'org-1',
        orderId: 'ord-1',
        orderNumber: 'ORD-1',
        item: {
          id: 'item-1',
          variantId: 'var-1',
          quantity: 2,
          reservedQty: 0,
          shippedQty: 0,
          cancelledQty: 0,
        },
        locationId: 'loc-1',
        actorUserId: 'user-1',
        actorRole: 'ORG_OWNER',
        idempotencyPrefix: 'ex-res',
        idempotencySeed: 'exc-1',
        correlationId: 'corr-1',
      }),
    ).rejects.toThrow(DomainError);

    expect(createReservation).not.toHaveBeenCalled();
    expect(updateOrderItem).not.toHaveBeenCalled();
  });

  it('rejects replayed RELEASE movement during cancelOrderInTx when reservedQty > 0', async () => {
    const updateOrderItem = vi.fn();
    const updateOrder = vi.fn();

    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      order: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ord-1',
          orderNumber: 'ORD-1',
          status: 'ALLOCATED',
          allocatedLocationId: 'loc-1',
          items: [
            {
              id: 'item-1',
              variantId: 'var-1',
              quantity: 2,
              reservedQty: 2,
              shippedQty: 0,
              cancelledQty: 0,
              allocatedLocationId: 'loc-1',
              componentSnapshotsJson: null,
            },
          ],
        }),
        update: updateOrder,
      },
      productVariant: { findFirst: vi.fn().mockResolvedValue(null) },
      inventoryMovement: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'mov-rel-1',
          idempotencyOperation: 'MUTATE:RELEASE',
          idempotencyHash: computeIdempotencyHash('MUTATE:RELEASE', {
            variantId: 'var-1',
            locationId: 'loc-1',
            binId: null,
            quantity: 2,
            unitCostPaise: null,
            reason: 'Cancel unfulfilled order ORD-1: Customer cancelled',
          }),
        }),
      },
      orderItem: { update: updateOrderItem },
      orderReservation: { updateMany: vi.fn() },
    } as unknown as Prisma.TransactionClient;

    await expect(
      cancelOrderInTx(tx, {
        organizationId: 'org-1',
        orderId: 'ord-1',
        actorUserId: 'user-1',
        actorRole: 'ORG_OWNER',
        reason: 'Customer cancelled',
        idempotencyKey: 'can-1',
        correlationId: 'corr-1',
      }),
    ).rejects.toThrow(DomainError);

    expect(updateOrderItem).not.toHaveBeenCalled();
    expect(updateOrder).not.toHaveBeenCalled();
  });

  it('reverts ALLOCATED order to CONFIRMED when all reservations expire (BUG-002)', async () => {
    const updateOrder = vi.fn().mockResolvedValue({});
    const tx = {
      order: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ord-1',
          status: 'ALLOCATED',
          allocatedLocationId: 'loc-1',
          confirmedAt: new Date('2026-12-17T00:00:00Z'),
          items: [{ quantity: 2, reservedQty: 0, shippedQty: 0, cancelledQty: 0 }],
        }),
        update: updateOrder,
      },
    } as unknown as Prisma.TransactionClient;

    const res = await recalculateOrderFulfilmentStatusInTx(tx, 'org-1', 'ord-1');
    expect(res).toEqual({ previousStatus: 'ALLOCATED', nextStatus: 'CONFIRMED', changed: true });
    expect(updateOrder).toHaveBeenCalledWith({
      where: { id: 'ord-1' },
      data: { status: 'CONFIRMED', allocatedLocationId: null },
    });
  });

  it('preserves PARTIALLY_SHIPPED when shippedQty > 0 and reservedQty === 0', async () => {
    const updateOrder = vi.fn().mockResolvedValue({});
    const tx = {
      order: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ord-2',
          status: 'PARTIALLY_SHIPPED',
          allocatedLocationId: 'loc-1',
          confirmedAt: new Date('2026-12-17T00:00:00Z'),
          items: [{ quantity: 3, reservedQty: 0, shippedQty: 1, cancelledQty: 0 }],
        }),
        update: updateOrder,
      },
    } as unknown as Prisma.TransactionClient;

    const res = await recalculateOrderFulfilmentStatusInTx(tx, 'org-1', 'ord-2');
    expect(res).toEqual({ previousStatus: 'PARTIALLY_SHIPPED', nextStatus: 'PARTIALLY_SHIPPED', changed: false });
    expect(updateOrder).not.toHaveBeenCalled();
  });
});
