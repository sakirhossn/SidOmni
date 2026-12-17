import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { API_ERROR_CODES, BARCODE_TYPES } from '@sidomni/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { getAuthContext, type AuthenticatedRequest } from '../../security/auth.guard';
import { RequirePermissions } from '../../security/decorators';
import { parseOptionalEnum, parseOptionalUuid } from '../../common/validation';
import { CatalogueService } from './catalogue.service';

const PRODUCT_STATUSES = ['ACTIVE', 'INACTIVE', 'ARCHIVED'] as const;
const PRODUCT_TYPES = ['SIMPLE', 'VARIABLE', 'BUNDLE'] as const;
const PRODUCT_SORT_BY = ['name', 'createdAt', 'updatedAt'] as const;
const SORT_DIRS = ['asc', 'desc'] as const;

const categorySchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().max(120).optional(),
  parentId: z.uuid().nullable().optional(),
  description: z.string().max(1000).optional(),
});

const brandSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().max(120).optional(),
  description: z.string().max(1000).optional(),
});

const variantInputSchema = z.object({
  masterSku: z.string().trim().min(1).max(64),
  variantName: z.string().trim().min(1).max(200),
  attributes: z.record(z.string(), z.unknown()).optional(),
  mrpPaise: z.number().int().min(0),
  sellingPricePaise: z.number().int().min(0),
  weightGrams: z.number().int().min(0).optional(),
  lengthMm: z.number().int().min(0).optional(),
  widthMm: z.number().int().min(0).optional(),
  heightMm: z.number().int().min(0).optional(),
  reorderLevel: z.number().int().min(0).optional(),
  safetyStock: z.number().int().min(0).optional(),
  generateInternalBarcode: z.boolean().optional(),
});

const createProductSchema = z.object({
  name: z.string().trim().min(1).max(200),
  slug: z.string().trim().max(200).optional(),
  description: z.string().max(4000).optional(),
  categoryId: z.uuid().nullable().optional(),
  brandId: z.uuid().nullable().optional(),
  productType: z.enum(['SIMPLE', 'VARIABLE', 'BUNDLE']),
  bundleMode: z.enum(['VIRTUAL_KIT', 'PHYSICAL_KIT']).nullable().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  unitOfMeasurement: z.string().trim().min(1).max(32).optional(),
  hsnCode: z.string().trim().max(16).optional(),
  gstRateBps: z.number().int().min(0).max(10000).optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
  variants: z.array(variantInputSchema).min(1),
});

const updateProductSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4000).nullable().optional(),
  categoryId: z.uuid().nullable().optional(),
  brandId: z.uuid().nullable().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  unitOfMeasurement: z.string().trim().min(1).max(32).optional(),
  hsnCode: z.string().trim().max(16).nullable().optional(),
  gstRateBps: z.number().int().min(0).max(10000).optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
});

const updateVariantSchema = z.object({
  variantName: z.string().trim().min(1).max(200).optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
  mrpPaise: z.number().int().min(0).optional(),
  sellingPricePaise: z.number().int().min(0).optional(),
  weightGrams: z.number().int().min(0).nullable().optional(),
  lengthMm: z.number().int().min(0).nullable().optional(),
  widthMm: z.number().int().min(0).nullable().optional(),
  heightMm: z.number().int().min(0).nullable().optional(),
  reorderLevel: z.number().int().min(0).optional(),
  safetyStock: z.number().int().min(0).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
});

const assignBarcodeSchema = z.object({
  barcodeType: z.enum(BARCODE_TYPES),
  barcodeValue: z.string().trim().max(64).optional(),
  generateInternal: z.boolean().optional(),
  isPrimary: z.boolean().optional(),
  allowShared: z.boolean().optional(),
});

const bundleComponentsSchema = z.object({
  components: z.array(
    z.object({
      componentVariantId: z.uuid(),
      quantity: z.number().int().min(1),
    }),
  ),
});

const uploadImageSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  base64Data: z.string().min(10),
  altText: z.string().trim().max(255).optional(),
  isPrimary: z.boolean().optional(),
  variantId: z.uuid().optional(),
});

@Controller('catalogue')
export class CatalogueController {
  constructor(@Inject(CatalogueService) private readonly catalogueService: CatalogueService) {}

  // --- Categories ---
  @RequirePermissions('catalogue:read')
  @Get('categories')
  async listCategories(@Req() req: AuthenticatedRequest): Promise<{ data: unknown[] }> {
    return { data: await this.catalogueService.listCategories(getAuthContext(req)) };
  }

  @RequirePermissions('catalogue:write')
  @Post('categories')
  async createCategory(@Body() body: unknown, @Req() req: AuthenticatedRequest): Promise<unknown> {
    const parsed = categorySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid category payload' });
    }
    return this.catalogueService.createCategory(getAuthContext(req), parsed.data);
  }

  @RequirePermissions('catalogue:write')
  @Patch('categories/:id')
  async updateCategory(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    const parsed = categorySchema.partial().extend({ isActive: z.boolean().optional() }).safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid category update' });
    }
    return this.catalogueService.updateCategory(getAuthContext(req), id, parsed.data);
  }

  @RequirePermissions('catalogue:write')
  @Delete('categories/:id')
  async deleteCategory(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.catalogueService.deleteCategory(getAuthContext(req), id);
  }

  // --- Brands ---
  @RequirePermissions('catalogue:read')
  @Get('brands')
  async listBrands(@Req() req: AuthenticatedRequest): Promise<{ data: unknown[] }> {
    return { data: await this.catalogueService.listBrands(getAuthContext(req)) };
  }

  @RequirePermissions('catalogue:write')
  @Post('brands')
  async createBrand(@Body() body: unknown, @Req() req: AuthenticatedRequest): Promise<unknown> {
    const parsed = brandSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid brand payload' });
    }
    return this.catalogueService.createBrand(getAuthContext(req), parsed.data);
  }

  @RequirePermissions('catalogue:write')
  @Patch('brands/:id')
  async updateBrand(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    const parsed = brandSchema.partial().extend({ isActive: z.boolean().optional() }).safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid brand update' });
    }
    return this.catalogueService.updateBrand(getAuthContext(req), id, parsed.data);
  }

  @RequirePermissions('catalogue:write')
  @Delete('brands/:id')
  async deleteBrand(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.catalogueService.deleteBrand(getAuthContext(req), id);
  }

  // --- Products ---
  @RequirePermissions('catalogue:read')
  @Get('products')
  async listProducts(
    @Req() req: AuthenticatedRequest,
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('q') q?: string,
    @Query('status') status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED',
    @Query('productType') productType?: 'SIMPLE' | 'VARIABLE' | 'BUNDLE',
    @Query('categoryId') categoryId?: string,
    @Query('brandId') brandId?: string,
    @Query('sortBy') sortBy?: 'name' | 'createdAt' | 'updatedAt',
    @Query('sortDir') sortDir?: 'asc' | 'desc',
  ): Promise<unknown> {
    const page = Math.max(1, Number.parseInt(pageRaw ?? '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(limitRaw ?? '25', 10) || 25));
    return this.catalogueService.listProducts(getAuthContext(req), {
      page,
      limit,
      q,
      status: parseOptionalEnum(status, PRODUCT_STATUSES, 'status'),
      productType: parseOptionalEnum(productType, PRODUCT_TYPES, 'productType'),
      categoryId: parseOptionalUuid(categoryId, 'categoryId'),
      brandId: parseOptionalUuid(brandId, 'brandId'),
      sortBy: parseOptionalEnum(sortBy, PRODUCT_SORT_BY, 'sortBy'),
      sortDir: parseOptionalEnum(sortDir, SORT_DIRS, 'sortDir'),
    });
  }

  @RequirePermissions('catalogue:read')
  @Get('products/:id')
  async getProduct(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    return this.catalogueService.getProduct(getAuthContext(req), id);
  }

  @RequirePermissions('catalogue:write')
  @Post('products')
  async createProduct(@Body() body: unknown, @Req() req: AuthenticatedRequest): Promise<unknown> {
    const parsed = createProductSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid product payload' });
    }
    return this.catalogueService.createProduct(getAuthContext(req), parsed.data, req.correlationId ?? 'unknown');
  }

  @RequirePermissions('catalogue:write')
  @Patch('products/:id')
  async updateProduct(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    const parsed = updateProductSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid product update' });
    }
    return this.catalogueService.updateProduct(getAuthContext(req), id, parsed.data, req.correlationId ?? 'unknown');
  }

  @RequirePermissions('catalogue:archive')
  @Post('products/:id/archive')
  async archiveProduct(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    return this.catalogueService.archiveProduct(getAuthContext(req), id, req.correlationId ?? 'unknown');
  }

  @RequirePermissions('catalogue:archive')
  @Delete('products/:id')
  async deleteProduct(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.catalogueService.deleteProduct(getAuthContext(req), id, req.correlationId ?? 'unknown');
  }

  // --- Variants ---
  @RequirePermissions('catalogue:write')
  @Post('products/:id/variants')
  async createVariant(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    const parsed = variantInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid variant payload' });
    }
    return this.catalogueService.createVariant(getAuthContext(req), id, parsed.data);
  }

  @RequirePermissions('catalogue:write')
  @Patch('variants/:variantId')
  async updateVariant(
    @Param('variantId', new ParseUUIDPipe({ version: '4' })) variantId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    const parsed = updateVariantSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid variant update' });
    }
    return this.catalogueService.updateVariant(getAuthContext(req), variantId, parsed.data);
  }

  @RequirePermissions('catalogue:archive')
  @Delete('variants/:variantId')
  async deleteVariant(
    @Param('variantId', new ParseUUIDPipe({ version: '4' })) variantId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.catalogueService.deleteVariant(getAuthContext(req), variantId);
  }

  // --- Barcodes ---
  @RequirePermissions('catalogue:write')
  @Post('variants/:variantId/barcodes')
  async assignBarcode(
    @Param('variantId', new ParseUUIDPipe({ version: '4' })) variantId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<unknown> {
    const parsed = assignBarcodeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid barcode payload' });
    }
    return this.catalogueService.assignBarcode(getAuthContext(req), variantId, parsed.data);
  }

  @RequirePermissions('catalogue:read')
  @Get('barcodes/search')
  async searchBarcodes(@Req() req: AuthenticatedRequest, @Query('q') q = ''): Promise<{ matches: unknown[]; isAmbiguous: boolean }> {
    return this.catalogueService.searchBarcodes(getAuthContext(req), q);
  }

  @RequirePermissions('catalogue:read')
  @Get('barcodes/:barcodeId/svg')
  async renderBarcodeSvg(
    @Param('barcodeId', new ParseUUIDPipe({ version: '4' })) barcodeId: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Query('heightMm') heightMm?: string,
    @Query('includeText') includeText?: string,
  ) {
    const parsedHeight = heightMm !== undefined && heightMm.trim() !== '' ? Number(heightMm) : undefined;
    if (parsedHeight !== undefined && !Number.isFinite(parsedHeight)) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'heightMm must be a valid number' });
    }
    const svg = await this.catalogueService.renderBarcodeSvg(getAuthContext(req), barcodeId, {
      heightMm: parsedHeight,
      includeText: includeText !== 'false',
    });
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(svg);
  }

  // --- Bundles ---
  @RequirePermissions('catalogue:write')
  @Put('variants/:bundleVariantId/bundle-components')
  async setBundleComponents(
    @Param('bundleVariantId', new ParseUUIDPipe({ version: '4' })) bundleVariantId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<{ data: unknown[] }> {
    const parsed = bundleComponentsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid bundle components' });
    }
    return {
      data: await this.catalogueService.setBundleComponents(
        getAuthContext(req),
        bundleVariantId,
        parsed.data.components,
      ),
    };
  }

  @RequirePermissions('catalogue:read')
  @Get('variants/:bundleVariantId/bundle-availability')
  async getBundleAvailability(
    @Param('bundleVariantId', new ParseUUIDPipe({ version: '4' })) bundleVariantId: string,
    @Req() req: AuthenticatedRequest,
    @Query('locationId') locationId?: string,
  ): Promise<unknown> {
    return this.catalogueService.getBundleAvailability(
      getAuthContext(req),
      bundleVariantId,
      parseOptionalUuid(locationId, 'locationId'),
    );
  }

  // --- Product Images ---
  @RequirePermissions('catalogue:write')
  @Post('products/:id/images')
  async uploadImage(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ) {
    const parsed = uploadImageSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid image payload' });
    }
    return this.catalogueService.uploadProductImage(getAuthContext(req), id, parsed.data);
  }

  @RequirePermissions('catalogue:read')
  @Get('images/:imageId')
  async getImage(
    @Param('imageId', new ParseUUIDPipe({ version: '4' })) imageId: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const { data, mimeType } = await this.catalogueService.getProductImageBinary(getAuthContext(req), imageId);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(data);
  }
}
