import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { API_ERROR_CODES, hasPermission } from '@sidomni/shared';
import {
  assertAuthorizedLocation,
  DomainError,
  executeStockMutationInTx,
  expandVariantComponentsInTx,
  lockOrCreateBalanceInTx,
  lockOrderAndItemsForUpdate,
  resolveAuthorizedLocationScope,
  resolveVariantIdsByScanCodeInTx,
} from '@sidomni/database';
import { randomUUID } from 'node:crypto';
import type { AuthContext } from '../../security/auth.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { serializeBigInts } from '../orders/orders-helpers';

@Injectable()
export class WmsService {
  constructor(private readonly prisma: PrismaService) {}

  private mapError(err: unknown): never {
    if (err instanceof DomainError) {
      if (err.statusCode === 403) throw new ForbiddenException({ errorCode: err.errorCode, message: err.message });
      if (err.statusCode === 404) throw new NotFoundException({ errorCode: err.errorCode, message: err.message });
      if (err.statusCode === 409) throw new ConflictException({ errorCode: err.errorCode, message: err.message });
      throw new BadRequestException({ errorCode: err.errorCode, message: err.message });
    }
    throw err;
  }

  private async getAuthorizedLocationFilter(auth: AuthContext, requestedLocationId?: string) {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      if (requestedLocationId) {
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, requestedLocationId);
        return [requestedLocationId];
      }
      const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
      if (scope.locationIds === null) return null; // ALL_LOCATIONS
      return Array.from(scope.locationIds);
    });
  }

  private buildPickingQueueWhere(organizationId: string, allowedIds: string[] | null) {
    return {
      organizationId,
      ...(allowedIds !== null ? { allocatedLocationId: { in: allowedIds } } : {}),
      status: { in: ['ALLOCATED', 'PARTIALLY_SHIPPED'] as ('ALLOCATED' | 'PARTIALLY_SHIPPED')[] },
      items: { some: { reservedQty: { gt: 0 } } },
    };
  }

  async getDashboard(auth: AuthContext, locationId?: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'warehouse:operate') && !hasPermission(auth.role, 'inventory:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate or inventory:read' });
    }
    try {
      const allowedIds = await this.getAuthorizedLocationFilter(auth, locationId);
      const locWhere = allowedIds !== null ? { locationId: { in: allowedIds } } : {};

      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const [
          openPickLists,
          pickingQueueOrders,
          qcPendingGrns,
          openCycleCounts,
          damagedBalances,
          recentMovements,
        ] = await Promise.all([
          tx.pickList.count({
            where: { organizationId: auth.organizationId, ...locWhere, status: { in: ['OPEN', 'IN_PROGRESS', 'PICKED'] } },
          }),
          tx.order.count({
            where: this.buildPickingQueueWhere(auth.organizationId, allowedIds),
          }),
          tx.goodsReceiptNote.count({
            where: { organizationId: auth.organizationId, ...locWhere, status: 'QC_PENDING' },
          }),
          tx.cycleCountSession.count({
            where: { organizationId: auth.organizationId, ...locWhere, status: { in: ['OPEN', 'IN_PROGRESS', 'PENDING_APPROVAL'] } },
          }),
          tx.inventoryBalance.aggregate({
            where: { organizationId: auth.organizationId, ...locWhere, damagedQty: { gt: 0 } },
            _sum: { damagedQty: true },
            _count: { id: true },
          }),
          tx.inventoryMovement.findMany({
            where: { organizationId: auth.organizationId, ...locWhere },
            orderBy: { createdAt: 'desc' },
            take: 15,
            include: {
              variant: { select: { masterSku: true, variantName: true, product: { select: { name: true } } } },
              location: { select: { code: true, name: true } },
            },
          }),
        ]);

        return {
          openPickLists,
          pickingQueueOrders,
          qcPendingGrns,
          openCycleCounts,
          damagedSkuCount: damagedBalances._count.id,
          damagedUnits: damagedBalances._sum.damagedQty ?? 0,
          recentMovements,
        };
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  /**
   * Authoritative Barcode, ISBN-10/13, and SKU scanner lookup.
   */
  async scanCode(auth: AuthContext, code: string, locationId?: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'warehouse:operate') && !hasPermission(auth.role, 'inventory:read') && !hasPermission(auth.role, 'pos:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Insufficient permissions for barcode lookup' });
    }
    const clean = code.trim();
    if (!clean) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Scan code is required' });
    }
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        if (locationId) {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, locationId);
        }

        const barcodeMatches = await tx.productBarcode.findMany({
          where: { organizationId: auth.organizationId, barcodeValue: clean },
          include: {
            variant: {
              include: {
                product: { select: { id: true, name: true, hsnCode: true, gstRateBps: true, status: true } },
                barcodes: true,
              },
            },
          },
        });

        const variantBySku = await tx.productVariant.findMany({
          where: { organizationId: auth.organizationId, masterSku: { equals: clean, mode: 'insensitive' } },
          include: {
            product: { select: { id: true, name: true, hsnCode: true, gstRateBps: true, status: true } },
            barcodes: true,
          },
        });

        const seen = new Map<string, (typeof variantBySku)[number]>();
        for (const bm of barcodeMatches) {
          seen.set(bm.variant.id, bm.variant);
        }
        for (const v of variantBySku) {
          seen.set(v.id, v);
        }

        const variants = Array.from(seen.values());
        const variantIds = variants.map((v) => v.id);

        const balances =
          variantIds.length > 0
            ? await tx.inventoryBalance.findMany({
                where: {
                  organizationId: auth.organizationId,
                  variantId: { in: variantIds },
                  ...(locationId ? { locationId } : {}),
                },
                include: {
                  location: { select: { id: true, code: true, name: true } },
                  bin: { select: { id: true, code: true, name: true } },
                },
              })
            : [];

        return {
          code: clean,
          disambiguationRequired: variants.length > 1,
          variants: variants.map((v) => ({
            ...v,
            balances: balances.filter((b) => b.variantId === v.id),
          })),
        };
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async getPickingQueue(auth: AuthContext, locationId?: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate' });
    }
    try {
      const allowedIds = await this.getAuthorizedLocationFilter(auth, locationId);
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const orders = await tx.order.findMany({
          where: this.buildPickingQueueWhere(auth.organizationId, allowedIds),
          orderBy: { createdAt: 'asc' },
          take: 50,
          include: {
            items: {
              where: { reservedQty: { gt: 0 } },
              orderBy: { id: 'asc' },
            },
          },
        });
        return orders.filter((o) => o.items.length > 0);
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async listPickLists(auth: AuthContext, locationId?: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate' });
    }
    try {
      const allowedIds = await this.getAuthorizedLocationFilter(auth, locationId);
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const lists = await tx.pickList.findMany({
          where: {
            organizationId: auth.organizationId,
            ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
          include: {
            items: { orderBy: { id: 'asc' } },
          },
        });
        const variantIds = Array.from(new Set(lists.flatMap((l) => l.items.map((i) => i.variantId))));
        const variants =
          variantIds.length > 0
            ? await tx.productVariant.findMany({
                where: { organizationId: auth.organizationId, id: { in: variantIds } },
                include: {
                  product: { select: { name: true } },
                  barcodes: { select: { barcodeValue: true, barcodeType: true } },
                },
              })
            : [];
        const vMap = new Map(variants.map((v) => [v.id, v]));
        return lists.map((l) => ({
          ...l,
          items: l.items.map((it) => ({ ...it, variant: vMap.get(it.variantId) ?? null })),
        }));
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async createPickList(
    auth: AuthContext,
    input: { locationId: string; orderIds: string[]; notes?: string },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate' });
    }
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, input.locationId);

        // Lock orders & items deterministically using shared OMS locker
        const sortedOrderIds = [...input.orderIds].sort();
        for (const oid of sortedOrderIds) {
          await lockOrderAndItemsForUpdate(tx, auth.organizationId, oid);
        }

        const orders = await tx.order.findMany({
          where: {
            organizationId: auth.organizationId,
            id: { in: input.orderIds },
            allocatedLocationId: input.locationId,
            status: { in: ['ALLOCATED', 'PARTIALLY_SHIPPED'] },
          },
          include: { items: { orderBy: { id: 'asc' } } },
        });
        if (orders.length === 0) {
          throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'No eligible allocated orders found at this location' });
        }

        const allOrderItemIds = orders.flatMap((o) => o.items.map((it) => it.id));
        const existingActivePickItems = await tx.pickListItem.findMany({
          where: {
            organizationId: auth.organizationId,
            orderItemId: { in: allOrderItemIds },
            pickList: { status: { in: ['OPEN', 'IN_PROGRESS', 'PICKED', 'PACKED'] } },
          },
          select: { orderItemId: true },
        });
        if (existingActivePickItems.length > 0) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'One or more order items already belong to an active or packed unshipped pick list',
          });
        }

        const itemCreates: Array<{
          orderId: string;
          orderItemId: string;
          variantId: string;
          requiredQty: number;
        }> = [];
        for (const o of orders) {
          for (const it of o.items) {
            const rem = Math.min(it.reservedQty, it.quantity - it.shippedQty - it.cancelledQty);
            if (rem > 0) {
              const components = await expandVariantComponentsInTx(
                tx,
                auth.organizationId,
                it.variantId,
                rem,
                it.componentSnapshotsJson,
              );
              for (const comp of components) {
                itemCreates.push({
                  orderId: o.id,
                  orderItemId: it.id,
                  variantId: comp.variantId,
                  requiredQty: comp.quantity,
                });
              }
            }
          }
        }
        if (itemCreates.length === 0) {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'Selected orders have no reserved quantities to pick' });
        }

        const pickListNumber = `PL-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
        const pl = await tx.pickList.create({
          data: {
            organizationId: auth.organizationId,
            pickListNumber,
            locationId: input.locationId,
            status: 'OPEN',
            assignedUserId: auth.userId,
            createdByUserId: auth.userId,
            notes: input.notes?.trim() || null,
            items: {
              create: itemCreates.map((c) => ({
                orderId: c.orderId,
                orderItemId: c.orderItemId,
                variantId: c.variantId,
                requiredQty: c.requiredQty,
              })),
            },
          },
          include: { items: true },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'WMS_PICK_LIST_CREATED',
            resourceType: 'pick_list',
            resourceId: pl.id,
            correlationId,
            metadata: { pickListNumber, locationId: input.locationId, itemCount: itemCreates.length },
          },
        });
        return pl;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  async scanPickListItem(
    auth: AuthContext,
    pickListId: string,
    input: { code: string; quantity?: number; idempotencyKey: string },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate' });
    }
    const qty = input.quantity ?? 1;
    if (!Number.isInteger(qty) || qty <= 0) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Scan quantity must be a positive integer' });
    }

    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM public.pick_lists
          WHERE id = ${pickListId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const pl = await tx.pickList.findFirst({
          where: { id: pickListId, organizationId: auth.organizationId },
          include: { items: { orderBy: { id: 'asc' } } },
        });
        if (!pl) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Pick list not found' });
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, pl.locationId);

        if (pl.status === 'PACKED' || pl.status === 'CANCELLED') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `Pick list is already ${pl.status}` });
        }

        // Prevent duplicate scan using oms_idempotency_keys
        const existingIdem = await tx.omsIdempotencyKey.findUnique({
          where: { organizationId_idempotencyKey: { organizationId: auth.organizationId, idempotencyKey: input.idempotencyKey } },
        });
        if (existingIdem) {
          return { idempotentReplay: true, pickList: pl };
        }

        const cleanCode = input.code.trim();
        const matchedIds = await resolveVariantIdsByScanCodeInTx(tx, auth.organizationId, cleanCode);
        const matchedVariantIds = new Set<string>(matchedIds);

        if (matchedVariantIds.size === 0) {
          throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: `No SKU or barcode matched "${cleanCode}"` });
        }

        const targetItem = pl.items.find(
          (it) => matchedVariantIds.has(it.variantId) && it.pickedQty < it.requiredQty,
        );
        if (!targetItem) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: `Scanned code "${cleanCode}" has no remaining unpicked quantity on this pick list`,
          });
        }

        // Revalidate linked order, warehouse & active reservation before allowing pick
        await lockOrderAndItemsForUpdate(tx, auth.organizationId, targetItem.orderId);
        await tx.$queryRaw`
          SELECT id FROM public.order_reservations
          WHERE order_id = ${targetItem.orderId}::uuid AND organization_id = ${auth.organizationId}::uuid AND status = 'ACTIVE'
          ORDER BY id ASC
          FOR UPDATE
        `;
        const linkedOrder = await tx.order.findFirst({
          where: { id: targetItem.orderId, organizationId: auth.organizationId },
          include: {
            items: { where: { id: targetItem.orderItemId } },
            reservations: { where: { orderItemId: targetItem.orderItemId, status: 'ACTIVE' } },
          },
        });
        const linkedOrdItem = linkedOrder?.items[0];
        if (!linkedOrder || !linkedOrdItem || !['ALLOCATED', 'PARTIALLY_SHIPPED'].includes(linkedOrder.status)) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: `Cannot pick item: order is in ${linkedOrder?.status ?? 'UNKNOWN'} state`,
          });
        }
        if (linkedOrder.allocatedLocationId !== pl.locationId) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Cannot pick item: order warehouse allocation changed',
          });
        }
        const now = new Date();
        const validActiveResQty = linkedOrder.reservations
          .filter((r) => !r.expiresAt || r.expiresAt > now)
          .reduce((acc, r) => acc + r.reservedQty, 0);
        const maxReservableOrderQty = Math.min(
          linkedOrdItem.reservedQty,
          validActiveResQty,
          linkedOrdItem.quantity - linkedOrdItem.shippedQty - linkedOrdItem.cancelledQty,
        );
        if (maxReservableOrderQty <= 0) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Cannot pick item: order reservation is expired, cancelled, or already shipped',
          });
        }
        const validComponents = await expandVariantComponentsInTx(
          tx,
          auth.organizationId,
          linkedOrdItem.variantId,
          maxReservableOrderQty,
          linkedOrdItem.componentSnapshotsJson,
        );
        const maxComponentQty = validComponents.find((c) => c.variantId === targetItem.variantId)?.quantity ?? 0;

        const nextPicked = targetItem.pickedQty + qty;
        if (nextPicked > targetItem.requiredQty || nextPicked > maxComponentQty) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: `Over-pick blocked: max valid reserved quantity for this component is ${String(Math.min(targetItem.requiredQty, maxComponentQty))}`,
          });
        }

        await tx.pickListItem.update({
          where: { id: targetItem.id },
          data: {
            pickedQty: nextPicked,
            status: nextPicked >= targetItem.requiredQty ? 'PICKED' : 'PENDING',
            lastScannedBarcode: cleanCode,
            scannedAt: new Date(),
          },
        });

        const updatedItems = await tx.pickListItem.findMany({
          where: { pickListId: pl.id },
          orderBy: { id: 'asc' },
        });
        const allPicked = updatedItems.every((i) => i.pickedQty >= i.requiredQty);
        const updatedPl = await tx.pickList.update({
          where: { id: pl.id },
          data: {
            status: allPicked ? 'PICKED' : 'IN_PROGRESS',
            pickedAt: allPicked ? new Date() : pl.pickedAt,
          },
          include: { items: { orderBy: { id: 'asc' } } },
        });

        await tx.omsIdempotencyKey.create({
          data: {
            organizationId: auth.organizationId,
            idempotencyKey: input.idempotencyKey,
            operation: 'WMS_PICK_SCAN',
            payloadHash: cleanCode,
            resourceType: 'pick_list',
            resourceId: pl.id,
            locationId: pl.locationId,
            responseJson: { pickListId: pl.id, pickListItemId: targetItem.id, pickedQty: nextPicked },
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'WMS_PICK_SCANNED',
            resourceType: 'pick_list',
            resourceId: pl.id,
            correlationId,
            metadata: { code: cleanCode, qty, pickListItemId: targetItem.id },
          },
        });

        return { idempotentReplay: false, pickList: updatedPl };
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  async packPickList(auth: AuthContext, pickListId: string, correlationId: string) {
    if (!hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate' });
    }
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM public.pick_lists
          WHERE id = ${pickListId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const pl = await tx.pickList.findFirst({
          where: { id: pickListId, organizationId: auth.organizationId },
          include: { items: true },
        });
        if (!pl) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Pick list not found' });
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, pl.locationId);

        if (pl.status === 'PACKED') return pl;
        if (pl.status !== 'PICKED') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'All pick list items must be picked before packing' });
        }

        // Lock & revalidate all linked orders & active reservations before packing
        const orderIds = Array.from(new Set(pl.items.map((i) => i.orderId))).sort();
        for (const oid of orderIds) {
          await lockOrderAndItemsForUpdate(tx, auth.organizationId, oid);
          await tx.$queryRaw`
            SELECT id FROM public.order_reservations
            WHERE order_id = ${oid}::uuid AND organization_id = ${auth.organizationId}::uuid AND status = 'ACTIVE'
            ORDER BY id ASC
            FOR UPDATE
          `;
        }
        const orders = await tx.order.findMany({
          where: { organizationId: auth.organizationId, id: { in: orderIds } },
          include: { items: true, reservations: { where: { status: 'ACTIVE' } } },
        });
        const orderMap = new Map(orders.map((o) => [o.id, o]));
        const now = new Date();
        for (const it of pl.items) {
          const ord = orderMap.get(it.orderId);
          const ordItem = ord?.items.find((oi) => oi.id === it.orderItemId);
          if (!ord || !ordItem || !['ALLOCATED', 'PARTIALLY_SHIPPED'].includes(ord.status)) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Cannot pack: order ${ord?.orderNumber ?? it.orderId} is in ${ord?.status ?? 'UNKNOWN'} state`,
            });
          }
          if (ord.allocatedLocationId !== pl.locationId) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Cannot pack: order ${ord.orderNumber} warehouse allocation changed`,
            });
          }
          const validActiveRes = ord.reservations
            .filter((r) => r.orderItemId === it.orderItemId && (!r.expiresAt || r.expiresAt > now))
            .reduce((acc, r) => acc + r.reservedQty, 0);
          const maxOrderQty = Math.min(
            ordItem.reservedQty,
            validActiveRes,
            ordItem.quantity - ordItem.shippedQty - ordItem.cancelledQty,
          );
          if (maxOrderQty <= 0) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Cannot pack: reservation for ${ord.orderNumber} is expired or released`,
            });
          }
          const validComponents = await expandVariantComponentsInTx(
            tx,
            auth.organizationId,
            ordItem.variantId,
            maxOrderQty,
            ordItem.componentSnapshotsJson,
          );
          const maxComponentQty = validComponents.find((c) => c.variantId === it.variantId)?.quantity ?? 0;
          if (it.pickedQty > maxComponentQty) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Cannot pack: picked qty (${String(it.pickedQty)}) exceeds current valid reservation (${String(maxComponentQty)}) for ${ord.orderNumber}`,
            });
          }
        }

        for (const it of pl.items) {
          await tx.pickListItem.update({
            where: { id: it.id },
            data: { packedQty: it.pickedQty, status: 'PACKED' },
          });
        }

        const updated = await tx.pickList.update({
          where: { id: pl.id },
          data: { status: 'PACKED', packedAt: new Date() },
          include: { items: true },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'WMS_PICK_LIST_PACKED',
            resourceType: 'pick_list',
            resourceId: pl.id,
            correlationId,
            metadata: { pickListNumber: pl.pickListNumber, locationId: pl.locationId },
          },
        });
        return updated;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  async cancelPickList(auth: AuthContext, pickListId: string, correlationId: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate' });
    }
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM public.pick_lists
          WHERE id = ${pickListId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const pl = await tx.pickList.findFirst({
          where: { id: pickListId, organizationId: auth.organizationId },
        });
        if (!pl) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Pick list not found' });
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, pl.locationId);
        if (pl.status === 'CANCELLED') return pl;

        const updated = await tx.pickList.update({
          where: { id: pl.id },
          data: { status: 'CANCELLED' },
          include: { items: true },
        });
        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'WMS_PICK_LIST_CANCELLED',
            resourceType: 'pick_list',
            resourceId: pl.id,
            correlationId,
            metadata: { pickListNumber: pl.pickListNumber, fromStatus: pl.status },
          },
        });
        return updated;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  async reopenPickList(auth: AuthContext, pickListId: string, correlationId: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate' });
    }
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM public.pick_lists
          WHERE id = ${pickListId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const pl = await tx.pickList.findFirst({
          where: { id: pickListId, organizationId: auth.organizationId },
          include: { items: true },
        });
        if (!pl) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Pick list not found' });
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, pl.locationId);
        if (pl.status !== 'PACKED') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'Only PACKED pick lists can be reopened' });
        }

        for (const it of pl.items) {
          await tx.pickListItem.update({
            where: { id: it.id },
            data: {
              packedQty: 0,
              status: it.pickedQty >= it.requiredQty ? 'PICKED' : 'PENDING',
            },
          });
        }
        const allPicked = pl.items.every((it) => it.pickedQty >= it.requiredQty);
        const updated = await tx.pickList.update({
          where: { id: pl.id },
          data: { status: allPicked ? 'PICKED' : 'IN_PROGRESS', packedAt: null },
          include: { items: { orderBy: { id: 'asc' } } },
        });
        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'WMS_PICK_LIST_REOPENED',
            resourceType: 'pick_list',
            resourceId: pl.id,
            correlationId,
            metadata: { pickListNumber: pl.pickListNumber },
          },
        });
        return updated;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  async listDamagedStock(auth: AuthContext, locationId?: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'warehouse:operate') && !hasPermission(auth.role, 'inventory:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate or inventory:read' });
    }
    try {
      const allowedIds = await this.getAuthorizedLocationFilter(auth, locationId);
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        return tx.inventoryBalance.findMany({
          where: {
            organizationId: auth.organizationId,
            ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
            damagedQty: { gt: 0 },
          },
          include: {
            variant: { select: { id: true, masterSku: true, variantName: true, product: { select: { name: true } } } },
            location: { select: { id: true, code: true, name: true } },
            bin: { select: { id: true, code: true, name: true } },
          },
          orderBy: { updatedAt: 'desc' },
        });
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async mutateDamagedStock(
    auth: AuthContext,
    input: {
      variantId: string;
      locationId: string;
      binId?: string | null;
      action: 'DAMAGE_MARK' | 'DAMAGE_RECOVER';
      quantity: number;
      reason: string;
      idempotencyKey: string;
    },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'inventory:adjust')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires inventory:adjust' });
    }
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        return executeStockMutationInTx(tx, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorRole: auth.role,
          variantId: input.variantId,
          locationId: input.locationId,
          binId: input.binId ?? null,
          movementType: input.action,
          quantity: input.quantity,
          reason: input.reason,
          referenceType: 'wms_damaged_stock',
          idempotencyKey: input.idempotencyKey,
          correlationId,
        });
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  async listCycleCounts(auth: AuthContext, locationId?: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'warehouse:operate') && !hasPermission(auth.role, 'inventory:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate or inventory:read' });
    }
    try {
      const allowedIds = await this.getAuthorizedLocationFilter(auth, locationId);
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const sessions = await tx.cycleCountSession.findMany({
          where: {
            organizationId: auth.organizationId,
            ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
          },
          orderBy: { createdAt: 'desc' },
          take: 30,
          include: { lines: { orderBy: { id: 'asc' } } },
        });
        const variantIds = Array.from(new Set(sessions.flatMap((s) => s.lines.map((l) => l.variantId))));
        const variants =
          variantIds.length > 0
            ? await tx.productVariant.findMany({
                where: { organizationId: auth.organizationId, id: { in: variantIds } },
                include: { product: { select: { name: true } } },
              })
            : [];
        const vMap = new Map(variants.map((v) => [v.id, v]));
        return sessions.map((s) => ({
          ...s,
          lines: s.lines.map((l) => ({ ...l, variant: vMap.get(l.variantId) ?? null })),
        }));
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async createCycleCount(
    auth: AuthContext,
    input: { locationId: string; variantIds?: string[]; notes?: string },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate' });
    }
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, input.locationId);

        const balances = await tx.inventoryBalance.findMany({
          where: {
            organizationId: auth.organizationId,
            locationId: input.locationId,
            ...(input.variantIds && input.variantIds.length > 0 ? { variantId: { in: input.variantIds } } : {}),
          },
          orderBy: { variantId: 'asc' },
          take: 200,
        });
        if (balances.length === 0) {
          throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'No inventory balances found at this location to count' });
        }

        const countNumber = `CC-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
        const session = await tx.cycleCountSession.create({
          data: {
            organizationId: auth.organizationId,
            countNumber,
            locationId: input.locationId,
            status: 'OPEN',
            createdByUserId: auth.userId,
            notes: input.notes?.trim() || null,
            lines: {
              create: balances.map((b) => ({
                variantId: b.variantId,
                binId: b.binId,
                expectedQty: b.physicalQty,
              })),
            },
          },
          include: { lines: true },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'WMS_CYCLE_COUNT_CREATED',
            resourceType: 'cycle_count_session',
            resourceId: session.id,
            correlationId,
            metadata: { countNumber, locationId: input.locationId, lineCount: balances.length },
          },
        });
        return session;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  async recordCycleCount(
    auth: AuthContext,
    sessionId: string,
    input: {
      counts: Array<{ lineId: string; countedQty: number; discrepancyReason?: string }>;
      submitForApproval?: boolean;
    },
  ) {
    if (!hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate' });
    }
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM public.cycle_count_sessions
          WHERE id = ${sessionId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const session = await tx.cycleCountSession.findFirst({
          where: { id: sessionId, organizationId: auth.organizationId },
          include: { lines: true },
        });
        if (!session) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Cycle count session not found' });
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, session.locationId);

        if (session.status === 'APPROVED' || session.status === 'CANCELLED') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `Cycle count is already ${session.status}` });
        }

        const lineMap = new Map(session.lines.map((l) => [l.id, l]));
        for (const c of input.counts) {
          if (!Number.isInteger(c.countedQty) || c.countedQty < 0) {
            throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Counted quantity must be a non-negative integer' });
          }
          const line = lineMap.get(c.lineId);
          if (!line) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: `Cycle count line ${c.lineId} not found` });
          await tx.cycleCountLine.update({
            where: { id: line.id },
            data: {
              countedQty: c.countedQty,
              varianceQty: c.countedQty - line.expectedQty,
              discrepancyReason: c.discrepancyReason?.trim() || null,
            },
          });
        }

        return tx.cycleCountSession.update({
          where: { id: session.id },
          data: { status: input.submitForApproval ? 'PENDING_APPROVAL' : 'IN_PROGRESS' },
          include: { lines: true },
        });
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  async approveCycleCount(auth: AuthContext, sessionId: string, correlationId: string) {
    if (!hasPermission(auth.role, 'inventory:adjust')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires inventory:adjust to approve cycle count adjustments' });
    }
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM public.cycle_count_sessions
          WHERE id = ${sessionId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const session = await tx.cycleCountSession.findFirst({
          where: { id: sessionId, organizationId: auth.organizationId },
          include: { lines: { orderBy: { id: 'asc' } } },
        });
        if (!session) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Cycle count session not found' });
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, session.locationId);

        if (session.status === 'APPROVED') return session;
        if (session.status !== 'PENDING_APPROVAL') {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: `Cycle count must be in PENDING_APPROVAL state before approval (current: ${session.status})`,
          });
        }

        for (const line of session.lines) {
          if (line.countedQty === null) {
            throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'All cycle count lines must be counted before approval' });
          }
          // Lock balance row and detect stale cycle count snapshot
          const lockedBalance = await lockOrCreateBalanceInTx(
            tx,
            auth.organizationId,
            line.variantId,
            session.locationId,
            line.binId,
          );
          if (lockedBalance.physical_qty !== line.expectedQty) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Stale cycle count snapshot for variant ${line.variantId}: expected ${String(line.expectedQty)}, current physical ${String(lockedBalance.physical_qty)}. Please recount.`,
            });
          }
          if (line.varianceQty !== 0) {
            const movementType = line.varianceQty > 0 ? 'POSITIVE_ADJUSTMENT' : 'NEGATIVE_ADJUSTMENT';
            const mut = await executeStockMutationInTx(tx, {
              organizationId: auth.organizationId,
              actorUserId: auth.userId,
              actorRole: auth.role,
              variantId: line.variantId,
              locationId: session.locationId,
              binId: line.binId,
              movementType,
              quantity: Math.abs(line.varianceQty),
              reason: `Cycle count ${session.countNumber}: ${line.discrepancyReason ?? 'Physical count reconciliation'}`,
              referenceType: 'cycle_count',
              referenceId: session.id,
              idempotencyKey: `cc-adj:${session.id}:${line.id}`,
              correlationId,
            });
            await tx.cycleCountLine.update({
              where: { id: line.id },
              data: {
                resolutionAction: 'ADJUST_STOCK',
                resolvedAt: new Date(),
                movementId: mut.movement.id,
              },
            });
          } else {
            await tx.cycleCountLine.update({
              where: { id: line.id },
              data: { resolutionAction: 'NONE', resolvedAt: new Date() },
            });
          }
        }

        const updated = await tx.cycleCountSession.update({
          where: { id: session.id },
          data: { status: 'APPROVED', approvedByUserId: auth.userId, approvedAt: new Date() },
          include: { lines: true },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'WMS_CYCLE_COUNT_APPROVED',
            resourceType: 'cycle_count_session',
            resourceId: session.id,
            correlationId,
            metadata: { countNumber: session.countNumber, locationId: session.locationId },
          },
        });
        return updated;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

}
