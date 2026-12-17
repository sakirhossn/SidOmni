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
import { WmsService } from './wms.service';

const createPickListSchema = z.object({
  locationId: z.uuid(),
  orderIds: z.array(z.uuid()).min(1).max(50),
  notes: z.string().trim().max(500).optional(),
});

const scanPickListSchema = z.object({
  code: z.string().trim().min(1).max(64),
  quantity: z.number().int().min(1).max(10_000).optional(),
  idempotencyKey: z.string().trim().min(4).max(128),
});

const damagedMutationSchema = z.object({
  variantId: z.uuid(),
  locationId: z.uuid(),
  binId: z.uuid().nullable().optional(),
  action: z.enum(['DAMAGE_MARK', 'DAMAGE_RECOVER']),
  quantity: z.number().int().min(1).max(100_000),
  reason: z.string().trim().min(2).max(500),
  idempotencyKey: z.string().trim().min(4).max(128),
});

const createCycleCountSchema = z.object({
  locationId: z.uuid(),
  variantIds: z.array(z.uuid()).max(200).optional(),
  notes: z.string().trim().max(500).optional(),
});

const recordCycleCountSchema = z.object({
  counts: z
    .array(
      z.object({
        lineId: z.uuid(),
        countedQty: z.number().int().min(0).max(10_000_000),
        discrepancyReason: z.string().trim().max(500).optional(),
      }),
    )
    .min(1),
  submitForApproval: z.boolean().optional(),
});

@Controller('wms')
export class WmsController {
  constructor(@Inject(WmsService) private readonly wms: WmsService) {}

  @Get('dashboard')
  @RequirePermissions('warehouse:operate')
  async dashboard(@Req() req: AuthenticatedRequest, @Query('locationId') locationId?: string): Promise<unknown> {
    return this.wms.getDashboard(getAuthContext(req), parseOptionalUuid(locationId, 'locationId'));
  }

  @Get('scan')
  @RequirePermissions('warehouse:operate')
  async scan(
    @Req() req: AuthenticatedRequest,
    @Query('code') code: string,
    @Query('locationId') locationId?: string,
  ): Promise<unknown> {
    return this.wms.scanCode(getAuthContext(req), code, parseOptionalUuid(locationId, 'locationId'));
  }

  @Get('picking-queue')
  @RequirePermissions('warehouse:operate')
  async pickingQueue(@Req() req: AuthenticatedRequest, @Query('locationId') locationId?: string): Promise<unknown> {
    return this.wms.getPickingQueue(getAuthContext(req), parseOptionalUuid(locationId, 'locationId'));
  }

  @Get('pick-lists')
  @RequirePermissions('warehouse:operate')
  async listPickLists(@Req() req: AuthenticatedRequest, @Query('locationId') locationId?: string): Promise<unknown> {
    return this.wms.listPickLists(getAuthContext(req), parseOptionalUuid(locationId, 'locationId'));
  }

  @Post('pick-lists')
  @RequirePermissions('warehouse:operate')
  async createPickList(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = createPickListSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid pick list payload' });
    }
    return this.wms.createPickList(getAuthContext(req), parsed.data, req.correlationId ?? 'wms');
  }

  @Post('pick-lists/:id/scan')
  @RequirePermissions('warehouse:operate')
  async scanPickList(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    const parsed = scanPickListSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid scan payload' });
    }
    return this.wms.scanPickListItem(getAuthContext(req), id, parsed.data, req.correlationId ?? 'wms');
  }

  @Post('pick-lists/:id/pack')
  @RequirePermissions('warehouse:operate')
  async packPickList(@Req() req: AuthenticatedRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.wms.packPickList(getAuthContext(req), id, req.correlationId ?? 'wms');
  }

  @Post('pick-lists/:id/cancel')
  @RequirePermissions('warehouse:operate')
  async cancelPickList(@Req() req: AuthenticatedRequest, @Param('id', new ParseUUIDPipe()) id: string): Promise<unknown> {
    return this.wms.cancelPickList(getAuthContext(req), id, req.correlationId ?? 'wms');
  }

  @Post('pick-lists/:id/reopen')
  @RequirePermissions('warehouse:operate')
  async reopenPickList(@Req() req: AuthenticatedRequest, @Param('id', new ParseUUIDPipe()) id: string): Promise<unknown> {
    return this.wms.reopenPickList(getAuthContext(req), id, req.correlationId ?? 'wms');
  }

  @Get('damaged-stock')
  @RequirePermissions('warehouse:operate')
  async listDamaged(@Req() req: AuthenticatedRequest, @Query('locationId') locationId?: string): Promise<unknown> {
    return this.wms.listDamagedStock(getAuthContext(req), parseOptionalUuid(locationId, 'locationId'));
  }

  @Post('damaged-stock/mutate')
  @RequirePermissions('inventory:adjust')
  async mutateDamaged(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<unknown> {
    const parsed = damagedMutationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid damaged stock payload' });
    }
    return this.wms.mutateDamagedStock(getAuthContext(req), parsed.data, req.correlationId ?? 'wms');
  }

  @Get('cycle-counts')
  @RequirePermissions('warehouse:operate')
  async listCycleCounts(@Req() req: AuthenticatedRequest, @Query('locationId') locationId?: string): Promise<unknown> {
    return this.wms.listCycleCounts(getAuthContext(req), parseOptionalUuid(locationId, 'locationId'));
  }

  @Post('cycle-counts')
  @RequirePermissions('warehouse:operate')
  async createCycleCount(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = createCycleCountSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid cycle count payload' });
    }
    return this.wms.createCycleCount(getAuthContext(req), parsed.data, req.correlationId ?? 'wms');
  }

  @Post('cycle-counts/:id/record')
  @RequirePermissions('warehouse:operate')
  async recordCycleCount(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    const parsed = recordCycleCountSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid cycle count record payload' });
    }
    return this.wms.recordCycleCount(getAuthContext(req), id, parsed.data);
  }

  @Post('cycle-counts/:id/approve')
  @RequirePermissions('inventory:adjust')
  async approveCycleCount(@Req() req: AuthenticatedRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.wms.approveCycleCount(getAuthContext(req), id, req.correlationId ?? 'wms');
  }
}
