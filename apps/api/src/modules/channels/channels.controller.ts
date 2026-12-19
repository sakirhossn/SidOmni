import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { API_ERROR_CODES } from '@sidomni/shared';
import { z } from 'zod';
import { getAuthContext, type AuthenticatedRequest } from '../../security/auth.guard';
import { parseOptionalUuid } from '../../common/validation';
import { RequirePermissions, RequireRecentAuth } from '../../security/decorators';
import { ChannelsService } from './channels.service';

const credentialsSchema = z.object({
  shopDomain: z.string().trim().max(255).optional(),
  accessToken: z.string().trim().max(512).optional(),
  apiVersion: z.string().trim().max(32).optional(),
  clientId: z.string().trim().max(255).optional(),
  clientSecret: z.string().trim().max(255).optional(),
  refreshToken: z.string().trim().max(512).optional(),
  storeUrl: z.string().trim().max(255).optional(),
  consumerKey: z.string().trim().max(255).optional(),
  consumerSecret: z.string().trim().max(255).optional(),
  baseUrl: z.string().trim().max(255).optional(),
  apiKey: z.string().trim().max(512).optional(),
  healthPath: z.string().trim().max(128).optional(),
  ordersPath: z.string().trim().max(128).optional(),
  listingsPath: z.string().trim().max(128).optional(),
  inventoryPath: z.string().trim().max(128).optional(),
  trackingPath: z.string().trim().max(128).optional(),
  // Amazon SP-API
  lwaClientId: z.string().trim().max(255).optional(),
  lwaClientSecret: z.string().trim().max(255).optional(),
  lwaRefreshToken: z.string().trim().max(1024).optional(),
  sellerId: z.string().trim().max(128).optional(),
  marketplaceId: z.string().trim().max(64).optional(),
  spApiRegion: z.enum(['IN', 'EU', 'NA', 'FE']).optional(),
  spApiEndpoint: z.string().trim().max(255).optional(),
  lwaTokenUrl: z.string().trim().max(255).optional(),
  // Flipkart Seller API
  flipkartAppId: z.string().trim().max(255).optional(),
  flipkartAppSecret: z.string().trim().max(255).optional(),
  flipkartAccessToken: z.string().trim().max(1024).optional(),
  flipkartRefreshToken: z.string().trim().max(1024).optional(),
  flipkartLocationId: z.string().trim().max(128).optional(),
  flipkartBaseUrl: z.string().trim().max(255).optional(),
  // Meesho
  supplierId: z.string().trim().max(128).optional(),
  apiAccessApproved: z.boolean().optional(),
  apiAccessStatus: z.enum(['FILE_BASED', 'API_ACCESS_PENDING', 'APPROVED']).optional(),
  webhookSecret: z.string().trim().max(512).optional(),
});

const createAccountSchema = z.object({
  platform: z.enum(['SHOPIFY', 'WOOCOMMERCE', 'CUSTOM_WEB', 'AMAZON', 'FLIPKART', 'MEESHO']),
  accountName: z.string().trim().min(1).max(120),
  defaultLocationId: z.uuid().optional(),
  externalLocationId: z.string().trim().max(128).optional(),
  marketplaceRegion: z.string().trim().max(32).optional(),
  sellerId: z.string().trim().max(128).optional(),
  credentials: credentialsSchema,
});

const updateCredentialsSchema = z.object({
  defaultLocationId: z.uuid().optional(),
  externalLocationId: z.string().trim().max(128).optional(),
  credentials: credentialsSchema,
});

const updateAccountSchema = z.object({
  accountName: z.string().trim().min(1).max(120).optional(),
  defaultLocationId: z.uuid().nullable().optional(),
  externalLocationId: z.string().trim().max(128).nullable().optional(),
  marketplaceRegion: z.string().trim().max(32).nullable().optional(),
  sellerId: z.string().trim().max(128).nullable().optional(),
});

const skuMappingSchema = z.object({
  variantId: z.uuid(),
  externalSku: z.string().trim().min(1).max(128),
  externalProductId: z.string().trim().max(128).optional(),
  externalVariantId: z.string().trim().max(128).optional(),
  externalInventoryItemId: z.string().trim().max(128).optional(),
  syncInventory: z.boolean().optional(),
});

const resolveExceptionSchema = z.object({
  variantId: z.uuid().optional(),
});

const meeshoImportTypeEnum = z.enum([
  'ORDERS',
  'CATALOGUE',
  'SKU_MAPPING',
  'INVENTORY',
  'SHIPMENTS',
  'CANCELLATIONS',
  'RETURNS',
  'SHIPMENTS_RETURNS',
]);

const meeshoPreviewSchema = z
  .object({
    importType: meeshoImportTypeEnum,
    fileName: z.string().trim().min(1).max(255),
    csvText: z.string().min(1).max(2_000_000).optional(),
    base64Data: z.string().min(1).max(10_000_000).optional(),
  })
  .refine((v) => Boolean(v.csvText || v.base64Data), {
    error: 'Either csvText or base64Data is required',
  });

const triggerSyncSchema = z.object({
  jobType: z.enum(['ORDER_PULL', 'CATALOGUE_PULL', 'INVENTORY_PUSH', 'TRACKING_PUSH', 'RECONCILE']),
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

@Controller('channels')
export class ChannelsController {
  constructor(@Inject(ChannelsService) private readonly channels: ChannelsService) {}

  @Get('capabilities')
  @RequirePermissions('channel:read')
  listCapabilities() {
    return this.channels.listPlatformCapabilities();
  }

  @Get('accounts')
  @RequirePermissions('channel:read')
  listAccounts(@Req() req: AuthenticatedRequest) {
    return this.channels.listAccounts(getAuthContext(req));
  }

  @Post('accounts')
  @RequirePermissions('channel:credentials')
  @RequireRecentAuth()
  createAccount(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.channels.createAccount(
      getAuthContext(req),
      parseBody(createAccountSchema, body),
      req.correlationId ?? '',
    );
  }

  @Patch('accounts/:accountId')
  @RequirePermissions('channel:credentials')
  @RequireRecentAuth()
  updateAccount(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Body() body: unknown,
  ) {
    return this.channels.updateAccount(
      getAuthContext(req),
      accountId,
      parseBody(updateAccountSchema, body),
      req.correlationId ?? '',
    );
  }

  @Put('accounts/:accountId/credentials')
  @RequirePermissions('channel:credentials')
  @RequireRecentAuth()
  updateCredentials(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Body() body: unknown,
  ) {
    return this.channels.updateCredentials(
      getAuthContext(req),
      accountId,
      parseBody(updateCredentialsSchema, body),
      req.correlationId ?? '',
    );
  }

  @Post('accounts/:accountId/rotate-key')
  @RequirePermissions('channel:credentials')
  @RequireRecentAuth()
  rotateKey(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.channels.rotateCredentialsKey(getAuthContext(req), accountId, req.correlationId ?? '');
  }

  @Post('accounts/:accountId/revoke')
  @RequirePermissions('channel:credentials')
  @RequireRecentAuth()
  revokeCredentials(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.channels.revokeCredentials(getAuthContext(req), accountId, req.correlationId ?? '');
  }

  @Post('accounts/:accountId/verify')
  @RequirePermissions('channel:credentials')
  verifyConnection(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.channels.verifyConnection(getAuthContext(req), accountId, req.correlationId ?? '');
  }

  @Get('accounts/:accountId/mappings')
  @RequirePermissions('channel:read')
  listSkuMappings(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.channels.listSkuMappings(getAuthContext(req), accountId);
  }

  @Post('accounts/:accountId/mappings')
  @RequirePermissions('order:manage')
  upsertSkuMapping(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Body() body: unknown,
  ) {
    return this.channels.upsertSkuMapping(
      getAuthContext(req),
      accountId,
      parseBody(skuMappingSchema, body),
      req.correlationId ?? '',
    );
  }

  @Post('accounts/:accountId/sync')
  @RequirePermissions('order:manage')
  triggerSync(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseBody(triggerSyncSchema, body);
    return this.channels.triggerSync(getAuthContext(req), accountId, parsed.jobType, req.correlationId ?? '');
  }

  @Get('exceptions')
  @RequirePermissions('channel:read')
  listExceptions(@Req() req: AuthenticatedRequest, @Query('accountId') accountId?: string) {
    return this.channels.listExceptions(getAuthContext(req), parseOptionalUuid(accountId, 'accountId'));
  }

  @Post('exceptions/:exceptionId/resolve')
  @RequirePermissions('order:manage')
  resolveException(
    @Req() req: AuthenticatedRequest,
    @Param('exceptionId', new ParseUUIDPipe()) exceptionId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseBody(resolveExceptionSchema, body);
    return this.channels.resolveException(getAuthContext(req), exceptionId, parsed.variantId, req.correlationId ?? '');
  }

  @Post('exceptions/:exceptionId/discard')
  @RequirePermissions('order:manage')
  discardException(
    @Req() req: AuthenticatedRequest,
    @Param('exceptionId', new ParseUUIDPipe()) exceptionId: string,
  ) {
    return this.channels.discardException(getAuthContext(req), exceptionId);
  }

  @Get('sync-jobs')
  @RequirePermissions('channel:read')
  listSyncJobs(@Req() req: AuthenticatedRequest, @Query('accountId') accountId?: string) {
    return this.channels.listSyncJobs(getAuthContext(req), parseOptionalUuid(accountId, 'accountId'));
  }

  @Post('sync-jobs/:jobId/retry')
  @RequirePermissions('order:manage')
  retrySyncJob(@Req() req: AuthenticatedRequest, @Param('jobId', new ParseUUIDPipe()) jobId: string) {
    return this.channels.retryDeadLetterJob(getAuthContext(req), jobId);
  }

  @Post('sync-jobs/:jobId/discard')
  @RequirePermissions('order:manage')
  discardSyncJob(@Req() req: AuthenticatedRequest, @Param('jobId', new ParseUUIDPipe()) jobId: string) {
    return this.channels.discardDeadLetterJob(getAuthContext(req), jobId);
  }

  @Get('accounts/:accountId/meesho/imports')
  @RequirePermissions('channel:read')
  listMeeshoImports(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.channels.listMeeshoFileImports(getAuthContext(req), accountId);
  }

  @Post('accounts/:accountId/meesho/preview')
  @RequirePermissions('order:manage')
  previewMeeshoImport(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Body() body: unknown,
  ) {
    return this.channels.previewMeeshoFileImport(getAuthContext(req), accountId, parseBody(meeshoPreviewSchema, body));
  }

  @Post('accounts/:accountId/meesho/imports/:importId/apply')
  @RequirePermissions('order:manage')
  applyMeeshoImport(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Param('importId', new ParseUUIDPipe()) importId: string,
  ) {
    return this.channels.applyMeeshoFileImport(getAuthContext(req), accountId, importId, req.correlationId ?? '');
  }

  @Get('accounts/:accountId/meesho/template')
  @RequirePermissions('channel:read')
  getMeeshoTemplate(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Query('importType') importType?: string,
    @Query('format') format?: string,
  ) {
    const parsedType = meeshoImportTypeEnum.safeParse(importType ?? 'ORDERS');
    if (!parsedType.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid Meesho importType' });
    }
    const fmt = format === 'xlsx' ? 'xlsx' : 'csv';
    return this.channels.getMeeshoTemplate(getAuthContext(req), accountId, parsedType.data, fmt);
  }

  @Get('accounts/:accountId/meesho/export')
  @RequirePermissions('channel:read')
  exportMeeshoCsv(
    @Req() req: AuthenticatedRequest,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Query('type') type?: string,
    @Query('format') format?: string,
  ) {
    const exportType = type === 'catalogue' ? 'catalogue' : 'inventory';
    const fmt = format === 'xlsx' ? 'xlsx' : 'csv';
    return this.channels.exportMeeshoCsv(getAuthContext(req), accountId, exportType, fmt);
  }
}
