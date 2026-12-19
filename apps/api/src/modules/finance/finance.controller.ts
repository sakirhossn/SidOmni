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
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { API_ERROR_CODES } from '@sidomni/shared';
import { z } from 'zod';
import { getAuthContext, type AuthenticatedRequest } from '../../security/auth.guard';
import { RequirePermissions, RequireRecentAuth } from '../../security/decorators';
import { parseOptionalEnum, parseOptionalUuid } from '../../common/validation';
import { FinanceService } from './finance.service';

const ORDER_CHANNEL_CODES = ['DIRECT', 'LOCAL_SHOP', 'WHOLESALE', 'SHOPIFY', 'WOOCOMMERCE', 'CUSTOM_WEB', 'AMAZON', 'FLIPKART', 'MEESHO'] as const;

const importSettlementSchema = z.object({
  platform: z.enum(['AMAZON', 'FLIPKART', 'MEESHO', 'SHOPIFY', 'WOOCOMMERCE', 'CUSTOM_WEB']),
  channelAccountId: z.uuid().optional(),
  locationId: z.uuid().optional(),
  settlementRef: z.string().trim().min(2).max(128),
  settlementDate: z.string().min(1),
  actualPaidPaise: z.number().int().min(-1_000_000_000_00).max(1_000_000_000_00),
  csvText: z.string().max(2_000_000).optional(),
  fileName: z.string().trim().max(160).optional(),
  base64Data: z.string().max(4_000_000).optional(),
  previewToken: z.string().trim().min(32).max(128).optional(),
  rows: z
    .array(
      z.object({
        transactionId: z.string().trim().min(1).max(128).optional(),
        externalOrderId: z.string().trim().min(1).max(128),
        externalSku: z.string().trim().max(64).optional(),
        transactionType: z.enum(['ORDER', 'REFUND', 'FEE', 'ADJUSTMENT']).optional(),
        grossSalesPaise: z.number().int(),
        commissionPaise: z.number().int(),
        shippingFeePaise: z.number().int(),
        collectionFeePaise: z.number().int(),
        adsDeductionPaise: z.number().int(),
        refundDeductionPaise: z.number().int(),
        tdsPaise: z.number().int(),
        tcsPaise: z.number().int(),
        otherAdjustmentPaise: z.number().int(),
      }),
    )
    .optional(),
  notes: z.string().trim().max(500).optional(),
});

const resolveLineSchema = z.object({
  orderId: z.uuid().optional(),
  discrepancyReason: z.string().trim().max(500).optional(),
});

const reconcileSettlementSchema = z.object({
  actualPaidPaise: z.number().int().min(-1_000_000_000_00).max(1_000_000_000_00).optional(),
  acceptVariance: z.boolean().optional(),
  notes: z.string().trim().max(500).optional(),
});

const correctSettlementSchema = z.object({
  actualPaidPaise: z.number().int().min(-1_000_000_000_00).max(1_000_000_000_00),
  reason: z.string().trim().min(5).max(500),
});

@Controller('finance')
export class FinanceController {
  constructor(@Inject(FinanceService) private readonly finance: FinanceService) {}

  @Get('overview')
  @RequirePermissions('finance:read')
  async overview(
    @Req() req: AuthenticatedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('channelCode') channelCode?: string,
    @Query('locationId') locationId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ): Promise<unknown> {
    return this.finance.getFinancialOverview(getAuthContext(req), {
      from,
      to,
      channelCode: parseOptionalEnum(channelCode, ORDER_CHANNEL_CODES, 'channelCode'),
      locationId: parseOptionalUuid(locationId, 'locationId'),
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('gst')
  @RequirePermissions('finance:read')
  async gst(
    @Req() req: AuthenticatedRequest,
    @Query('financialYear') financialYear?: string,
    @Query('month') month?: string,
    @Query('locationId') locationId?: string,
  ): Promise<unknown> {
    return this.finance.getGstReport(getAuthContext(req), {
      financialYear,
      month,
      locationId: parseOptionalUuid(locationId, 'locationId'),
    });
  }

  @Get('gst/export')
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @RequirePermissions('export:financial')
  @RequireRecentAuth()
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async exportGst(
    @Req() req: AuthenticatedRequest,
    @Query('financialYear') financialYear?: string,
    @Query('month') month?: string,
    @Query('locationId') locationId?: string,
  ): Promise<string> {
    return this.finance.exportGstCsv(getAuthContext(req), {
      financialYear,
      month,
      locationId: parseOptionalUuid(locationId, 'locationId'),
    });
  }

  @Get('analytics')
  @RequirePermissions('finance:read')
  async analytics(
    @Req() req: AuthenticatedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('channelCode') channelCode?: string,
    @Query('locationId') locationId?: string,
  ): Promise<unknown> {
    return this.finance.getAnalytics(getAuthContext(req), {
      from,
      to,
      channelCode: parseOptionalEnum(channelCode, ORDER_CHANNEL_CODES, 'channelCode'),
      locationId: parseOptionalUuid(locationId, 'locationId'),
    });
  }

  @Get('channel-accounts')
  @RequirePermissions('finance:read')
  async channelAccounts(@Req() req: AuthenticatedRequest): Promise<unknown> {
    return this.finance.listChannelAccounts(getAuthContext(req));
  }

  @Get('settlements')
  @RequirePermissions('finance:read')
  async settlements(
    @Req() req: AuthenticatedRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('platform') platform?: string,
    @Query('status') status?: string,
    @Query('locationId') locationId?: string,
  ): Promise<unknown> {
    return this.finance.listSettlements(getAuthContext(req), {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      platform,
      status,
      locationId: parseOptionalUuid(locationId, 'locationId'),
    });
  }

  @Get('settlements/template')
  @RequirePermissions('finance:read')
  async settlementTemplate(
    @Req() req: AuthenticatedRequest,
    @Query('platform') platform?: string,
    @Query('format') format?: string,
  ): Promise<unknown> {
    const plat = (platform ?? 'AMAZON').trim().toUpperCase();
    if (plat !== 'AMAZON' && plat !== 'FLIPKART' && plat !== 'MEESHO') {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'platform must be AMAZON, FLIPKART, or MEESHO',
      });
    }
    const fmt = (format ?? 'csv').trim().toLowerCase();
    if (fmt !== 'csv' && fmt !== 'xlsx') {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'format must be csv or xlsx',
      });
    }
    return this.finance.getSettlementTemplate(getAuthContext(req), {
      platform: plat,
      format: fmt,
    });
  }

  @Post('settlements/preview')
  @RequirePermissions('finance:read')
  async previewSettlement(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<unknown> {
    const parsed = importSettlementSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid settlement payload' });
    }
    return this.finance.previewSettlement(getAuthContext(req), parsed.data);
  }

  @Post('settlements/import')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('finance:read', 'refund:approve')
  @RequireRecentAuth()
  async importSettlement(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<unknown> {
    const parsed = importSettlementSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid settlement payload' });
    }
    if (!parsed.data.previewToken) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Settlement preview validation is required before importing.',
      });
    }
    return this.finance.importSettlement(getAuthContext(req), parsed.data, req.correlationId ?? 'finance', {
      requirePreviewToken: true,
    });
  }

  @Post('settlements/lines/:lineId/resolve')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('finance:read', 'refund:approve')
  @RequireRecentAuth()
  async resolveLine(
    @Req() req: AuthenticatedRequest,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @Body() body: unknown,
  ): Promise<unknown> {
    const parsed = resolveLineSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid resolve line payload' });
    }
    return this.finance.resolveSettlementLine(getAuthContext(req), lineId, parsed.data, req.correlationId ?? 'finance');
  }

  @Post('settlements/:id/reconcile')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('finance:read', 'refund:approve')
  @RequireRecentAuth()
  async reconcile(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<unknown> {
    const parsed = reconcileSettlementSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid reconcile payload' });
    }
    return this.finance.reconcileSettlement(getAuthContext(req), id, parsed.data, req.correlationId ?? 'finance');
  }

  @Post('settlements/:id/correct')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('finance:read', 'refund:approve')
  @RequireRecentAuth()
  async correct(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<unknown> {
    const parsed = correctSettlementSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: parsed.error.issues[0]?.message ?? 'Invalid correction payload' });
    }
    return this.finance.correctSettlement(getAuthContext(req), id, parsed.data, req.correlationId ?? 'finance');
  }
}
