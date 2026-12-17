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
  resolveAuthorizedLocationScope,
} from '@sidomni/database';
import { randomUUID } from 'node:crypto';
import type { AuthContext } from '../../security/auth.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { computeGstLine, computeOmsPayloadHash, serializeBigInts } from '../orders/orders-helpers';

@Injectable()
export class PurchasingService {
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

  async listSuppliers(auth: AuthContext) {
    if (!hasPermission(auth.role, 'purchasing:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires purchasing:read' });
    }
    const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      return tx.supplier.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: { name: 'asc' },
        include: {
          products: { orderBy: { createdAt: 'desc' } },
        },
      });
    });
    return serializeBigInts(data);
  }

  async createSupplier(
    auth: AuthContext,
    input: {
      code: string;
      name: string;
      gstin?: string;
      contactName?: string;
      email?: string;
      phone?: string;
      address?: string;
      paymentTermsDays?: number;
    },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'purchasing:write')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires purchasing:write' });
    }
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const existing = await tx.supplier.findUnique({
          where: { organizationId_code: { organizationId: auth.organizationId, code: input.code.trim().toUpperCase() } },
        });
        if (existing) {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `Supplier code ${input.code} already exists` });
        }
        const sup = await tx.supplier.create({
          data: {
            organizationId: auth.organizationId,
            code: input.code.trim().toUpperCase(),
            name: input.name.trim(),
            gstin: input.gstin?.trim().toUpperCase() || null,
            contactName: input.contactName?.trim() || null,
            email: input.email?.trim() || null,
            phone: input.phone?.trim() || null,
            address: input.address?.trim() || null,
            paymentTermsDays: input.paymentTermsDays ?? 30,
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'PURCHASING_SUPPLIER_CREATED',
            resourceType: 'supplier',
            resourceId: sup.id,
            correlationId,
            metadata: { code: sup.code, name: sup.name },
          },
        });
        return sup;
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async upsertSupplierProduct(
    auth: AuthContext,
    input: {
      supplierId: string;
      variantId: string;
      supplierSku?: string;
      unitCostPaise: number;
      leadTimeDays?: number;
      minOrderQty?: number;
      isPreferred?: boolean;
    },
  ) {
    if (!hasPermission(auth.role, 'purchasing:write')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires purchasing:write' });
    }
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const [sup, variant] = await Promise.all([
          tx.supplier.findFirst({ where: { id: input.supplierId, organizationId: auth.organizationId } }),
          tx.productVariant.findFirst({ where: { id: input.variantId, organizationId: auth.organizationId } }),
        ]);
        if (!sup) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Supplier not found' });
        if (!variant) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Variant not found' });

        return tx.supplierProduct.upsert({
          where: {
            organizationId_supplierId_variantId: {
              organizationId: auth.organizationId,
              supplierId: input.supplierId,
              variantId: input.variantId,
            },
          },
          update: {
            supplierSku: input.supplierSku?.trim() || null,
            unitCostPaise: BigInt(input.unitCostPaise),
            leadTimeDays: input.leadTimeDays ?? 7,
            minOrderQty: input.minOrderQty ?? 1,
            isPreferred: input.isPreferred ?? false,
          },
          create: {
            organizationId: auth.organizationId,
            supplierId: input.supplierId,
            variantId: input.variantId,
            supplierSku: input.supplierSku?.trim() || null,
            unitCostPaise: BigInt(input.unitCostPaise),
            leadTimeDays: input.leadTimeDays ?? 7,
            minOrderQty: input.minOrderQty ?? 1,
            isPreferred: input.isPreferred ?? false,
          },
        });
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async getReorderSuggestions(auth: AuthContext, locationId?: string) {
    if (!hasPermission(auth.role, 'purchasing:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires purchasing:read' });
    }
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        if (locationId) {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, locationId);
        }
        const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
        const allowedIds = locationId
          ? [locationId]
          : scope.locationIds === null
            ? null
            : Array.from(scope.locationIds);

        const variants = await tx.productVariant.findMany({
          where: { organizationId: auth.organizationId, status: 'ACTIVE', reorderLevel: { gt: 0 } },
          include: {
            product: { select: { name: true } },
            balances: {
              where: allowedIds !== null ? { locationId: { in: allowedIds } } : undefined,
              include: { location: { select: { id: true, code: true, name: true } } },
            },
          },
        });

        const variantIds = variants.map((v) => v.id);
        const supplierMappings =
          variantIds.length > 0
            ? await tx.supplierProduct.findMany({
                where: { organizationId: auth.organizationId, variantId: { in: variantIds } },
                include: { supplier: { select: { id: true, code: true, name: true } } },
                orderBy: [{ isPreferred: 'desc' }, { unitCostPaise: 'asc' }],
              })
            : [];

        const suggestions: Array<Record<string, unknown>> = [];
        for (const v of variants) {
          const sellable = v.balances.reduce((acc, b) => acc + Math.max(0, b.physicalQty - b.reservedQty - b.damagedQty), 0);
          const inTransit = v.balances.reduce((acc, b) => acc + b.inTransitQty, 0);
          if (sellable + inTransit <= v.reorderLevel) {
            const preferred = supplierMappings.find((m) => m.variantId === v.id) ?? null;
            const suggestedQty = Math.max(preferred?.minOrderQty ?? 1, v.reorderLevel * 2 - (sellable + inTransit));
            suggestions.push({
              variantId: v.id,
              masterSku: v.masterSku,
              productName: `${v.product.name} — ${v.variantName}`,
              sellableQty: sellable,
              inTransitQty: inTransit,
              reorderLevel: v.reorderLevel,
              suggestedOrderQty: suggestedQty,
              preferredSupplier: preferred
                ? {
                    supplierId: preferred.supplier.id,
                    supplierCode: preferred.supplier.code,
                    supplierName: preferred.supplier.name,
                    unitCostPaise: preferred.unitCostPaise,
                    leadTimeDays: preferred.leadTimeDays,
                  }
                : null,
            });
          }
        }
        return suggestions;
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async listPurchaseOrders(auth: AuthContext) {
    if (!hasPermission(auth.role, 'purchasing:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires purchasing:read' });
    }
    const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
      const allowedIds = scope.locationIds === null ? null : Array.from(scope.locationIds);
      return tx.purchaseOrder.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          supplier: { select: { id: true, code: true, name: true } },
          items: { orderBy: { id: 'asc' } },
          grns: { select: { id: true, grnNumber: true, status: true, receivedAt: true } },
        },
      });
    });
    return serializeBigInts(data);
  }

  async createPurchaseOrder(
    auth: AuthContext,
    input: {
      supplierId: string;
      locationId: string;
      gstType?: 'INTRA_STATE' | 'INTER_STATE';
      expectedDate?: string;
      notes?: string;
      submitForApproval?: boolean;
      idempotencyKey: string;
      items: Array<{ variantId: string; orderedQty: number; unitCostPaise: number }>;
    },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'purchasing:write')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires purchasing:write' });
    }
    const payloadHash = computeOmsPayloadHash('CREATE_PO', {
      supplierId: input.supplierId,
      locationId: input.locationId,
      gstType: input.gstType ?? 'INTRA_STATE',
      expectedDate: input.expectedDate ?? null,
      notes: input.notes?.trim() ?? null,
      submitForApproval: Boolean(input.submitForApproval),
      items: input.items,
    });
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, input.locationId);

        const existing = await tx.purchaseOrder.findUnique({
          where: { organizationId_idempotencyKey: { organizationId: auth.organizationId, idempotencyKey: input.idempotencyKey } },
          include: { items: true, supplier: true },
        });
        if (existing) {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, existing.locationId);
          const hit = await tx.omsIdempotencyKey.findUnique({
            where: { organizationId_idempotencyKey: { organizationId: auth.organizationId, idempotencyKey: `po:${input.idempotencyKey}` } },
          });
          if (hit && (hit.operation !== 'CREATE_PO' || hit.payloadHash !== payloadHash)) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: 'Idempotency key reused with a conflicting Purchase Order payload',
            });
          }
          if (!hit && (existing.supplierId !== input.supplierId || existing.locationId !== input.locationId)) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: 'Idempotency key reused with a conflicting Purchase Order payload',
            });
          }
          return { idempotentReplay: true, purchaseOrder: existing };
        }

        const [sup, loc] = await Promise.all([
          tx.supplier.findFirst({ where: { id: input.supplierId, organizationId: auth.organizationId, isActive: true } }),
          tx.location.findFirst({ where: { id: input.locationId, organizationId: auth.organizationId, isActive: true } }),
        ]);
        if (!sup) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Active supplier not found' });
        if (!loc) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Active location not found' });

        const gstType = input.gstType ?? 'INTRA_STATE';
        let subtotal = 0n;
        let totalTax = 0n;
        let total = 0n;
        const itemCreates: Array<{
          variantId: string;
          skuSnapshot: string;
          productNameSnapshot: string;
          hsnCodeSnapshot: string | null;
          gstRateBps: number;
          orderedQty: number;
          unitCostPaise: bigint;
          taxPaise: bigint;
          lineTotalPaise: bigint;
        }> = [];

        for (const it of input.items) {
          const variant = await tx.productVariant.findFirst({
            where: { id: it.variantId, organizationId: auth.organizationId },
            include: { product: true },
          });
          if (!variant) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: `Variant ${it.variantId} not found` });

          const gst = computeGstLine({
            quantity: it.orderedQty,
            unitPricePaise: it.unitCostPaise,
            discountPaise: 0,
            gstRateBps: variant.product.gstRateBps,
            gstType,
          });
          subtotal += gst.taxable;
          totalTax += gst.totalTax;
          total += gst.lineTotal;

          itemCreates.push({
            variantId: variant.id,
            skuSnapshot: variant.masterSku,
            productNameSnapshot: `${variant.product.name} — ${variant.variantName}`,
            hsnCodeSnapshot: variant.product.hsnCode,
            gstRateBps: variant.product.gstRateBps,
            orderedQty: it.orderedQty,
            unitCostPaise: BigInt(it.unitCostPaise),
            taxPaise: gst.totalTax,
            lineTotalPaise: gst.lineTotal,
          });
        }

        const poNumber = `PO-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
        const po = await tx.purchaseOrder.create({
          data: {
            organizationId: auth.organizationId,
            poNumber,
            supplierId: sup.id,
            locationId: loc.id,
            status: input.submitForApproval ? 'PENDING_APPROVAL' : 'DRAFT',
            subtotalPaise: subtotal,
            taxPaise: totalTax,
            totalPaise: total,
            gstType,
            expectedDate: input.expectedDate ? new Date(input.expectedDate) : null,
            notes: input.notes?.trim() || null,
            idempotencyKey: input.idempotencyKey,
            createdByUserId: auth.userId,
            items: { create: itemCreates },
          },
          include: { items: true, supplier: true },
        });

        await tx.omsIdempotencyKey.create({
          data: {
            organizationId: auth.organizationId,
            idempotencyKey: `po:${input.idempotencyKey}`,
            operation: 'CREATE_PO',
            payloadHash,
            resourceType: 'purchase_order',
            resourceId: po.id,
            locationId: loc.id,
            responseJson: { poId: po.id },
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'PURCHASING_PO_CREATED',
            resourceType: 'purchase_order',
            resourceId: po.id,
            correlationId,
            metadata: { poNumber, supplierId: sup.id, locationId: loc.id, totalPaise: total.toString() },
          },
        });
        return { idempotentReplay: false, purchaseOrder: po };
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  async transitionPurchaseOrder(
    auth: AuthContext,
    poId: string,
    action: 'SUBMIT' | 'APPROVE' | 'CANCEL',
    correlationId: string,
  ) {
    const requiredPerm = action === 'APPROVE' ? 'purchasing:approve' : 'purchasing:write';
    if (!hasPermission(auth.role, requiredPerm)) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: `Requires ${requiredPerm}` });
    }
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM public.purchase_orders
          WHERE id = ${poId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const po = await tx.purchaseOrder.findFirst({
          where: { id: poId, organizationId: auth.organizationId },
        });
        if (!po) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Purchase order not found' });
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, po.locationId);

        let nextStatus: string;
        if (action === 'SUBMIT') {
          if (po.status !== 'DRAFT') throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'Only DRAFT POs can be submitted' });
          nextStatus = 'PENDING_APPROVAL';
        } else if (action === 'APPROVE') {
          if (!['DRAFT', 'PENDING_APPROVAL'].includes(po.status)) {
            throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `Cannot approve PO in ${po.status} status` });
          }
          nextStatus = 'APPROVED';
        } else {
          if (['RECEIVED', 'PARTIALLY_RECEIVED', 'CANCELLED'].includes(po.status)) {
            throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `Cannot cancel PO in ${po.status} status` });
          }
          nextStatus = 'CANCELLED';
        }

        const updated = await tx.purchaseOrder.update({
          where: { id: po.id },
          data: {
            status: nextStatus,
            ...(action === 'APPROVE' ? { approvedByUserId: auth.userId, approvedAt: new Date() } : {}),
          },
          include: { items: true, supplier: true },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: `PURCHASING_PO_${action}`,
            resourceType: 'purchase_order',
            resourceId: po.id,
            correlationId,
            metadata: { poNumber: po.poNumber, fromStatus: po.status, toStatus: nextStatus },
          },
        });
        return updated;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  async listGrns(auth: AuthContext) {
    if (!hasPermission(auth.role, 'purchasing:read') && !hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires purchasing:read or warehouse:operate' });
    }
    const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
      const allowedIds = scope.locationIds === null ? null : Array.from(scope.locationIds);
      return tx.goodsReceiptNote.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          items: { orderBy: { id: 'asc' } },
          purchaseOrder: { select: { id: true, poNumber: true, supplier: { select: { name: true } } } },
        },
      });
    });
    return serializeBigInts(data);
  }

  async createGrn(
    auth: AuthContext,
    input: {
      purchaseOrderId?: string;
      supplierId?: string;
      locationId: string;
      notes?: string;
      idempotencyKey: string;
      items: Array<{
        poItemId?: string;
        variantId: string;
        binId?: string | null;
        receivedQty: number;
        unitCostPaise: number;
      }>;
    },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'warehouse:operate') && !hasPermission(auth.role, 'purchasing:write')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate or purchasing:write' });
    }
    const payloadHash = computeOmsPayloadHash('CREATE_GRN', {
      purchaseOrderId: input.purchaseOrderId ?? null,
      supplierId: input.supplierId ?? null,
      locationId: input.locationId,
      notes: input.notes?.trim() ?? null,
      items: input.items,
    });
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, input.locationId);

        const existing = await tx.goodsReceiptNote.findUnique({
          where: { organizationId_idempotencyKey: { organizationId: auth.organizationId, idempotencyKey: input.idempotencyKey } },
          include: { items: true },
        });
        if (existing) {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, existing.locationId);
          const hit = await tx.omsIdempotencyKey.findUnique({
            where: { organizationId_idempotencyKey: { organizationId: auth.organizationId, idempotencyKey: `grn:${input.idempotencyKey}` } },
          });
          if (hit && (hit.operation !== 'CREATE_GRN' || hit.payloadHash !== payloadHash)) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: 'Idempotency key reused with a conflicting GRN payload',
            });
          }
          if (!hit && (existing.locationId !== input.locationId || existing.purchaseOrderId !== (input.purchaseOrderId ?? null))) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: 'Idempotency key reused with a conflicting GRN payload',
            });
          }
          return { idempotentReplay: true, grn: existing };
        }

        const loc = await tx.location.findFirst({
          where: { id: input.locationId, organizationId: auth.organizationId, isActive: true },
        });
        if (!loc) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Active location not found' });

        // Validate variants and bins belong to organization & location
        for (const it of input.items) {
          if (!input.purchaseOrderId && it.poItemId) {
            throw new BadRequestException({
              errorCode: API_ERROR_CODES.VALIDATION_ERROR,
              message: 'poItemId cannot be specified on a non-PO goods receipt note',
            });
          }
          const variant = await tx.productVariant.findFirst({
            where: { id: it.variantId, organizationId: auth.organizationId },
            select: { id: true },
          });
          if (!variant) {
            throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: `Variant ${it.variantId} not found` });
          }
          if (it.binId) {
            const bin = await tx.warehouseBin.findFirst({
              where: { id: it.binId, organizationId: auth.organizationId, locationId: input.locationId, isActive: true },
              select: { id: true },
            });
            if (!bin) {
              throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: `Bin ${it.binId} does not belong to location or is inactive` });
            }
          }
        }

        let resolvedSupplierId = input.supplierId ?? null;
        if (resolvedSupplierId && !input.purchaseOrderId) {
          const sup = await tx.supplier.findFirst({
            where: { id: resolvedSupplierId, organizationId: auth.organizationId, isActive: true },
            select: { id: true },
          });
          if (!sup) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Active supplier not found' });
        }

        if (input.purchaseOrderId) {
          await tx.$queryRaw`
            SELECT id FROM public.purchase_orders
            WHERE id = ${input.purchaseOrderId}::uuid AND organization_id = ${auth.organizationId}::uuid
            FOR UPDATE
          `;
          await tx.$queryRaw`
            SELECT id FROM public.purchase_order_items
            WHERE purchase_order_id = ${input.purchaseOrderId}::uuid AND organization_id = ${auth.organizationId}::uuid
            ORDER BY id ASC
            FOR UPDATE
          `;
          const po = await tx.purchaseOrder.findFirst({
            where: { id: input.purchaseOrderId, organizationId: auth.organizationId },
            include: { items: true },
          });
          if (!po) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Purchase order not found' });
          if (input.supplierId && input.supplierId !== po.supplierId) {
            throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'GRN supplierId does not match PO supplier' });
          }
          if (!['APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status)) {
            throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `Cannot receive goods for PO in ${po.status} status` });
          }
          if (po.locationId !== input.locationId) {
            throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'GRN location must match PO destination location' });
          }
          resolvedSupplierId = po.supplierId;
          const poItemMap = new Map(po.items.map((i) => [i.id, i]));

          // Aggregate requested qty per poItemId (prevents duplicate-line over-receipt)
          const requestedByPoItem = new Map<string, number>();
          for (const it of input.items) {
            if (!it.poItemId) {
              throw new BadRequestException({
                errorCode: API_ERROR_CODES.VALIDATION_ERROR,
                message: 'poItemId is required for every line on a PO-linked GRN',
              });
            }
            const poi = poItemMap.get(it.poItemId);
            if (!poi) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: `PO item ${it.poItemId} not found` });
            if (it.variantId !== poi.variantId) {
              throw new BadRequestException({
                errorCode: API_ERROR_CODES.VALIDATION_ERROR,
                message: `Variant mismatch for PO item ${poi.skuSnapshot}`,
              });
            }
            requestedByPoItem.set(it.poItemId, (requestedByPoItem.get(it.poItemId) ?? 0) + it.receivedQty);
          }

          // Include quantities already in pending (QC_PENDING/DRAFT) GRNs so concurrent receipts cannot over-receive
          const pendingGrnItems = await tx.goodsReceiptItem.findMany({
            where: {
              organizationId: auth.organizationId,
              poItemId: { in: Array.from(requestedByPoItem.keys()) },
              grn: { status: { in: ['DRAFT', 'QC_PENDING'] } },
            },
            select: { poItemId: true, receivedQty: true },
          });
          const pendingByPoItem = new Map<string, number>();
          for (const pgi of pendingGrnItems) {
            if (pgi.poItemId) {
              pendingByPoItem.set(pgi.poItemId, (pendingByPoItem.get(pgi.poItemId) ?? 0) + pgi.receivedQty);
            }
          }

          for (const [poItemId, reqQty] of requestedByPoItem.entries()) {
            const poi = poItemMap.get(poItemId);
            if (!poi) continue;
            const pendingQty = pendingByPoItem.get(poItemId) ?? 0;
            const remaining = poi.orderedQty - poi.receivedQty - pendingQty;
            if (reqQty > remaining) {
              throw new ConflictException({
                errorCode: API_ERROR_CODES.CONFLICT,
                message: `Over-receipt blocked for ${poi.skuSnapshot}: ${String(Math.max(0, remaining))} remaining (${String(pendingQty)} pending QC)`,
              });
            }
          }
        }

        const grnNumber = `GRN-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
        const grn = await tx.goodsReceiptNote.create({
          data: {
            organizationId: auth.organizationId,
            grnNumber,
            purchaseOrderId: input.purchaseOrderId ?? null,
            supplierId: resolvedSupplierId,
            locationId: input.locationId,
            status: 'QC_PENDING',
            notes: input.notes?.trim() || null,
            idempotencyKey: input.idempotencyKey,
            receivedByUserId: auth.userId,
            items: {
              create: input.items.map((it) => ({
                poItemId: input.purchaseOrderId ? (it.poItemId ?? null) : null,
                variantId: it.variantId,
                binId: it.binId ?? null,
                receivedQty: it.receivedQty,
                unitCostPaise: BigInt(it.unitCostPaise),
              })),
            },
          },
          include: { items: true },
        });

        await tx.omsIdempotencyKey.create({
          data: {
            organizationId: auth.organizationId,
            idempotencyKey: `grn:${input.idempotencyKey}`,
            operation: 'CREATE_GRN',
            payloadHash,
            resourceType: 'goods_receipt_note',
            resourceId: grn.id,
            locationId: input.locationId,
            responseJson: { grnId: grn.id },
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'PURCHASING_GRN_CREATED',
            resourceType: 'goods_receipt_note',
            resourceId: grn.id,
            correlationId,
            metadata: { grnNumber, purchaseOrderId: input.purchaseOrderId ?? null, locationId: input.locationId },
          },
        });
        return { idempotentReplay: false, grn };
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  /**
   * Completes Quality Inspection on a GRN and mutates inventory via authoritative executeStockMutationInTx.
   */
  async completeGrnQc(
    auth: AuthContext,
    grnId: string,
    input: {
      items: Array<{
        grnItemId: string;
        acceptedQty: number;
        damagedQty: number;
        rejectedQty: number;
        qcNotes?: string;
      }>;
    },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'warehouse:operate') && !hasPermission(auth.role, 'inventory:adjust')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires warehouse:operate or inventory:adjust' });
    }
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM public.goods_receipt_notes
          WHERE id = ${grnId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const grn = await tx.goodsReceiptNote.findFirst({
          where: { id: grnId, organizationId: auth.organizationId },
          include: { items: { orderBy: { id: 'asc' } } },
        });
        if (!grn) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'GRN not found' });
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, grn.locationId);

        if (grn.status === 'COMPLETED') {
          return { idempotentReplay: true, grn };
        }
        if (grn.status !== 'QC_PENDING') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `GRN is in ${grn.status} status` });
        }

        // Lock linked PO & PO items before mutating inventory/received quantities
        const poItemMap = new Map<string, { id: string; orderedQty: number; receivedQty: number; skuSnapshot: string }>();
        if (grn.purchaseOrderId) {
          await tx.$queryRaw`
            SELECT id FROM public.purchase_orders
            WHERE id = ${grn.purchaseOrderId}::uuid AND organization_id = ${auth.organizationId}::uuid
            FOR UPDATE
          `;
          await tx.$queryRaw`
            SELECT id FROM public.purchase_order_items
            WHERE purchase_order_id = ${grn.purchaseOrderId}::uuid AND organization_id = ${auth.organizationId}::uuid
            ORDER BY id ASC
            FOR UPDATE
          `;
          const poItemsLocked = await tx.purchaseOrderItem.findMany({
            where: { purchaseOrderId: grn.purchaseOrderId, organizationId: auth.organizationId },
          });
          for (const poi of poItemsLocked) {
            poItemMap.set(poi.id, poi);
          }
        }

        // Require every GRN item to be inspected exactly once (no missing or duplicate lines)
        const seenGrnItems = new Set<string>();
        for (const qcItem of input.items) {
          if (seenGrnItems.has(qcItem.grnItemId)) {
            throw new BadRequestException({
              errorCode: API_ERROR_CODES.VALIDATION_ERROR,
              message: `Duplicate QC record for GRN item ${qcItem.grnItemId}`,
            });
          }
          seenGrnItems.add(qcItem.grnItemId);
        }
        if (seenGrnItems.size !== grn.items.length) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: `QC must include all ${String(grn.items.length)} GRN item(s) exactly once`,
          });
        }

        const itemMap = new Map(grn.items.map((i) => [i.id, i]));
        for (const qcItem of input.items) {
          const grnItem = itemMap.get(qcItem.grnItemId);
          if (!grnItem) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: `GRN item ${qcItem.grnItemId} not found` });
          if (qcItem.acceptedQty + qcItem.damagedQty + qcItem.rejectedQty !== grnItem.receivedQty) {
            throw new BadRequestException({
              errorCode: API_ERROR_CODES.VALIDATION_ERROR,
              message: `acceptedQty + damagedQty + rejectedQty must equal receivedQty (${String(grnItem.receivedQty)})`,
            });
          }

          const totalStockIn = qcItem.acceptedQty + qcItem.damagedQty;
          if (grnItem.poItemId && totalStockIn > 0) {
            const poi = poItemMap.get(grnItem.poItemId);
            if (!poi) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: `Linked PO item ${grnItem.poItemId} not found` });
            if (poi.receivedQty + totalStockIn > poi.orderedQty) {
              throw new ConflictException({
                errorCode: API_ERROR_CODES.CONFLICT,
                message: `PO over-receipt blocked during QC for ${poi.skuSnapshot}`,
              });
            }
          }
          if (totalStockIn > 0) {
            await executeStockMutationInTx(tx, {
              organizationId: auth.organizationId,
              actorUserId: auth.userId,
              actorRole: auth.role,
              variantId: grnItem.variantId,
              locationId: grn.locationId,
              binId: grnItem.binId,
              movementType: 'STOCK_RECEIPT',
              quantity: totalStockIn,
              unitCostPaise: Number(grnItem.unitCostPaise),
              reason: `GRN ${grn.grnNumber} receipt`,
              referenceType: 'grn',
              referenceId: grn.id,
              idempotencyKey: `grn-rcpt:${grn.id}:${grnItem.id}`,
              correlationId,
              omsAuthorized: true,
            });
          }

          if (qcItem.damagedQty > 0) {
            await executeStockMutationInTx(tx, {
              organizationId: auth.organizationId,
              actorUserId: auth.userId,
              actorRole: auth.role,
              variantId: grnItem.variantId,
              locationId: grn.locationId,
              binId: grnItem.binId,
              movementType: 'DAMAGE_MARK',
              quantity: qcItem.damagedQty,
              reason: `GRN ${grn.grnNumber} QC damaged`,
              referenceType: 'grn_qc',
              referenceId: grn.id,
              idempotencyKey: `grn-dmg:${grn.id}:${grnItem.id}`,
              correlationId,
              omsAuthorized: true,
            });
          }

          const qcStatus =
            qcItem.acceptedQty === grnItem.receivedQty
              ? 'PASSED'
              : qcItem.acceptedQty === 0
                ? 'FAILED'
                : 'PARTIAL';

          await tx.goodsReceiptItem.update({
            where: { id: grnItem.id },
            data: {
              acceptedQty: qcItem.acceptedQty,
              damagedQty: qcItem.damagedQty,
              rejectedQty: qcItem.rejectedQty,
              qcStatus,
              qcNotes: qcItem.qcNotes?.trim() || null,
            },
          });

          if (grnItem.poItemId && totalStockIn > 0) {
            await tx.purchaseOrderItem.update({
              where: { id: grnItem.poItemId },
              data: { receivedQty: { increment: totalStockIn } },
            });
          }
        }

        if (grn.purchaseOrderId) {
          const poItems = await tx.purchaseOrderItem.findMany({
            where: { purchaseOrderId: grn.purchaseOrderId },
          });
          const allReceived = poItems.every((i) => i.receivedQty >= i.orderedQty);
          const anyReceived = poItems.some((i) => i.receivedQty > 0);
          if (anyReceived) {
            await tx.purchaseOrder.update({
              where: { id: grn.purchaseOrderId },
              data: { status: allReceived ? 'RECEIVED' : 'PARTIALLY_RECEIVED' },
            });
          }
        }

        const updatedGrn = await tx.goodsReceiptNote.update({
          where: { id: grn.id },
          data: { status: 'COMPLETED', qcByUserId: auth.userId, qcAt: new Date() },
          include: { items: true },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'PURCHASING_GRN_QC_COMPLETED',
            resourceType: 'goods_receipt_note',
            resourceId: grn.id,
            correlationId,
            metadata: { grnNumber: grn.grnNumber, locationId: grn.locationId },
          },
        });

        return { idempotentReplay: false, grn: updatedGrn };
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  async listInvoicesAndPayments(auth: AuthContext) {
    if (!hasPermission(auth.role, 'purchasing:read') && !hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires purchasing:read or finance:read' });
    }
    const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const [invoices, payments, suppliers] = await Promise.all([
        tx.supplierInvoice.findMany({
          where: { organizationId: auth.organizationId },
          orderBy: { invoiceDate: 'desc' },
          include: { supplier: { select: { id: true, code: true, name: true } } },
        }),
        tx.supplierPayment.findMany({
          where: { organizationId: auth.organizationId },
          orderBy: { paidAt: 'desc' },
          include: { supplier: { select: { id: true, code: true, name: true } } },
        }),
        tx.supplier.findMany({
          where: { organizationId: auth.organizationId },
          select: { id: true, code: true, name: true },
        }),
      ]);

      const outstandingBySupplier = suppliers.map((s) => {
        const invs = invoices.filter((i) => i.supplierId === s.id && i.status !== 'CANCELLED');
        const totalInvoicedPaise = invs.reduce((acc, i) => acc + i.totalPaise, 0n);
        const totalPaidPaise = invs.reduce((acc, i) => acc + i.paidPaise, 0n);
        return {
          supplierId: s.id,
          supplierCode: s.code,
          supplierName: s.name,
          totalInvoicedPaise,
          totalPaidPaise,
          outstandingPaise: totalInvoicedPaise - totalPaidPaise,
        };
      });

      return { invoices, payments, outstandingBySupplier };
    });
    return serializeBigInts(data);
  }

  async createSupplierInvoice(
    auth: AuthContext,
    input: {
      supplierId: string;
      invoiceNumber: string;
      purchaseOrderId?: string;
      grnId?: string;
      invoiceDate: string;
      dueDate?: string;
      subtotalPaise: number;
      taxPaise: number;
      notes?: string;
    },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'purchasing:write')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires purchasing:write' });
    }
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const sup = await tx.supplier.findFirst({ where: { id: input.supplierId, organizationId: auth.organizationId } });
        if (!sup) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Supplier not found' });

        if (input.purchaseOrderId) {
          const po = await tx.purchaseOrder.findFirst({
            where: { id: input.purchaseOrderId, organizationId: auth.organizationId, supplierId: sup.id },
          });
          if (!po) {
            throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Purchase order not found for this supplier' });
          }
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, po.locationId);
        }
        if (input.grnId) {
          const grn = await tx.goodsReceiptNote.findFirst({
            where: { id: input.grnId, organizationId: auth.organizationId },
          });
          if (!grn || (grn.supplierId && grn.supplierId !== sup.id)) {
            throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'GRN not found for this supplier' });
          }
          if (input.purchaseOrderId && grn.purchaseOrderId && grn.purchaseOrderId !== input.purchaseOrderId) {
            throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'GRN does not belong to the specified Purchase Order' });
          }
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, grn.locationId);
        }

        const totalPaise = BigInt(input.subtotalPaise) + BigInt(input.taxPaise);
        const inv = await tx.supplierInvoice.create({
          data: {
            organizationId: auth.organizationId,
            supplierId: sup.id,
            invoiceNumber: input.invoiceNumber.trim(),
            purchaseOrderId: input.purchaseOrderId ?? null,
            grnId: input.grnId ?? null,
            invoiceDate: new Date(input.invoiceDate),
            dueDate: input.dueDate ? new Date(input.dueDate) : null,
            subtotalPaise: BigInt(input.subtotalPaise),
            taxPaise: BigInt(input.taxPaise),
            totalPaise,
            notes: input.notes?.trim() || null,
            createdByUserId: auth.userId,
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'PURCHASING_INVOICE_CREATED',
            resourceType: 'supplier_invoice',
            resourceId: inv.id,
            correlationId,
            metadata: { invoiceNumber: inv.invoiceNumber, supplierId: sup.id, totalPaise: totalPaise.toString() },
          },
        });
        return inv;
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async recordSupplierPayment(
    auth: AuthContext,
    input: {
      supplierId: string;
      supplierInvoiceId?: string;
      amountPaise: number;
      paymentMethod: 'BANK_TRANSFER' | 'UPI' | 'CASH' | 'CHEQUE';
      referenceNumber?: string;
      notes?: string;
      idempotencyKey: string;
    },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'purchasing:approve')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires purchasing:approve' });
    }
    const payloadHash = computeOmsPayloadHash('RECORD_SUPPLIER_PAYMENT', {
      supplierId: input.supplierId,
      supplierInvoiceId: input.supplierInvoiceId ?? null,
      amountPaise: input.amountPaise,
      paymentMethod: input.paymentMethod,
      referenceNumber: input.referenceNumber?.trim() ?? null,
      notes: input.notes?.trim() ?? null,
    });
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const sup = await tx.supplier.findFirst({ where: { id: input.supplierId, organizationId: auth.organizationId } });
        if (!sup) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Supplier not found' });

        // 1. Enforce resource-level & warehouse authorization BEFORE checking idempotency replay
        const amt = BigInt(input.amountPaise);
        let lockedInv: { id: string; status: string; totalPaise: bigint; paidPaise: bigint } | null = null;
        if (input.supplierInvoiceId) {
          await tx.$queryRaw`
            SELECT id FROM public.supplier_invoices
            WHERE id = ${input.supplierInvoiceId}::uuid AND organization_id = ${auth.organizationId}::uuid
            FOR UPDATE
          `;
          const inv = await tx.supplierInvoice.findFirst({
            where: { id: input.supplierInvoiceId, organizationId: auth.organizationId, supplierId: input.supplierId },
          });
          if (!inv) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Supplier invoice not found' });
          if (inv.purchaseOrderId) {
            const po = await tx.purchaseOrder.findFirst({ where: { id: inv.purchaseOrderId, organizationId: auth.organizationId }, select: { locationId: true } });
            if (po) await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, po.locationId);
          }
          if (inv.grnId) {
            const grn = await tx.goodsReceiptNote.findFirst({ where: { id: inv.grnId, organizationId: auth.organizationId }, select: { locationId: true } });
            if (grn) await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, grn.locationId);
          }
          lockedInv = inv;
        }

        // 2. Check idempotency AFTER authorization, rejecting conflicting payloads
        const existing = await tx.supplierPayment.findUnique({
          where: { organizationId_idempotencyKey: { organizationId: auth.organizationId, idempotencyKey: input.idempotencyKey } },
        });
        if (existing) {
          if (existing.supplierInvoiceId) {
            const exInv = await tx.supplierInvoice.findFirst({
              where: { id: existing.supplierInvoiceId, organizationId: auth.organizationId },
              select: { purchaseOrderId: true, grnId: true },
            });
            if (exInv?.purchaseOrderId) {
              const po = await tx.purchaseOrder.findFirst({ where: { id: exInv.purchaseOrderId, organizationId: auth.organizationId }, select: { locationId: true } });
              if (po) await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, po.locationId);
            }
            if (exInv?.grnId) {
              const grn = await tx.goodsReceiptNote.findFirst({ where: { id: exInv.grnId, organizationId: auth.organizationId }, select: { locationId: true } });
              if (grn) await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, grn.locationId);
            }
          }
          const hit = await tx.omsIdempotencyKey.findUnique({
            where: { organizationId_idempotencyKey: { organizationId: auth.organizationId, idempotencyKey: `spay:${input.idempotencyKey}` } },
          });
          if (hit && (hit.operation !== 'RECORD_SUPPLIER_PAYMENT' || hit.payloadHash !== payloadHash)) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: 'Idempotency key reused with a conflicting supplier payment payload',
            });
          }
          if (
            !hit &&
            (existing.supplierId !== input.supplierId ||
              existing.supplierInvoiceId !== (input.supplierInvoiceId ?? null) ||
              existing.amountPaise !== amt ||
              existing.paymentMethod !== input.paymentMethod)
          ) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: 'Idempotency key reused with a conflicting supplier payment payload',
            });
          }
          return { idempotentReplay: true, payment: existing };
        }

        if (lockedInv) {
          if (lockedInv.status === 'CANCELLED') {
            throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'Cannot record payment against a CANCELLED invoice' });
          }
          const remaining = lockedInv.totalPaise - lockedInv.paidPaise;
          if (amt > remaining) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Payment exceeds remaining invoice balance (${remaining.toString()} paise)`,
            });
          }
          const nextPaid = lockedInv.paidPaise + amt;
          await tx.supplierInvoice.update({
            where: { id: lockedInv.id },
            data: {
              paidPaise: nextPaid,
              status: nextPaid >= lockedInv.totalPaise ? 'PAID' : 'PARTIALLY_PAID',
            },
          });
        }

        const paymentNumber = `SPAY-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
        const payment = await tx.supplierPayment.create({
          data: {
            organizationId: auth.organizationId,
            paymentNumber,
            supplierId: input.supplierId,
            supplierInvoiceId: input.supplierInvoiceId ?? null,
            amountPaise: amt,
            paymentMethod: input.paymentMethod,
            referenceNumber: input.referenceNumber?.trim() || null,
            notes: input.notes?.trim() || null,
            idempotencyKey: input.idempotencyKey,
            recordedByUserId: auth.userId,
          },
        });

        await tx.omsIdempotencyKey.create({
          data: {
            organizationId: auth.organizationId,
            idempotencyKey: `spay:${input.idempotencyKey}`,
            operation: 'RECORD_SUPPLIER_PAYMENT',
            payloadHash,
            resourceType: 'supplier_payment',
            resourceId: payment.id,
            responseJson: { paymentId: payment.id },
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'PURCHASING_PAYMENT_RECORDED',
            resourceType: 'supplier_payment',
            resourceId: payment.id,
            correlationId,
            metadata: { paymentNumber, supplierId: input.supplierId, amountPaise: amt.toString() },
          },
        });

        return { idempotentReplay: false, payment };
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }
}
