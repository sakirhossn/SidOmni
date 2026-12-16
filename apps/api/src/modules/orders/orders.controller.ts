import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { API_ERROR_CODES } from '@sidomni/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { getAuthContext, type AuthenticatedRequest } from '../../security/auth.guard';
import { RequirePermissions, RequireRecentAuth } from '../../security/decorators';
import { OrdersService } from './orders.service';

const createCustomerSchema = z.object({
  customerCode: z.string().trim().max(64).optional(),
  fullName: z.string().trim().min(1).max(160),
  email: z.email().optional(),
  phone: z.string().trim().max(32).optional(),
  gstin: z.string().trim().regex(/^[0-9A-Z]{15}$/).optional(),
  customerType: z.enum(['RETAIL', 'WHOLESALE']).optional(),
  address: z
    .object({
      recipientName: z.string().trim().max(160).optional(),
      phone: z.string().trim().max(32).optional(),
      line1: z.string().trim().min(1).max(255),
      line2: z.string().trim().max(255).optional(),
      city: z.string().trim().min(1).max(100),
      state: z.string().trim().min(1).max(100),
      stateCode: z.string().trim().length(2).optional(),
      pincode: z.string().trim().min(4).max(16),
    })
    .optional(),
});

const createOrderSchema = z.object({
  sourceType: z.enum(['MANUAL', 'LOCAL_SHOP', 'WHOLESALE', 'WEBSITE', 'MARKETPLACE', 'BULK_IMPORT']),
  channelCode: z
    .enum(['DIRECT', 'LOCAL_SHOP', 'WHOLESALE', 'SHOPIFY', 'WOOCOMMERCE', 'CUSTOM_WEB', 'AMAZON', 'FLIPKART', 'MEESHO'])
    .optional(),
  externalOrderId: z.string().trim().max(128).optional(),
  customerId: z.uuid().optional(),
  shippingAddressId: z.uuid().optional(),
  shippingSnapshot: z.record(z.string(), z.unknown()).optional(),
  allocatedLocationId: z.uuid().optional(),
  gstType: z.enum(['INTRA_STATE', 'INTER_STATE']).optional(),
  shippingPaise: z.number().int().min(0).max(100_000_000).optional(),
  notes: z.string().trim().max(1000).optional(),
  confirmImmediately: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(4).max(128),
  items: z
    .array(
      z.object({
        variantId: z.uuid(),
        quantity: z.number().int().positive().max(100_000),
        unitPricePaise: z.number().int().min(0).max(100_000_000).optional(),
        discountPaise: z.number().int().min(0).max(100_000_000).optional(),
      }),
    )
    .min(1)
    .max(200),
});

const allocateOrderSchema = z.object({
  locationId: z.uuid(),
  idempotencyKey: z.string().trim().min(4).max(128),
});

const createShipmentSchema = z.object({
  locationId: z.uuid().optional(),
  carrierName: z.string().trim().max(120).optional(),
  trackingNumber: z.string().trim().max(120).optional(),
  idempotencyKey: z.string().trim().min(4).max(128),
  items: z
    .array(
      z.object({
        orderItemId: z.uuid(),
        quantity: z.number().int().positive().max(100_000),
      }),
    )
    .min(1)
    .max(200),
});

const cancelOrderSchema = z.object({
  reason: z.string().trim().min(2).max(500),
  idempotencyKey: z.string().trim().min(4).max(128),
});

const createReturnSchema = z.object({
  locationId: z.uuid(),
  returnType: z.enum(['CUSTOMER_RETURN', 'RTO']).optional(),
  disposition: z.enum(['RESTOCK', 'DAMAGED']),
  reason: z.string().trim().min(2).max(500),
  refundAmountPaise: z.number().int().min(0).max(100_000_000).optional(),
  idempotencyKey: z.string().trim().min(4).max(128),
  items: z
    .array(
      z.object({
        orderItemId: z.uuid(),
        quantity: z.number().int().positive().max(100_000),
      }),
    )
    .min(1)
    .max(200),
});

const refundSchema = z.object({
  refundReference: z.string().trim().regex(/^[A-Za-z0-9/_-]{4,128}$/, 'Refund reference must be 4-128 valid characters'),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});

const invoiceVoidSchema = z.object({
  reason: z.string().trim().min(2).max(500),
  idempotencyKey: z.string().trim().min(4).max(128),
  amountPaise: z.number().int().positive().max(100_000_000).optional(),
});

const creditNoteSchema = invoiceVoidSchema.extend({
  items: z
    .array(
      z.object({
        orderItemId: z.uuid().optional(),
        sku: z.string().trim().min(1).max(64).optional(),
        quantity: z.number().int().positive().optional(),
        amountPaise: z.number().int().positive().max(100_000_000).optional(),
      }),
    )
    .min(1)
    .optional(),
});

const optionalIdempotencySchema = z
  .object({
    idempotencyKey: z.string().trim().min(4).max(128).optional(),
  })
  .optional();

const bulkImportOrdersSchema = z.object({
  base64Data: z.string().min(4).max(8_000_000),
  idempotencyKey: z.string().trim().min(4).max(128),
});

function parseBody<T>(schema: z.ZodType<T>, raw: unknown): T {
  const res = schema.safeParse(raw);
  if (!res.success) {
    throw new BadRequestException({
      errorCode: API_ERROR_CODES.VALIDATION_ERROR,
      message: res.error.issues[0]?.message ?? 'Validation failed',
      details: res.error.issues,
    });
  }
  return res.data;
}

@Controller('orders')
export class OrdersController {
  constructor(@Inject(OrdersService) private readonly orders: OrdersService) {}

  @Get('customers')
  @RequirePermissions('order:read')
  listCustomers(@Req() req: AuthenticatedRequest, @Query('q') q?: string) {
    return this.orders.listCustomers(getAuthContext(req), q);
  }

  @Post('customers')
  @RequirePermissions('order:manage')
  createCustomer(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.orders.createCustomer(getAuthContext(req), parseBody(createCustomerSchema, body), req.correlationId ?? '');
  }

  @Get('channels')
  @RequirePermissions('order:read')
  listChannels(@Req() req: AuthenticatedRequest) {
    return this.orders.listChannelSources(getAuthContext(req));
  }

  @Get('reconcile')
  @RequirePermissions('order:read')
  reconcileOrders(@Req() req: AuthenticatedRequest) {
    return this.orders.reconcileOrdersAndInventory(getAuthContext(req));
  }

  @Get('returns')
  @RequirePermissions('order:read')
  listReturns(@Req() req: AuthenticatedRequest) {
    return this.orders.listReturns(getAuthContext(req));
  }

  @Get()
  @RequirePermissions('order:read')
  listOrders(
    @Req() req: AuthenticatedRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('sourceType') sourceType?: string,
    @Query('channelCode') channelCode?: string,
  ) {
    return this.orders.listOrders(getAuthContext(req), {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      q,
      status,
      sourceType,
      channelCode,
    });
  }

  @Get(':orderId')
  @RequirePermissions('order:read')
  getOrder(@Req() req: AuthenticatedRequest, @Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.orders.getOrder(getAuthContext(req), orderId);
  }

  @Post()
  @RequirePermissions('order:manage')
  createOrder(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.orders.createOrder(getAuthContext(req), parseBody(createOrderSchema, body), req.correlationId ?? '');
  }

  @Post('bulk-import')
  @RequirePermissions('order:manage', 'import:execute')
  bulkImportOrders(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.orders.bulkImportOrders(getAuthContext(req), parseBody(bulkImportOrdersSchema, body), req.correlationId ?? '');
  }

  @Post(':orderId/confirm')
  @RequirePermissions('order:manage')
  confirmOrder(@Req() req: AuthenticatedRequest, @Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.orders.confirmOrder(getAuthContext(req), orderId, req.correlationId ?? '');
  }

  @Post(':orderId/allocate')
  @RequirePermissions('order:manage')
  allocateOrder(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: unknown,
  ) {
    return this.orders.allocateOrder(getAuthContext(req), orderId, parseBody(allocateOrderSchema, body), req.correlationId ?? '');
  }

  @Post(':orderId/shipments')
  @RequirePermissions('order:manage')
  createShipment(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: unknown,
  ) {
    return this.orders.createAndDispatchShipment(
      getAuthContext(req),
      orderId,
      parseBody(createShipmentSchema, body),
      req.correlationId ?? '',
    );
  }

  @Post('shipments/:shipmentId/deliver')
  @RequirePermissions('order:manage')
  deliverShipment(@Req() req: AuthenticatedRequest, @Param('shipmentId', new ParseUUIDPipe()) shipmentId: string) {
    return this.orders.markShipmentDelivered(getAuthContext(req), shipmentId, req.correlationId ?? '');
  }

  @Post(':orderId/cancel')
  @RequirePermissions('order:manage')
  cancelOrder(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: unknown,
  ) {
    return this.orders.cancelOrder(getAuthContext(req), orderId, parseBody(cancelOrderSchema, body), req.correlationId ?? '');
  }

  @Post(':orderId/returns')
  @RequirePermissions('order:manage')
  createReturn(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: unknown,
  ) {
    return this.orders.createReturn(getAuthContext(req), orderId, parseBody(createReturnSchema, body), req.correlationId ?? '');
  }

  @Post('returns/:returnId/receive')
  @RequirePermissions('refund:approve')
  @RequireRecentAuth()
  approveAndReceiveReturn(
    @Req() req: AuthenticatedRequest,
    @Param('returnId', new ParseUUIDPipe()) returnId: string,
    @Body() body: unknown,
  ) {
    const parsed = optionalIdempotencySchema.safeParse(body);
    const b = (body && typeof body === 'object' ? body : {}) as {
      inspectionNotes?: string;
      items?: Array<{
        returnItemId: string;
        restockQty: number;
        damagedQty: number;
        rejectedQty: number;
        condition?: 'GOOD' | 'DAMAGED' | 'REJECTED';
      }>;
    };
    return this.orders.approveAndReceiveReturn(
      getAuthContext(req),
      returnId,
      req.correlationId ?? '',
      parsed.success ? parsed.data?.idempotencyKey : undefined,
      b.items ? { inspectionNotes: b.inspectionNotes, items: b.items } : undefined,
    );
  }

  @Post('returns/:returnId/refund')
  @RequirePermissions('refund:approve')
  @RequireRecentAuth()
  recordRefund(
    @Req() req: AuthenticatedRequest,
    @Param('returnId', new ParseUUIDPipe()) returnId: string,
    @Body() body: unknown,
  ) {
    return this.orders.recordRefund(getAuthContext(req), returnId, parseBody(refundSchema, body), req.correlationId ?? '');
  }

  @Post(':orderId/invoice')
  @RequirePermissions('order:manage')
  issueInvoice(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() body: unknown,
  ) {
    const parsed = optionalIdempotencySchema.safeParse(body);
    return this.orders.issueInvoice(
      getAuthContext(req),
      orderId,
      req.correlationId ?? '',
      parsed.success ? parsed.data?.idempotencyKey : undefined,
    );
  }

  @Post('invoices/:invoiceId/void')
  @RequirePermissions('refund:approve')
  @RequireRecentAuth()
  voidInvoice(
    @Req() req: AuthenticatedRequest,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
    @Body() body: unknown,
  ) {
    return this.orders.voidInvoice(getAuthContext(req), invoiceId, parseBody(invoiceVoidSchema, body), req.correlationId ?? '');
  }

  @Post('invoices/:invoiceId/credit-note')
  @RequirePermissions('refund:approve')
  @RequireRecentAuth()
  issueCreditNote(
    @Req() req: AuthenticatedRequest,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
    @Body() body: unknown,
  ) {
    return this.orders.issueCreditNote(getAuthContext(req), invoiceId, parseBody(creditNoteSchema, body), req.correlationId ?? '');
  }

  @Get('invoices/:invoiceId/html')
  @RequirePermissions('order:read')
  @Header('Content-Type', 'text/html; charset=utf-8')
  renderInvoiceHtml(@Req() req: AuthenticatedRequest, @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string) {
    return this.orders.renderInvoiceHtml(getAuthContext(req), invoiceId);
  }

  @Get('invoices/:invoiceId/pdf')
  @RequirePermissions('order:read')
  async renderInvoicePdf(
    @Req() req: AuthenticatedRequest,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
    @Res() res: Response,
  ) {
    const file = await this.orders.renderInvoicePdf(getAuthContext(req), invoiceId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.buffer);
  }

  @Get('shipments/:shipmentId/packing-slip/html')
  @RequirePermissions('order:read')
  @Header('Content-Type', 'text/html; charset=utf-8')
  renderPackingSlipHtml(@Req() req: AuthenticatedRequest, @Param('shipmentId', new ParseUUIDPipe()) shipmentId: string) {
    return this.orders.renderPackingSlipHtml(getAuthContext(req), shipmentId);
  }

  @Get('shipments/:shipmentId/packing-slip/pdf')
  @RequirePermissions('order:read')
  async renderPackingSlipPdf(
    @Req() req: AuthenticatedRequest,
    @Param('shipmentId', new ParseUUIDPipe()) shipmentId: string,
    @Res() res: Response,
  ) {
    const file = await this.orders.renderPackingSlipPdf(getAuthContext(req), shipmentId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.buffer);
  }

  @Post('returns/:returnId/replacement')
  @RequirePermissions('order:manage')
  createReplacementOrder(
    @Req() req: AuthenticatedRequest,
    @Param('returnId', new ParseUUIDPipe()) returnId: string,
    @Body() body: unknown,
  ) {
    const raw = (body && typeof body === 'object' ? body : {}) as {
      locationId?: unknown;
      idempotencyKey?: unknown;
    };
    return this.orders.createReplacementOrder(
      getAuthContext(req),
      returnId,
      {
        locationId: typeof raw.locationId === 'string' ? raw.locationId : undefined,
        idempotencyKey: typeof raw.idempotencyKey === 'string' ? raw.idempotencyKey : undefined,
      },
      req.correlationId ?? '',
    );
  }
}
