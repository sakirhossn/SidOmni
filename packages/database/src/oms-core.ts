import type { Prisma } from '@prisma/client';
import { API_ERROR_CODES, type RoleCode } from '@sidomni/shared';
import { createHash } from 'node:crypto';
import { DomainError, assertAuthorizedLocation, executeStockMutationInTx } from './inventory-core';

export interface VirtualKitComponentSnapshot {
  componentVariantId: string;
  ratioQty: number;
}

export function deriveSubKey(prefix: string, ...parts: string[]): string {
  const digest = createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 48);
  return `${prefix}:${digest}`;
}

export async function lockOrderAndItemsForUpdate(
  tx: Prisma.TransactionClient,
  organizationId: string,
  orderId: string,
): Promise<void> {
  const lockedOrders = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM public.orders
    WHERE id = ${orderId}::uuid AND organization_id = ${organizationId}::uuid
    FOR UPDATE
  `;
  if (!lockedOrders[0]) {
    throw new DomainError(404, API_ERROR_CODES.NOT_FOUND, 'Order not found');
  }
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM public.order_items
    WHERE order_id = ${orderId}::uuid AND organization_id = ${organizationId}::uuid
    ORDER BY id ASC
    FOR UPDATE
  `;
}

export async function assertOrderWarehouseScopeInTx(
  tx: Prisma.TransactionClient,
  organizationId: string,
  userId: string,
  role: RoleCode,
  locationIds: Array<string | null | undefined>,
): Promise<void> {
  const unique = [...new Set(locationIds.filter((id): id is string => Boolean(id)))];
  for (const locId of unique) {
    await assertAuthorizedLocation(tx, organizationId, userId, role, locId);
  }
}

export async function assertOrderAllocationCompatibilityInTx(
  tx: Prisma.TransactionClient,
  organizationId: string,
  order: {
    id: string;
    allocatedLocationId: string | null;
    items?: Array<{ allocatedLocationId: string | null }>;
  },
  targetLocationId: string,
): Promise<void> {
  if (order.allocatedLocationId && order.allocatedLocationId !== targetLocationId) {
    throw new DomainError(
      409,
      API_ERROR_CODES.CONFLICT,
      'Order is already allocated to another warehouse; release/cancel before allocating to a different warehouse',
    );
  }
  const itemOtherLoc = (order.items ?? []).some(
    (it) => it.allocatedLocationId && it.allocatedLocationId !== targetLocationId,
  );
  if (itemOtherLoc) {
    throw new DomainError(
      409,
      API_ERROR_CODES.CONFLICT,
      'Order items are already allocated to another warehouse; release/cancel before allocating to a different warehouse',
    );
  }
  const activeOtherLoc = await tx.orderReservation.count({
    where: {
      organizationId,
      orderId: order.id,
      status: 'ACTIVE',
      locationId: { not: targetLocationId },
    },
  });
  if (activeOtherLoc > 0) {
    throw new DomainError(
      409,
      API_ERROR_CODES.CONFLICT,
      'Order already has active reservations at another warehouse; release/cancel before reallocating',
    );
  }
}

export async function getVirtualKitSnapshotInTx(
  tx: Prisma.TransactionClient,
  organizationId: string,
  variantId: string,
): Promise<VirtualKitComponentSnapshot[]> {
  const variant = await tx.productVariant.findFirst({
    where: { id: variantId, organizationId },
    include: { product: true, bundleComponents: { orderBy: { componentVariantId: 'asc' } } },
  });
  if (!variant) {
    throw new DomainError(404, API_ERROR_CODES.NOT_FOUND, `Variant ${variantId} not found`);
  }
  if (variant.product.productType === 'BUNDLE' && variant.product.bundleMode === 'VIRTUAL_KIT') {
    if (variant.bundleComponents.length === 0) {
      throw new DomainError(400, API_ERROR_CODES.VALIDATION_ERROR, `Virtual kit ${variant.masterSku} has no components`);
    }
    return variant.bundleComponents.map((c) => ({
      componentVariantId: c.componentVariantId,
      ratioQty: c.quantity,
    }));
  }
  return [];
}

export async function expandVariantComponentsInTx(
  tx: Prisma.TransactionClient,
  organizationId: string,
  variantId: string,
  quantity: number,
  snapshotJson?: unknown,
): Promise<Array<{ variantId: string; quantity: number }>> {
  if (Array.isArray(snapshotJson) && snapshotJson.length > 0) {
    return (snapshotJson as VirtualKitComponentSnapshot[])
      .map((c) => ({ variantId: c.componentVariantId, quantity: quantity * c.ratioQty }))
      .sort((a, b) => a.variantId.localeCompare(b.variantId));
  }

  const snap = await getVirtualKitSnapshotInTx(tx, organizationId, variantId);
  if (snap.length > 0) {
    return snap.map((c) => ({
      variantId: c.componentVariantId,
      quantity: c.ratioQty * quantity,
    }));
  }
  return [{ variantId, quantity }];
}

export interface ReserveOrderItemInTxParams {
  organizationId: string;
  orderId: string;
  orderNumber: string;
  item: {
    id: string;
    variantId: string;
    quantity: number;
    reservedQty: number;
    shippedQty: number;
    cancelledQty: number;
    componentSnapshotsJson?: unknown;
  };
  locationId: string;
  actorUserId: string;
  actorRole: RoleCode;
  idempotencyPrefix: string;
  idempotencySeed: string;
  correlationId: string;
  reason?: string;
  systemInternal?: boolean;
  reservationExpiryHours?: number;
}

/**
 * Authoritative single-path stock reservation for an OrderItem.
 * Preserves historical virtual-kit componentSnapshotsJson when present, executes
 * executeStockMutationInTx('RESERVE') for each component, creates OrderReservation,
 * and updates OrderItem.reservedQty & allocatedLocationId.
 */
export async function reserveOrderItemInTx(
  tx: Prisma.TransactionClient,
  params: ReserveOrderItemInTxParams,
): Promise<{ reservedNow: number }> {
  const {
    organizationId,
    orderId,
    orderNumber,
    item,
    locationId,
    actorUserId,
    actorRole,
    idempotencyPrefix,
    idempotencySeed,
    correlationId,
    reason,
    systemInternal,
  } = params;

  const needToReserve = item.quantity - item.reservedQty - item.shippedQty - item.cancelledQty;
  if (needToReserve <= 0) {
    return { reservedNow: 0 };
  }

  const kitSnap =
    Array.isArray(item.componentSnapshotsJson) && item.componentSnapshotsJson.length > 0
      ? (item.componentSnapshotsJson as VirtualKitComponentSnapshot[])
      : await getVirtualKitSnapshotInTx(tx, organizationId, item.variantId);

  const components = await expandVariantComponentsInTx(
    tx,
    organizationId,
    item.variantId,
    needToReserve,
    kitSnap,
  );

  for (const comp of components) {
    const mutRes = await executeStockMutationInTx(tx, {
      organizationId,
      actorUserId,
      actorRole,
      variantId: comp.variantId,
      locationId,
      movementType: 'RESERVE',
      quantity: comp.quantity,
      reason: reason ?? `Reserve for order ${orderNumber}`,
      referenceType: 'order',
      referenceId: orderId,
      idempotencyKey: deriveSubKey(idempotencyPrefix, idempotencySeed, item.id, comp.variantId),
      correlationId,
      omsAuthorized: true,
      systemInternal,
    });
    if (mutRes.idempotentReplay) {
      throw new DomainError(
        409,
        API_ERROR_CODES.CONFLICT,
        'Reservation idempotency key already consumed; use a fresh idempotency key to reallocate',
      );
    }
  }

  await tx.orderReservation.create({
    data: {
      organizationId,
      orderId,
      orderItemId: item.id,
      variantId: item.variantId,
      locationId,
      initialQty: needToReserve,
      reservedQty: needToReserve,
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + (params.reservationExpiryHours ?? 24) * 3600_000),
      componentSnapshotsJson: kitSnap as unknown as Prisma.InputJsonValue,
    },
  });

  await tx.orderItem.update({
    where: { id: item.id },
    data: {
      reservedQty: item.reservedQty + needToReserve,
      allocatedLocationId: locationId,
    },
  });

  return { reservedNow: needToReserve };
}

export interface CancelOrderInTxParams {
  organizationId: string;
  orderId: string;
  actorUserId: string;
  actorRole: RoleCode;
  reason: string;
  idempotencyKey: string;
  correlationId: string;
  externalUpdatedAt?: Date;
  systemInternal?: boolean;
}

/**
 * Authoritative OMS order cancellation in a transaction:
 * 1. Locks order, order_items, and active order_reservations BEFORE reading mutable state.
 * 2. Revalidates order status after locking.
 * 3. Expands immutable virtual-kit component snapshots when releasing reserved stock.
 * 4. Preserves shipped quantities for partially shipped orders (transitions to SHIPPED if any unit was shipped).
 */
export async function cancelOrderInTx(
  tx: Prisma.TransactionClient,
  params: CancelOrderInTxParams,
): Promise<{ alreadyCancelled: boolean; order: Prisma.OrderGetPayload<{ include: { items: true } }>; totalCancelledNow: number }> {
  const { organizationId, orderId, actorUserId, actorRole, reason, idempotencyKey, correlationId, externalUpdatedAt, systemInternal } = params;

  await lockOrderAndItemsForUpdate(tx, organizationId, orderId);
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM public.order_reservations
    WHERE order_id = ${orderId}::uuid AND organization_id = ${organizationId}::uuid AND status = 'ACTIVE'
    ORDER BY id ASC
    FOR UPDATE
  `;

  const order = await tx.order.findFirst({
    where: { id: orderId, organizationId },
    include: { items: { orderBy: { id: 'asc' } } },
  });
  if (!order) {
    throw new DomainError(404, API_ERROR_CODES.NOT_FOUND, 'Order not found');
  }
  if (order.status === 'CANCELLED') {
    return { alreadyCancelled: true, order, totalCancelledNow: 0 };
  }
  if (['DELIVERED', 'RETURNED'].includes(order.status)) {
    throw new DomainError(409, API_ERROR_CODES.CONFLICT, `Cannot cancel order in ${order.status} state`);
  }

  let anyShipped = false;
  let totalCancelledNow = 0;

  for (const it of order.items) {
    if (it.shippedQty > 0) anyShipped = true;
    const unfulfilled = it.quantity - it.shippedQty - it.cancelledQty;
    if (unfulfilled <= 0) continue;

    if (it.reservedQty > 0) {
      const locId = it.allocatedLocationId ?? order.allocatedLocationId;
      if (!locId) {
        throw new DomainError(409, API_ERROR_CODES.CONFLICT, 'Reserved item missing allocated location');
      }
      const components = await expandVariantComponentsInTx(
        tx,
        organizationId,
        it.variantId,
        it.reservedQty,
        it.componentSnapshotsJson,
      );
      for (const comp of components) {
        const relRes = await executeStockMutationInTx(tx, {
          organizationId,
          actorUserId,
          actorRole,
          variantId: comp.variantId,
          locationId: locId,
          movementType: 'RELEASE',
          quantity: comp.quantity,
          reason: `Cancel unfulfilled order ${order.orderNumber}: ${reason}`,
          referenceType: 'order_cancel',
          referenceId: order.id,
          idempotencyKey: deriveSubKey('ord-can', idempotencyKey, it.id, comp.variantId),
          correlationId,
          allowOrderReservationRelease: true,
          omsAuthorized: true,
          systemInternal,
        });
        if (relRes.idempotentReplay) {
          throw new DomainError(
            409,
            API_ERROR_CODES.CONFLICT,
            'Release idempotency key already consumed; use a fresh idempotency key to cancel',
          );
        }
      }
    }

    await tx.orderItem.update({
      where: { id: it.id },
      data: {
        reservedQty: 0,
        cancelledQty: it.cancelledQty + unfulfilled,
      },
    });
    await tx.orderReservation.updateMany({
      where: { organizationId, orderItemId: it.id, status: 'ACTIVE' },
      data: { status: 'RELEASED', reservedQty: 0 },
    });
    totalCancelledNow += unfulfilled;
  }

  const nextStatus = anyShipped ? 'SHIPPED' : 'CANCELLED';
  const updated = await tx.order.update({
    where: { id: order.id },
    data: {
      status: nextStatus,
      ...(nextStatus === 'CANCELLED' ? { cancelledAt: new Date() } : {}),
      ...(externalUpdatedAt ? { externalUpdatedAt } : {}),
    },
    include: { items: true },
  });

  await tx.orderEvent.create({
    data: {
      organizationId,
      orderId: order.id,
      eventType: 'ORDER_CANCELLED',
      fromStatus: order.status,
      toStatus: nextStatus,
      summary: `Cancelled ${String(totalCancelledNow)} unfulfilled unit(s): ${reason}`,
      actorUserId,
      correlationId,
    },
  });

  return { alreadyCancelled: false, order: updated, totalCancelledNow };
}

/**
 * Authoritative barcode / ISBN-10 / ISBN-13 / Master SKU lookup shared by WMS and POS.
 */
export async function resolveVariantIdsByScanCodeInTx(
  tx: Prisma.TransactionClient,
  organizationId: string,
  rawCode: string,
): Promise<string[]> {
  const clean = rawCode.trim();
  if (!clean) return [];
  const compactIsbn = clean.replace(/[-\s]/g, '').toUpperCase();
  const candidates = compactIsbn !== clean ? [clean, compactIsbn] : [clean];

  const [barcodeHits, skuHits] = await Promise.all([
    tx.productBarcode.findMany({
      where: { organizationId, barcodeValue: { in: candidates } },
      select: { variantId: true },
    }),
    tx.productVariant.findMany({
      where: { organizationId, masterSku: { equals: clean, mode: 'insensitive' } },
      select: { id: true },
    }),
  ]);

  return Array.from(new Set([...barcodeHits.map((b) => b.variantId), ...skuHits.map((s) => s.id)]));
}

/**
 * Authoritative sequential GST invoice number allocator (InvoiceSequence FOR UPDATE)
 * shared by OMS and POS.
 */
export async function allocateNextInvoiceNumberInTx(
  tx: Prisma.TransactionClient,
  organizationId: string,
  financialYear: string,
  prefix = 'INV',
): Promise<string> {
  await tx.$executeRaw`
    INSERT INTO public.invoice_sequences (organization_id, financial_year, prefix, next_number)
    VALUES (${organizationId}::uuid, ${financialYear}, ${prefix}, 1)
    ON CONFLICT ("organization_id", "financial_year", "prefix") DO NOTHING
  `;
  const seqRows = await tx.$queryRaw<Array<{ id: string; next_number: number }>>`
    SELECT id, next_number FROM public.invoice_sequences
    WHERE organization_id = ${organizationId}::uuid AND financial_year = ${financialYear} AND prefix = ${prefix}
    FOR UPDATE
  `;
  const seq = seqRows[0];
  if (!seq) throw new Error('Failed to lock invoice sequence');
  const invoiceNumber = `${prefix}/${financialYear}/${String(seq.next_number).padStart(5, '0')}`;
  await tx.invoiceSequence.update({
    where: { id: seq.id },
    data: { nextNumber: seq.next_number + 1 },
  });
  return invoiceNumber;
}

const TERMINAL_ORDER_STATUSES = new Set(['CANCELLED', 'DELIVERED', 'RETURNED', 'RETURN_REQUESTED']);

/**
 * Authoritative order fulfilment status recalculation based on current reserved/shipped quantities.
 * Ensures ALLOCATED always reflects active stock reservations; reverts to CONFIRMED when all reservations expire or release.
 */
export async function recalculateOrderFulfilmentStatusInTx(
  tx: Prisma.TransactionClient,
  organizationId: string,
  orderId: string,
): Promise<{ previousStatus: string; nextStatus: string; changed: boolean }> {
  const order = await tx.order.findFirst({
    where: { id: orderId, organizationId },
    select: {
      id: true,
      status: true,
      allocatedLocationId: true,
      confirmedAt: true,
      items: {
        select: {
          quantity: true,
          reservedQty: true,
          shippedQty: true,
          cancelledQty: true,
        },
      },
    },
  });
  if (!order) {
    throw new DomainError(404, 'NOT_FOUND', 'Order not found');
  }
  if (TERMINAL_ORDER_STATUSES.has(order.status)) {
    return { previousStatus: order.status, nextStatus: order.status, changed: false };
  }

  let totalActive = 0;
  let totalShipped = 0;
  let totalReserved = 0;
  for (const it of order.items) {
    totalActive += Math.max(0, it.quantity - it.cancelledQty);
    totalShipped += it.shippedQty;
    totalReserved += it.reservedQty;
  }

  let nextStatus: 'DRAFT' | 'CONFIRMED' | 'ALLOCATED' | 'PARTIALLY_SHIPPED' | 'SHIPPED';
  if (totalActive > 0 && totalShipped >= totalActive) {
    nextStatus = 'SHIPPED';
  } else if (totalShipped > 0) {
    nextStatus = 'PARTIALLY_SHIPPED';
  } else if (totalReserved > 0) {
    nextStatus = 'ALLOCATED';
  } else if (order.status === 'DRAFT' && !order.confirmedAt) {
    nextStatus = 'DRAFT';
  } else {
    nextStatus = 'CONFIRMED';
  }

  const shouldClearLocation = nextStatus === 'CONFIRMED' && totalShipped === 0 && totalReserved === 0 && order.allocatedLocationId !== null;
  const changed = nextStatus !== order.status;
  if (changed || shouldClearLocation) {
    await tx.order.update({
      where: { id: order.id },
      data: {
        status: nextStatus,
        ...(shouldClearLocation ? { allocatedLocationId: null } : {}),
      },
    });
  }

  return { previousStatus: order.status, nextStatus, changed };
}
