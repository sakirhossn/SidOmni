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
import { RequirePermissions } from '../../security/decorators';
import { parseOptionalEnum, parseOptionalUuid } from '../../common/validation';
import { InventoryService } from './inventory.service';

const MOVEMENT_TYPES = [
  'OPENING_STOCK',
  'STOCK_RECEIPT',
  'STOCK_ISSUE',
  'POSITIVE_ADJUSTMENT',
  'NEGATIVE_ADJUSTMENT',
  'DAMAGE_MARK',
  'DAMAGE_RECOVER',
  'TRANSFER_DISPATCH',
  'TRANSFER_RECEIPT',
  'RESERVE',
  'RELEASE',
  'REVERSAL',
] as const;

const mutateStockSchema = z.object({
  variantId: z.uuid(),
  locationId: z.uuid(),
  binId: z.uuid().nullable().optional(),
  movementType: z.enum([
    'OPENING_STOCK',
    'STOCK_RECEIPT',
    'STOCK_ISSUE',
    'POSITIVE_ADJUSTMENT',
    'NEGATIVE_ADJUSTMENT',
    'DAMAGE_MARK',
    'DAMAGE_RECOVER',
    'RESERVE',
    'RELEASE',
  ]),
  quantity: z.number().int().min(1),
  unitCostPaise: z.number().int().min(0).optional(),
  reason: z.string().trim().min(2).max(255),
  referenceType: z.string().trim().max(48).optional(),
  referenceId: z.string().trim().max(128).optional(),
  idempotencyKey: z.string().trim().min(4).max(128),
});

const reverseSchema = z.object({
  reason: z.string().trim().min(2).max(255),
  idempotencyKey: z.string().trim().min(4).max(128),
});

const createTransferSchema = z.object({
  sourceLocationId: z.uuid(),
  destinationLocationId: z.uuid(),
  notes: z.string().trim().max(500).optional(),
  immediate: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
  items: z
    .array(
      z.object({
        variantId: z.uuid(),
        quantity: z.number().int().min(1),
      }),
    )
    .min(1),
});

const idempotencyBodySchema = z.object({
  idempotencyKey: z.string().trim().min(4).max(128),
});

@Controller('inventory')
export class InventoryController {
  constructor(@Inject(InventoryService) private readonly inventoryService: InventoryService) {}

  @RequirePermissions('inventory:read')
  @Get('balances')
  async listBalances(
    @Req() req: AuthenticatedRequest,
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('locationId') locationId?: string,
    @Query('variantId') variantId?: string,
    @Query('q') q?: string,
    @Query('lowStockOnly') lowStockOnly?: string,
  ) {
    const page = Math.max(1, Number.parseInt(pageRaw ?? '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(limitRaw ?? '25', 10) || 25));
    return this.inventoryService.listBalances(getAuthContext(req), {
      page,
      limit,
      locationId: parseOptionalUuid(locationId, 'locationId'),
      variantId: parseOptionalUuid(variantId, 'variantId'),
      q,
      lowStockOnly: lowStockOnly === 'true',
    });
  }

  @RequirePermissions('inventory:read')
  @Get('movements')
  async listMovements(
    @Req() req: AuthenticatedRequest,
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('variantId') variantId?: string,
    @Query('locationId') locationId?: string,
    @Query('movementType') movementType?: string,
  ): Promise<unknown> {
    const page = Math.max(1, Number.parseInt(pageRaw ?? '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(limitRaw ?? '25', 10) || 25));
    return this.inventoryService.listMovements(getAuthContext(req), {
      page,
      limit,
      variantId: parseOptionalUuid(variantId, 'variantId'),
      locationId: parseOptionalUuid(locationId, 'locationId'),
      movementType: parseOptionalEnum(movementType, MOVEMENT_TYPES, 'movementType'),
    });
  }

  @RequirePermissions('inventory:adjust')
  @Post('movements')
  async mutateStock(@Body() body: unknown, @Req() req: AuthenticatedRequest): Promise<unknown> {
    const parsed = mutateStockSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid stock movement payload',
      });
    }
    return this.inventoryService.mutateStock(
      getAuthContext(req),
      parsed.data,
      req.correlationId ?? 'unknown',
    );
  }

  @RequirePermissions('inventory:adjust')
  @Post('movements/:id/reverse')
  async reverseMovement(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    const parsed = reverseSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid reversal payload',
      });
    }
    return this.inventoryService.reverseMovement(
      getAuthContext(req),
      id,
      parsed.data,
      req.correlationId ?? 'unknown',
    );
  }

  @RequirePermissions('inventory:read')
  @Get('transfers')
  async listTransfers(
    @Req() req: AuthenticatedRequest,
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
  ): Promise<unknown> {
    const page = Math.max(1, Number.parseInt(pageRaw ?? '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(limitRaw ?? '25', 10) || 25));
    return this.inventoryService.listTransfers(getAuthContext(req), page, limit);
  }

  @RequirePermissions('inventory:transfer')
  @Post('transfers')
  async createTransfer(@Body() body: unknown, @Req() req: AuthenticatedRequest): Promise<unknown> {
    const parsed = createTransferSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid transfer payload',
      });
    }
    return this.inventoryService.createTransfer(
      getAuthContext(req),
      parsed.data,
      req.correlationId ?? 'unknown',
    );
  }

  @RequirePermissions('inventory:transfer')
  @Post('transfers/:id/dispatch')
  async dispatchTransfer(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    const parsed = idempotencyBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'idempotencyKey is required',
      });
    }
    return this.inventoryService.dispatchTransfer(
      getAuthContext(req),
      id,
      parsed.data.idempotencyKey,
      req.correlationId ?? 'unknown',
    );
  }

  @RequirePermissions('inventory:transfer')
  @Post('transfers/:id/receive')
  async receiveTransfer(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    const parsed = idempotencyBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'idempotencyKey is required',
      });
    }
    return this.inventoryService.receiveTransfer(
      getAuthContext(req),
      id,
      parsed.data.idempotencyKey,
      req.correlationId ?? 'unknown',
    );
  }

  @RequirePermissions('inventory:read')
  @Get('reconcile')
  async reconcile(@Req() req: AuthenticatedRequest) {
    return this.inventoryService.reconcileBalancesWithLedger(getAuthContext(req));
  }
}
