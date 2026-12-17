import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { API_ERROR_CODES } from '@sidomni/shared';
import { z } from 'zod';
import { getAuthContext, type AuthenticatedRequest } from '../../security/auth.guard';
import { parseOptionalUuid } from '../../common/validation';
import { RequirePermissions } from '../../security/decorators';
import { PurchasingService } from './purchasing.service';

const createSupplierSchema = z.object({
  code: z.string().trim().min(2).max(40),
  name: z.string().trim().min(2).max(160),
  gstin: z.string().trim().regex(/^[0-9A-Z]{15}$/).optional().or(z.literal('')),
  contactName: z.string().trim().max(120).optional(),
  email: z.email().optional().or(z.literal('')),
  phone: z.string().trim().max(32).optional(),
  address: z.string().trim().max(500).optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
});

const supplierProductSchema = z.object({
  supplierId: z.uuid(),
  variantId: z.uuid(),
  supplierSku: z.string().trim().max(64).optional(),
  unitCostPaise: z.number().int().min(0).max(100_000_000_00),
  leadTimeDays: z.number().int().min(0).max(365).optional(),
  minOrderQty: z.number().int().min(1).max(100_000).optional(),
  isPreferred: z.boolean().optional(),
});

const createPoSchema = z.object({
  supplierId: z.uuid(),
  locationId: z.uuid(),
  gstType: z.enum(['INTRA_STATE', 'INTER_STATE']).optional(),
  expectedDate: z.string().optional(),
  notes: z.string().trim().max(1000).optional(),
  submitForApproval: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(4).max(128),
  items: z
    .array(
      z.object({
        variantId: z.uuid(),
        orderedQty: z.number().int().min(1).max(100_000),
        unitCostPaise: z.number().int().min(0).max(100_000_000_00),
      }),
    )
    .min(1),
});

const createGrnSchema = z.object({
  purchaseOrderId: z.uuid().optional(),
  supplierId: z.uuid().optional(),
  locationId: z.uuid(),
  notes: z.string().trim().max(1000).optional(),
  idempotencyKey: z.string().trim().min(4).max(128),
  items: z
    .array(
      z.object({
        poItemId: z.uuid().optional(),
        variantId: z.uuid(),
        binId: z.uuid().nullable().optional(),
        receivedQty: z.number().int().min(1).max(100_000),
        unitCostPaise: z.number().int().min(0).max(100_000_000_00),
      }),
    )
    .min(1),
});

const qcGrnSchema = z.object({
  items: z
    .array(
      z.object({
        grnItemId: z.uuid(),
        acceptedQty: z.number().int().min(0).max(100_000),
        damagedQty: z.number().int().min(0).max(100_000),
        rejectedQty: z.number().int().min(0).max(100_000),
        qcNotes: z.string().trim().max(500).optional(),
      }),
    )
    .min(1),
});

const createInvoiceSchema = z.object({
  supplierId: z.uuid(),
  invoiceNumber: z.string().trim().min(1).max(64),
  purchaseOrderId: z.uuid().optional(),
  grnId: z.uuid().optional(),
  invoiceDate: z.string().min(1),
  dueDate: z.string().optional(),
  subtotalPaise: z.number().int().min(0).max(100_000_000_00),
  taxPaise: z.number().int().min(0).max(100_000_000_00),
  notes: z.string().trim().max(500).optional(),
});

const recordPaymentSchema = z.object({
  supplierId: z.uuid(),
  supplierInvoiceId: z.uuid().optional(),
  amountPaise: z.number().int().min(1).max(100_000_000_00),
  paymentMethod: z.enum(['BANK_TRANSFER', 'UPI', 'CASH', 'CHEQUE']),
  referenceNumber: z.string().trim().max(64).optional(),
  notes: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().trim().min(4).max(128),
});

@Controller('purchasing')
export class PurchasingController {
  constructor(@Inject(PurchasingService) private readonly purchasing: PurchasingService) {}

  @Get('suppliers')
  @RequirePermissions('purchasing:read')
  async suppliers(@Req() req: AuthenticatedRequest) {
    return this.purchasing.listSuppliers(getAuthContext(req));
  }

  @Post('suppliers')
  @RequirePermissions('purchasing:write')
  async createSupplier(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = createSupplierSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid supplier payload' });
    }
    return this.purchasing.createSupplier(
      getAuthContext(req),
      { ...parsed.data, gstin: parsed.data.gstin || undefined, email: parsed.data.email || undefined },
      req.correlationId ?? 'purchasing',
    );
  }

  @Post('supplier-products')
  @RequirePermissions('purchasing:write')
  async upsertSupplierProduct(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = supplierProductSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid supplier product payload' });
    }
    return this.purchasing.upsertSupplierProduct(getAuthContext(req), parsed.data);
  }

  @Get('reorder-suggestions')
  @RequirePermissions('purchasing:read')
  async reorderSuggestions(@Req() req: AuthenticatedRequest, @Query('locationId') locationId?: string) {
    return this.purchasing.getReorderSuggestions(getAuthContext(req), parseOptionalUuid(locationId, 'locationId'));
  }

  @Get('purchase-orders')
  @RequirePermissions('purchasing:read')
  async listPos(@Req() req: AuthenticatedRequest) {
    return this.purchasing.listPurchaseOrders(getAuthContext(req));
  }

  @Post('purchase-orders')
  @RequirePermissions('purchasing:write')
  async createPo(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = createPoSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid purchase order payload' });
    }
    return this.purchasing.createPurchaseOrder(getAuthContext(req), parsed.data, req.correlationId ?? 'purchasing');
  }

  @Post('purchase-orders/:id/submit')
  @RequirePermissions('purchasing:write')
  async submitPo(@Req() req: AuthenticatedRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.purchasing.transitionPurchaseOrder(getAuthContext(req), id, 'SUBMIT', req.correlationId ?? 'purchasing');
  }

  @Post('purchase-orders/:id/approve')
  @RequirePermissions('purchasing:approve')
  async approvePo(@Req() req: AuthenticatedRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.purchasing.transitionPurchaseOrder(getAuthContext(req), id, 'APPROVE', req.correlationId ?? 'purchasing');
  }

  @Post('purchase-orders/:id/cancel')
  @RequirePermissions('purchasing:write')
  async cancelPo(@Req() req: AuthenticatedRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.purchasing.transitionPurchaseOrder(getAuthContext(req), id, 'CANCEL', req.correlationId ?? 'purchasing');
  }

  @Get('grns')
  @RequirePermissions('purchasing:read')
  async listGrns(@Req() req: AuthenticatedRequest) {
    return this.purchasing.listGrns(getAuthContext(req));
  }

  @Post('grns')
  @RequirePermissions('warehouse:operate')
  async createGrn(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = createGrnSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid GRN payload' });
    }
    return this.purchasing.createGrn(getAuthContext(req), parsed.data, req.correlationId ?? 'purchasing');
  }

  @Post('grns/:id/qc')
  @RequirePermissions('warehouse:operate')
  async completeGrnQc(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    const parsed = qcGrnSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid QC payload' });
    }
    return this.purchasing.completeGrnQc(getAuthContext(req), id, parsed.data, req.correlationId ?? 'purchasing');
  }

  @Get('financials')
  @RequirePermissions('purchasing:read')
  async financials(@Req() req: AuthenticatedRequest) {
    return this.purchasing.listInvoicesAndPayments(getAuthContext(req));
  }

  @Post('invoices')
  @RequirePermissions('purchasing:write')
  async createInvoice(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = createInvoiceSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid invoice payload' });
    }
    return this.purchasing.createSupplierInvoice(getAuthContext(req), parsed.data, req.correlationId ?? 'purchasing');
  }

  @Post('payments')
  @RequirePermissions('purchasing:approve')
  async recordPayment(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = recordPaymentSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid payment payload' });
    }
    return this.purchasing.recordSupplierPayment(getAuthContext(req), parsed.data, req.correlationId ?? 'purchasing');
  }
}
