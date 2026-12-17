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
  Res,
} from '@nestjs/common';
import { API_ERROR_CODES } from '@sidomni/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { getAuthContext, type AuthenticatedRequest } from '../../security/auth.guard';
import { parseOptionalEnum, parseOptionalUuid } from '../../common/validation';
import { RequirePermissions } from '../../security/decorators';
import { ImportsService, type ImportType } from './imports.service';

const IMPORT_TYPES = ['PRODUCTS', 'VARIANTS', 'OPENING_STOCK', 'STOCK_ADJUSTMENTS', 'LOCATIONS'] as const;

const previewSchema = z.object({
  jobType: z.enum(IMPORT_TYPES),
  importMode: z.enum(['CREATE_ONLY', 'UPDATE_EXISTING', 'UPSERT']),
  fileName: z.string().trim().min(1).max(255),
  base64Data: z.string().min(4),
  idempotencyKey: z.string().trim().min(4).max(128),
  columnMapping: z.record(z.string(), z.string()).optional(),
});

const confirmSchema = z
  .object({
    async: z.boolean().optional(),
  })
  .optional();

@Controller('imports')
export class ImportsController {
  constructor(@Inject(ImportsService) private readonly importsService: ImportsService) {}

  @RequirePermissions('import:execute')
  @Get('templates/:jobType')
  async downloadTemplate(
    @Param('jobType') jobTypeRaw: string,
    @Query('format') formatRaw: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const jobType = jobTypeRaw.toUpperCase() as ImportType;
    if (!IMPORT_TYPES.includes(jobType)) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid template type' });
    }
    const format = formatRaw === 'xlsx' ? 'xlsx' : 'csv';
    const file = await this.importsService.generateTemplateBuffer(getAuthContext(req), jobType, format);
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.buffer);
  }

  @RequirePermissions('import:execute')
  @Post('preview')
  async preview(@Body() body: unknown, @Req() req: AuthenticatedRequest): Promise<unknown> {
    const parsed = previewSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid import preview payload',
      });
    }
    return this.importsService.previewImport(getAuthContext(req), parsed.data);
  }

  @RequirePermissions('import:execute')
  @Post(':jobId/confirm')
  async confirm(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    const parsed = confirmSchema.safeParse(body);
    return this.importsService.confirmImport(
      getAuthContext(req),
      jobId,
      req.correlationId ?? 'unknown',
      { async: parsed.success ? parsed.data?.async : false },
    );
  }

  @RequirePermissions('import:execute')
  @Post(':jobId/retry')
  async retry(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    return this.importsService.retryImport(getAuthContext(req), jobId, req.correlationId ?? 'unknown');
  }

  @RequirePermissions('import:execute')
  @Post(':jobId/cancel')
  async cancel(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    return this.importsService.cancelImport(getAuthContext(req), jobId);
  }

  @RequirePermissions('import:execute')
  @Get('jobs')
  async listJobs(@Req() req: AuthenticatedRequest): Promise<{ data: unknown[] }> {
    return { data: await this.importsService.listJobs(getAuthContext(req)) };
  }

  @RequirePermissions('import:execute')
  @Get('jobs/:jobId/errors.csv')
  async downloadErrors(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const csv = await this.importsService.getErrorsCsv(getAuthContext(req), jobId);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="import-errors-${jobId}.csv"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(csv);
  }

  @RequirePermissions('export:catalogue')
  @Get('export')
  async exportRecords(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Query('type') typeRaw = 'PRODUCTS',
    @Query('format') formatRaw = 'csv',
    @Query('locationId') locationId?: string,
    @Query('q') q?: string,
    @Query('status') status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED',
    @Query('lowStockOnly') lowStockOnly?: string,
  ) {
    const type = typeRaw.toUpperCase();
    if (type !== 'PRODUCTS' && type !== 'INVENTORY' && type !== 'LOCATIONS') {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid export type' });
    }
    const format = formatRaw === 'xlsx' ? 'xlsx' : 'csv';
    const file = await this.importsService.exportRecords(getAuthContext(req), type, format, {
      locationId: parseOptionalUuid(locationId, 'locationId'),
      q,
      status: parseOptionalEnum(status, ['ACTIVE', 'INACTIVE', 'ARCHIVED'] as const, 'status'),
      lowStockOnly: lowStockOnly === 'true',
    });
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('X-Export-Record-Count', String(file.recordCount));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.buffer);
  }

  @RequirePermissions('export:catalogue')
  @Post('export-jobs')
  async createExportJob(
    @Req() req: AuthenticatedRequest,
    @Query('type') typeRaw = 'PRODUCTS',
    @Query('format') formatRaw = 'csv',
    @Query('locationId') locationId?: string,
    @Query('q') q?: string,
    @Query('lowStockOnly') lowStockOnly?: string,
  ): Promise<unknown> {
    const type = typeRaw.toUpperCase();
    if (type !== 'PRODUCTS' && type !== 'INVENTORY' && type !== 'LOCATIONS') {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid export type' });
    }
    const format = formatRaw === 'xlsx' ? 'xlsx' : 'csv';
    return this.importsService.createExportJob(getAuthContext(req), type, format, {
      locationId: parseOptionalUuid(locationId, 'locationId'),
      q,
      lowStockOnly: lowStockOnly === 'true',
    });
  }

  @RequirePermissions('export:catalogue')
  @Get('export-jobs/:jobId/download')
  async downloadExportJob(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const file = await this.importsService.downloadExportJob(getAuthContext(req), jobId);
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    file.stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).end();
      } else {
        res.destroy();
      }
    });
    file.stream.pipe(res);
  }
}
