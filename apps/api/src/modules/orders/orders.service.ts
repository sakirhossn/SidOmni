import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  DomainError,
  Prisma,
  allocateNextInvoiceNumberInTx,
  assertAuthorizedLocation,
  assertOrderAllocationCompatibilityInTx,
  assertOrderWarehouseScopeInTx,
  cancelOrderInTx,
  executeStockMutationInTx,
  expandVariantComponentsInTx,
  getVirtualKitSnapshotInTx,
  lockOrderAndItemsForUpdate,
  reserveOrderItemInTx,
  resolveAuthorizedLocationScope,
} from '@sidomni/database';
import { API_ERROR_CODES, hasPermission } from '@sidomni/shared';
import type { PgBoss } from 'pg-boss';
import { randomInt, randomUUID } from 'node:crypto';
import { QueueService } from '../../common/queue.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthContext } from '../../security/auth.guard';
import { parseCsvRecords } from '../imports/imports.service';
import {
  CHANNEL_ADAPTER_CAPABILITIES,
  VALID_ORDER_CHANNEL_CODES,
  buildInvoiceHtmlDocument,
  buildPackingSlipHtmlDocument,
  computeGstLine,
  computeOmsPayloadHash,
  deriveSubKey,
  formatPaise,
  getIndianFinancialYear,
  parseInrToPaise,
  serializeBigInts,
  type InvoiceItemSnapshot,
  type OrderChannelCode,
  type OrderSourceType,
} from './orders-helpers';
import { renderSanitizedHtmlToPdf } from './orders-pdf';

export type { OrderChannelCode, OrderSourceType };

const REFUND_REFERENCE_REGEX = /^[A-Za-z0-9/_-]{4,128}$/;

@Injectable()
export class OrdersService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional() @Inject(QueueService) private readonly queueService?: QueueService,
  ) {}

  private getBoss(): Promise<PgBoss | null> {
    return (this.queueService ?? QueueService.getSharedFallback()).getBoss('channel.sync');
  }

  private mapDomainError(err: unknown): never {
    if (err instanceof DomainError) {
      if (err.statusCode === 403) {
        throw new ForbiddenException({ errorCode: err.errorCode, message: err.message });
      }
      if (err.statusCode === 404) {
        throw new NotFoundException({ errorCode: err.errorCode, message: err.message });
      }
      if (err.statusCode === 409) {
        throw new ConflictException({ errorCode: err.errorCode, message: err.message });
      }
      throw new BadRequestException({ errorCode: err.errorCode, message: err.message });
    }
    throw err;
  }

  /**
   * Locks an order and its order_items in deterministic order (orders -> order_items ORDER BY id ASC)
   * to prevent lost updates, duplicate reservations, and deadlocks.
   */
  private async lockOrderAndItemsForUpdate(
    tx: Prisma.TransactionClient,
    organizationId: string,
    orderId: string,
  ): Promise<void> {
    await lockOrderAndItemsForUpdate(tx, organizationId, orderId);
  }

  private async assertOrderWarehouseScope(
    tx: Prisma.TransactionClient,
    auth: AuthContext,
    locationIds: Array<string | null | undefined>,
  ): Promise<void> {
    await assertOrderWarehouseScopeInTx(tx, auth.organizationId, auth.userId, auth.role, locationIds);
  }

  private async lookupOmsIdempotency(
    tx: Prisma.TransactionClient,
    auth: AuthContext,
    idempotencyKey: string,
    operation: string,
    payloadHash: string,
  ): Promise<{ hit: true; response: unknown } | { hit: false }> {
    const existing = await tx.omsIdempotencyKey.findUnique({
      where: {
        organizationId_idempotencyKey: {
          organizationId: auth.organizationId,
          idempotencyKey,
        },
      },
    });
    if (!existing) {
      return { hit: false };
    }
    const matches =
      existing.payloadHash === payloadHash ||
      (!existing.payloadHash.startsWith('v2:') &&
        payloadHash.startsWith('v2:') &&
        existing.payloadHash.slice(0, 61) === payloadHash.slice(3));
    if (existing.operation !== operation || !matches) {
      throw new ConflictException({
        errorCode: API_ERROR_CODES.CONFLICT,
        message: 'Idempotency key reused with a conflicting operation or payload',
      });
    }
    if (existing.locationId) {
      await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, existing.locationId);
    }
    if (existing.resourceType === 'order') {
      const ord = await tx.order.findFirst({
        where: { id: existing.resourceId, organizationId: auth.organizationId },
        select: { allocatedLocationId: true },
      });
      if (ord?.allocatedLocationId) {
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, ord.allocatedLocationId);
      }
    }
    return { hit: true, response: existing.responseJson };
  }

  private async storeOmsIdempotency(
    tx: Prisma.TransactionClient,
    organizationId: string,
    params: {
      idempotencyKey: string;
      operation: string;
      payloadHash: string;
      resourceType: string;
      resourceId: string;
      locationId?: string | null;
      response: unknown;
    },
  ): Promise<void> {
    await tx.omsIdempotencyKey.create({
      data: {
        organizationId,
        idempotencyKey: params.idempotencyKey,
        operation: params.operation,
        payloadHash: params.payloadHash,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        locationId: params.locationId ?? null,
        responseJson: serializeBigInts(params.response) as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * Expands a variant into physical stock components. For VIRTUAL_KIT bundles,
   * returns component variants sorted deterministically by variantId ASC.
   */
  private async expandVariantComponentsInTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
    variantId: string,
    quantity: number,
    snapshotJson?: unknown,
  ): Promise<Array<{ variantId: string; quantity: number }>> {
    return expandVariantComponentsInTx(tx, organizationId, variantId, quantity, snapshotJson);
  }

  private async getVirtualKitSnapshotInTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
    variantId: string,
  ): Promise<Array<{ componentVariantId: string; ratioQty: number }>> {
    return getVirtualKitSnapshotInTx(tx, organizationId, variantId);
  }

  // =========================================================================
  // Customers & Addresses
  // =========================================================================

  async listCustomers(auth: AuthContext, q?: string): Promise<unknown[]> {
    if (!hasPermission(auth.role, 'order:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:read' });
    }
    const rows = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.customer.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(q?.trim()
            ? {
                OR: [
                  { fullName: { contains: q.trim(), mode: 'insensitive' } },
                  { customerCode: { contains: q.trim(), mode: 'insensitive' } },
                  { phone: { contains: q.trim(), mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        include: { addresses: { orderBy: { createdAt: 'desc' } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    );
    return serializeBigInts(rows);
  }

  async createCustomer(
    auth: AuthContext,
    input: {
      customerCode?: string;
      fullName: string;
      email?: string;
      phone?: string;
      gstin?: string;
      customerType?: 'RETAIL' | 'WHOLESALE';
      address?: {
        recipientName?: string;
        phone?: string;
        line1: string;
        line2?: string;
        city: string;
        state: string;
        stateCode?: string;
        pincode: string;
      };
    },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage' });
    }
    const code = (input.customerCode?.trim() || `CUST-${Date.now().toString(36).toUpperCase()}`).toUpperCase();
    const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const cust = await tx.customer.create({
        data: {
          organizationId: auth.organizationId,
          customerCode: code,
          fullName: input.fullName.trim(),
          email: input.email?.trim() || null,
          phone: input.phone?.trim() || null,
          gstin: input.gstin?.trim().toUpperCase() || null,
          customerType: input.customerType ?? 'RETAIL',
          ...(input.address
            ? {
                addresses: {
                  create: {
                    label: 'Primary',
                    recipientName: input.address.recipientName?.trim() || input.fullName.trim(),
                    phone: input.address.phone?.trim() || input.phone?.trim() || null,
                    line1: input.address.line1.trim(),
                    line2: input.address.line2?.trim() || null,
                    city: input.address.city.trim(),
                    state: input.address.state.trim(),
                    stateCode: input.address.stateCode?.trim().toUpperCase() || null,
                    pincode: input.address.pincode.trim(),
                    isDefault: true,
                  },
                },
              }
            : {}),
        },
        include: { addresses: true },
      });
      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'CUSTOMER_CREATED',
          resourceType: 'customer',
          resourceId: cust.id,
          correlationId,
          metadata: { customerCode: cust.customerCode, customerType: cust.customerType },
        },
      });
      return cust;
    });
    return serializeBigInts(res);
  }

  // =========================================================================
  // Channel Source Adapter Registry (No live marketplace calls)
  // =========================================================================

  async listChannelSources(auth: AuthContext): Promise<unknown[]> {
    if (!hasPermission(auth.role, 'order:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:read' });
    }
    const existing = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.salesChannelSource.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: { code: 'asc' },
      }),
    );
    const existingMap = new Map(existing.map((e) => [e.code, e]));
    return (Object.keys(CHANNEL_ADAPTER_CAPABILITIES) as OrderChannelCode[]).map((code) => {
      const configured = existingMap.get(code);
      const cap = CHANNEL_ADAPTER_CAPABILITIES[code];
      return {
        code,
        name: configured?.name ?? code.replace(/_/g, ' '),
        adapterType: configured?.adapterType ?? cap.adapterType,
        isActive: configured?.isActive ?? (code === 'DIRECT' || code === 'LOCAL_SHOP' || code === 'WHOLESALE'),
        supportsLiveSync: cap.supportsLiveSync,
        notes: cap.notes,
      };
    });
  }

  // =========================================================================
  // Orders CRUD, Search & Lifecycle
  // =========================================================================

  async listOrders(
    auth: AuthContext,
    query: {
      page?: number;
      limit?: number;
      q?: string;
      status?: string;
      sourceType?: string;
      channelCode?: string;
      from?: string;
      to?: string;
      locationId?: string;
    },
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:read' });
    }
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));

    const createdAtFilter: Prisma.DateTimeFilter = {};
    if (query.from && /^\d{4}-\d{2}-\d{2}$/.test(query.from)) {
      createdAtFilter.gte = new Date(`${query.from}T00:00:00.000Z`);
    }
    if (query.to && /^\d{4}-\d{2}-\d{2}$/.test(query.to)) {
      createdAtFilter.lte = new Date(`${query.to}T23:59:59.999Z`);
    }

    const result = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
      const baseAnd: Prisma.OrderWhereInput[] = [{ organizationId: auth.organizationId }];
      if (scope.scope !== 'ALL_LOCATIONS') {
        baseAnd.push({
          OR: [
            { allocatedLocationId: null },
            { allocatedLocationId: { in: [...(scope.locationIds ?? [])] } },
          ],
        });
      }

      const filterAnd: Prisma.OrderWhereInput[] = [...baseAnd];
      if (query.status) {
        filterAnd.push({ status: query.status as Prisma.EnumOrderStatusFilter['equals'] });
      }
      if (query.sourceType) {
        filterAnd.push({ sourceType: query.sourceType as Prisma.EnumOrderSourceTypeFilter['equals'] });
      }
      if (query.channelCode) {
        filterAnd.push({ channelCode: query.channelCode as Prisma.EnumOrderChannelCodeFilter['equals'] });
      }
      if (query.locationId) {
        filterAnd.push({ allocatedLocationId: query.locationId });
      }
      if (createdAtFilter.gte || createdAtFilter.lte) {
        filterAnd.push({ createdAt: createdAtFilter });
      }
      if (query.q?.trim()) {
        const term = query.q.trim();
        filterAnd.push({
          OR: [
            { orderNumber: { contains: term, mode: 'insensitive' } },
            { externalOrderId: { contains: term, mode: 'insensitive' } },
            { customer: { fullName: { contains: term, mode: 'insensitive' } } },
          ],
        });
      }

      const where: Prisma.OrderWhereInput = { AND: filterAnd };

      const [total, data, statusCounts] = await Promise.all([
        tx.order.count({ where }),
        tx.order.findMany({
          where,
          include: {
            customer: { select: { id: true, customerCode: true, fullName: true, customerType: true } },
            _count: { select: { items: true, shipments: true, returns: true, invoices: true } },
          },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
        tx.order.groupBy({
          by: ['status'],
          where,
          _count: { _all: true },
        }),
      ]);

      return {
        data,
        meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
        summary: Object.fromEntries(statusCounts.map((s) => [s.status, s._count._all])),
      };
    });

    return serializeBigInts(result);
  }

  async getOrder(auth: AuthContext, orderId: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:read' });
    }
    try {
      const order = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const found = await tx.order.findFirst({
          where: { id: orderId, organizationId: auth.organizationId },
          include: {
            customer: true,
            shippingAddress: true,
            items: { orderBy: { skuSnapshot: 'asc' } },
            reservations: { orderBy: { createdAt: 'desc' } },
            shipments: { include: { items: true }, orderBy: { createdAt: 'desc' } },
            returns: { include: { items: true }, orderBy: { createdAt: 'desc' } },
            invoices: { orderBy: { issuedAt: 'desc' } },
            events: { orderBy: { createdAt: 'desc' }, take: 100 },
          },
        });
        if (!found) {
          throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Order not found' });
        }
        await this.assertOrderWarehouseScope(tx, auth, [
          found.allocatedLocationId,
          ...found.items.map((i) => i.allocatedLocationId),
          ...found.shipments.map((s) => s.locationId),
          ...found.returns.map((r) => r.locationId),
        ]);
        return found;
      });
      return serializeBigInts(order);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async createOrder(
    auth: AuthContext,
    input: {
      sourceType: OrderSourceType;
      channelCode?: OrderChannelCode;
      channelAccountId?: string;
      externalOrderId?: string;
      customerId?: string;
      shippingAddressId?: string;
      shippingSnapshot?: Record<string, unknown>;
      allocatedLocationId?: string;
      gstType?: 'INTRA_STATE' | 'INTER_STATE';
      shippingPaise?: number;
      notes?: string;
      confirmImmediately?: boolean;
      idempotencyKey: string;
      items: Array<{
        variantId: string;
        quantity: number;
        unitPricePaise?: number;
        discountPaise?: number;
      }>;
    },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage' });
    }
    if (input.items.length === 0) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'At least one order item is required' });
    }

    const channelCode: OrderChannelCode = input.channelCode ?? 'DIRECT';
    const gstType = input.gstType ?? 'INTRA_STATE';
    const shippingPaise = BigInt(Math.max(0, input.shippingPaise ?? 0));
    const extId = input.externalOrderId?.trim() || null;

    const payloadHash = computeOmsPayloadHash('CREATE_ORDER', {
      sourceType: input.sourceType,
      channelCode,
      externalOrderId: extId,
      customerId: input.customerId ?? null,
      shippingAddressId: input.shippingAddressId ?? null,
      allocatedLocationId: input.allocatedLocationId ?? null,
      gstType,
      shippingPaise: shippingPaise.toString(),
      notes: input.notes?.trim() ?? null,
      confirmImmediately: Boolean(input.confirmImmediately),
      items: input.items.map((it) => ({
        variantId: it.variantId,
        quantity: it.quantity,
        unitPricePaise: it.unitPricePaise ?? null,
        discountPaise: it.discountPaise ?? 0,
      })),
    });

    try {
      const created = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const hit = await this.lookupOmsIdempotency(tx, auth, input.idempotencyKey, 'CREATE_ORDER', payloadHash);
        if (hit.hit) {
          const rec = hit.response as { order?: unknown };
          return { idempotentReplay: true, order: rec.order ?? rec };
        }

        const existingIdemp = await tx.order.findUnique({
          where: { organizationId_idempotencyKey: { organizationId: auth.organizationId, idempotencyKey: input.idempotencyKey } },
          include: { items: true },
        });
        if (existingIdemp) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Idempotency key reused with a conflicting operation or payload',
          });
        }

        if (extId) {
          const dupExt = await tx.order.findFirst({
            where: {
              organizationId: auth.organizationId,
              channelCode,
              channelAccountId: input.channelAccountId ?? null,
              externalOrderId: extId,
            },
          });
          if (dupExt) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Duplicate external order '${extId}' for channel ${channelCode}`,
            });
          }
        }

        if (input.allocatedLocationId) {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, input.allocatedLocationId);
          const loc = await tx.location.findFirst({
            where: { id: input.allocatedLocationId, organizationId: auth.organizationId, isActive: true },
          });
          if (!loc) {
            throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Active location not found' });
          }
        }

        if (input.customerId) {
          const cust = await tx.customer.findFirst({
            where: { id: input.customerId, organizationId: auth.organizationId, isActive: true },
          });
          if (!cust) {
            throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Active customer not found' });
          }
        }

        let shippingSnapshot = input.shippingSnapshot ?? null;
        if (input.shippingAddressId) {
          const addr = await tx.customerAddress.findFirst({
            where: {
              id: input.shippingAddressId,
              organizationId: auth.organizationId,
              ...(input.customerId ? { customerId: input.customerId } : {}),
            },
          });
          if (!addr) {
            throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Shipping address not found' });
          }
          shippingSnapshot = {
            recipientName: addr.recipientName,
            phone: addr.phone,
            line1: addr.line1,
            line2: addr.line2,
            city: addr.city,
            state: addr.state,
            stateCode: addr.stateCode,
            pincode: addr.pincode,
            country: addr.country,
          };
        }

        let subtotal = 0n;
        let totalDiscount = 0n;
        let totalTax = 0n;
        let grandTotal = shippingPaise;
        const itemCreates: Prisma.OrderItemCreateWithoutOrderInput[] = [];

        for (const it of input.items) {
          if (!Number.isInteger(it.quantity) || it.quantity <= 0 || it.quantity > 100_000) {
            throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Item quantity must be between 1 and 100,000' });
          }
          const variant = await tx.productVariant.findFirst({
            where: { id: it.variantId, organizationId: auth.organizationId },
            include: { product: true },
          });
          if (!variant) {
            throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: `Variant ${it.variantId} not found` });
          }
          if (variant.status !== 'ACTIVE' || variant.product.status !== 'ACTIVE') {
            throw new BadRequestException({
              errorCode: API_ERROR_CODES.VALIDATION_ERROR,
              message: `SKU ${variant.masterSku} is not active`,
            });
          }
          const unitPrice = it.unitPricePaise ?? Number(variant.sellingPricePaise);
          const disc = it.discountPaise ?? 0;
          const gst = computeGstLine({
            quantity: it.quantity,
            unitPricePaise: unitPrice,
            discountPaise: disc,
            gstRateBps: variant.product.gstRateBps,
            gstType,
          });
          subtotal += BigInt(it.quantity) * BigInt(unitPrice);
          totalDiscount += BigInt(disc);
          totalTax += gst.totalTax;
          grandTotal += gst.lineTotal;

          const kitSnap = await this.getVirtualKitSnapshotInTx(tx, auth.organizationId, variant.id);
          itemCreates.push({
            variantId: variant.id,
            skuSnapshot: variant.masterSku,
            productNameSnapshot: `${variant.product.name} — ${variant.variantName}`,
            hsnCodeSnapshot: variant.product.hsnCode,
            gstRateBps: variant.product.gstRateBps,
            quantity: it.quantity,
            unitPricePaise: BigInt(unitPrice),
            discountPaise: BigInt(disc),
            taxablePaise: gst.taxable,
            cgstPaise: gst.cgst,
            sgstPaise: gst.sgst,
            igstPaise: gst.igst,
            lineTotalPaise: gst.lineTotal,
            componentSnapshotsJson: kitSnap,
          });
        }

        const orderNumber = `ORD-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
        const initialStatus = input.confirmImmediately ? 'CONFIRMED' : 'DRAFT';

        const order = await tx.order.create({
          data: {
            organizationId: auth.organizationId,
            orderNumber,
            externalOrderId: extId,
            sourceType: input.sourceType,
            channelCode,
            channelAccountId: input.channelAccountId ?? null,
            status: initialStatus,
            customerId: input.customerId ?? null,
            shippingAddressId: input.shippingAddressId ?? null,
            shippingSnapshotJson: shippingSnapshot ? (shippingSnapshot as Prisma.InputJsonValue) : Prisma.JsonNull,
            allocatedLocationId: input.allocatedLocationId ?? null,
            subtotalPaise: subtotal,
            discountPaise: totalDiscount,
            taxPaise: totalTax,
            shippingPaise,
            totalPaise: grandTotal,
            gstType,
            notes: input.notes?.trim() || null,
            idempotencyKey: input.idempotencyKey,
            createdByUserId: auth.userId,
            confirmedAt: input.confirmImmediately ? new Date() : null,
            items: { create: itemCreates },
          },
          include: { items: true },
        });

        await tx.orderEvent.create({
          data: {
            organizationId: auth.organizationId,
            orderId: order.id,
            eventType: 'ORDER_CREATED',
            toStatus: initialStatus,
            summary: `Order ${orderNumber} created (${input.sourceType}/${channelCode})`,
            actorUserId: auth.userId,
            correlationId,
          },
        });

        const payload = { idempotentReplay: false, order };
        await this.storeOmsIdempotency(tx, auth.organizationId, {
          idempotencyKey: input.idempotencyKey,
          operation: 'CREATE_ORDER',
          payloadHash,
          resourceType: 'order',
          resourceId: order.id,
          locationId: order.allocatedLocationId,
          response: { order },
        });
        return payload;
      });
      return serializeBigInts(created);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async confirmOrder(auth: AuthContext, orderId: string, correlationId: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage' });
    }
    try {
      const updated = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await this.lockOrderAndItemsForUpdate(tx, auth.organizationId, orderId);
        const order = await tx.order.findFirst({ where: { id: orderId, organizationId: auth.organizationId } });
        if (!order) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Order not found' });
        await this.assertOrderWarehouseScope(tx, auth, [order.allocatedLocationId]);
        if (order.status !== 'DRAFT') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `Order is ${order.status}; only DRAFT orders can be confirmed` });
        }
        const next = await tx.order.update({
          where: { id: order.id },
          data: { status: 'CONFIRMED', confirmedAt: new Date() },
        });
        await tx.orderEvent.create({
          data: {
            organizationId: auth.organizationId,
            orderId: order.id,
            eventType: 'ORDER_CONFIRMED',
            fromStatus: 'DRAFT',
            toStatus: 'CONFIRMED',
            summary: `Order ${order.orderNumber} confirmed`,
            actorUserId: auth.userId,
            correlationId,
          },
        });
        return next;
      });
      return serializeBigInts(updated);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  /**
   * Allocates & reserves stock for unreserved order items at a warehouse using the shared inventory engine.
   */
  async allocateOrder(
    auth: AuthContext,
    orderId: string,
    input: { locationId: string; idempotencyKey: string },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage' });
    }
    const payloadHash = computeOmsPayloadHash('ALLOCATE_ORDER', {
      orderId,
      locationId: input.locationId,
    });

    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, input.locationId);

        const hit = await this.lookupOmsIdempotency(tx, auth, input.idempotencyKey, 'ALLOCATE_ORDER', payloadHash);
        if (hit.hit) {
          return hit.response;
        }

        const loc = await tx.location.findFirst({
          where: { id: input.locationId, organizationId: auth.organizationId, isActive: true },
        });
        if (!loc) {
          throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Active location not found' });
        }

        await this.lockOrderAndItemsForUpdate(tx, auth.organizationId, orderId);
        const order = await tx.order.findFirst({
          where: { id: orderId, organizationId: auth.organizationId },
          include: { items: { orderBy: { id: 'asc' } } },
        });
        if (!order) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Order not found' });

        // Verify authorization on BOTH existing warehouse (if any) and requested warehouse
        await this.assertOrderWarehouseScope(tx, auth, [
          order.allocatedLocationId,
          ...order.items.map((i) => i.allocatedLocationId),
          input.locationId,
        ]);

        if (!['DRAFT', 'CONFIRMED', 'ALLOCATED', 'PARTIALLY_SHIPPED'].includes(order.status)) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: `Cannot allocate stock for order in ${order.status} state`,
          });
        }

        await assertOrderAllocationCompatibilityInTx(tx, auth.organizationId, order, input.locationId);

        const allocSettings = await tx.organizationSettings.findUnique({
          where: { organizationId: auth.organizationId },
          select: { reservationExpiryHours: true },
        });
        const expiryHours = allocSettings?.reservationExpiryHours ?? 24;

        let allocatedItems = 0;
        for (const item of order.items) {
          const { reservedNow } = await reserveOrderItemInTx(tx, {
            organizationId: auth.organizationId,
            orderId: order.id,
            orderNumber: order.orderNumber,
            item,
            locationId: input.locationId,
            actorUserId: auth.userId,
            actorRole: auth.role,
            idempotencyPrefix: 'ord-res',
            idempotencySeed: input.idempotencyKey,
            correlationId,
            reservationExpiryHours: expiryHours,
          });
          if (reservedNow > 0) allocatedItems++;
        }

        const nextStatus = order.status === 'DRAFT' || order.status === 'CONFIRMED' ? 'ALLOCATED' : order.status;
        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: {
            status: nextStatus,
            allocatedLocationId: input.locationId,
            confirmedAt: order.confirmedAt ?? new Date(),
          },
          include: { items: true, reservations: true },
        });

        await tx.orderEvent.create({
          data: {
            organizationId: auth.organizationId,
            orderId: order.id,
            eventType: 'ORDER_ALLOCATED',
            fromStatus: order.status,
            toStatus: nextStatus,
            summary: `Allocated ${String(allocatedItems)} item(s) at ${loc.code}`,
            metadata: { locationId: loc.id, locationCode: loc.code, allocatedItems },
            actorUserId: auth.userId,
            correlationId,
          },
        });

        await this.storeOmsIdempotency(tx, auth.organizationId, {
          idempotencyKey: input.idempotencyKey,
          operation: 'ALLOCATE_ORDER',
          payloadHash,
          resourceType: 'order',
          resourceId: order.id,
          locationId: input.locationId,
          response: updatedOrder,
        });

        return updatedOrder;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  /**
   * Creates and dispatches a full or partial shipment, atomically releasing reservations
   * (updating individual reservation rows) and consuming physical stock via the shared inventory engine.
   */
  async createAndDispatchShipment(
    auth: AuthContext,
    orderId: string,
    input: {
      locationId?: string;
      carrierName?: string;
      trackingNumber?: string;
      idempotencyKey: string;
      items: Array<{ orderItemId: string; quantity: number }>;
    },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage') && !hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage or warehouse:operate' });
    }
    if (input.items.length === 0) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'At least one shipment item is required' });
    }

    const seenItemIds = new Set<string>();
    for (const it of input.items) {
      if (seenItemIds.has(it.orderItemId)) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Duplicate orderItemId in shipment request' });
      }
      seenItemIds.add(it.orderItemId);
    }

    const sortedItems = [...input.items].sort((a, b) => a.orderItemId.localeCompare(b.orderItemId));
    const payloadHash = computeOmsPayloadHash('DISPATCH_SHIPMENT', {
      orderId,
      locationId: input.locationId ?? null,
      carrierName: input.carrierName?.trim() ?? null,
      trackingNumber: input.trackingNumber?.trim() ?? null,
      items: sortedItems,
    });

    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const hit = await this.lookupOmsIdempotency(tx, auth, input.idempotencyKey, 'DISPATCH_SHIPMENT', payloadHash);
        if (hit.hit) {
          const cached = hit.response as { shipment: unknown; orderStatus: string };
          return { idempotentReplay: true, ...cached };
        }

        const existingShip = await tx.shipment.findUnique({
          where: { organizationId_idempotencyKey: { organizationId: auth.organizationId, idempotencyKey: input.idempotencyKey } },
          include: { items: true },
        });
        if (existingShip) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Idempotency key reused with a conflicting operation or payload',
          });
        }

        await this.lockOrderAndItemsForUpdate(tx, auth.organizationId, orderId);
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM public.order_reservations
          WHERE order_id = ${orderId}::uuid AND organization_id = ${auth.organizationId}::uuid AND status = 'ACTIVE'
          ORDER BY created_at ASC, id ASC
          FOR UPDATE
        `;

        const order = await tx.order.findFirst({
          where: { id: orderId, organizationId: auth.organizationId },
          include: { items: { orderBy: { id: 'asc' } } },
        });
        if (!order) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Order not found' });
        if (['CANCELLED', 'DELIVERED', 'RETURNED'].includes(order.status)) {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `Cannot ship order in ${order.status} state` });
        }

        const shipLocId = input.locationId ?? order.allocatedLocationId;
        if (!shipLocId) {
          throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Shipment locationId is required' });
        }
        await this.assertOrderWarehouseScope(tx, auth, [
          shipLocId,
          order.allocatedLocationId,
          ...order.items.map((i) => i.allocatedLocationId),
        ]);

        const itemMap = new Map(order.items.map((it) => [it.id, it]));
        const shipItemCreates: Prisma.ShipmentItemCreateWithoutShipmentInput[] = [];
        const trackingItems: Array<{ externalLineId?: string; externalSku: string; quantity: number }> = [];
        const now = new Date();

        for (const reqItem of sortedItems) {
          if (!Number.isInteger(reqItem.quantity) || reqItem.quantity <= 0) {
            throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Shipment quantity must be a positive integer' });
          }
          const ordItem = itemMap.get(reqItem.orderItemId);
          if (!ordItem) {
            throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: `Order item ${reqItem.orderItemId} not found` });
          }
          const remaining = ordItem.quantity - ordItem.shippedQty - ordItem.cancelledQty;
          if (reqItem.quantity > remaining) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Cannot ship ${String(reqItem.quantity)} of ${ordItem.skuSnapshot}; only ${String(remaining)} remaining`,
            });
          }

          // First expire any stale ACTIVE reservations for this item so expired reservations are never consumed
          const activeReservations = await tx.orderReservation.findMany({
            where: { organizationId: auth.organizationId, orderItemId: ordItem.id, status: 'ACTIVE' },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          });

          let currentItemReserved = ordItem.reservedQty;
          const validReservations: typeof activeReservations = [];

          for (const resRow of activeReservations) {
            if (resRow.expiresAt && resRow.expiresAt <= now) {
              if (resRow.reservedQty > 0) {
                const components = await this.expandVariantComponentsInTx(
                  tx,
                  auth.organizationId,
                  ordItem.variantId,
                  resRow.reservedQty,
                  resRow.componentSnapshotsJson,
                );
                for (const comp of components) {
                  await executeStockMutationInTx(tx, {
                    organizationId: auth.organizationId,
                    actorUserId: auth.userId,
                    actorRole: auth.role,
                    variantId: comp.variantId,
                    locationId: resRow.locationId,
                    movementType: 'RELEASE',
                    quantity: comp.quantity,
                    reason: `Expire stale reservation for order ${order.orderNumber}`,
                    referenceType: 'order_reservation_expiry',
                    referenceId: order.id,
                    idempotencyKey: deriveSubKey('res-exp', resRow.id, comp.variantId),
                    correlationId,
                    allowOrderReservationRelease: true,
                    omsAuthorized: true,
                    systemInternal: true,
                  });
                }
                currentItemReserved = Math.max(0, currentItemReserved - resRow.reservedQty);
              }
              await tx.orderReservation.update({
                where: { id: resRow.id },
                data: { status: 'EXPIRED', reservedQty: 0 },
              });
            } else {
              validReservations.push(resRow);
            }
          }

          if (reqItem.quantity > currentItemReserved) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message:
                currentItemReserved === 0
                  ? `Cannot dispatch ${ordItem.skuSnapshot}: no active stock reservation (reservation may have expired). Reallocate stock before dispatching.`
                  : `Cannot dispatch ${String(reqItem.quantity)} of ${ordItem.skuSnapshot}; only ${String(currentItemReserved)} unit(s) currently reserved. Reallocate stock before dispatching.`,
            });
          }

          const releaseQty = Math.min(currentItemReserved, reqItem.quantity);
          if (releaseQty > 0) {
            let toConsume = releaseQty;
            for (const resRow of validReservations) {
              if (toConsume <= 0) break;
              const take = Math.min(resRow.reservedQty, toConsume);
              if (take <= 0) continue;
              const nextResQty = resRow.reservedQty - take;
              await tx.orderReservation.update({
                where: { id: resRow.id },
                data: {
                  reservedQty: nextResQty,
                  status: nextResQty === 0 ? 'CONSUMED' : 'ACTIVE',
                },
              });

              const components = await this.expandVariantComponentsInTx(
                tx,
                auth.organizationId,
                ordItem.variantId,
                take,
                resRow.componentSnapshotsJson,
              );
              for (const comp of components) {
                await executeStockMutationInTx(tx, {
                  organizationId: auth.organizationId,
                  actorUserId: auth.userId,
                  actorRole: auth.role,
                  variantId: comp.variantId,
                  locationId: resRow.locationId,
                  movementType: 'RELEASE',
                  quantity: comp.quantity,
                  reason: `Release reservation for shipment of ${order.orderNumber}`,
                  referenceType: 'order_shipment',
                  referenceId: order.id,
                  idempotencyKey: deriveSubKey('ship-rel', input.idempotencyKey, ordItem.id, resRow.id, comp.variantId),
                  correlationId,
                  allowOrderReservationRelease: true,
                  omsAuthorized: true,
                });
              }
              toConsume -= take;
            }
          }

          const issueComponents = await this.expandVariantComponentsInTx(
            tx,
            auth.organizationId,
            ordItem.variantId,
            reqItem.quantity,
            ordItem.componentSnapshotsJson,
          );
          for (const comp of issueComponents) {
            await executeStockMutationInTx(tx, {
              organizationId: auth.organizationId,
              actorUserId: auth.userId,
              actorRole: auth.role,
              variantId: comp.variantId,
              locationId: shipLocId,
              movementType: 'STOCK_ISSUE',
              quantity: comp.quantity,
              reason: `Dispatch shipment for order ${order.orderNumber}`,
              referenceType: 'order_shipment',
              referenceId: order.id,
              idempotencyKey: deriveSubKey('ship-iss', input.idempotencyKey, ordItem.id, comp.variantId),
              correlationId,
              omsAuthorized: true,
            });
          }

          const newReserved = currentItemReserved - releaseQty;
          const newShipped = ordItem.shippedQty + reqItem.quantity;
          await tx.orderItem.update({
            where: { id: ordItem.id },
            data: { reservedQty: newReserved, shippedQty: newShipped },
          });

          shipItemCreates.push({
            orderItem: { connect: { id: ordItem.id } },
            variantId: ordItem.variantId,
            quantity: reqItem.quantity,
          });
          trackingItems.push({
            externalLineId: ordItem.externalLineId ?? undefined,
            externalSku: ordItem.skuSnapshot,
            quantity: reqItem.quantity,
          });
        }

        const shipmentNumber = `SHP-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
        const shipment = await tx.shipment.create({
          data: {
            organizationId: auth.organizationId,
            orderId: order.id,
            shipmentNumber,
            locationId: shipLocId,
            status: 'DISPATCHED',
            carrierName: input.carrierName?.trim() || null,
            trackingNumber: input.trackingNumber?.trim() || null,
            idempotencyKey: input.idempotencyKey,
            dispatchedByUserId: auth.userId,
            dispatchedAt: new Date(),
            items: { create: shipItemCreates },
          },
          include: { items: true },
        });

        const updatedItems = await tx.orderItem.findMany({ where: { orderId: order.id } });
        const allFulfilled = updatedItems.every((it) => it.shippedQty + it.cancelledQty >= it.quantity);
        const nextStatus = allFulfilled ? 'SHIPPED' : 'PARTIALLY_SHIPPED';

        await tx.order.update({
          where: { id: order.id },
          data: { status: nextStatus },
        });

        await tx.orderEvent.create({
          data: {
            organizationId: auth.organizationId,
            orderId: order.id,
            eventType: 'SHIPMENT_DISPATCHED',
            fromStatus: order.status,
            toStatus: nextStatus,
            summary: `Shipment ${shipmentNumber} dispatched (${input.carrierName?.trim() || 'Carrier N/A'})`,
            metadata: { shipmentId: shipment.id, shipmentNumber, trackingNumber: shipment.trackingNumber },
            actorUserId: auth.userId,
            correlationId,
          },
        });

        // Enqueue durable outbound TRACKING_PUSH job for channel orders when trackingNumber is provided
        let trackingSyncJobId: string | null = null;
        if (order.channelAccountId && order.externalOrderId && shipment.trackingNumber) {
          const chAcct = await tx.channelAccount.findFirst({
            where: { id: order.channelAccountId, organizationId: auth.organizationId },
            select: { id: true, status: true, integrationMode: true, capabilitiesJson: true, credentialRevision: true },
          });
          const caps = (chAcct?.capabilitiesJson ?? {}) as { updateTracking?: boolean };
          if (
            chAcct &&
            chAcct.integrationMode === 'API' &&
            caps.updateTracking &&
            !['REVOKED', 'DISCONNECTED', 'PAUSED', 'FILE_BASED', 'API_ACCESS_PENDING'].includes(chAcct.status)
          ) {
            const syncJob = await tx.channelSyncJob.create({
              data: {
                organizationId: auth.organizationId,
                channelAccountId: chAcct.id,
                jobType: 'TRACKING_PUSH',
                direction: 'OUTBOUND',
                status: 'QUEUED',
                idempotencyKey: `trk:${shipment.id}`,
                expectedCredentialRevision: chAcct.credentialRevision,
                payloadJson: {
                  allowInsecureLocalhostForTest:
                    process.env.NODE_ENV !== 'production' && process.env.ALLOW_INSECURE_LOCALHOST_FOR_TEST === 'true',
                  shipment: {
                    externalOrderId: order.externalOrderId,
                    carrierName: shipment.carrierName || 'Carrier',
                    trackingNumber: shipment.trackingNumber,
                    items: trackingItems,
                  },
                },
                createdByUserId: auth.userId,
              },
            });
            trackingSyncJobId = syncJob.id;
          }
        }

        await this.storeOmsIdempotency(tx, auth.organizationId, {
          idempotencyKey: input.idempotencyKey,
          operation: 'DISPATCH_SHIPMENT',
          payloadHash,
          resourceType: 'order',
          resourceId: order.id,
          locationId: shipLocId,
          response: { shipment, orderStatus: nextStatus, trackingSyncJobId },
        });

        return { idempotentReplay: false, shipment, orderStatus: nextStatus, trackingSyncJobId };
      });

      if (!res.idempotentReplay && res.trackingSyncJobId) {
        const boss = await this.getBoss();
        if (boss) {
          try {
            const sentId = await boss.send('channel.sync', {
              organizationId: auth.organizationId,
              jobId: res.trackingSyncJobId,
              correlationId,
            });
            if (sentId) {
              const jobId = res.trackingSyncJobId;
              await this.prisma.runInTenant(auth.organizationId, (tx) =>
                tx.channelSyncJob.update({
                  where: { id: jobId },
                  data: { outboxDispatchedAt: new Date() },
                }),
              );
            }
          } catch {
            // Leave outboxDispatchedAt=NULL for durable worker outbox recovery
          }
        }
      }
      return serializeBigInts(res);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async markShipmentDelivered(auth: AuthContext, shipmentId: string, correlationId: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage') && !hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage or warehouse:operate' });
    }
    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const ship = await tx.shipment.findFirst({ where: { id: shipmentId, organizationId: auth.organizationId } });
        if (!ship) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Shipment not found' });
        await this.lockOrderAndItemsForUpdate(tx, auth.organizationId, ship.orderId);
        const order = await tx.order.findUnique({ where: { id: ship.orderId }, include: { items: true, shipments: true } });
        await this.assertOrderWarehouseScope(tx, auth, [ship.locationId, order?.allocatedLocationId]);
        if (ship.status !== 'DISPATCHED') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `Shipment is ${ship.status}; must be DISPATCHED` });
        }
        const updatedShip = await tx.shipment.update({
          where: { id: ship.id },
          data: { status: 'DELIVERED', deliveredAt: new Date() },
        });

        if (order) {
          const allShipped = order.items.every((it) => it.shippedQty + it.cancelledQty >= it.quantity);
          const allDelivered = order.shipments.every((s) => s.id === ship.id || s.status === 'DELIVERED' || s.status === 'CANCELLED');
          const nextOrderStatus = allShipped && allDelivered ? 'DELIVERED' : order.status;
          if (nextOrderStatus !== order.status) {
            await tx.order.update({ where: { id: order.id }, data: { status: nextOrderStatus } });
          }
          await tx.orderEvent.create({
            data: {
              organizationId: auth.organizationId,
              orderId: order.id,
              eventType: 'SHIPMENT_DELIVERED',
              fromStatus: order.status,
              toStatus: nextOrderStatus,
              summary: `Shipment ${ship.shipmentNumber} delivered`,
              actorUserId: auth.userId,
              correlationId,
            },
          });
        }
        return updatedShip;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  /**
   * Cancels unfulfilled quantities and releases any active inventory reservations.
   */
  async cancelOrder(
    auth: AuthContext,
    orderId: string,
    input: { reason: string; idempotencyKey: string },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage' });
    }
    const payloadHash = computeOmsPayloadHash('CANCEL_ORDER', {
      orderId,
      reason: input.reason.trim(),
    });

    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const hit = await this.lookupOmsIdempotency(tx, auth, input.idempotencyKey, 'CANCEL_ORDER', payloadHash);
        if (hit.hit) {
          return { idempotentReplay: true, order: hit.response };
        }

        await this.lockOrderAndItemsForUpdate(tx, auth.organizationId, orderId);
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM public.order_reservations
          WHERE order_id = ${orderId}::uuid AND organization_id = ${auth.organizationId}::uuid AND status = 'ACTIVE'
          ORDER BY id ASC
          FOR UPDATE
        `;

        const order = await tx.order.findFirst({
          where: { id: orderId, organizationId: auth.organizationId },
          include: { items: { orderBy: { id: 'asc' } } },
        });
        if (!order) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Order not found' });

        await this.assertOrderWarehouseScope(tx, auth, [
          order.allocatedLocationId,
          ...order.items.map((i) => i.allocatedLocationId),
        ]);

        const cancelResult = await cancelOrderInTx(tx, {
          organizationId: auth.organizationId,
          orderId: order.id,
          actorUserId: auth.userId,
          actorRole: auth.role,
          reason: input.reason.trim(),
          idempotencyKey: input.idempotencyKey,
          correlationId,
        });
        if (cancelResult.alreadyCancelled) {
          return { idempotentReplay: true, order: cancelResult.order };
        }
        const updated = cancelResult.order;

        await this.storeOmsIdempotency(tx, auth.organizationId, {
          idempotencyKey: input.idempotencyKey,
          operation: 'CANCEL_ORDER',
          payloadHash,
          resourceType: 'order',
          resourceId: order.id,
          locationId: order.allocatedLocationId,
          response: updated,
        });

        return { idempotentReplay: false, order: updated };
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  // =========================================================================
  // Returns & Refunds
  // =========================================================================

  async listReturns(auth: AuthContext): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:read') && !hasPermission(auth.role, 'finance:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:read or finance:read' });
    }
    const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
      const allowedIds = scope.locationIds === null ? null : Array.from(scope.locationIds);
      return tx.orderReturn.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          order: { select: { id: true, orderNumber: true, channelCode: true, sourceType: true, totalPaise: true } },
          items: true,
        },
      });
    });
    return serializeBigInts(data);
  }

  async createReturn(
    auth: AuthContext,
    orderId: string,
    input: {
      locationId: string;
      returnType?: 'CUSTOMER_RETURN' | 'RTO';
      disposition: 'RESTOCK' | 'DAMAGED';
      reason: string;
      refundAmountPaise?: number;
      idempotencyKey: string;
      items: Array<{ orderItemId: string; quantity: number }>;
    },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage' });
    }
    const seen = new Set<string>();
    for (const it of input.items) {
      if (seen.has(it.orderItemId)) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Duplicate orderItemId in return request' });
      }
      seen.add(it.orderItemId);
    }
    const sortedItems = [...input.items].sort((a, b) => a.orderItemId.localeCompare(b.orderItemId));
    const payloadHash = computeOmsPayloadHash('CREATE_RETURN', {
      orderId,
      locationId: input.locationId,
      disposition: input.disposition,
      reason: input.reason.trim(),
      refundAmountPaise: input.refundAmountPaise ?? null,
      items: sortedItems,
    });

    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, input.locationId);

        const hit = await this.lookupOmsIdempotency(tx, auth, input.idempotencyKey, 'CREATE_RETURN', payloadHash);
        if (hit.hit) {
          return hit.response;
        }

        const existingRet = await tx.orderReturn.findUnique({
          where: { organizationId_idempotencyKey: { organizationId: auth.organizationId, idempotencyKey: input.idempotencyKey } },
        });
        if (existingRet) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Idempotency key reused with a conflicting operation or payload',
          });
        }

        await this.lockOrderAndItemsForUpdate(tx, auth.organizationId, orderId);
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM public.order_returns
          WHERE order_id = ${orderId}::uuid AND organization_id = ${auth.organizationId}::uuid
          ORDER BY id ASC
          FOR UPDATE
        `;

        const order = await tx.order.findFirst({
          where: { id: orderId, organizationId: auth.organizationId },
          include: { items: true, returns: { include: { items: true } } },
        });
        if (!order) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Order not found' });

        await this.assertOrderWarehouseScope(tx, auth, [order.allocatedLocationId, input.locationId]);

        // Calculate pending return quantities across REQUESTED / APPROVED returns
        const pendingByItem = new Map<string, number>();
        let existingRefundTotalPaise = 0n;
        for (const existing of order.returns) {
          if (existing.status === 'REJECTED') continue;
          existingRefundTotalPaise += existing.refundAmountPaise;
          if (existing.status === 'REQUESTED' || existing.status === 'APPROVED') {
            for (const ri of existing.items) {
              pendingByItem.set(ri.orderItemId, (pendingByItem.get(ri.orderItemId) ?? 0) + ri.quantity);
            }
          }
        }

        const itemMap = new Map(order.items.map((it) => [it.id, it]));
        const retCreates: Prisma.OrderReturnItemCreateWithoutOrderReturnInput[] = [];
        let computedRefund = 0n;

        for (const reqIt of sortedItems) {
          const oi = itemMap.get(reqIt.orderItemId);
          if (!oi) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Order item not found' });
          const pendingQty = pendingByItem.get(oi.id) ?? 0;
          const returnable = oi.shippedQty - oi.returnedQty - pendingQty;
          if (!Number.isInteger(reqIt.quantity) || reqIt.quantity <= 0 || reqIt.quantity > returnable) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Cannot return ${String(reqIt.quantity)} of ${oi.skuSnapshot}; returnable=${String(returnable)} (pending=${String(pendingQty)})`,
            });
          }
          computedRefund += (oi.lineTotalPaise * BigInt(reqIt.quantity)) / BigInt(oi.quantity);
          retCreates.push({
            orderItem: { connect: { id: oi.id } },
            variantId: oi.variantId,
            quantity: reqIt.quantity,
          });
        }

        const finalRefundPaise =
          input.refundAmountPaise !== undefined ? BigInt(input.refundAmountPaise) : computedRefund;
        if (finalRefundPaise < 0n) {
          throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Refund amount cannot be negative' });
        }

        const totalShipped = order.items.reduce((acc, it) => acc + it.shippedQty, 0);
        const totalReturning =
          order.items.reduce((acc, it) => acc + it.returnedQty + (pendingByItem.get(it.id) ?? 0), 0) +
          sortedItems.reduce((acc, it) => acc + it.quantity, 0);
        const allShippedBeingReturned = totalShipped > 0 && totalReturning >= totalShipped;
        const maxEligibleForReturn = allShippedBeingReturned
          ? order.totalPaise - existingRefundTotalPaise
          : computedRefund;

        if (finalRefundPaise > maxEligibleForReturn || existingRefundTotalPaise + finalRefundPaise > order.totalPaise) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: `Requested refund (${formatPaise(finalRefundPaise)}) exceeds eligible return limit (${formatPaise(maxEligibleForReturn)})`,
          });
        }

        const returnNumber = `RET-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
        const ret = await tx.orderReturn.create({
          data: {
            organizationId: auth.organizationId,
            orderId: order.id,
            returnNumber,
            locationId: input.locationId,
            returnType: input.returnType ?? 'CUSTOMER_RETURN',
            status: 'REQUESTED',
            disposition: input.disposition,
            reason: input.reason.trim(),
            refundAmountPaise: finalRefundPaise,
            idempotencyKey: input.idempotencyKey,
            requestedByUserId: auth.userId,
            items: { create: retCreates },
          },
          include: { items: true },
        });

        const nextReturnStatus = totalReturning >= totalShipped && totalShipped > 0 ? 'REQUESTED' : 'PARTIAL_REQUESTED';

        await tx.order.update({
          where: { id: order.id },
          data: {
            returnStatus: nextReturnStatus,
            ...(order.refundStatus === 'NONE' && finalRefundPaise > 0n ? { refundStatus: 'PENDING' } : {}),
          },
        });

        await tx.orderEvent.create({
          data: {
            organizationId: auth.organizationId,
            orderId: order.id,
            eventType: 'RETURN_REQUESTED',
            fromStatus: order.returnStatus,
            toStatus: nextReturnStatus,
            summary: `Return ${returnNumber} requested (${input.disposition})`,
            actorUserId: auth.userId,
            correlationId,
          },
        });

        await this.storeOmsIdempotency(tx, auth.organizationId, {
          idempotencyKey: input.idempotencyKey,
          operation: 'CREATE_RETURN',
          payloadHash,
          resourceType: 'order',
          resourceId: order.id,
          locationId: input.locationId,
          response: ret,
        });

        return ret;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async approveAndReceiveReturn(
    auth: AuthContext,
    returnId: string,
    correlationId: string,
    idempotencyKey?: string,
    inspection?: {
      inspectionNotes?: string;
      items?: Array<{
        returnItemId: string;
        restockQty: number;
        damagedQty: number;
        rejectedQty: number;
        condition?: 'GOOD' | 'DAMAGED' | 'REJECTED';
      }>;
    },
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'refund:approve')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires refund:approve' });
    }
    const effKey = idempotencyKey?.trim() || `ret-receive:${returnId}`;
    const payloadHash = computeOmsPayloadHash('RECEIVE_RETURN', {
      returnId,
      inspectionNotes: inspection?.inspectionNotes?.trim() ?? null,
      items: (inspection?.items ?? []).map((i) => ({
        returnItemId: i.returnItemId,
        restockQty: i.restockQty,
        damagedQty: i.damagedQty,
        rejectedQty: i.rejectedQty,
        condition: i.condition ?? null,
      })),
    });

    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const hit = await this.lookupOmsIdempotency(tx, auth, effKey, 'RECEIVE_RETURN', payloadHash);
        if (hit.hit) {
          return hit.response;
        }

        const retLookup = await tx.orderReturn.findFirst({
          where: { id: returnId, organizationId: auth.organizationId },
          select: { id: true, orderId: true, locationId: true },
        });
        if (!retLookup) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Return not found' });

        await this.lockOrderAndItemsForUpdate(tx, auth.organizationId, retLookup.orderId);
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM public.order_returns
          WHERE id = ${returnId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;

        const ret = await tx.orderReturn.findFirst({
          where: { id: returnId, organizationId: auth.organizationId },
          include: { items: { orderBy: [{ variantId: 'asc' }, { id: 'asc' }] }, order: { include: { items: true } } },
        });
        if (!ret) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Return not found' });

        await this.assertOrderWarehouseScope(tx, auth, [ret.locationId, ret.order.allocatedLocationId]);

        if (ret.status !== 'REQUESTED' && ret.status !== 'APPROVED') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `Return is already ${ret.status}` });
        }

        const itemMap = new Map(ret.order.items.map((oi) => [oi.id, oi]));
        const inspMap = new Map((inspection?.items ?? []).map((ii) => [ii.returnItemId, ii]));
        if (inspection?.items && (inspection.items.length !== ret.items.length || inspMap.size !== ret.items.length)) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'Inspection must cover every return item exactly once',
          });
        }
        for (const ri of ret.items) {
          const oi = itemMap.get(ri.orderItemId);
          if (!oi || oi.returnedQty + ri.quantity > oi.shippedQty) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Return receipt would exceed shipped quantity for ${oi?.skuSnapshot ?? ri.orderItemId}`,
            });
          }
          const insp = inspMap.get(ri.id);
          const restockQty = insp ? insp.restockQty : ret.disposition === 'RESTOCK' ? ri.quantity : 0;
          const damagedQty = insp ? insp.damagedQty : ret.disposition === 'DAMAGED' ? ri.quantity : 0;
          const rejectedQty = insp ? insp.rejectedQty : 0;
          if (
            !Number.isInteger(restockQty) ||
            !Number.isInteger(damagedQty) ||
            !Number.isInteger(rejectedQty) ||
            restockQty < 0 ||
            damagedQty < 0 ||
            rejectedQty < 0 ||
            restockQty + damagedQty + rejectedQty !== ri.quantity
          ) {
            throw new BadRequestException({
              errorCode: API_ERROR_CODES.VALIDATION_ERROR,
              message: `restockQty, damagedQty, and rejectedQty must be non-negative integers summing to returned quantity (${String(ri.quantity)})`,
            });
          }
          const stockInQty = restockQty + damagedQty;
          if (stockInQty > 0) {
            const components = await this.expandVariantComponentsInTx(
              tx,
              auth.organizationId,
              ri.variantId,
              stockInQty,
              oi.componentSnapshotsJson,
            );
            for (const comp of components) {
              // Reverse at original dispatched STOCK_ISSUE unit cost so later PO cost changes never distort historical COGS
              const origIssues = await tx.inventoryMovement.findMany({
                where: {
                  organizationId: auth.organizationId,
                  referenceType: { in: ['order', 'order_shipment', 'pos_sale'] },
                  referenceId: ret.orderId,
                  variantId: comp.variantId,
                  movementType: 'STOCK_ISSUE',
                },
                select: { quantityDelta: true, totalCostPaise: true },
              });
              let issuedQtyAbs = 0n;
              let issuedCostAbs = 0n;
              for (const iss of origIssues) {
                issuedQtyAbs += iss.quantityDelta < 0 ? BigInt(-iss.quantityDelta) : BigInt(iss.quantityDelta);
                issuedCostAbs += iss.totalCostPaise < 0n ? -iss.totalCostPaise : iss.totalCostPaise;
              }
              const origUnitCostPaise =
                issuedQtyAbs > 0n ? Number((issuedCostAbs + issuedQtyAbs / 2n) / issuedQtyAbs) : undefined;

              await executeStockMutationInTx(tx, {
                organizationId: auth.organizationId,
                actorUserId: auth.userId,
                actorRole: auth.role,
                variantId: comp.variantId,
                locationId: ret.locationId,
                movementType: 'STOCK_RECEIPT',
                quantity: comp.quantity,
                ...(origUnitCostPaise !== undefined ? { unitCostPaise: origUnitCostPaise } : {}),
                reason: `Return ${ret.returnNumber} received (${ret.returnType})`,
                referenceType: 'order_return',
                referenceId: ret.id,
                idempotencyKey: deriveSubKey('ret-rcpt', ret.id, ri.id, comp.variantId),
                correlationId,
                omsAuthorized: true,
              });
            }
          }
          if (damagedQty > 0) {
            const dmgComponents = await this.expandVariantComponentsInTx(
              tx,
              auth.organizationId,
              ri.variantId,
              damagedQty,
              oi.componentSnapshotsJson,
            );
            for (const comp of dmgComponents) {
              await executeStockMutationInTx(tx, {
                organizationId: auth.organizationId,
                actorUserId: auth.userId,
                actorRole: auth.role,
                variantId: comp.variantId,
                locationId: ret.locationId,
                movementType: 'DAMAGE_MARK',
                quantity: comp.quantity,
                reason: `Return ${ret.returnNumber} marked damaged`,
                referenceType: 'order_return',
                referenceId: ret.id,
                idempotencyKey: deriveSubKey('ret-dmg', ret.id, ri.id, comp.variantId),
                correlationId,
                omsAuthorized: true,
              });
            }
          }
          await tx.orderReturnItem.update({
            where: { id: ri.id },
            data: {
              restockQty,
              damagedQty,
              rejectedQty,
              condition: insp?.condition ?? (damagedQty > 0 ? 'DAMAGED' : rejectedQty > 0 ? 'REJECTED' : 'GOOD'),
            },
          });
          await tx.orderItem.update({
            where: { id: ri.orderItemId },
            data: { returnedQty: { increment: ri.quantity } },
          });
        }

        const updatedRet = await tx.orderReturn.update({
          where: { id: ret.id },
          data: {
            status: 'RECEIVED',
            inspectionNotes: inspection?.inspectionNotes?.trim() || ret.inspectionNotes,
            approvedByUserId: auth.userId,
            approvedAt: ret.approvedAt ?? new Date(),
            receivedAt: new Date(),
          },
          include: { items: true },
        });

        const refreshedItems = await tx.orderItem.findMany({ where: { orderId: ret.orderId } });
        const totalShipped = refreshedItems.reduce((acc, it) => acc + it.shippedQty, 0);
        const totalReturned = refreshedItems.reduce((acc, it) => acc + it.returnedQty, 0);
        const allItemsFulfilled = refreshedItems.every((it) => it.shippedQty + it.cancelledQty >= it.quantity);
        const fullyReturned = totalShipped > 0 && totalReturned >= totalShipped && allItemsFulfilled;

        const nextReturnStatus = fullyReturned ? 'RETURNED' : 'PARTIAL_RETURNED';
        await tx.order.update({
          where: { id: ret.orderId },
          data: {
            returnStatus: nextReturnStatus,
            ...(fullyReturned ? { status: 'RETURNED' } : {}),
          },
        });

        await tx.orderEvent.create({
          data: {
            organizationId: auth.organizationId,
            orderId: ret.orderId,
            eventType: 'RETURN_RECEIVED',
            fromStatus: ret.order.returnStatus,
            toStatus: nextReturnStatus,
            summary: `Return ${ret.returnNumber} approved & received (${ret.disposition})`,
            actorUserId: auth.userId,
            correlationId,
          },
        });

        await this.storeOmsIdempotency(tx, auth.organizationId, {
          idempotencyKey: effKey,
          operation: 'RECEIVE_RETURN',
          payloadHash,
          resourceType: 'order',
          resourceId: ret.orderId,
          locationId: ret.locationId,
          response: updatedRet,
        });

        return updatedRet;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async recordRefund(
    auth: AuthContext,
    returnId: string,
    input: { refundReference: string; idempotencyKey?: string },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'refund:approve')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires refund:approve' });
    }
    const cleanRef = input.refundReference.trim();
    if (!REFUND_REFERENCE_REGEX.test(cleanRef)) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Valid refund transaction reference (4-128 alphanumeric, /, _, - characters) is required',
      });
    }

    const effKey = input.idempotencyKey?.trim() || `ret-refund:${returnId}`;
    const payloadHash = computeOmsPayloadHash('RECORD_REFUND', { returnId, refundReference: cleanRef });

    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const hit = await this.lookupOmsIdempotency(tx, auth, effKey, 'RECORD_REFUND', payloadHash);
        if (hit.hit) {
          return hit.response;
        }

        const retLookup = await tx.orderReturn.findFirst({
          where: { id: returnId, organizationId: auth.organizationId },
          select: { id: true, orderId: true },
        });
        if (!retLookup) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Return not found' });

        await this.lockOrderAndItemsForUpdate(tx, auth.organizationId, retLookup.orderId);
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM public.order_returns
          WHERE order_id = ${retLookup.orderId}::uuid AND organization_id = ${auth.organizationId}::uuid
          ORDER BY id ASC
          FOR UPDATE
        `;

        const ret = await tx.orderReturn.findFirst({
          where: { id: returnId, organizationId: auth.organizationId },
          include: { order: true },
        });
        if (!ret) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Return not found' });

        await this.assertOrderWarehouseScope(tx, auth, [ret.locationId, ret.order.allocatedLocationId]);

        if (ret.status !== 'RECEIVED') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'Return must be RECEIVED before recording refund' });
        }
        if (ret.replacementOrderId) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Cannot record monetary refund after a replacement order has been created for this return',
          });
        }

        const dupRef = await tx.orderReturn.findFirst({
          where: {
            organizationId: auth.organizationId,
            refundReference: cleanRef,
            id: { not: ret.id },
          },
        });
        if (dupRef) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: `Refund reference '${cleanRef}' is already recorded on another return`,
          });
        }

        const allReturns = await tx.orderReturn.findMany({
          where: { organizationId: auth.organizationId, orderId: ret.orderId },
        });
        const alreadyRefunded = allReturns
          .filter((r) => r.status === 'REFUNDED')
          .reduce((acc, r) => acc + r.refundAmountPaise, 0n);

        if (alreadyRefunded + ret.refundAmountPaise > ret.order.totalPaise) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Cumulative refunded amount exceeds order total',
          });
        }

        const updated = await tx.orderReturn.update({
          where: { id: ret.id },
          data: { status: 'REFUNDED', refundReference: cleanRef, refundedAt: new Date() },
        });

        const newTotalRefunded = alreadyRefunded + ret.refundAmountPaise;
        const hasPending = allReturns.some((r) => r.id !== ret.id && r.status !== 'REFUNDED' && r.status !== 'REJECTED');
        const nextRefundStatus =
          newTotalRefunded >= ret.order.totalPaise || (!hasPending && ret.order.returnStatus === 'RETURNED')
            ? 'REFUNDED'
            : 'PARTIALLY_REFUNDED';

        await tx.order.update({
          where: { id: ret.orderId },
          data: { refundStatus: nextRefundStatus },
        });

        await tx.orderEvent.create({
          data: {
            organizationId: auth.organizationId,
            orderId: ret.orderId,
            eventType: 'REFUND_RECORDED',
            fromStatus: ret.order.refundStatus,
            toStatus: nextRefundStatus,
            summary: `Manual refund record ${formatPaise(ret.refundAmountPaise)} (external ref: ${cleanRef}; no payment gateway transfer executed)`,
            metadata: { refundMode: 'MANUAL_RECORD', refundReference: cleanRef, amountPaise: ret.refundAmountPaise.toString() },
            actorUserId: auth.userId,
            correlationId,
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'ORDER_REFUND_RECORDED',
            resourceType: 'order_return',
            resourceId: ret.id,
            correlationId,
            metadata: {
              refundMode: 'MANUAL_RECORD',
              refundReference: cleanRef,
              amountPaise: ret.refundAmountPaise.toString(),
            },
          },
        });

        const response = {
          ...updated,
          refundMode: 'MANUAL_RECORD',
          notice: 'Refund recorded for accounting reconciliation; no live payment gateway disbursement was executed.',
        };
        await this.storeOmsIdempotency(tx, auth.organizationId, {
          idempotencyKey: effKey,
          operation: 'RECORD_REFUND',
          payloadHash,
          resourceType: 'order',
          resourceId: ret.orderId,
          locationId: ret.locationId,
          response,
        });
        return response;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  // =========================================================================
  // Invoices, Credit Notes, Voiding & SSRF-Safe PDFs
  // =========================================================================

  async issueInvoice(
    auth: AuthContext,
    orderId: string,
    correlationId: string,
    idempotencyKey?: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage' });
    }
    const effKey = idempotencyKey?.trim() || `invoice:${orderId}`;
    const payloadHash = computeOmsPayloadHash('ISSUE_INVOICE', { orderId });

    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const hit = await this.lookupOmsIdempotency(tx, auth, effKey, 'ISSUE_INVOICE', payloadHash);
        if (hit.hit) {
          return { idempotentReplay: true, invoice: hit.response };
        }

        await this.lockOrderAndItemsForUpdate(tx, auth.organizationId, orderId);
        const order = await tx.order.findFirst({
          where: { id: orderId, organizationId: auth.organizationId },
          include: {
            items: { orderBy: { id: 'asc' } },
            customer: true,
            shippingAddress: true,
            organization: true,
          },
        });
        if (!order) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Order not found' });

        await this.assertOrderWarehouseScope(tx, auth, [
          order.allocatedLocationId,
          ...order.items.map((i) => i.allocatedLocationId),
        ]);

        if (order.status === 'DRAFT' || order.status === 'CANCELLED') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `Cannot issue invoice for ${order.status} order` });
        }

        const existing = await tx.invoice.findFirst({
          where: {
            organizationId: auth.organizationId,
            orderId: order.id,
            status: 'ISSUED',
            documentType: 'TAX_INVOICE',
          },
        });
        if (existing) {
          return { idempotentReplay: true, invoice: existing };
        }

        // Exclude cancelled quantities from new invoices
        let subtotal = 0n;
        let totalDiscount = 0n;
        let cgst = 0n;
        let sgst = 0n;
        let igst = 0n;
        let itemsTotal = 0n;
        const itemSnapshots: InvoiceItemSnapshot[] = [];

        for (const it of order.items) {
          const activeQty = it.quantity - it.cancelledQty;
          if (activeQty <= 0) continue;

          const proRatedDiscount = (it.discountPaise * BigInt(activeQty)) / BigInt(it.quantity);
          const gst = computeGstLine({
            quantity: activeQty,
            unitPricePaise: Number(it.unitPricePaise),
            discountPaise: Number(proRatedDiscount),
            gstRateBps: it.gstRateBps,
            gstType: order.gstType === 'INTER_STATE' ? 'INTER_STATE' : 'INTRA_STATE',
          });

          subtotal += BigInt(activeQty) * it.unitPricePaise;
          totalDiscount += proRatedDiscount;
          cgst += gst.cgst;
          sgst += gst.sgst;
          igst += gst.igst;
          itemsTotal += gst.lineTotal;

          itemSnapshots.push({
            orderItemId: it.id,
            sku: it.skuSnapshot,
            productName: it.productNameSnapshot,
            hsnCode: it.hsnCodeSnapshot,
            gstRateBps: it.gstRateBps,
            quantity: activeQty,
            unitPricePaise: it.unitPricePaise.toString(),
            discountPaise: proRatedDiscount.toString(),
            taxablePaise: gst.taxable.toString(),
            cgstPaise: gst.cgst.toString(),
            sgstPaise: gst.sgst.toString(),
            igstPaise: gst.igst.toString(),
            lineTotalPaise: gst.lineTotal.toString(),
          });
        }

        if (itemSnapshots.length === 0) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Cannot issue invoice when all order item quantities are cancelled',
          });
        }

        const orgSettings = await tx.organizationSettings.findUnique({
          where: { organizationId: auth.organizationId },
        });
        const grandTotal = itemsTotal + order.shippingPaise;
        const fy = getIndianFinancialYear();
        const invoiceNumber = await allocateNextInvoiceNumberInTx(
          tx,
          auth.organizationId,
          fy,
          orgSettings?.invoicePrefix || 'INV',
        );

        const sellerSnapshot = {
          organizationId: order.organization.id,
          name: orgSettings?.legalName || order.organization.name,
          displayName: order.organization.name,
          legalName: orgSettings?.legalName ?? null,
          gstin: orgSettings?.gstin ?? null,
          pan: orgSettings?.pan ?? null,
          address: [
            orgSettings?.addressLine1,
            orgSettings?.addressLine2,
            orgSettings?.city,
            orgSettings?.state,
            orgSettings?.pincode,
          ]
            .filter(Boolean)
            .join(', ') || null,
          contactEmail: orgSettings?.contactEmail ?? null,
          contactPhone: orgSettings?.contactPhone ?? null,
          receiptFooter: orgSettings?.receiptFooter ?? null,
          slug: order.organization.slug,
          businessTimezone: orgSettings?.businessTimezone ?? 'Asia/Kolkata',
        };
        const customerSnapshot = order.customer
          ? {
              id: order.customer.id,
              customerCode: order.customer.customerCode,
              fullName: order.customer.fullName,
              email: order.customer.email,
              phone: order.customer.phone,
              gstin: order.customer.gstin,
              customerType: order.customer.customerType,
            }
          : null;
        const addressSnapshot =
          order.shippingSnapshotJson ??
          (order.shippingAddress
            ? {
                recipientName: order.shippingAddress.recipientName,
                phone: order.shippingAddress.phone,
                line1: order.shippingAddress.line1,
                line2: order.shippingAddress.line2,
                city: order.shippingAddress.city,
                state: order.shippingAddress.state,
                stateCode: order.shippingAddress.stateCode,
                pincode: order.shippingAddress.pincode,
                country: order.shippingAddress.country,
              }
            : null);

        const invoice = await tx.invoice.create({
          data: {
            organizationId: auth.organizationId,
            orderId: order.id,
            invoiceNumber,
            financialYear: fy,
            documentType: 'TAX_INVOICE',
            status: 'ISSUED',
            subtotalPaise: subtotal,
            discountPaise: totalDiscount,
            cgstPaise: cgst,
            sgstPaise: sgst,
            igstPaise: igst,
            shippingPaise: order.shippingPaise,
            totalPaise: grandTotal,
            gstSummaryJson: {
              gstType: order.gstType,
              cgstPaise: cgst.toString(),
              sgstPaise: sgst.toString(),
              igstPaise: igst.toString(),
              statutoryNotice: 'Provisional GST tax computation subject to CA/accountant validation before filing.',
            },
            sellerSnapshotJson: sellerSnapshot,
            customerSnapshotJson: customerSnapshot ? (customerSnapshot as Prisma.InputJsonValue) : Prisma.JsonNull,
            addressSnapshotJson: addressSnapshot ? (addressSnapshot as Prisma.InputJsonValue) : Prisma.JsonNull,
            itemsSnapshotJson: itemSnapshots as unknown as Prisma.InputJsonValue,
            issuedByUserId: auth.userId,
          },
        });

        await tx.orderEvent.create({
          data: {
            organizationId: auth.organizationId,
            orderId: order.id,
            eventType: 'INVOICE_ISSUED',
            summary: `Tax invoice ${invoiceNumber} issued (${formatPaise(grandTotal)})`,
            metadata: { invoiceId: invoice.id, invoiceNumber },
            actorUserId: auth.userId,
            correlationId,
          },
        });

        await this.storeOmsIdempotency(tx, auth.organizationId, {
          idempotencyKey: effKey,
          operation: 'ISSUE_INVOICE',
          payloadHash,
          resourceType: 'order',
          resourceId: order.id,
          locationId: order.allocatedLocationId,
          response: invoice,
        });

        return { idempotentReplay: false, invoice };
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async voidInvoice(
    auth: AuthContext,
    invoiceId: string,
    input: { reason: string; idempotencyKey: string },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'refund:approve')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires refund:approve' });
    }
    const payloadHash = computeOmsPayloadHash('VOID_INVOICE', { invoiceId, reason: input.reason.trim() });

    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const hit = await this.lookupOmsIdempotency(tx, auth, input.idempotencyKey, 'VOID_INVOICE', payloadHash);
        if (hit.hit) return hit.response;

        const invRows = await tx.$queryRaw<Array<{ id: string; order_id: string }>>`
          SELECT id, order_id FROM public.invoices
          WHERE id = ${invoiceId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        if (!invRows[0]) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Invoice not found' });

        await this.lockOrderAndItemsForUpdate(tx, auth.organizationId, invRows[0].order_id);
        const inv = await tx.invoice.findFirst({
          where: { id: invoiceId, organizationId: auth.organizationId },
          include: { order: { select: { allocatedLocationId: true } } },
        });
        if (!inv) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Invoice not found' });

        await this.assertOrderWarehouseScope(tx, auth, [inv.order.allocatedLocationId]);
        if (inv.status === 'VOID') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'Invoice is already VOID' });
        }

        const updated = await tx.invoice.update({
          where: { id: inv.id },
          data: { status: 'VOID', voidedAt: new Date(), voidReason: input.reason.trim() },
        });

        await tx.orderEvent.create({
          data: {
            organizationId: auth.organizationId,
            orderId: inv.orderId,
            eventType: 'INVOICE_VOIDED',
            summary: `Invoice ${inv.invoiceNumber} voided: ${input.reason.trim()}`,
            metadata: { invoiceId: inv.id, invoiceNumber: inv.invoiceNumber },
            actorUserId: auth.userId,
            correlationId,
          },
        });

        await this.storeOmsIdempotency(tx, auth.organizationId, {
          idempotencyKey: input.idempotencyKey,
          operation: 'VOID_INVOICE',
          payloadHash,
          resourceType: 'order',
          resourceId: inv.orderId,
          locationId: inv.order.allocatedLocationId,
          response: updated,
        });

        return updated;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async issueCreditNote(
    auth: AuthContext,
    invoiceId: string,
    input: {
      reason: string;
      idempotencyKey: string;
      amountPaise?: number;
      items?: Array<{ orderItemId?: string; sku?: string; quantity?: number; amountPaise?: number }>;
    },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'refund:approve')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires refund:approve' });
    }
    const payloadHash = computeOmsPayloadHash('ISSUE_CREDIT_NOTE', {
      invoiceId,
      reason: input.reason.trim(),
      amountPaise: input.amountPaise ?? null,
      items: input.items ?? null,
    });

    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const hit = await this.lookupOmsIdempotency(tx, auth, input.idempotencyKey, 'ISSUE_CREDIT_NOTE', payloadHash);
        if (hit.hit) return hit.response;

        const parentLookup = await tx.invoice.findFirst({
          where: { id: invoiceId, organizationId: auth.organizationId },
          select: { id: true, orderId: true },
        });
        if (!parentLookup) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Parent invoice not found' });

        await this.lockOrderAndItemsForUpdate(tx, auth.organizationId, parentLookup.orderId);
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM public.invoices
          WHERE order_id = ${parentLookup.orderId}::uuid AND organization_id = ${auth.organizationId}::uuid
          ORDER BY id ASC
          FOR UPDATE
        `;

        const parent = await tx.invoice.findFirst({
          where: { id: invoiceId, organizationId: auth.organizationId },
          include: { order: { select: { allocatedLocationId: true } } },
        });
        if (!parent) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Parent invoice not found' });

        await this.assertOrderWarehouseScope(tx, auth, [parent.order.allocatedLocationId]);

        if (parent.documentType !== 'TAX_INVOICE') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'Credit note can only reference a TAX_INVOICE' });
        }
        if (parent.status === 'VOID') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'Cannot issue credit note against a VOID invoice' });
        }

        const existingCns = await tx.invoice.findMany({
          where: {
            organizationId: auth.organizationId,
            parentInvoiceId: parent.id,
            documentType: 'CREDIT_NOTE',
            status: 'ISSUED',
          },
          select: { totalPaise: true, shippingPaise: true, itemsSnapshotJson: true },
        });
        const existingCreditedPaise = existingCns.reduce((acc, c) => acc + c.totalPaise, 0n);
        const existingCreditedShipping = existingCns.reduce((acc, c) => acc + c.shippingPaise, 0n);
        const remainingCreditable = parent.totalPaise - existingCreditedPaise;
        if (remainingCreditable <= 0n) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Issued invoice has already been fully credited',
          });
        }

        const fy = getIndianFinancialYear();
        const cnNumber = await allocateNextInvoiceNumberInTx(tx, auth.organizationId, fy, 'CN');

        type InvoiceLineSnap = {
          orderItemId?: string;
          sku?: string;
          productName?: string;
          hsnCode?: string | null;
          gstRateBps?: number;
          quantity?: number;
          unitPricePaise?: string;
          discountPaise?: string;
          taxablePaise?: string;
          cgstPaise?: string;
          sgstPaise?: string;
          igstPaise?: string;
          lineTotalPaise?: string;
        };

        const parentItems: InvoiceLineSnap[] = Array.isArray(parent.itemsSnapshotJson)
          ? (parent.itemsSnapshotJson as InvoiceLineSnap[])
          : [];

        // Track cumulative line-level credits across all prior issued credit notes
        const lineKey = (it: InvoiceLineSnap, idx: number) => it.orderItemId || it.sku || `idx:${String(idx)}`;
        const priorByLine = new Map<
          string,
          { amountPaise: bigint; qty: number; taxablePaise: bigint; discountPaise: bigint; cgstPaise: bigint; sgstPaise: bigint; igstPaise: bigint }
        >();
        for (const prevCn of existingCns) {
          const prevItems = Array.isArray(prevCn.itemsSnapshotJson) ? (prevCn.itemsSnapshotJson as InvoiceLineSnap[]) : [];
          prevItems.forEach((pit, idx) => {
            const k = lineKey(pit, idx);
            const cur = priorByLine.get(k) ?? {
              amountPaise: 0n,
              qty: 0,
              taxablePaise: 0n,
              discountPaise: 0n,
              cgstPaise: 0n,
              sgstPaise: 0n,
              igstPaise: 0n,
            };
            cur.amountPaise += BigInt(pit.lineTotalPaise ?? '0');
            cur.qty += pit.quantity ?? 0;
            cur.taxablePaise += BigInt(pit.taxablePaise ?? '0');
            cur.discountPaise += BigInt(pit.discountPaise ?? '0');
            cur.cgstPaise += BigInt(pit.cgstPaise ?? '0');
            cur.sgstPaise += BigInt(pit.sgstPaise ?? '0');
            cur.igstPaise += BigInt(pit.igstPaise ?? '0');
            priorByLine.set(k, cur);
          });
        }

        const lineState = parentItems.map((it, idx) => {
          const k = lineKey(it, idx);
          const origTotal = BigInt(it.lineTotalPaise ?? '0');
          const origQty = it.quantity ?? 0;
          const origTaxable = BigInt(it.taxablePaise ?? '0');
          const origDiscount = BigInt(it.discountPaise ?? '0');
          const origCgst = BigInt(it.cgstPaise ?? '0');
          const origSgst = BigInt(it.sgstPaise ?? '0');
          const origIgst = BigInt(it.igstPaise ?? '0');
          const prior = priorByLine.get(k) ?? {
            amountPaise: 0n,
            qty: 0,
            taxablePaise: 0n,
            discountPaise: 0n,
            cgstPaise: 0n,
            sgstPaise: 0n,
            igstPaise: 0n,
          };
          return {
            idx,
            key: k,
            item: it,
            origTotal,
            origQty,
            remAmount: origTotal > prior.amountPaise ? origTotal - prior.amountPaise : 0n,
            remQty: Math.max(0, origQty - prior.qty),
            remTaxable: origTaxable > prior.taxablePaise ? origTaxable - prior.taxablePaise : 0n,
            remDiscount: origDiscount > prior.discountPaise ? origDiscount - prior.discountPaise : 0n,
            remCgst: origCgst > prior.cgstPaise ? origCgst - prior.cgstPaise : 0n,
            remSgst: origSgst > prior.sgstPaise ? origSgst - prior.sgstPaise : 0n,
            remIgst: origIgst > prior.igstPaise ? origIgst - prior.igstPaise : 0n,
          };
        });

        const buildScaledLine = (
          ls: (typeof lineState)[number],
          lineCreditTotal: bigint,
          creditedQty: number,
        ): InvoiceLineSnap => {
          const it = ls.item;
          if (lineCreditTotal === 0n || ls.origTotal === 0n) {
            return {
              ...it,
              quantity: creditedQty,
              discountPaise: '0',
              taxablePaise: '0',
              cgstPaise: '0',
              sgstPaise: '0',
              igstPaise: '0',
              lineTotalPaise: '0',
            };
          }
          // When crediting the full remaining balance of a line, consume exact remaining components to eliminate 1-paise residue
          if (lineCreditTotal === ls.remAmount) {
            return {
              ...it,
              quantity: creditedQty,
              discountPaise: ls.remDiscount.toString(),
              taxablePaise: ls.remTaxable.toString(),
              cgstPaise: ls.remCgst.toString(),
              sgstPaise: ls.remSgst.toString(),
              igstPaise: ls.remIgst.toString(),
              lineTotalPaise: lineCreditTotal.toString(),
            };
          }
          const half = ls.origTotal / 2n;
          const origCgst = BigInt(it.cgstPaise ?? '0');
          const origSgst = BigInt(it.sgstPaise ?? '0');
          const origIgst = BigInt(it.igstPaise ?? '0');
          const origDisc = BigInt(it.discountPaise ?? '0');
          const roundCap = (origVal: bigint, remVal: bigint): bigint => {
            const rounded = (origVal * lineCreditTotal + half) / ls.origTotal;
            return rounded > remVal ? remVal : rounded;
          };
          let itemCgst = roundCap(origCgst, ls.remCgst);
          let itemSgst = roundCap(origSgst, ls.remSgst);
          let itemIgst = roundCap(origIgst, ls.remIgst);
          const itemDisc = roundCap(origDisc, ls.remDiscount);
          let itemTaxable = lineCreditTotal - itemCgst - itemSgst - itemIgst;
          // Ensure itemTaxable never exceeds remaining creditable taxable balance on any partial credit
          if (itemTaxable > ls.remTaxable) {
            let excess = itemTaxable - ls.remTaxable;
            itemTaxable = ls.remTaxable;
            const addCgst = excess > ls.remCgst - itemCgst ? ls.remCgst - itemCgst : excess;
            itemCgst += addCgst;
            excess -= addCgst;
            const addSgst = excess > ls.remSgst - itemSgst ? ls.remSgst - itemSgst : excess;
            itemSgst += addSgst;
            excess -= addSgst;
            const addIgst = excess > ls.remIgst - itemIgst ? ls.remIgst - itemIgst : excess;
            itemIgst += addIgst;
          }
          return {
            ...it,
            quantity: creditedQty,
            discountPaise: itemDisc.toString(),
            taxablePaise: itemTaxable.toString(),
            cgstPaise: itemCgst.toString(),
            sgstPaise: itemSgst.toString(),
            igstPaise: itemIgst.toString(),
            lineTotalPaise: lineCreditTotal.toString(),
          };
        };

        let creditTotalPaise: bigint;
        let isFullCredit = false;
        let cnSubtotal = 0n;
        let cnDiscount = 0n;
        let cnCgst = 0n;
        let cnSgst = 0n;
        let cnIgst = 0n;
        let cnShipping = 0n;
        let cnItemsSnapshot: InvoiceLineSnap[];

        if (input.items && input.items.length > 0) {
          const seenKeys = new Set<string>();
          const allocByKey = new Map<string, { amount: bigint; qty: number }>();

          for (const reqItem of input.items) {
            const matched = lineState.find(
              (ls) =>
                (reqItem.orderItemId && ls.item.orderItemId === reqItem.orderItemId) ||
                (!reqItem.orderItemId && reqItem.sku && ls.item.sku === reqItem.sku),
            );
            if (!matched) {
              throw new BadRequestException({
                errorCode: API_ERROR_CODES.VALIDATION_ERROR,
                message: `Credit note item (${reqItem.orderItemId ?? reqItem.sku ?? 'unknown'}) not found on parent invoice`,
              });
            }
            if (seenKeys.has(matched.key)) {
              throw new BadRequestException({
                errorCode: API_ERROR_CODES.VALIDATION_ERROR,
                message: `Duplicate line item '${matched.key}' in credit note request`,
              });
            }
            seenKeys.add(matched.key);

            const reqQty = reqItem.quantity ?? (reqItem.amountPaise ? 0 : matched.remQty);
            if (reqQty > matched.remQty) {
              throw new ConflictException({
                errorCode: API_ERROR_CODES.CONFLICT,
                message: `Requested credit quantity (${String(reqQty)}) exceeds remaining creditable quantity (${String(matched.remQty)}) for ${matched.item.sku ?? matched.key}`,
              });
            }
            const reqAmount =
              reqItem.amountPaise !== undefined
                ? BigInt(reqItem.amountPaise)
                : matched.origQty > 0
                  ? reqQty === matched.remQty
                    ? matched.remAmount
                    : (matched.origTotal * BigInt(reqQty)) / BigInt(matched.origQty)
                  : matched.remAmount;

            if (reqAmount <= 0n || reqAmount > matched.remAmount) {
              throw new ConflictException({
                errorCode: API_ERROR_CODES.CONFLICT,
                message: `Requested credit amount (${formatPaise(reqAmount)}) exceeds remaining creditable balance (${formatPaise(matched.remAmount)}) for ${matched.item.sku ?? matched.key}`,
              });
            }
            allocByKey.set(matched.key, { amount: reqAmount, qty: reqQty });
          }

          cnItemsSnapshot = lineState.map((ls) => {
            const alloc = allocByKey.get(ls.key);
            if (!alloc) return buildScaledLine(ls, 0n, 0);
            const scaled = buildScaledLine(ls, alloc.amount, alloc.qty);
            cnCgst += BigInt(scaled.cgstPaise ?? '0');
            cnSgst += BigInt(scaled.sgstPaise ?? '0');
            cnIgst += BigInt(scaled.igstPaise ?? '0');
            cnDiscount += BigInt(scaled.discountPaise ?? '0');
            cnSubtotal += BigInt(scaled.taxablePaise ?? '0') + BigInt(scaled.discountPaise ?? '0');
            return scaled;
          });
          creditTotalPaise = cnSubtotal - cnDiscount + cnCgst + cnSgst + cnIgst;
          if (input.amountPaise !== undefined && BigInt(input.amountPaise) !== creditTotalPaise) {
            throw new BadRequestException({
              errorCode: API_ERROR_CODES.VALIDATION_ERROR,
              message: 'Header amountPaise does not match sum of item credit amounts',
            });
          }
          if (creditTotalPaise > remainingCreditable) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Credit note amount (${formatPaise(creditTotalPaise)}) exceeds remaining creditable balance (${formatPaise(remainingCreditable)})`,
            });
          }
        } else {
          creditTotalPaise = input.amountPaise !== undefined ? BigInt(input.amountPaise) : remainingCreditable;
          if (creditTotalPaise <= 0n || creditTotalPaise > remainingCreditable) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Credit note amount (${formatPaise(creditTotalPaise)}) exceeds remaining creditable balance (${formatPaise(remainingCreditable)})`,
            });
          }

          isFullCredit = creditTotalPaise === parent.totalPaise && existingCns.length === 0;
          if (isFullCredit) {
            cnSubtotal = parent.subtotalPaise;
            cnDiscount = parent.discountPaise;
            cnCgst = parent.cgstPaise;
            cnSgst = parent.sgstPaise;
            cnIgst = parent.igstPaise;
            cnShipping = parent.shippingPaise;
            cnItemsSnapshot = parentItems;
          } else {
            const remShipping =
              parent.shippingPaise > existingCreditedShipping ? parent.shippingPaise - existingCreditedShipping : 0n;
            const remLinesTotal = lineState.reduce((acc, ls) => acc + ls.remAmount, 0n);
            const totalRemPool = remLinesTotal + remShipping;
            cnShipping = totalRemPool > 0n ? (remShipping * creditTotalPaise) / totalRemPool : 0n;
            if (cnShipping > remShipping) cnShipping = remShipping;
            const targetLineCredit = creditTotalPaise - cnShipping;

            const lineAllocs = lineState.map((ls) => {
              if (remLinesTotal === 0n || ls.remAmount === 0n) return 0n;
              const raw = (ls.remAmount * targetLineCredit) / remLinesTotal;
              return raw > ls.remAmount ? ls.remAmount : raw;
            });
            let allocated = lineAllocs.reduce((a, b) => a + b, 0n);
            let rem = targetLineCredit - allocated;
            for (let i = lineState.length - 1; i >= 0 && rem > 0n; i--) {
              const lsItem = lineState[i];
              const curAlloc = lineAllocs[i];
              if (!lsItem || curAlloc === undefined) continue;
              const cap = lsItem.remAmount - curAlloc;
              if (cap > 0n) {
                const add = rem > cap ? cap : rem;
                lineAllocs[i] = curAlloc + add;
                rem -= add;
                allocated += add;
              }
            }

            cnItemsSnapshot = lineState.map((ls, i) => {
              const amt = lineAllocs[i] ?? 0n;
              const cQty =
                ls.origTotal > 0n && ls.origQty > 0
                  ? Math.min(ls.remQty, Number((BigInt(ls.origQty) * amt) / ls.origTotal))
                  : 0;
              const scaled = buildScaledLine(ls, amt, cQty);
              cnCgst += BigInt(scaled.cgstPaise ?? '0');
              cnSgst += BigInt(scaled.sgstPaise ?? '0');
              cnIgst += BigInt(scaled.igstPaise ?? '0');
              cnDiscount += BigInt(scaled.discountPaise ?? '0');
              cnSubtotal += BigInt(scaled.taxablePaise ?? '0') + BigInt(scaled.discountPaise ?? '0');
              return scaled;
            });
          }
        }

        const cn = await tx.invoice.create({
          data: {
            organizationId: auth.organizationId,
            orderId: parent.orderId,
            invoiceNumber: cnNumber,
            financialYear: fy,
            documentType: 'CREDIT_NOTE',
            parentInvoiceId: parent.id,
            status: 'ISSUED',
            subtotalPaise: cnSubtotal,
            discountPaise: cnDiscount,
            cgstPaise: cnCgst,
            sgstPaise: cnSgst,
            igstPaise: cnIgst,
            shippingPaise: cnShipping,
            totalPaise: creditTotalPaise,
            gstSummaryJson: {
              ...(parent.gstSummaryJson as Record<string, unknown>),
              parentInvoiceNumber: parent.invoiceNumber,
              creditNoteReason: input.reason.trim(),
              isPartialCreditNote: !isFullCredit,
            },
            sellerSnapshotJson: parent.sellerSnapshotJson as Prisma.InputJsonValue,
            customerSnapshotJson: parent.customerSnapshotJson
              ? (parent.customerSnapshotJson as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            addressSnapshotJson: parent.addressSnapshotJson
              ? (parent.addressSnapshotJson as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            itemsSnapshotJson: cnItemsSnapshot,
            issuedByUserId: auth.userId,
          },
        });

        await tx.orderEvent.create({
          data: {
            organizationId: auth.organizationId,
            orderId: parent.orderId,
            eventType: 'CREDIT_NOTE_ISSUED',
            summary: `Credit note ${cnNumber} issued against ${parent.invoiceNumber}: ${input.reason.trim()}`,
            metadata: { creditNoteId: cn.id, cnNumber, parentInvoiceId: parent.id },
            actorUserId: auth.userId,
            correlationId,
          },
        });

        await this.storeOmsIdempotency(tx, auth.organizationId, {
          idempotencyKey: input.idempotencyKey,
          operation: 'ISSUE_CREDIT_NOTE',
          payloadHash,
          resourceType: 'order',
          resourceId: parent.orderId,
          locationId: parent.order.allocatedLocationId,
          response: cn,
        });

        return cn;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async renderInvoiceHtml(auth: AuthContext, invoiceId: string): Promise<string> {
    if (!hasPermission(auth.role, 'order:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:read' });
    }
    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const inv = await tx.invoice.findFirst({
          where: { id: invoiceId, organizationId: auth.organizationId },
          include: { order: { include: { items: true, customer: true } }, organization: true },
        });
        if (!inv) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Invoice not found' });

        await this.assertOrderWarehouseScope(tx, auth, [
          inv.order.allocatedLocationId,
          ...inv.order.items.map((i) => i.allocatedLocationId),
        ]);

        const sellerSnap = inv.sellerSnapshotJson as { name?: string; gstin?: string | null } | null;
        const custSnap = inv.customerSnapshotJson as { fullName?: string; gstin?: string | null } | null;
        const addrSnap = inv.addressSnapshotJson as Record<string, string | null> | null;
        const itemsSnap = (Array.isArray(inv.itemsSnapshotJson) && inv.itemsSnapshotJson.length > 0
          ? inv.itemsSnapshotJson
          : inv.order.items.map((it) => ({
              orderItemId: it.id,
              sku: it.skuSnapshot,
              productName: it.productNameSnapshot,
              hsnCode: it.hsnCodeSnapshot,
              gstRateBps: it.gstRateBps,
              quantity: it.quantity - it.cancelledQty,
              unitPricePaise: it.unitPricePaise.toString(),
              discountPaise: it.discountPaise.toString(),
              taxablePaise: it.taxablePaise.toString(),
              cgstPaise: it.cgstPaise.toString(),
              sgstPaise: it.sgstPaise.toString(),
              igstPaise: it.igstPaise.toString(),
              lineTotalPaise: it.lineTotalPaise.toString(),
            }))) as InvoiceItemSnapshot[];

        const addressText = addrSnap
          ? [addrSnap.line1, addrSnap.line2, addrSnap.city, addrSnap.state, addrSnap.pincode]
              .filter(Boolean)
              .join(', ')
          : null;

        return buildInvoiceHtmlDocument({
          documentType: inv.documentType,
          invoiceNumber: inv.invoiceNumber,
          orderNumber: inv.order.orderNumber,
          financialYear: inv.financialYear,
          status: inv.status,
          issuedAt: inv.issuedAt,
          sellerName: sellerSnap?.name || inv.organization.name,
          sellerGstin: sellerSnap?.gstin ?? null,
          customerName: custSnap?.fullName || inv.order.customer?.fullName || 'Walk-in / Direct',
          customerGstin: custSnap?.gstin ?? inv.order.customer?.gstin ?? null,
          addressText,
          items: itemsSnap,
          subtotalPaise: inv.subtotalPaise,
          discountPaise: inv.discountPaise,
          cgstPaise: inv.cgstPaise,
          sgstPaise: inv.sgstPaise,
          igstPaise: inv.igstPaise,
          shippingPaise: inv.shippingPaise,
          totalPaise: inv.totalPaise,
        });
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async renderInvoicePdf(auth: AuthContext, invoiceId: string): Promise<{ buffer: Buffer; fileName: string }> {
    const html = await this.renderInvoiceHtml(auth, invoiceId);
    const buffer = await renderSanitizedHtmlToPdf(html);
    return { buffer, fileName: `invoice-${invoiceId.slice(0, 8)}.pdf` };
  }

  async renderPackingSlipHtml(auth: AuthContext, shipmentId: string): Promise<string> {
    if (!hasPermission(auth.role, 'order:read') && !hasPermission(auth.role, 'warehouse:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:read or warehouse:operate' });
    }
    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const ship = await tx.shipment.findFirst({
          where: { id: shipmentId, organizationId: auth.organizationId },
          include: {
            items: { include: { orderItem: true } },
            order: { include: { customer: true, organization: true } },
          },
        });
        if (!ship) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Shipment not found' });

        await this.assertOrderWarehouseScope(tx, auth, [ship.locationId, ship.order.allocatedLocationId]);

        const loc = await tx.location.findFirst({
          where: { id: ship.locationId, organizationId: auth.organizationId },
          select: { code: true, name: true },
        });
        const addr = ship.order.shippingSnapshotJson as Record<string, string | null> | null;
        const addressText = addr
          ? [addr.line1, addr.line2, addr.city, addr.state, addr.pincode].filter(Boolean).join(', ')
          : null;

        return buildPackingSlipHtmlDocument({
          sellerName: ship.order.organization.name,
          shipmentNumber: ship.shipmentNumber,
          orderNumber: ship.order.orderNumber,
          locationLabel: loc ? `${loc.code} — ${loc.name}` : ship.locationId,
          carrierName: ship.carrierName,
          trackingNumber: ship.trackingNumber,
          dispatchedAt: ship.dispatchedAt,
          customerName: ship.order.customer?.fullName ?? 'Walk-in / Direct',
          addressText,
          items: ship.items.map((si) => ({
            sku: si.orderItem.skuSnapshot,
            productName: si.orderItem.productNameSnapshot,
            quantity: si.quantity,
          })),
        });
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async renderPackingSlipPdf(auth: AuthContext, shipmentId: string): Promise<{ buffer: Buffer; fileName: string }> {
    const html = await this.renderPackingSlipHtml(auth, shipmentId);
    const buffer = await renderSanitizedHtmlToPdf(html);
    return { buffer, fileName: `packing-slip-${shipmentId.slice(0, 8)}.pdf` };
  }

  // =========================================================================
  // Bulk Order CSV Import
  // =========================================================================

  async bulkImportOrders(
    auth: AuthContext,
    input: { base64Data: string; idempotencyKey: string },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage') || !hasPermission(auth.role, 'import:execute')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage and import:execute' });
    }
    const buf = Buffer.from(input.base64Data.replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (buf.length === 0 || buf.length > 5 * 1024 * 1024) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'CSV file must be 1 byte to 5 MB' });
    }
    const records = parseCsvRecords(buf.toString('utf8'));
    if (records.length === 0) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'No order rows found in CSV' });
    }
    if (records.length > 5000) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Bulk order CSV exceeds 5,000 rows limit' });
    }

    interface RowWithNumber {
      rowNumber: number;
      row: Record<string, string>;
      channelCode: OrderChannelCode;
      externalOrderId: string;
    }

    const errors: Array<{ rowNumber: number; externalOrderId: string; channelCode: string; message: string }> = [];
    const grouped = new Map<string, RowWithNumber[]>();

    for (let idx = 0; idx < records.length; idx++) {
      const row = records[idx];
      if (!row) continue;
      const rowNumber = idx + 2;
      const extId = (row.external_order_id ?? '').trim();
      const rawChannel = (row.channel_code ?? 'DIRECT').trim().toUpperCase() || 'DIRECT';

      const formulaCell = Object.entries(row).find(([, v]) => /^[=+\-@\t\r]/.test(v));
      if (formulaCell) {
        errors.push({
          rowNumber,
          externalOrderId: extId,
          channelCode: rawChannel,
          message: `Formula prefix characters (=, +, -, @) are not allowed in '${formulaCell[0]}'`,
        });
        continue;
      }

      if (!extId) {
        errors.push({ rowNumber, externalOrderId: '', channelCode: rawChannel, message: 'Missing external_order_id' });
        continue;
      }
      if (!VALID_ORDER_CHANNEL_CODES.has(rawChannel as OrderChannelCode)) {
        errors.push({
          rowNumber,
          externalOrderId: extId,
          channelCode: rawChannel,
          message: `Invalid channel_code '${rawChannel}'`,
        });
        continue;
      }

      const channelCode = rawChannel as OrderChannelCode;
      const groupKey = `${auth.organizationId}::${channelCode}::${extId}`;
      const list = grouped.get(groupKey) ?? [];
      list.push({ rowNumber, row, channelCode, externalOrderId: extId });
      grouped.set(groupKey, list);
    }

    const createdOrders: unknown[] = [];

    for (const items of grouped.values()) {
      const first = items[0];
      if (!first) continue;
      const { channelCode, externalOrderId } = first;
      const firstGst = (first.row.gst_type ?? 'INTRA_STATE').trim().toUpperCase() || 'INTRA_STATE';

      try {
        if (firstGst !== 'INTRA_STATE' && firstGst !== 'INTER_STATE') {
          throw new Error(`Invalid gst_type '${firstGst}' (expected INTRA_STATE or INTER_STATE)`);
        }

        // Reject inconsistent order-level metadata across rows in the same order group
        for (const entry of items) {
          const rowGst = (entry.row.gst_type ?? 'INTRA_STATE').trim().toUpperCase() || 'INTRA_STATE';
          if (rowGst !== firstGst) {
            throw new Error(`Inconsistent gst_type on row ${String(entry.rowNumber)} for ${channelCode}/${externalOrderId}`);
          }
        }

        const resolvedItems: Array<{ variantId: string; quantity: number; unitPricePaise: number; discountPaise: number }> = [];
        await this.prisma.runInTenant(auth.organizationId, async (tx) => {
          for (const entry of items) {
            const sku = (entry.row.master_sku ?? '').trim().toUpperCase();
            const qty = Number(entry.row.quantity);
            const pricePaise = parseInrToPaise(entry.row.unit_price_inr ?? '');
            const discPaise = entry.row.discount_inr?.trim() ? parseInrToPaise(entry.row.discount_inr) : 0;

            if (!sku || !Number.isInteger(qty) || qty <= 0 || qty > 100_000 || pricePaise === null || discPaise === null) {
              throw new Error(`Row ${String(entry.rowNumber)}: Invalid SKU, quantity (1-100000), or INR amount`);
            }
            if (BigInt(discPaise) > BigInt(qty) * BigInt(pricePaise)) {
              throw new Error(`Row ${String(entry.rowNumber)}: Discount exceeds line gross amount`);
            }

            const variant = await tx.productVariant.findUnique({
              where: { organizationId_masterSku: { organizationId: auth.organizationId, masterSku: sku } },
              include: { product: { select: { status: true } } },
            });
            if (!variant) {
              throw new Error(`Row ${String(entry.rowNumber)}: SKU '${sku}' not found`);
            }
            if (variant.status !== 'ACTIVE' || variant.product.status !== 'ACTIVE') {
              throw new Error(`Row ${String(entry.rowNumber)}: SKU '${sku}' is not ACTIVE`);
            }

            resolvedItems.push({ variantId: variant.id, quantity: qty, unitPricePaise: pricePaise, discountPaise: discPaise });
          }
        });

        const ord = await this.createOrder(
          auth,
          {
            sourceType: 'BULK_IMPORT',
            channelCode,
            externalOrderId,
            gstType: firstGst,
            confirmImmediately: true,
            idempotencyKey: `bulk-ord:${input.idempotencyKey}:${channelCode}:${externalOrderId}`,
            items: resolvedItems,
          },
          correlationId,
        );
        createdOrders.push(ord);
      } catch (err) {
        errors.push({
          rowNumber: first.rowNumber,
          externalOrderId,
          channelCode,
          message: err instanceof Error ? err.message : 'Failed to import order',
        });
      }
    }

    return { importedCount: createdOrders.length, errorCount: errors.length, errors, orders: createdOrders };
  }

  // =========================================================================
  // OMS & Inventory Ledger Reconciliation
  // =========================================================================

  async reconcileOrdersAndInventory(auth: AuthContext): Promise<{
    balanced: boolean;
    mismatches: Array<{ category: string; id: string; expected: number | string; actual: number | string }>;
  }> {
    if (!hasPermission(auth.role, 'order:read') && !hasPermission(auth.role, 'inventory:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:read or inventory:read' });
    }

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_org_id', ${auth.organizationId}, true)`;
        const mismatches: Array<{ category: string; id: string; expected: number | string; actual: number | string }> = [];

        const orderItemResMismatches = await tx.$queryRaw<
          Array<{ id: string; item_reserved: number; sum_active: bigint }>
        >`
          SELECT oi.id, oi.reserved_qty AS item_reserved,
                 COALESCE(SUM(r.reserved_qty) FILTER (WHERE r.status = 'ACTIVE'), 0)::bigint AS sum_active
          FROM public.order_items oi
          LEFT JOIN public.order_reservations r
            ON r.order_item_id = oi.id AND r.organization_id = oi.organization_id
          WHERE oi.organization_id = ${auth.organizationId}::uuid
          GROUP BY oi.id, oi.reserved_qty
          HAVING oi.reserved_qty <> COALESCE(SUM(r.reserved_qty) FILTER (WHERE r.status = 'ACTIVE'), 0)
        `;
        for (const m of orderItemResMismatches) {
          mismatches.push({
            category: 'ORDER_ITEM_RESERVATION',
            id: m.id,
            expected: Number(m.sum_active),
            actual: m.item_reserved,
          });
        }

        const shipMismatches = await tx.$queryRaw<
          Array<{ id: string; item_shipped: number; sum_shipped: bigint }>
        >`
          SELECT oi.id, oi.shipped_qty AS item_shipped,
                 COALESCE(SUM(si.quantity) FILTER (WHERE s.status IN ('DISPATCHED', 'DELIVERED')), 0)::bigint AS sum_shipped
          FROM public.order_items oi
          LEFT JOIN public.shipment_items si
            ON si.order_item_id = oi.id AND si.organization_id = oi.organization_id
          LEFT JOIN public.shipments s
            ON s.id = si.shipment_id AND s.organization_id = si.organization_id
          WHERE oi.organization_id = ${auth.organizationId}::uuid
          GROUP BY oi.id, oi.shipped_qty
          HAVING oi.shipped_qty <> COALESCE(SUM(si.quantity) FILTER (WHERE s.status IN ('DISPATCHED', 'DELIVERED')), 0)
        `;
        for (const m of shipMismatches) {
          mismatches.push({
            category: 'ORDER_ITEM_SHIPPED',
            id: m.id,
            expected: Number(m.sum_shipped),
            actual: m.item_shipped,
          });
        }

        const retMismatches = await tx.$queryRaw<
          Array<{ id: string; item_returned: number; sum_returned: bigint }>
        >`
          SELECT oi.id, oi.returned_qty AS item_returned,
                 COALESCE(SUM(ri.quantity) FILTER (WHERE r.status IN ('RECEIVED', 'REFUNDED')), 0)::bigint AS sum_returned
          FROM public.order_items oi
          LEFT JOIN public.order_return_items ri
            ON ri.order_item_id = oi.id AND ri.organization_id = oi.organization_id
          LEFT JOIN public.order_returns r
            ON r.id = ri.return_id AND r.organization_id = ri.organization_id
          WHERE oi.organization_id = ${auth.organizationId}::uuid
          GROUP BY oi.id, oi.returned_qty
          HAVING oi.returned_qty <> COALESCE(SUM(ri.quantity) FILTER (WHERE r.status IN ('RECEIVED', 'REFUNDED')), 0)
        `;
        for (const m of retMismatches) {
          mismatches.push({
            category: 'ORDER_ITEM_RETURNED',
            id: m.id,
            expected: Number(m.sum_returned),
            actual: m.item_returned,
          });
        }

        const ledgerMismatches = await tx.$queryRaw<
          Array<{ id: string; bal_phys: number; mov_phys: bigint; bal_res: number; mov_res: bigint }>
        >`
          SELECT b.id, b.physical_qty AS bal_phys, COALESCE(SUM(m.quantity_delta), 0)::bigint AS mov_phys,
                 b.reserved_qty AS bal_res, COALESCE(SUM(m.reserved_delta), 0)::bigint AS mov_res
          FROM public.inventory_balances b
          LEFT JOIN public.inventory_movements m
            ON m.organization_id = b.organization_id
           AND m.variant_id = b.variant_id
           AND m.location_id = b.location_id
           AND m.bin_id IS NOT DISTINCT FROM b.bin_id
          WHERE b.organization_id = ${auth.organizationId}::uuid
          GROUP BY b.id, b.physical_qty, b.reserved_qty
          HAVING b.physical_qty <> COALESCE(SUM(m.quantity_delta), 0)
              OR b.reserved_qty <> COALESCE(SUM(m.reserved_delta), 0)
        `;
        for (const m of ledgerMismatches) {
          mismatches.push({
            category: 'INVENTORY_LEDGER',
            id: m.id,
            expected: `phys=${String(m.mov_phys)},res=${String(m.mov_res)}`,
            actual: `phys=${String(m.bal_phys)},res=${String(m.bal_res)}`,
          });
        }

        return { balanced: mismatches.length === 0, mismatches };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async createReplacementOrder(
    auth: AuthContext,
    returnId: string,
    input: { locationId?: string; idempotencyKey?: string },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage' });
    }
    const effKey = input.idempotencyKey?.trim() || `ret-repl:${returnId}`;
    const payloadHash = computeOmsPayloadHash('CREATE_REPLACEMENT_ORDER', {
      returnId,
      locationId: input.locationId ?? null,
    });

    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const hit = await this.lookupOmsIdempotency(tx, auth, effKey, 'CREATE_REPLACEMENT_ORDER', payloadHash);
        if (hit.hit) {
          return hit.response;
        }

        const retLookup = await tx.orderReturn.findFirst({
          where: { id: returnId, organizationId: auth.organizationId },
          select: { id: true, orderId: true },
        });
        if (!retLookup) {
          throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Return not found' });
        }

        await this.lockOrderAndItemsForUpdate(tx, auth.organizationId, retLookup.orderId);
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM public.order_returns
          WHERE id = ${returnId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;

        const ret = await tx.orderReturn.findFirst({
          where: { id: returnId, organizationId: auth.organizationId },
          include: {
            order: true,
            items: { include: { orderItem: true } },
          },
        });
        if (!ret) {
          throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Return not found' });
        }

        await this.assertOrderWarehouseScope(tx, auth, [ret.locationId, ret.order.allocatedLocationId]);
        const targetLocationId = input.locationId?.trim() || ret.locationId;
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, targetLocationId);

        if (ret.status !== 'RECEIVED') {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message:
              ret.status === 'REFUNDED'
                ? 'Cannot create replacement order after a refund has been recorded for this return'
                : 'Return must be RECEIVED before creating a replacement order',
          });
        }
        if (ret.replacementOrderId) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Replacement order already exists for this return',
          });
        }
        if (ret.items.length === 0) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'Return has no items to replace',
          });
        }

        const orderNumber = `RPL-${Date.now().toString(36).toUpperCase()}-${String(randomInt(100, 1000))}`;
        const replacement = await tx.order.create({
          data: {
            organizationId: auth.organizationId,
            orderNumber,
            sourceType: ret.order.sourceType,
            channelCode: ret.order.channelCode,
            channelAccountId: ret.order.channelAccountId,
            customerId: ret.order.customerId,
            shippingAddressId: ret.order.shippingAddressId,
            shippingSnapshotJson: ret.order.shippingSnapshotJson ?? Prisma.JsonNull,
            allocatedLocationId: targetLocationId,
            status: 'CONFIRMED',
            gstType: ret.order.gstType,
            subtotalPaise: 0n,
            discountPaise: 0n,
            taxPaise: 0n,
            shippingPaise: 0n,
            totalPaise: 0n,
            idempotencyKey: effKey,
            notes: `Replacement for return ${ret.returnNumber}`,
            confirmedAt: new Date(),
            createdByUserId: auth.userId,
            items: {
              create: ret.items.map((ri) => ({
                variantId: ri.orderItem.variantId,
                skuSnapshot: ri.orderItem.skuSnapshot,
                productNameSnapshot: ri.orderItem.productNameSnapshot,
                hsnCodeSnapshot: ri.orderItem.hsnCodeSnapshot,
                gstRateBps: ri.orderItem.gstRateBps,
                componentSnapshotsJson: ri.orderItem.componentSnapshotsJson ?? Prisma.JsonNull,
                quantity: ri.quantity,
                unitPricePaise: 0n,
                discountPaise: 0n,
                taxablePaise: 0n,
                cgstPaise: 0n,
                sgstPaise: 0n,
                igstPaise: 0n,
                lineTotalPaise: 0n,
              })),
            },
          },
          include: { items: true },
        });

        await tx.orderReturn.update({
          where: { id: ret.id },
          data: { replacementOrderId: replacement.id },
        });

        await tx.orderEvent.create({
          data: {
            organizationId: auth.organizationId,
            orderId: ret.orderId,
            eventType: 'ORDER_REPLACEMENT_CREATED',
            toStatus: 'CONFIRMED',
            summary: `Replacement order ${replacement.orderNumber} created for return ${ret.returnNumber}`,
            actorUserId: auth.userId,
            correlationId,
          },
        });

        const resultPayload = { returnId: ret.id, replacementOrder: replacement };
        await this.storeOmsIdempotency(tx, auth.organizationId, {
          idempotencyKey: effKey,
          operation: 'CREATE_REPLACEMENT_ORDER',
          payloadHash,
          resourceType: 'order_return',
          resourceId: ret.id,
          locationId: targetLocationId,
          response: resultPayload,
        });

        return resultPayload;
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapDomainError(err);
    }
  }
}
