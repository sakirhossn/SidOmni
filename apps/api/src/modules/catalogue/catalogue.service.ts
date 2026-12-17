import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@sidomni/database';
import {
  API_ERROR_CODES,
  computeAvailability,
  computeVirtualBundleAvailability,
  detectMagicKind,
  generateInternalCode128,
  hasPermission,
  validateBarcodeByType,
  type BarcodeTypeCode,
} from '@sidomni/shared';
import * as bwipjs from 'bwip-js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthContext } from '../../security/auth.guard';
import { LocationsService } from '../locations/locations.service';

const IMAGE_STORAGE_ROOT = path.resolve(process.env.PRIVATE_STORAGE_DIR ?? '.storage', 'product-images');
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function toSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120) || 'item';
}

function serializeVariant<T extends {
  mrpPaise: bigint;
  sellingPricePaise: bigint;
  avgCostPaise: bigint;
  avgCostExact: Prisma.Decimal;
}>(v: T, includeCost: boolean) {
  const base = {
    ...v,
    mrpPaise: Number(v.mrpPaise),
    sellingPricePaise: Number(v.sellingPricePaise),
  };
  if (includeCost) {
    return {
      ...base,
      avgCostPaise: Number(v.avgCostPaise),
      avgCostExact: v.avgCostExact.toString(),
    };
  }
  const withoutCost = { ...base } as Record<string, unknown>;
  delete withoutCost.avgCostPaise;
  delete withoutCost.avgCostExact;
  return withoutCost;
}

@Injectable()
export class CatalogueService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(LocationsService) private readonly locationsService: LocationsService,
  ) {}

  // --- Categories ---
  async listCategories(auth: AuthContext): Promise<unknown[]> {
    return this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.category.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: [{ parentId: 'asc' }, { name: 'asc' }],
      }),
    );
  }

  async createCategory(
    auth: AuthContext,
    input: { name: string; slug?: string; parentId?: string | null; description?: string },
  ): Promise<unknown> {
    const slug = toSlug(input.slug ?? input.name);
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      if (input.parentId) {
        const parent = await tx.category.findFirst({
          where: { id: input.parentId, organizationId: auth.organizationId },
        });
        if (!parent) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'Parent category not found in organization',
          });
        }
      }
      const existing = await tx.category.findUnique({
        where: { organizationId_slug: { organizationId: auth.organizationId, slug } },
      });
      if (existing) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: `Category slug '${slug}' already exists`,
        });
      }
      return tx.category.create({
        data: {
          organizationId: auth.organizationId,
          parentId: input.parentId ?? null,
          name: input.name.trim(),
          slug,
          description: input.description?.trim() || null,
        },
      });
    });
  }

  async updateCategory(
    auth: AuthContext,
    id: string,
    input: { name?: string; parentId?: string | null; description?: string | null; isActive?: boolean },
  ): Promise<unknown> {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const cat = await tx.category.findFirst({ where: { id, organizationId: auth.organizationId } });
      if (!cat) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Category not found' });
      }
      if (input.parentId === id) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'Category cannot be its own parent',
        });
      }
      if (input.parentId) {
        const parent = await tx.category.findFirst({
          where: { id: input.parentId, organizationId: auth.organizationId },
          select: { id: true },
        });
        if (!parent) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'Parent category not found',
          });
        }
      }
      return tx.category.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });
    });
  }

  async deleteCategory(auth: AuthContext, id: string) {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const [childCount, prodCount] = await Promise.all([
        tx.category.count({ where: { organizationId: auth.organizationId, parentId: id } }),
        tx.product.count({ where: { organizationId: auth.organizationId, categoryId: id } }),
      ]);
      if (childCount > 0 || prodCount > 0) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.REFERENCED_RECORD_PROTECTED,
          message: 'Cannot delete category with subcategories or products',
        });
      }
      await tx.category.deleteMany({ where: { id, organizationId: auth.organizationId } });
      return { deleted: true, id };
    });
  }

  // --- Brands ---
  async listBrands(auth: AuthContext): Promise<unknown[]> {
    return this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.brand.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: { name: 'asc' },
      }),
    );
  }

  async createBrand(auth: AuthContext, input: { name: string; slug?: string; description?: string }): Promise<unknown> {
    const slug = toSlug(input.slug ?? input.name);
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const existing = await tx.brand.findUnique({
        where: { organizationId_slug: { organizationId: auth.organizationId, slug } },
      });
      if (existing) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: `Brand slug '${slug}' already exists`,
        });
      }
      return tx.brand.create({
        data: {
          organizationId: auth.organizationId,
          name: input.name.trim(),
          slug,
          description: input.description?.trim() || null,
        },
      });
    });
  }

  async updateBrand(
    auth: AuthContext,
    id: string,
    input: { name?: string; description?: string | null; isActive?: boolean },
  ): Promise<unknown> {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const brand = await tx.brand.findFirst({ where: { id, organizationId: auth.organizationId } });
      if (!brand) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Brand not found' });
      }
      return tx.brand.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });
    });
  }

  async deleteBrand(auth: AuthContext, id: string) {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const prodCount = await tx.product.count({ where: { organizationId: auth.organizationId, brandId: id } });
      if (prodCount > 0) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.REFERENCED_RECORD_PROTECTED,
          message: 'Cannot delete brand referenced by products',
        });
      }
      await tx.brand.deleteMany({ where: { id, organizationId: auth.organizationId } });
      return { deleted: true, id };
    });
  }

  // --- Products & Variants ---
  async listProducts(
    auth: AuthContext,
    query: {
      page: number;
      limit: number;
      q?: string;
      status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
      productType?: 'SIMPLE' | 'VARIABLE' | 'BUNDLE';
      categoryId?: string;
      brandId?: string;
      sortBy?: 'name' | 'createdAt' | 'updatedAt';
      sortDir?: 'asc' | 'desc';
    },
  ): Promise<{ data: Array<Record<string, unknown>>; meta: { page: number; limit: number; total: number; totalPages: number } }> {
    const includeCost = hasPermission(auth.role, 'inventory:cost:read');
    const skip = (query.page - 1) * query.limit;
    const search = query.q?.trim();

    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const where: Prisma.ProductWhereInput = {
        organizationId: auth.organizationId,
        ...(query.status ? { status: query.status } : {}),
        ...(query.productType ? { productType: query.productType } : {}),
        ...(query.categoryId ? { categoryId: query.categoryId } : {}),
        ...(query.brandId ? { brandId: query.brandId } : {}),
        ...(search
          ? {
              OR: [
                { name: { contains: search, mode: 'insensitive' } },
                { hsnCode: { contains: search, mode: 'insensitive' } },
                {
                  variants: {
                    some: {
                      OR: [
                        { masterSku: { contains: search, mode: 'insensitive' } },
                        { variantName: { contains: search, mode: 'insensitive' } },
                        { barcodes: { some: { barcodeValue: { contains: search, mode: 'insensitive' } } } },
                      ],
                    },
                  },
                },
              ],
            }
          : {}),
      };

      const orderField = query.sortBy ?? 'createdAt';
      const orderDir = query.sortDir ?? 'desc';

      const [items, total] = await Promise.all([
        tx.product.findMany({
          where,
          skip,
          take: query.limit,
          orderBy: { [orderField]: orderDir },
          include: {
            category: { select: { id: true, name: true, slug: true } },
            brand: { select: { id: true, name: true, slug: true } },
            variants: {
              orderBy: { createdAt: 'asc' },
              include: { barcodes: true },
            },
            images: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }], take: 1 },
          },
        }),
        tx.product.count({ where }),
      ]);

      return {
        data: items.map((p) => ({
          ...p,
          variants: p.variants.map((v) => serializeVariant(v, includeCost)),
        })),
        meta: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
      };
    });
  }

  async getProduct(auth: AuthContext, productId: string): Promise<Record<string, unknown>> {
    const includeCost = hasPermission(auth.role, 'inventory:cost:read');
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const product = await tx.product.findFirst({
        where: { id: productId, organizationId: auth.organizationId },
        include: {
          category: true,
          brand: true,
          images: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }] },
          variants: {
            orderBy: { createdAt: 'asc' },
            include: {
              barcodes: true,
              bundleComponents: {
                include: {
                  componentVariant: {
                    select: { id: true, masterSku: true, variantName: true, status: true },
                  },
                },
              },
            },
          },
        },
      });
      if (!product) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Product not found' });
      }
      return {
        ...product,
        variants: product.variants.map((v) => serializeVariant(v, includeCost)),
      };
    });
  }

  async createProduct(
    auth: AuthContext,
    input: {
      name: string;
      slug?: string;
      description?: string;
      categoryId?: string | null;
      brandId?: string | null;
      productType: 'SIMPLE' | 'VARIABLE' | 'BUNDLE';
      bundleMode?: 'VIRTUAL_KIT' | 'PHYSICAL_KIT' | null;
      status?: 'ACTIVE' | 'INACTIVE';
      unitOfMeasurement?: string;
      hsnCode?: string;
      gstRateBps?: number;
      attributes?: Record<string, unknown>;
      variants: Array<{
        masterSku: string;
        variantName: string;
        attributes?: Record<string, unknown>;
        mrpPaise: number;
        sellingPricePaise: number;
        weightGrams?: number;
        lengthMm?: number;
        widthMm?: number;
        heightMm?: number;
        reorderLevel?: number;
        safetyStock?: number;
        generateInternalBarcode?: boolean;
      }>;
    },
    correlationId: string,
  ): Promise<Record<string, unknown>> {
    if (input.productType === 'BUNDLE' && !input.bundleMode) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'bundleMode (VIRTUAL_KIT or PHYSICAL_KIT) is required for BUNDLE products',
      });
    }
    if (input.productType !== 'BUNDLE' && input.bundleMode) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'bundleMode is only valid for BUNDLE products',
      });
    }
    if (input.variants.length === 0) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'At least one variant with a unique masterSku is required',
      });
    }
    if ((input.productType === 'SIMPLE' || input.productType === 'BUNDLE') && input.variants.length !== 1) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: `${input.productType} products must have exactly 1 variant`,
      });
    }

    const baseSlug = toSlug(input.slug ?? input.name);
    const includeCost = hasPermission(auth.role, 'inventory:cost:read');

    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      // Ensure unique slug
      const slugCollision = await tx.product.findUnique({
        where: { organizationId_slug: { organizationId: auth.organizationId, slug: baseSlug } },
      });
      const finalSlug = slugCollision ? `${baseSlug}-${randomUUID().slice(0, 6)}` : baseSlug;

      // Check SKU uniqueness
      const skus = input.variants.map((v) => v.masterSku.trim().toUpperCase());
      if (new Set(skus).size !== skus.length) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'Duplicate masterSku values within product variants',
        });
      }
      const existingSkus = await tx.productVariant.findMany({
        where: { organizationId: auth.organizationId, masterSku: { in: skus } },
        select: { masterSku: true },
      });
      if (existingSkus.length > 0) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: `SKU already exists: ${existingSkus.map((s) => s.masterSku).join(', ')}`,
        });
      }

      await this.assertCategoryAndBrandInTx(tx, auth.organizationId, input.categoryId, input.brandId);

      const product = await tx.product.create({
        data: {
          organizationId: auth.organizationId,
          categoryId: input.categoryId ?? null,
          brandId: input.brandId ?? null,
          name: input.name.trim(),
          slug: finalSlug,
          description: input.description?.trim() || null,
          productType: input.productType,
          bundleMode: input.productType === 'BUNDLE' ? input.bundleMode ?? 'VIRTUAL_KIT' : null,
          status: input.status ?? 'ACTIVE',
          unitOfMeasurement: (input.unitOfMeasurement ?? 'PCS').trim().toUpperCase(),
          hsnCode: input.hsnCode?.trim() || null,
          gstRateBps: input.gstRateBps ?? 0,
          attributes: (input.attributes ?? {}) as Prisma.InputJsonValue,
        },
      });

      const createdVariants = [];
      for (const v of input.variants) {
        const normalizedSku = v.masterSku.trim().toUpperCase();
        const variant = await tx.productVariant.create({
          data: {
            organizationId: auth.organizationId,
            productId: product.id,
            masterSku: normalizedSku,
            variantName: v.variantName.trim(),
            attributes: (v.attributes ?? {}) as Prisma.InputJsonValue,
            mrpPaise: BigInt(v.mrpPaise),
            sellingPricePaise: BigInt(v.sellingPricePaise),
            weightGrams: v.weightGrams ?? null,
            lengthMm: v.lengthMm ?? null,
            widthMm: v.widthMm ?? null,
            heightMm: v.heightMm ?? null,
            reorderLevel: v.reorderLevel ?? 0,
            safetyStock: v.safetyStock ?? 0,
            status: input.status ?? 'ACTIVE',
          },
        });

        if (v.generateInternalBarcode) {
          const code = generateInternalCode128(normalizedSku);
          await tx.productBarcode.create({
            data: {
              organizationId: auth.organizationId,
              variantId: variant.id,
              barcodeValue: code,
              barcodeType: 'INTERNAL_CODE128',
              isInternal: true,
              isPrimary: true,
              allowShared: false,
            },
          });
        }

        createdVariants.push(serializeVariant(variant, includeCost));
      }

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'PRODUCT_CREATED',
          resourceType: 'product',
          resourceId: product.id,
          correlationId,
          metadata: { productType: product.productType, skus },
        },
      });

      return { ...product, variants: createdVariants };
    });
  }

  async updateProduct(
    auth: AuthContext,
    productId: string,
    input: {
      name?: string;
      description?: string | null;
      categoryId?: string | null;
      brandId?: string | null;
      status?: 'ACTIVE' | 'INACTIVE';
      unitOfMeasurement?: string;
      hsnCode?: string | null;
      gstRateBps?: number;
      attributes?: Record<string, unknown>;
    },
    correlationId: string,
  ): Promise<unknown> {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const existing = await tx.product.findFirst({
        where: { id: productId, organizationId: auth.organizationId },
      });
      if (!existing) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Product not found' });
      }
      if (existing.status === 'ARCHIVED') {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: 'Archived products cannot be edited directly',
        });
      }

      await this.assertCategoryAndBrandInTx(tx, auth.organizationId, input.categoryId, input.brandId);

      const updated = await tx.product.update({
        where: { id: productId },
        data: {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
          ...(input.brandId !== undefined ? { brandId: input.brandId } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.unitOfMeasurement !== undefined
            ? { unitOfMeasurement: input.unitOfMeasurement.trim().toUpperCase() }
            : {}),
          ...(input.hsnCode !== undefined ? { hsnCode: input.hsnCode } : {}),
          ...(input.gstRateBps !== undefined ? { gstRateBps: input.gstRateBps } : {}),
          ...(input.attributes !== undefined
            ? { attributes: input.attributes as Prisma.InputJsonValue }
            : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'PRODUCT_UPDATED',
          resourceType: 'product',
          resourceId: productId,
          correlationId,
          metadata: { status: updated.status },
        },
      });

      return updated;
    });
  }

  async archiveProduct(auth: AuthContext, productId: string, correlationId: string): Promise<unknown> {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const existing = await tx.product.findFirst({
        where: { id: productId, organizationId: auth.organizationId },
      });
      if (!existing) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Product not found' });
      }
      const now = new Date();

      const updated = await tx.product.update({
        where: { id: productId },
        data: { status: 'ARCHIVED', archivedAt: now },
      });
      await tx.productVariant.updateMany({
        where: { organizationId: auth.organizationId, productId },
        data: { status: 'ARCHIVED', archivedAt: now },
      });
      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'PRODUCT_ARCHIVED',
          resourceType: 'product',
          resourceId: productId,
          correlationId,
        },
      });
      return updated;
    });
  }

  async deleteProduct(auth: AuthContext, productId: string, correlationId: string) {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const product = await tx.product.findFirst({
        where: { id: productId, organizationId: auth.organizationId },
        include: {
          variants: { select: { id: true } },
          images: { select: { storageKey: true } },
        },
      });
      if (!product) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Product not found' });
      }
      const variantIds = product.variants.map((v) => v.id);
      if (variantIds.length > 0) {
        const [movementCount, bundleRefCount, transferCount] = await Promise.all([
          tx.inventoryMovement.count({
            where: { organizationId: auth.organizationId, variantId: { in: variantIds } },
          }),
          tx.bundleComponent.count({
            where: { organizationId: auth.organizationId, componentVariantId: { in: variantIds } },
          }),
          tx.stockTransferItem.count({
            where: { organizationId: auth.organizationId, variantId: { in: variantIds } },
          }),
        ]);
        if (movementCount > 0 || bundleRefCount > 0 || transferCount > 0) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.REFERENCED_RECORD_PROTECTED,
            message: 'Cannot delete product referenced by inventory movements, bundles, or transfers; archive it instead',
          });
        }
      }

      await tx.product.delete({ where: { id: productId } });
      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'PRODUCT_DELETED',
          resourceType: 'product',
          resourceId: productId,
          correlationId,
        },
      });

      // Best-effort cleanup of orphan image files after successful DB deletion
      const imageRootPrefix = IMAGE_STORAGE_ROOT.endsWith(path.sep)
        ? IMAGE_STORAGE_ROOT
        : `${IMAGE_STORAGE_ROOT}${path.sep}`;
      for (const img of product.images) {
        const resolved = path.resolve(IMAGE_STORAGE_ROOT, img.storageKey);
        if (resolved.startsWith(imageRootPrefix)) {
          await fs.unlink(resolved).catch(() => undefined);
        }
      }
      return { deleted: true, id: productId };
    });
  }

  async createVariant(
    auth: AuthContext,
    productId: string,
    input: {
      masterSku: string;
      variantName: string;
      attributes?: Record<string, unknown>;
      mrpPaise: number;
      sellingPricePaise: number;
      weightGrams?: number;
      lengthMm?: number;
      widthMm?: number;
      heightMm?: number;
      reorderLevel?: number;
      safetyStock?: number;
    },
  ): Promise<Record<string, unknown>> {
    const includeCost = hasPermission(auth.role, 'inventory:cost:read');
    const normalizedSku = input.masterSku.trim().toUpperCase();
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const product = await tx.product.findFirst({
        where: { id: productId, organizationId: auth.organizationId },
      });
      if (!product) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Product not found' });
      }
      if (product.productType !== 'VARIABLE') {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'Additional variants can only be added to VARIABLE products',
        });
      }
      const dup = await tx.productVariant.findUnique({
        where: { organizationId_masterSku: { organizationId: auth.organizationId, masterSku: normalizedSku } },
      });
      if (dup) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: `SKU '${normalizedSku}' already exists`,
        });
      }
      const created = await tx.productVariant.create({
        data: {
          organizationId: auth.organizationId,
          productId,
          masterSku: normalizedSku,
          variantName: input.variantName.trim(),
          attributes: (input.attributes ?? {}) as Prisma.InputJsonValue,
          mrpPaise: BigInt(input.mrpPaise),
          sellingPricePaise: BigInt(input.sellingPricePaise),
          weightGrams: input.weightGrams ?? null,
          lengthMm: input.lengthMm ?? null,
          widthMm: input.widthMm ?? null,
          heightMm: input.heightMm ?? null,
          reorderLevel: input.reorderLevel ?? 0,
          safetyStock: input.safetyStock ?? 0,
        },
      });
      return serializeVariant(created, includeCost);
    });
  }

  async updateVariant(
    auth: AuthContext,
    variantId: string,
    input: {
      variantName?: string;
      attributes?: Record<string, unknown>;
      mrpPaise?: number;
      sellingPricePaise?: number;
      weightGrams?: number | null;
      lengthMm?: number | null;
      widthMm?: number | null;
      heightMm?: number | null;
      reorderLevel?: number;
      safetyStock?: number;
      status?: 'ACTIVE' | 'INACTIVE';
    },
  ): Promise<Record<string, unknown>> {
    const includeCost = hasPermission(auth.role, 'inventory:cost:read');
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const variant = await tx.productVariant.findFirst({
        where: { id: variantId, organizationId: auth.organizationId },
      });
      if (!variant) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Variant not found' });
      }
      const updated = await tx.productVariant.update({
        where: { id: variantId },
        data: {
          ...(input.variantName !== undefined ? { variantName: input.variantName.trim() } : {}),
          ...(input.attributes !== undefined ? { attributes: input.attributes as Prisma.InputJsonValue } : {}),
          ...(input.mrpPaise !== undefined ? { mrpPaise: BigInt(input.mrpPaise) } : {}),
          ...(input.sellingPricePaise !== undefined ? { sellingPricePaise: BigInt(input.sellingPricePaise) } : {}),
          ...(input.weightGrams !== undefined ? { weightGrams: input.weightGrams } : {}),
          ...(input.lengthMm !== undefined ? { lengthMm: input.lengthMm } : {}),
          ...(input.widthMm !== undefined ? { widthMm: input.widthMm } : {}),
          ...(input.heightMm !== undefined ? { heightMm: input.heightMm } : {}),
          ...(input.reorderLevel !== undefined ? { reorderLevel: input.reorderLevel } : {}),
          ...(input.safetyStock !== undefined ? { safetyStock: input.safetyStock } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
        },
      });
      return serializeVariant(updated, includeCost);
    });
  }

  async deleteVariant(auth: AuthContext, variantId: string) {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const [movementCount, bundleRefCount, transferCount] = await Promise.all([
        tx.inventoryMovement.count({ where: { organizationId: auth.organizationId, variantId } }),
        tx.bundleComponent.count({ where: { organizationId: auth.organizationId, componentVariantId: variantId } }),
        tx.stockTransferItem.count({ where: { organizationId: auth.organizationId, variantId } }),
      ]);
      if (movementCount > 0 || bundleRefCount > 0 || transferCount > 0) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.REFERENCED_RECORD_PROTECTED,
          message: 'Cannot delete variant referenced by historical movements, bundles, or transfers',
        });
      }
      await tx.productVariant.deleteMany({ where: { id: variantId, organizationId: auth.organizationId } });
      return { deleted: true, id: variantId };
    });
  }

  // --- Barcodes ---
  async assignBarcode(
    auth: AuthContext,
    variantId: string,
    input: {
      barcodeType: BarcodeTypeCode;
      barcodeValue?: string;
      generateInternal?: boolean;
      isPrimary?: boolean;
      allowShared?: boolean;
    },
  ): Promise<unknown> {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const variant = await tx.productVariant.findFirst({
        where: { id: variantId, organizationId: auth.organizationId },
      });
      if (!variant) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Variant not found' });
      }

      const isInternal = input.generateInternal === true || input.barcodeType === 'INTERNAL_CODE128';
      const barcodeValue = input.generateInternal
        ? generateInternalCode128(variant.masterSku, input.barcodeValue)
        : (input.barcodeValue ?? '').trim();

      const validation = validateBarcodeByType(input.barcodeType, barcodeValue);
      if (!validation.valid) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: validation.reason ?? 'Invalid barcode',
        });
      }

      if (isInternal && input.allowShared) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'Internal barcodes cannot be marked shared',
        });
      }

      // Check non-shared uniqueness
      const conflicts = await tx.productBarcode.findMany({
        where: { organizationId: auth.organizationId, barcodeValue },
      });
      if (!input.allowShared && conflicts.length > 0) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: `Barcode '${barcodeValue}' is already assigned; enable allowShared only for shared manufacturer barcodes`,
        });
      }
      if (input.allowShared && conflicts.some((c) => !c.allowShared)) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: `Barcode '${barcodeValue}' is registered as a unique non-shared barcode`,
        });
      }

      if (input.isPrimary) {
        await tx.productBarcode.updateMany({
          where: { organizationId: auth.organizationId, variantId, isPrimary: true },
          data: { isPrimary: false },
        });
      }

      return tx.productBarcode.create({
        data: {
          organizationId: auth.organizationId,
          variantId,
          barcodeValue,
          barcodeType: input.barcodeType,
          isInternal,
          isPrimary: input.isPrimary ?? false,
          allowShared: Boolean(input.allowShared),
        },
      });
    });
  }

  async searchBarcodes(auth: AuthContext, q: string): Promise<{ matches: unknown[]; isAmbiguous: boolean }> {
    const term = q.trim();
    if (!term) return { matches: [], isAmbiguous: false };
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const barcodeHits = await tx.productBarcode.findMany({
        where: {
          organizationId: auth.organizationId,
          barcodeValue: { equals: term, mode: 'insensitive' },
        },
        include: {
          variant: {
            include: { product: { select: { id: true, name: true, status: true } } },
          },
        },
      });

      return {
        matches: barcodeHits.map((b) => ({
          barcodeId: b.id,
          barcodeValue: b.barcodeValue,
          barcodeType: b.barcodeType,
          isInternal: b.isInternal,
          allowShared: b.allowShared,
          variantId: b.variant.id,
          masterSku: b.variant.masterSku,
          variantName: b.variant.variantName,
          productId: b.variant.product.id,
          productName: b.variant.product.name,
        })),
        isAmbiguous: barcodeHits.length > 1,
      };
    });
  }

  async renderBarcodeSvg(
    auth: AuthContext,
    barcodeId: string,
    opts: { widthMm?: number; heightMm?: number; includeText?: boolean },
  ): Promise<string> {
    const barcode = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.productBarcode.findFirst({
        where: { id: barcodeId, organizationId: auth.organizationId },
      }),
    );
    if (!barcode) {
      throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Barcode not found' });
    }

    const bcidMap: Record<BarcodeTypeCode, string> = {
      INTERNAL_CODE128: 'code128',
      MANUFACTURER_CODE128: 'code128',
      EAN13: 'ean13',
      UPC_A: 'upca',
    };

    const parsedHeight = opts.heightMm !== undefined && Number.isFinite(opts.heightMm) ? opts.heightMm : 18;
    const heightMm = Math.min(80, Math.max(8, parsedHeight));
    const svg = bwipjs.toSVG({
      bcid: bcidMap[barcode.barcodeType],
      text: barcode.barcodeValue,
      scale: 2,
      height: heightMm,
      includetext: opts.includeText ?? true,
      textxalign: 'center',
    });
    return svg;
  }

  // --- Bundles ---
  async setBundleComponents(
    auth: AuthContext,
    bundleVariantId: string,
    components: Array<{ componentVariantId: string; quantity: number }>,
  ): Promise<unknown[]> {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      // Serialize concurrent bundle graph edits within the organization
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${auth.organizationId}:bundle`}))`;

      const bundleVariant = await tx.productVariant.findFirst({
        where: { id: bundleVariantId, organizationId: auth.organizationId },
        include: { product: true },
      });
      if (!bundleVariant || bundleVariant.product.productType !== 'BUNDLE') {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'Target variant must belong to a BUNDLE product',
        });
      }

      if (components.some((c) => c.componentVariantId === bundleVariantId)) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.CIRCULAR_BUNDLE,
          message: 'Bundle cannot contain itself as a component',
        });
      }

      const compIds = components.map((c) => c.componentVariantId);
      const compVariants = await tx.productVariant.findMany({
        where: { organizationId: auth.organizationId, id: { in: compIds } },
        include: { product: { select: { productType: true } } },
      });
      if (compVariants.length !== new Set(compIds).size) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'One or more component variants not found in organization',
        });
      }
      if (compVariants.some((cv) => cv.product.productType === 'BUNDLE')) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.CIRCULAR_BUNDLE,
          message: 'Nested bundles are not supported; components must be SIMPLE or VARIABLE variants',
        });
      }

      // Check transitive circularity using all existing bundle_components in org
      const allEdges = await tx.bundleComponent.findMany({
        where: { organizationId: auth.organizationId, bundleVariantId: { not: bundleVariantId } },
        select: { bundleVariantId: true, componentVariantId: true },
      });
      const graph = new Map<string, string[]>();
      for (const edge of allEdges) {
        const list = graph.get(edge.bundleVariantId) ?? [];
        list.push(edge.componentVariantId);
        graph.set(edge.bundleVariantId, list);
      }
      graph.set(bundleVariantId, compIds);

      // BFS from each direct component: if we can reach bundleVariantId, it's circular
      const visited = new Set<string>();
      const queue = [...compIds];
      while (queue.length > 0) {
        const current = queue.shift();
        if (!current) continue;
        if (current === bundleVariantId) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.CIRCULAR_BUNDLE,
            message: 'Circular bundle definition detected',
          });
        }
        if (visited.has(current)) continue;
        visited.add(current);
        for (const next of graph.get(current) ?? []) {
          queue.push(next);
        }
      }

      await tx.bundleComponent.deleteMany({
        where: { organizationId: auth.organizationId, bundleVariantId },
      });
      if (components.length > 0) {
        await tx.bundleComponent.createMany({
          data: components.map((c) => ({
            organizationId: auth.organizationId,
            bundleVariantId,
            componentVariantId: c.componentVariantId,
            quantity: c.quantity,
          })),
        });
      }

      return tx.bundleComponent.findMany({
        where: { organizationId: auth.organizationId, bundleVariantId },
        include: { componentVariant: { select: { id: true, masterSku: true, variantName: true } } },
      });
    });
  }

  async getBundleAvailability(auth: AuthContext, bundleVariantId: string, locationId?: string): Promise<unknown> {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      if (locationId) {
        await this.locationsService.assertLocationAccess(tx, auth, locationId);
      }
      const allowedLocs = await this.locationsService.getAuthorizedLocationIds(tx, auth);

      const bundleVariant = await tx.productVariant.findFirst({
        where: { id: bundleVariantId, organizationId: auth.organizationId },
        include: {
          product: true,
          bundleComponents: {
            include: {
              componentVariant: {
                select: { id: true, masterSku: true, variantName: true, safetyStock: true },
              },
            },
          },
        },
      });
      if (!bundleVariant || bundleVariant.product.productType !== 'BUNDLE') {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Bundle variant not found' });
      }

      if (bundleVariant.product.bundleMode === 'PHYSICAL_KIT') {
        const balances = await tx.inventoryBalance.findMany({
          where: {
            organizationId: auth.organizationId,
            variantId: bundleVariantId,
            ...(locationId ? { locationId } : allowedLocs ? { locationId: { in: Array.from(allowedLocs) } } : {}),
          },
        });
        const totalPhysical = balances.reduce((s, b) => s + b.physicalQty, 0);
        const totalReserved = balances.reduce((s, b) => s + b.reservedQty, 0);
        const totalDamaged = balances.reduce((s, b) => s + b.damagedQty, 0);
        const totalInTransit = balances.reduce((s, b) => s + b.inTransitQty, 0);
        return {
          bundleMode: 'PHYSICAL_KIT',
          availableQty: computeAvailability({
            physicalQty: totalPhysical,
            reservedQty: totalReserved,
            damagedQty: totalDamaged,
            inTransitQty: totalInTransit,
            safetyStock: bundleVariant.safetyStock,
          }).availableToSellQty,
          components: bundleVariant.bundleComponents,
        };
      }

      // VIRTUAL_KIT: compute per-location fulfillable kits (components must co-locate at the same warehouse/store)
      const compIds = bundleVariant.bundleComponents.map((c) => c.componentVariantId);
      const allBalances = await tx.inventoryBalance.findMany({
        where: {
          organizationId: auth.organizationId,
          variantId: { in: compIds },
          ...(locationId ? { locationId } : allowedLocs ? { locationId: { in: Array.from(allowedLocs) } } : {}),
        },
      });

      const byLocAndVar = new Map<string, { physical: number; reserved: number; damaged: number; inTransit: number }>();
      const locIds = new Set<string>();
      for (const b of allBalances) {
        locIds.add(b.locationId);
        const key = `${b.locationId}:${b.variantId}`;
        const prev = byLocAndVar.get(key) ?? { physical: 0, reserved: 0, damaged: 0, inTransit: 0 };
        prev.physical += b.physicalQty;
        prev.reserved += b.reservedQty;
        prev.damaged += b.damagedQty;
        prev.inTransit += b.inTransitQty;
        byLocAndVar.set(key, prev);
      }

      const byLocation: Array<{ locationId: string; fulfillableQty: number }> = [];
      let immediatelyFulfillableQty = 0;
      for (const locId of locIds) {
        const locAvail = computeVirtualBundleAvailability(
          bundleVariant.bundleComponents.map((comp) => {
            const agg = byLocAndVar.get(`${locId}:${comp.componentVariantId}`) ?? {
              physical: 0,
              reserved: 0,
              damaged: 0,
              inTransit: 0,
            };
            return {
              requiredQty: comp.quantity,
              componentAvailableQty: computeAvailability({
                physicalQty: agg.physical,
                reservedQty: agg.reserved,
                damagedQty: agg.damaged,
                inTransitQty: agg.inTransit,
                safetyStock: comp.componentVariant.safetyStock,
              }).availableToSellQty,
            };
          }),
        );
        byLocation.push({ locationId: locId, fulfillableQty: locAvail });
        immediatelyFulfillableQty += locAvail;
      }

      const compDetails = bundleVariant.bundleComponents.map((comp) => {
        const balances = allBalances.filter((b) => b.variantId === comp.componentVariantId);
        const physicalQty = balances.reduce((s, b) => s + b.physicalQty, 0);
        const reservedQty = balances.reduce((s, b) => s + b.reservedQty, 0);
        const damagedQty = balances.reduce((s, b) => s + b.damagedQty, 0);
        const inTransitQty = balances.reduce((s, b) => s + b.inTransitQty, 0);
        const avail = computeAvailability({
          physicalQty,
          reservedQty,
          damagedQty,
          inTransitQty,
          safetyStock: comp.componentVariant.safetyStock,
        }).availableToSellQty;
        return {
          componentVariantId: comp.componentVariantId,
          masterSku: comp.componentVariant.masterSku,
          variantName: comp.componentVariant.variantName,
          requiredQty: comp.quantity,
          componentAvailableQty: avail,
        };
      });

      return {
        bundleMode: 'VIRTUAL_KIT',
        availableQty: immediatelyFulfillableQty,
        immediatelyFulfillableQty,
        orgWideTheoreticalQty: computeVirtualBundleAvailability(compDetails),
        byLocation,
        components: compDetails,
      };
    });
  }

  // --- Product Images (Private Storage + Magic-Byte Validation) ---
  async uploadProductImage(
    auth: AuthContext,
    productId: string,
    input: { fileName: string; base64Data: string; altText?: string; isPrimary?: boolean; variantId?: string },
  ) {
    const cleanBase64 = input.base64Data.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Image must be between 1 byte and 5 MB',
      });
    }

    const kind = detectMagicKind(buffer);
    if (kind !== 'png' && kind !== 'jpeg' && kind !== 'webp') {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid image signature; only PNG, JPEG, and WebP are permitted',
      });
    }

    const mimeMap = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' } as const;
    const ext = kind === 'jpeg' ? 'jpg' : kind;
    const imageId = randomUUID();
    const orgDir = path.join(IMAGE_STORAGE_ROOT, auth.organizationId);
    const storageKey = `${auth.organizationId}/${imageId}.${ext}`;
    const fullPath = path.join(IMAGE_STORAGE_ROOT, storageKey);

    await fs.mkdir(orgDir, { recursive: true });
    await fs.writeFile(fullPath, buffer);

    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const product = await tx.product.findFirst({
          where: { id: productId, organizationId: auth.organizationId },
        });
        if (!product) {
          throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Product not found' });
        }
        if (input.isPrimary) {
          await tx.productImage.updateMany({
            where: { organizationId: auth.organizationId, productId, isPrimary: true },
            data: { isPrimary: false },
          });
        }
        const created = await tx.productImage.create({
          data: {
            id: imageId,
            organizationId: auth.organizationId,
            productId,
            variantId: input.variantId ?? null,
            storageKey,
            fileName: path.basename(input.fileName).slice(0, 255) || `image.${ext}`,
            mimeType: mimeMap[kind],
            sizeBytes: buffer.length,
            altText: input.altText?.trim() || null,
            isPrimary: input.isPrimary ?? false,
          },
        });
        return {
          id: created.id,
          productId: created.productId,
          fileName: created.fileName,
          mimeType: created.mimeType,
          sizeBytes: created.sizeBytes,
          isPrimary: created.isPrimary,
        };
      });
    } catch (err) {
      await fs.unlink(fullPath).catch(() => undefined);
      throw err;
    }
  }

  private async assertCategoryAndBrandInTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
    categoryId?: string | null,
    brandId?: string | null,
  ): Promise<void> {
    if (categoryId) {
      const cat = await tx.category.findFirst({
        where: { id: categoryId, organizationId },
        select: { id: true },
      });
      if (!cat) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Category not found' });
      }
    }
    if (brandId) {
      const brand = await tx.brand.findFirst({
        where: { id: brandId, organizationId },
        select: { id: true },
      });
      if (!brand) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Brand not found' });
      }
    }
  }

  async getProductImageBinary(auth: AuthContext, imageId: string) {
    const img = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.productImage.findFirst({
        where: { id: imageId, organizationId: auth.organizationId },
      }),
    );
    if (!img) {
      throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Image not found' });
    }
    const imageRootPrefix = IMAGE_STORAGE_ROOT.endsWith(path.sep)
      ? IMAGE_STORAGE_ROOT
      : `${IMAGE_STORAGE_ROOT}${path.sep}`;
    const resolved = path.resolve(IMAGE_STORAGE_ROOT, img.storageKey);
    if (!resolved.startsWith(imageRootPrefix)) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid storage key' });
    }
    const data = await fs.readFile(resolved);
    return { data, mimeType: img.mimeType, fileName: img.fileName };
  }
}
