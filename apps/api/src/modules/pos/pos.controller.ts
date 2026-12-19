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
import { API_ERROR_CODES, validatePosPaymentLine } from '@sidomni/shared';
import { z } from 'zod';
import { getAuthContext, type AuthenticatedRequest } from '../../security/auth.guard';
import { parseOptionalUuid } from '../../common/validation';
import { RequirePermissions } from '../../security/decorators';
import { PosService } from './pos.service';

const createRegisterSchema = z.object({
  locationId: z.uuid(),
  code: z.string().trim().min(2).max(40),
  name: z.string().trim().min(2).max(120),
});

const openSessionSchema = z.object({
  registerId: z.uuid(),
  openingFloatPaise: z.number().int().min(0).max(100_000_000),
});

const closeSessionSchema = z.object({
  countedCashPaise: z.number().int().min(0).max(100_000_000_00),
  closingNotes: z.string().trim().max(500).optional(),
});

const checkoutSchema = z.object({
  sessionId: z.uuid(),
  customerId: z.uuid().optional(),
  gstType: z.enum(['INTRA_STATE', 'INTER_STATE']).optional(),
  notes: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().trim().min(4).max(128),
  items: z
    .array(
      z.object({
        variantId: z.uuid(),
        quantity: z.number().int().min(1).max(10_000),
        discountPaise: z.number().int().min(0).max(100_000_000_00).optional(),
      }),
    )
    .min(1),
  payments: z
    .array(
      z.object({
        paymentMethod: z.enum(['CASH', 'UPI', 'CARD_REF']),
        amountPaise: z.number().int().min(1).max(100_000_000_00),
        referenceNumber: z.string().trim().max(64).optional(),
      }),
    )
    .min(1),
});

@Controller('pos')
export class PosController {
  constructor(@Inject(PosService) private readonly pos: PosService) {}

  @Get('registers')
  @RequirePermissions('pos:operate')
  async registers(@Req() req: AuthenticatedRequest) {
    return this.pos.listRegisters(getAuthContext(req));
  }

  @Post('registers')
  @RequirePermissions('pos:manage')
  async createRegister(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = createRegisterSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid register payload' });
    }
    return this.pos.createRegister(getAuthContext(req), parsed.data, req.correlationId ?? 'pos');
  }

  @Get('sessions')
  @RequirePermissions('pos:operate')
  async sessions(@Req() req: AuthenticatedRequest, @Query('registerId') registerId?: string) {
    return this.pos.listSessions(getAuthContext(req), parseOptionalUuid(registerId, 'registerId'));
  }

  @Post('sessions/open')
  @RequirePermissions('pos:operate')
  async openSession(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = openSessionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid open session payload' });
    }
    return this.pos.openSession(getAuthContext(req), parsed.data, req.correlationId ?? 'pos');
  }

  @Post('sessions/:id/close')
  @RequirePermissions('pos:operate')
  async closeSession(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    const parsed = closeSessionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid close session payload' });
    }
    return this.pos.closeSession(getAuthContext(req), id, parsed.data, req.correlationId ?? 'pos');
  }

  @Get('catalog-search')
  @RequirePermissions('pos:operate')
  async searchCatalog(
    @Req() req: AuthenticatedRequest,
    @Query('q') q: string,
    @Query('locationId', new ParseUUIDPipe()) locationId: string,
  ): Promise<unknown> {
    return this.pos.searchCatalog(getAuthContext(req), q, locationId);
  }

  @Post('checkout')
  @RequirePermissions('pos:operate')
  async checkout(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = checkoutSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid checkout payload' });
    }
    for (let i = 0; i < parsed.data.payments.length; i++) {
      const p = parsed.data.payments[i];
      if (!p) continue;
      const paymentErr = validatePosPaymentLine(p);
      if (paymentErr) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: `Payment #${String(i + 1)}: ${paymentErr}`,
        });
      }
    }
    return this.pos.checkout(getAuthContext(req), parsed.data, req.correlationId ?? 'pos');
  }

  @Get('checkout-status')
  @RequirePermissions('pos:operate')
  async checkoutStatus(
    @Req() req: AuthenticatedRequest,
    @Query('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Query('idempotencyKey') idempotencyKey: string,
  ): Promise<unknown> {
    if (!idempotencyKey || idempotencyKey.trim().length < 4) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'idempotencyKey is required' });
    }
    return this.pos.getCheckoutStatus(getAuthContext(req), sessionId, idempotencyKey.trim());
  }

  @Get('sales')
  @RequirePermissions('pos:operate')
  async sales(@Req() req: AuthenticatedRequest, @Query('sessionId') sessionId?: string): Promise<unknown> {
    return this.pos.listSales(getAuthContext(req), parseOptionalUuid(sessionId, 'sessionId'));
  }
}
