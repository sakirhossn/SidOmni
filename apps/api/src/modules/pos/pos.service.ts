import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { API_ERROR_CODES, hasPermission, validatePosPaymentLine } from '@sidomni/shared';
import {
  allocateNextInvoiceNumberInTx,
  assertAuthorizedLocation,
  computeVariantAvailableToSellInTx,
  deriveSubKey,
  DomainError,
  executeStockMutationInTx,
  expandVariantComponentsInTx,
  getVirtualKitSnapshotInTx,
  Prisma,
  resolveAuthorizedLocationScope,
  resolveVariantIdsByScanCodeInTx,
} from '@sidomni/database';
import { randomUUID } from 'node:crypto';
import type { AuthContext } from '../../security/auth.guard';
import { PrismaService } from '../../prisma/prisma.service';
import {
  computeGstLine,
  computeOmsPayloadHash,
  getIndianFinancialYear,
  serializeBigInts,
} from '../orders/orders-helpers';

const PAN_LIKE_REGEX = /\b\d{13,19}\b/;

@Injectable()
export class PosService {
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

  async listRegisters(auth: AuthContext) {
    if (!hasPermission(auth.role, 'pos:operate') && !hasPermission(auth.role, 'pos:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires pos:operate or pos:manage' });
    }
    const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
      const allowedIds = scope.locationIds === null ? null : Array.from(scope.locationIds);
      return tx.posRegister.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
        },
        orderBy: { code: 'asc' },
        include: {
          sessions: {
            where: { status: 'OPEN' },
            take: 1,
          },
        },
      });
    });
    return serializeBigInts(data);
  }

  async createRegister(
    auth: AuthContext,
    input: { locationId: string; code: string; name: string },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'pos:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires pos:manage' });
    }
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, input.locationId);
        const loc = await tx.location.findFirst({
          where: { id: input.locationId, organizationId: auth.organizationId, isActive: true },
        });
        if (!loc) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Active location not found' });

        const reg = await tx.posRegister.create({
          data: {
            organizationId: auth.organizationId,
            locationId: loc.id,
            code: input.code.trim().toUpperCase(),
            name: input.name.trim(),
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'POS_REGISTER_CREATED',
            resourceType: 'pos_register',
            resourceId: reg.id,
            correlationId,
            metadata: { code: reg.code, locationId: loc.id },
          },
        });
        return reg;
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async listSessions(auth: AuthContext, registerId?: string) {
    if (!hasPermission(auth.role, 'pos:operate') && !hasPermission(auth.role, 'pos:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires pos:operate or pos:manage' });
    }
    const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
      const allowedIds = scope.locationIds === null ? null : Array.from(scope.locationIds);
      return tx.posSession.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(registerId ? { registerId } : {}),
          ...(allowedIds !== null ? { locationId: { in: allowedIds } } : {}),
        },
        orderBy: { openedAt: 'desc' },
        take: 30,
        include: { register: { select: { code: true, name: true } } },
      });
    });
    return serializeBigInts(data);
  }

  async openSession(
    auth: AuthContext,
    input: { registerId: string; openingFloatPaise: number },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'pos:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires pos:operate' });
    }
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        // Serialize concurrent openSession attempts on the same register
        await tx.$queryRaw`
          SELECT id FROM public.pos_registers
          WHERE id = ${input.registerId}::uuid
            AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const reg = await tx.posRegister.findFirst({
          where: { id: input.registerId, organizationId: auth.organizationId, isActive: true },
        });
        if (!reg) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Active POS register not found' });
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, reg.locationId);

        const openExisting = await tx.posSession.findFirst({
          where: { organizationId: auth.organizationId, registerId: reg.id, status: 'OPEN' },
        });
        if (openExisting) {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'Register already has an OPEN session' });
        }

        const sessionNumber = `POS-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
        const floatPaise = BigInt(input.openingFloatPaise);
        const session = await tx.posSession.create({
          data: {
            organizationId: auth.organizationId,
            registerId: reg.id,
            locationId: reg.locationId,
            sessionNumber,
            openedByUserId: auth.userId,
            openingFloatPaise: floatPaise,
            expectedCashPaise: floatPaise,
            status: 'OPEN',
          },
          include: { register: true },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'POS_SESSION_OPENED',
            resourceType: 'pos_session',
            resourceId: session.id,
            correlationId,
            metadata: { sessionNumber, registerId: reg.id, openingFloatPaise: floatPaise.toString() },
          },
        });
        return session;
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async closeSession(
    auth: AuthContext,
    sessionId: string,
    input: { countedCashPaise: number; closingNotes?: string },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'pos:operate') && !hasPermission(auth.role, 'pos:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires pos:operate or pos:manage' });
    }
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM public.pos_sessions
          WHERE id = ${sessionId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const session = await tx.posSession.findFirst({
          where: { id: sessionId, organizationId: auth.organizationId },
        });
        if (!session) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'POS session not found' });
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, session.locationId);

        if (session.openedByUserId !== auth.userId && !hasPermission(auth.role, 'pos:manage')) {
          throw new ForbiddenException({
            errorCode: API_ERROR_CODES.FORBIDDEN,
            message: 'Requires pos:manage to close another cashier session',
          });
        }
        if (session.status === 'CLOSED') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'POS session is already closed' });
        }

        const expectedCash = session.openingFloatPaise + session.totalCashPaise;
        const countedCash = BigInt(input.countedCashPaise);
        const variance = countedCash - expectedCash;

        const closed = await tx.posSession.update({
          where: { id: session.id },
          data: {
            status: 'CLOSED',
            closedByUserId: auth.userId,
            closedAt: new Date(),
            expectedCashPaise: expectedCash,
            countedCashPaise: countedCash,
            cashVariancePaise: variance,
            closingNotes: input.closingNotes?.trim() || null,
          },
          include: { register: true },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'POS_SESSION_CLOSED',
            resourceType: 'pos_session',
            resourceId: session.id,
            correlationId,
            metadata: {
              sessionNumber: session.sessionNumber,
              expectedCashPaise: expectedCash.toString(),
              countedCashPaise: countedCash.toString(),
              cashVariancePaise: variance.toString(),
            },
          },
        });
        return closed;
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async searchCatalog(auth: AuthContext, query: string, locationId: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'pos:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires pos:operate' });
    }
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, locationId);
        const q = query.trim();

        const matchedIds = q ? await resolveVariantIdsByScanCodeInTx(tx, auth.organizationId, q) : [];

        const variants = await tx.productVariant.findMany({
          where: {
            organizationId: auth.organizationId,
            status: 'ACTIVE',
            product: { status: 'ACTIVE' },
            ...(q
              ? {
                  OR: [
                    ...(matchedIds.length > 0 ? [{ id: { in: matchedIds } }] : []),
                    { masterSku: { contains: q, mode: 'insensitive' } },
                    { variantName: { contains: q, mode: 'insensitive' } },
                    { product: { name: { contains: q, mode: 'insensitive' } } },
                  ],
                }
              : {}),
          },
          include: {
            product: {
              select: {
                id: true,
                name: true,
                hsnCode: true,
                gstRateBps: true,
                category: { select: { id: true, name: true } },
                images: { select: { id: true }, orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }], take: 1 },
              },
            },
            barcodes: { select: { barcodeValue: true, barcodeType: true } },
          },
          take: 25,
          orderBy: { masterSku: 'asc' },
        });

        const enriched = [];
        for (const v of variants) {
          const availableToSell = await computeVariantAvailableToSellInTx(tx, auth.organizationId, v.id, locationId);
          enriched.push({ ...v, availableToSell });
        }
        return enriched;
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  /**
   * Atomic POS checkout:
   * - Validates OPEN session & location scope
   * - Enforces discount authorization (>20% requires pos:manage)
   * - Rejects raw PAN/CVV/UPI PINs in payment referenceNumber
   * - Computes GST via authoritative computeGstLine
   * - Creates Order (LOCAL_SHOP) + deducts stock via executeStockMutationInTx ('STOCK_ISSUE')
   * - Issues sequential GST Invoice via InvoiceSequence FOR UPDATE
   * - Records PosPayment split payments & updates PosSession totals
   */
  async checkout(
    auth: AuthContext,
    input: {
      sessionId: string;
      customerId?: string;
      gstType?: 'INTRA_STATE' | 'INTER_STATE';
      notes?: string;
      idempotencyKey: string;
      items: Array<{ variantId: string; quantity: number; discountPaise?: number }>;
      payments: Array<{ paymentMethod: 'CASH' | 'UPI' | 'CARD_REF'; amountPaise: number; referenceNumber?: string }>;
    },
    correlationId: string,
  ) {
    if (!hasPermission(auth.role, 'pos:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires pos:operate' });
    }

    for (let i = 0; i < input.payments.length; i++) {
      const p = input.payments[i];
      if (!p) continue;
      if (p.referenceNumber && PAN_LIKE_REGEX.test(p.referenceNumber.replace(/[\s-]/g, ''))) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'Never enter raw card numbers (PAN) or sensitive banking credentials in payment references',
        });
      }
      const paymentErr = validatePosPaymentLine(p);
      if (paymentErr) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: `Payment #${String(i + 1)}: ${paymentErr}`,
        });
      }
    }

    const payloadHash = computeOmsPayloadHash('POS_CHECKOUT', {
      sessionId: input.sessionId,
      customerId: input.customerId ?? null,
      gstType: input.gstType ?? 'INTRA_STATE',
      notes: input.notes?.trim() ?? null,
      items: input.items.map((i) => ({
        variantId: i.variantId,
        quantity: i.quantity,
        discountPaise: i.discountPaise ?? 0,
      })),
      payments: input.payments.map((p) => ({
        paymentMethod: p.paymentMethod,
        amountPaise: p.amountPaise,
        referenceNumber: p.referenceNumber?.trim() ?? null,
      })),
    });

    try {
      const res = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        // 1. Lock session & enforce warehouse + cashier authorization BEFORE checking idempotency replay
        await tx.$queryRaw`
          SELECT id FROM public.pos_sessions
          WHERE id = ${input.sessionId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const session = await tx.posSession.findFirst({
          where: { id: input.sessionId, organizationId: auth.organizationId },
          include: { register: true },
        });
        if (!session) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'POS session not found' });
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, session.locationId);

        if (session.openedByUserId !== auth.userId && !hasPermission(auth.role, 'pos:manage')) {
          throw new ForbiddenException({
            errorCode: API_ERROR_CODES.FORBIDDEN,
            message: 'Only the session cashier or a pos:manage manager can checkout on this session',
          });
        }

        // 2. Check idempotency AFTER authorization
        const hit = await tx.omsIdempotencyKey.findUnique({
          where: { organizationId_idempotencyKey: { organizationId: auth.organizationId, idempotencyKey: input.idempotencyKey } },
        });
        if (hit) {
          const ord = await tx.order.findFirst({
            where: { id: hit.resourceId, organizationId: auth.organizationId, posSessionId: session.id, allocatedLocationId: session.locationId },
            select: { id: true },
          });
          if (hit.locationId !== session.locationId || !ord) {
            throw new ForbiddenException({
              errorCode: API_ERROR_CODES.FORBIDDEN,
              message: 'Idempotency key belongs to a different POS session or warehouse',
            });
          }
          if (hit.operation !== 'POS_CHECKOUT' || hit.payloadHash !== payloadHash) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: 'Idempotency key reused with a conflicting POS checkout payload',
            });
          }
          return { idempotentReplay: true, ...(hit.responseJson as Record<string, unknown>) };
        }

        if (session.status !== 'OPEN') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'POS session is closed' });
        }

        if (input.customerId) {
          const cust = await tx.customer.findFirst({ where: { id: input.customerId, organizationId: auth.organizationId } });
          if (!cust) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Customer not found' });
        }

        const gstType = input.gstType ?? 'INTRA_STATE';
        let subtotal = 0n;
        let totalDiscount = 0n;
        let totalTax = 0n;
        let cgstTotal = 0n;
        let sgstTotal = 0n;
        let igstTotal = 0n;
        let grandTotal = 0n;

        const orderItemsData: Array<{
          variantId: string;
          skuSnapshot: string;
          productNameSnapshot: string;
          hsnCodeSnapshot: string | null;
          gstRateBps: number;
          quantity: number;
          shippedQty: number;
          unitPricePaise: bigint;
          discountPaise: bigint;
          taxablePaise: bigint;
          cgstPaise: bigint;
          sgstPaise: bigint;
          igstPaise: bigint;
          lineTotalPaise: bigint;
          allocatedLocationId: string;
          componentSnapshotsJson: Prisma.InputJsonValue;
        }> = [];
        const invoiceSnapshots: Array<Record<string, unknown>> = [];

        for (const it of input.items) {
          const variant = await tx.productVariant.findFirst({
            where: { id: it.variantId, organizationId: auth.organizationId },
            include: { product: true },
          });
          if (!variant) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: `Variant ${it.variantId} not found` });
          if (variant.status !== 'ACTIVE' || variant.product.status !== 'ACTIVE') {
            throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: `SKU ${variant.masterSku} is not active` });
          }

          const unitPrice = Number(variant.sellingPricePaise);
          const disc = it.discountPaise ?? 0;
          const gross = BigInt(it.quantity) * BigInt(unitPrice);
          // Enforce discount authorization (>20% requires pos:manage)
          if (BigInt(disc) * 100n > gross * 20n && !hasPermission(auth.role, 'pos:manage')) {
            throw new ForbiddenException({
              errorCode: API_ERROR_CODES.FORBIDDEN,
              message: 'Discounts above 20% require pos:manage authorization',
            });
          }

          const gst = computeGstLine({
            quantity: it.quantity,
            unitPricePaise: unitPrice,
            discountPaise: disc,
            gstRateBps: variant.product.gstRateBps,
            gstType,
          });
          subtotal += gross;
          totalDiscount += BigInt(disc);
          totalTax += gst.totalTax;
          cgstTotal += gst.cgst;
          sgstTotal += gst.sgst;
          igstTotal += gst.igst;
          grandTotal += gst.lineTotal;

          const kitSnap = await getVirtualKitSnapshotInTx(tx, auth.organizationId, variant.id);
          orderItemsData.push({
            variantId: variant.id,
            skuSnapshot: variant.masterSku,
            productNameSnapshot: `${variant.product.name} — ${variant.variantName}`,
            hsnCodeSnapshot: variant.product.hsnCode,
            gstRateBps: variant.product.gstRateBps,
            quantity: it.quantity,
            shippedQty: it.quantity,
            unitPricePaise: BigInt(unitPrice),
            discountPaise: BigInt(disc),
            taxablePaise: gst.taxable,
            cgstPaise: gst.cgst,
            sgstPaise: gst.sgst,
            igstPaise: gst.igst,
            lineTotalPaise: gst.lineTotal,
            allocatedLocationId: session.locationId,
            componentSnapshotsJson: kitSnap as unknown as Prisma.InputJsonValue,
          });

          invoiceSnapshots.push({
            sku: variant.masterSku,
            productName: `${variant.product.name} — ${variant.variantName}`,
            hsnCode: variant.product.hsnCode,
            gstRateBps: variant.product.gstRateBps,
            quantity: it.quantity,
            unitPricePaise: BigInt(unitPrice).toString(),
            discountPaise: BigInt(disc).toString(),
            taxablePaise: gst.taxable.toString(),
            cgstPaise: gst.cgst.toString(),
            sgstPaise: gst.sgst.toString(),
            igstPaise: gst.igst.toString(),
            lineTotalPaise: gst.lineTotal.toString(),
          });
        }

        const totalPaid = input.payments.reduce((acc, p) => acc + BigInt(p.amountPaise), 0n);
        if (totalPaid !== grandTotal) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: `Payment total (${totalPaid.toString()} paise) must equal order total (${grandTotal.toString()} paise)`,
          });
        }

        const orderNumber = `POS-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
        const order = await tx.order.create({
          data: {
            organizationId: auth.organizationId,
            orderNumber,
            sourceType: 'LOCAL_SHOP',
            channelCode: 'LOCAL_SHOP',
            status: 'DELIVERED',
            customerId: input.customerId ?? null,
            allocatedLocationId: session.locationId,
            posSessionId: session.id,
            subtotalPaise: subtotal,
            discountPaise: totalDiscount,
            taxPaise: totalTax,
            shippingPaise: 0n,
            totalPaise: grandTotal,
            gstType,
            notes: input.notes?.trim() || null,
            idempotencyKey: `pos-ord:${input.idempotencyKey}`,
            createdByUserId: auth.userId,
            confirmedAt: new Date(),
            items: { create: orderItemsData },
          },
          include: { items: true, customer: true, organization: true },
        });

        // Atomic stock deduction via authoritative inventory ledger
        for (const oi of order.items) {
          const components = await expandVariantComponentsInTx(
            tx,
            auth.organizationId,
            oi.variantId,
            oi.quantity,
            oi.componentSnapshotsJson,
          );
          for (const comp of components) {
            await executeStockMutationInTx(tx, {
              organizationId: auth.organizationId,
              actorUserId: auth.userId,
              actorRole: auth.role,
              variantId: comp.variantId,
              locationId: session.locationId,
              movementType: 'STOCK_ISSUE',
              quantity: comp.quantity,
              reason: `POS sale ${order.orderNumber}`,
              referenceType: 'pos_sale',
              referenceId: order.id,
              idempotencyKey: deriveSubKey('pos-iss', input.idempotencyKey, oi.id, comp.variantId),
              correlationId,
              omsAuthorized: true,
            });
          }
        }

        // Sequential GST invoice using shared InvoiceSequence FOR UPDATE helper
        const orgSettings = await tx.organizationSettings.findUnique({
          where: { organizationId: auth.organizationId },
        });
        const fy = getIndianFinancialYear();
        const invoiceNumber = await allocateNextInvoiceNumberInTx(
          tx,
          auth.organizationId,
          fy,
          orgSettings?.invoicePrefix || 'INV',
        );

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
            cgstPaise: cgstTotal,
            sgstPaise: sgstTotal,
            igstPaise: igstTotal,
            shippingPaise: 0n,
            totalPaise: grandTotal,
            gstSummaryJson: { gstType, cgstPaise: cgstTotal.toString(), sgstPaise: sgstTotal.toString(), igstPaise: igstTotal.toString() },
            sellerSnapshotJson: {
              name: orgSettings?.legalName || order.organization.name,
              displayName: order.organization.name,
              gstin: orgSettings?.gstin ?? null,
              pan: orgSettings?.pan ?? null,
              receiptFooter: orgSettings?.receiptFooter ?? null,
              posRegisterCode: session.register.code,
              posSessionNumber: session.sessionNumber,
            },
            customerSnapshotJson: { name: order.customer?.fullName ?? 'Walk-in Customer', gstin: order.customer?.gstin ?? null },
            itemsSnapshotJson: invoiceSnapshots as Prisma.InputJsonValue,
            issuedByUserId: auth.userId,
          },
        });

        let cashDelta = 0n;
        let upiDelta = 0n;
        let cardDelta = 0n;
        const createdPayments = [];
        for (const p of input.payments) {
          const amt = BigInt(p.amountPaise);
          if (p.paymentMethod === 'CASH') cashDelta += amt;
          if (p.paymentMethod === 'UPI') upiDelta += amt;
          if (p.paymentMethod === 'CARD_REF') cardDelta += amt;
          const row = await tx.posPayment.create({
            data: {
              organizationId: auth.organizationId,
              posSessionId: session.id,
              orderId: order.id,
              paymentMethod: p.paymentMethod,
              amountPaise: amt,
              referenceNumber: p.referenceNumber?.trim() || null,
              createdByUserId: auth.userId,
            },
          });
          createdPayments.push(row);
        }

        await tx.posSession.update({
          where: { id: session.id },
          data: {
            totalSalesPaise: { increment: grandTotal },
            totalCashPaise: { increment: cashDelta },
            totalUpiPaise: { increment: upiDelta },
            totalCardPaise: { increment: cardDelta },
            expectedCashPaise: { increment: cashDelta },
          },
        });

        await tx.orderEvent.create({
          data: {
            organizationId: auth.organizationId,
            orderId: order.id,
            eventType: 'POS_SALE_COMPLETED',
            toStatus: 'DELIVERED',
            summary: `POS sale ${order.orderNumber} completed (${invoiceNumber})`,
            actorUserId: auth.userId,
            correlationId,
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'POS_CHECKOUT_COMPLETED',
            resourceType: 'order',
            resourceId: order.id,
            correlationId,
            metadata: { orderNumber, invoiceNumber, sessionId: session.id, totalPaise: grandTotal.toString() },
          },
        });

        const payload = serializeBigInts({ order, invoice, payments: createdPayments });
        await tx.omsIdempotencyKey.create({
          data: {
            organizationId: auth.organizationId,
            idempotencyKey: input.idempotencyKey,
            operation: 'POS_CHECKOUT',
            payloadHash,
            resourceType: 'order',
            resourceId: order.id,
            locationId: session.locationId,
            responseJson: payload as unknown as Prisma.InputJsonValue,
          },
        });

        return { idempotentReplay: false, ...(payload as Record<string, unknown>) };
      });
      return serializeBigInts(res);
    } catch (err) {
      this.mapError(err);
    }
  }

  async getCheckoutStatus(auth: AuthContext, sessionId: string, idempotencyKey: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'pos:operate')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires pos:operate' });
    }
    try {
      const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const session = await tx.posSession.findFirst({
          where: { id: sessionId, organizationId: auth.organizationId },
        });
        if (!session) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'POS session not found' });
        await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, session.locationId);
        if (session.openedByUserId !== auth.userId && !hasPermission(auth.role, 'pos:manage')) {
          throw new ForbiddenException({
            errorCode: API_ERROR_CODES.FORBIDDEN,
            message: 'Only the session cashier or a pos:manage manager can inspect checkout status',
          });
        }
        const hit = await tx.omsIdempotencyKey.findUnique({
          where: { organizationId_idempotencyKey: { organizationId: auth.organizationId, idempotencyKey } },
        });
        if (!hit || hit.operation !== 'POS_CHECKOUT') {
          return { completed: false };
        }
        const ord = await tx.order.findFirst({
          where: {
            id: hit.resourceId,
            organizationId: auth.organizationId,
            posSessionId: session.id,
            allocatedLocationId: session.locationId,
          },
          select: { id: true },
        });
        if (hit.locationId !== session.locationId || !ord) {
          throw new ForbiddenException({
            errorCode: API_ERROR_CODES.FORBIDDEN,
            message: 'Checkout record does not belong to the authorized POS session and warehouse',
          });
        }
        return { completed: true, ...(hit.responseJson as Record<string, unknown>) };
      });
      return serializeBigInts(data);
    } catch (err) {
      this.mapError(err);
    }
  }

  async listSales(auth: AuthContext, sessionId?: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'pos:operate') && !hasPermission(auth.role, 'pos:manage') && !hasPermission(auth.role, 'order:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires pos:operate or order:read' });
    }
    const data = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
      const allowedIds = scope.locationIds === null ? null : Array.from(scope.locationIds);
      return tx.order.findMany({
        where: {
          organizationId: auth.organizationId,
          sourceType: 'LOCAL_SHOP',
          ...(sessionId ? { posSessionId: sessionId } : {}),
          ...(allowedIds !== null ? { allocatedLocationId: { in: allowedIds } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: {
          items: true,
          invoices: { select: { id: true, invoiceNumber: true, totalPaise: true } },
          customer: { select: { id: true, fullName: true, phone: true } },
        },
      });
    });
    return serializeBigInts(data);
  }
}
