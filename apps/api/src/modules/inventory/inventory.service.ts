import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DomainError,
  Prisma,
  computeIdempotencyHash,
  executeStockMutationInTx,
  matchesInventoryIdempotencyHash,
} from '@sidomni/database';
import {
  API_ERROR_CODES,
  computeAvailability,
  computeOutgoingCost,
  computeWeightedAverageCost,
  formatScaledDecimal,
  hasPermission,
  parseScaledDecimal,
  roundHalfUpFromScaled,
} from '@sidomni/shared';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthContext } from '../../security/auth.guard';
import { LocationsService } from '../locations/locations.service';

export type StockMutationType =
  | 'OPENING_STOCK'
  | 'STOCK_RECEIPT'
  | 'STOCK_ISSUE'
  | 'POSITIVE_ADJUSTMENT'
  | 'NEGATIVE_ADJUSTMENT'
  | 'DAMAGE_MARK'
  | 'DAMAGE_RECOVER'
  | 'RESERVE'
  | 'RELEASE';

interface LockedBalanceRow {
  id: string;
  physical_qty: number;
  reserved_qty: number;
  damaged_qty: number;
  in_transit_qty: number;
  avg_cost_paise: bigint;
  avg_cost_exact: Prisma.Decimal;
  total_value_paise: bigint;
}

interface LockedTransferRow {
  id: string;
  transfer_number: string;
  source_location_id: string;
  destination_location_id: string;
  status: string;
}

interface LockedMovementRow {
  id: string;
  variant_id: string;
  location_id: string;
  bin_id: string | null;
  related_location_id: string | null;
  movement_type: string;
  quantity_delta: number;
  reserved_delta: number;
  damaged_delta: number;
  in_transit_delta: number;
  unit_cost_exact: Prisma.Decimal;
  unit_cost_paise: bigint;
  total_cost_paise: bigint;
  idempotency_operation: string | null;
  idempotency_hash: string | null;
}

function safePaiseOut(val: bigint): number | string {
  if (val >= BigInt(Number.MIN_SAFE_INTEGER) && val <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(val);
  }
  return val.toString();
}

function isRetryablePgError(err: unknown): boolean {
  const code = (err as { code?: string; meta?: { code?: string } } | null)?.code ??
    (err as { meta?: { code?: string } } | null)?.meta?.code;
  return code === '40001' || code === '40P01';
}

function serializeBalance(
  b: {
    id: string;
    variantId: string;
    locationId: string;
    binId: string | null;
    physicalQty: number;
    reservedQty: number;
    damagedQty: number;
    inTransitQty: number;
    avgCostPaise: bigint;
    avgCostExact: Prisma.Decimal;
    totalValuePaise: bigint;
    updatedAt: Date;
    variant?: {
      masterSku: string;
      variantName: string;
      safetyStock: number;
      reorderLevel: number;
      product?: { id: string; name: string };
    };
    location?: { id: string; code: string; name: string; locationType: string };
    bin?: { id: string; code: string; name: string } | null;
  },
  includeCost: boolean,
) {
  const safetyStock = b.variant?.safetyStock ?? 0;
  const avail = computeAvailability({
    physicalQty: b.physicalQty,
    reservedQty: b.reservedQty,
    damagedQty: b.damagedQty,
    inTransitQty: b.inTransitQty,
    safetyStock,
  });

  const base = {
    id: b.id,
    variantId: b.variantId,
    locationId: b.locationId,
    binId: b.binId,
    ...avail,
    updatedAt: b.updatedAt,
    ...(b.variant ? { variant: b.variant } : {}),
    ...(b.location ? { location: b.location } : {}),
    ...(b.bin !== undefined ? { bin: b.bin } : {}),
  };

  if (includeCost) {
    return {
      ...base,
      avgCostPaise: safePaiseOut(b.avgCostPaise),
      avgCostExact: b.avgCostExact.toString(),
      totalValuePaise: safePaiseOut(b.totalValuePaise),
    };
  }
  return base;
}

function serializeMovement<
  T extends {
    unitCostExact: Prisma.Decimal;
    unitCostPaise: bigint;
    totalCostPaise: bigint;
  },
>(m: T, includeCost: boolean) {
  if (includeCost) {
    return {
      ...m,
      unitCostExact: m.unitCostExact.toString(),
      unitCostPaise: safePaiseOut(m.unitCostPaise),
      totalCostPaise: safePaiseOut(m.totalCostPaise),
    };
  }
  const rest = { ...m } as Record<string, unknown>;
  delete rest.unitCostExact;
  delete rest.unitCostPaise;
  delete rest.totalCostPaise;
  return rest;
}

function serializeTransfer<
  T extends {
    items: Array<{
      id: string;
      variantId: string;
      quantity: number;
      unitCostExact: Prisma.Decimal;
      totalCostPaise: bigint;
    }>;
  },
>(t: T, includeCost: boolean) {
  return {
    ...t,
    items: t.items.map((it) => ({
      ...it,
      unitCostExact: includeCost ? it.unitCostExact.toString() : undefined,
      totalCostPaise: includeCost ? safePaiseOut(it.totalCostPaise) : undefined,
    })),
  };
}

function mapDomainError(err: unknown): never {
  if (err instanceof DomainError) {
    if (err.statusCode === 400) throw new BadRequestException({ errorCode: err.errorCode, message: err.message });
    if (err.statusCode === 403) throw new ForbiddenException({ errorCode: err.errorCode, message: err.message });
    if (err.statusCode === 404) throw new NotFoundException({ errorCode: err.errorCode, message: err.message });
    throw new ConflictException({ errorCode: err.errorCode, message: err.message });
  }
  throw err;
}

@Injectable()
export class InventoryService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(LocationsService) private readonly locationsService: LocationsService,
  ) {}

  private async runWithRetry<T>(
    organizationId: string,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    let attempt = 0;
    for (;;) {
      try {
        return await this.prisma.runInTenant(organizationId, fn);
      } catch (err) {
        attempt++;
        if (attempt < 3 && isRetryablePgError(err)) {
          continue;
        }
        throw err;
      }
    }
  }

  /**
   * Ensures a balance row exists and acquires an exclusive PostgreSQL row lock (FOR UPDATE).
   */
  async lockOrCreateBalance(
    tx: Prisma.TransactionClient,
    organizationId: string,
    variantId: string,
    locationId: string,
    binId: string | null,
  ): Promise<LockedBalanceRow> {
    await tx.$executeRaw`
      INSERT INTO public.inventory_balances (
        organization_id, variant_id, location_id, bin_id,
        physical_qty, reserved_qty, damaged_qty, in_transit_qty,
        avg_cost_paise, avg_cost_exact, total_value_paise
      )
      VALUES (${organizationId}::uuid, ${variantId}::uuid, ${locationId}::uuid, ${binId}::uuid, 0, 0, 0, 0, 0, 0, 0)
      ON CONFLICT ("organization_id", "variant_id", "location_id", "bin_id") DO NOTHING
    `;

    const rows = await tx.$queryRaw<LockedBalanceRow[]>`
      SELECT id, physical_qty, reserved_qty, damaged_qty, in_transit_qty,
             avg_cost_paise, avg_cost_exact, total_value_paise
      FROM public.inventory_balances
      WHERE organization_id = ${organizationId}::uuid
        AND variant_id = ${variantId}::uuid
        AND location_id = ${locationId}::uuid
        AND bin_id IS NOT DISTINCT FROM ${binId}::uuid
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) {
      throw new Error('Failed to lock inventory balance row');
    }
    return row;
  }

  async listBalances(
    auth: AuthContext,
    query: {
      page: number;
      limit: number;
      locationId?: string;
      variantId?: string;
      q?: string;
      lowStockOnly?: boolean;
    },
  ): Promise<{
    data: Array<ReturnType<typeof serializeBalance>>;
    meta: { page: number; limit: number; total: number; totalPages: number };
    summary: {
      totalPhysicalQty: number;
      totalAvailableToSellQty: number;
      totalInTransitQty: number;
      totalValuePaise: string | null;
    };
  }> {
    if (!hasPermission(auth.role, 'inventory:read')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires inventory:read permission',
      });
    }
    const includeCost = hasPermission(auth.role, 'inventory:cost:read');
    const offset = (query.page - 1) * query.limit;
    const search = query.q?.trim() ? `%${query.q.trim()}%` : null;

    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      if (query.locationId) {
        await this.locationsService.assertLocationAccess(tx, auth, query.locationId);
      }
      const allowedLocs = await this.locationsService.getAuthorizedLocationIds(tx, auth);
      const allowedArray = allowedLocs ? Array.from(allowedLocs) : null;

      // Filter in SQL BEFORE LIMIT/OFFSET so lowStockOnly, total, totalPages, and summary are exact
      const filterSql = Prisma.sql`
        FROM public.inventory_balances b
        INNER JOIN public.product_variants v ON v.id = b.variant_id AND v.organization_id = b.organization_id
        INNER JOIN public.products p ON p.id = v.product_id AND p.organization_id = v.organization_id
        INNER JOIN public.locations l ON l.id = b.location_id AND l.organization_id = b.organization_id
        WHERE b.organization_id = ${auth.organizationId}::uuid
          ${query.locationId ? Prisma.sql`AND b.location_id = ${query.locationId}::uuid` : Prisma.empty}
          ${!query.locationId && allowedArray ? Prisma.sql`AND b.location_id = ANY(${allowedArray}::uuid[])` : Prisma.empty}
          ${query.variantId ? Prisma.sql`AND b.variant_id = ${query.variantId}::uuid` : Prisma.empty}
          ${search ? Prisma.sql`AND (v.master_sku ILIKE ${search} OR v.variant_name ILIKE ${search} OR p.name ILIKE ${search})` : Prisma.empty}
          ${query.lowStockOnly ? Prisma.sql`AND GREATEST(0, b.physical_qty - b.reserved_qty - b.damaged_qty - v.safety_stock) <= v.reorder_level` : Prisma.empty}
      `;

      const [countRows, summaryRows, idRows] = await Promise.all([
        tx.$queryRaw<Array<{ cnt: bigint }>>`SELECT COUNT(*) AS cnt ${filterSql}`,
        tx.$queryRaw<
          Array<{
            sum_physical: bigint;
            sum_ats: bigint;
            sum_transit: bigint;
            sum_value: bigint;
          }>
        >`
          SELECT
            COALESCE(SUM(b.physical_qty), 0) AS sum_physical,
            COALESCE(SUM(GREATEST(0, b.physical_qty - b.reserved_qty - b.damaged_qty - v.safety_stock)), 0) AS sum_ats,
            COALESCE(SUM(b.in_transit_qty), 0) AS sum_transit,
            COALESCE(SUM(b.total_value_paise), 0) AS sum_value
          ${filterSql}
        `,
        tx.$queryRaw<Array<{ id: string }>>`
          SELECT b.id
          ${filterSql}
          ORDER BY b.updated_at DESC, v.master_sku ASC, b.id ASC
          LIMIT ${query.limit} OFFSET ${offset}
        `,
      ]);

      const total = Number(countRows[0]?.cnt ?? 0n);
      const ids = idRows.map((r) => r.id);
      const items =
        ids.length === 0
          ? []
          : await tx.inventoryBalance.findMany({
              where: { id: { in: ids }, organizationId: auth.organizationId },
              include: {
                variant: {
                  select: {
                    masterSku: true,
                    variantName: true,
                    safetyStock: true,
                    reorderLevel: true,
                    product: { select: { id: true, name: true } },
                  },
                },
                location: { select: { id: true, code: true, name: true, locationType: true } },
                bin: { select: { id: true, code: true, name: true } },
              },
            });

      const byId = new Map(items.map((it) => [it.id, it]));
      const ordered = ids.map((id) => byId.get(id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
      const sumRow = summaryRows[0];

      return {
        data: ordered.map((b) => serializeBalance(b, includeCost)),
        meta: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
        summary: {
          totalPhysicalQty: Number(sumRow?.sum_physical ?? 0n),
          totalAvailableToSellQty: Number(sumRow?.sum_ats ?? 0n),
          totalInTransitQty: Number(sumRow?.sum_transit ?? 0n),
          totalValuePaise: includeCost ? String(sumRow?.sum_value ?? 0n) : null,
        },
      };
    });
  }

  async listMovements(
    auth: AuthContext,
    query: { page: number; limit: number; variantId?: string; locationId?: string; movementType?: string },
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'inventory:read')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires inventory:read permission',
      });
    }
    const includeCost = hasPermission(auth.role, 'inventory:cost:read');
    const skip = (query.page - 1) * query.limit;

    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      if (query.locationId) {
        await this.locationsService.assertLocationAccess(tx, auth, query.locationId);
      }
      const allowedLocs = await this.locationsService.getAuthorizedLocationIds(tx, auth);

      const where: Prisma.InventoryMovementWhereInput = {
        organizationId: auth.organizationId,
        ...(query.variantId ? { variantId: query.variantId } : {}),
        ...(query.locationId
          ? { locationId: query.locationId }
          : allowedLocs
            ? { locationId: { in: Array.from(allowedLocs) } }
            : {}),
        ...(query.movementType
          ? { movementType: query.movementType as Prisma.EnumInventoryMovementTypeFilter }
          : {}),
      };

      const [items, total] = await Promise.all([
        tx.inventoryMovement.findMany({
          where,
          skip,
          take: query.limit,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          include: {
            variant: { select: { id: true, masterSku: true, variantName: true } },
            location: { select: { id: true, code: true, name: true } },
            relatedLocation: { select: { id: true, code: true, name: true } },
          },
        }),
        tx.inventoryMovement.count({ where }),
      ]);

      return {
        data: items.map((m) => serializeMovement(m, includeCost)),
        meta: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
      };
    });
  }

  /**
   * Central atomic stock mutation entrypoint — delegates to shared @sidomni/database executeStockMutationInTx.
   */
  async mutateStock(
    auth: AuthContext,
    input: {
      variantId: string;
      locationId: string;
      binId?: string | null;
      movementType: StockMutationType;
      quantity: number;
      unitCostPaise?: number;
      reason: string;
      referenceType?: string;
      referenceId?: string;
      idempotencyKey: string;
    },
    correlationId: string,
  ): Promise<{ idempotentReplay: boolean; movement: unknown }> {
    const includeCost = hasPermission(auth.role, 'inventory:cost:read');
    try {
      return await this.runWithRetry(auth.organizationId, async (tx) => {
        const res = await executeStockMutationInTx(tx, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorRole: auth.role,
          variantId: input.variantId,
          locationId: input.locationId,
          binId: input.binId,
          movementType: input.movementType,
          quantity: input.quantity,
          unitCostPaise: input.unitCostPaise,
          reason: input.reason,
          referenceType: input.referenceType,
          referenceId: input.referenceId,
          idempotencyKey: input.idempotencyKey,
          correlationId,
        });
        return {
          idempotentReplay: res.idempotentReplay,
          movement: serializeMovement(res.movement, includeCost),
        };
      });
    } catch (err) {
      mapDomainError(err);
    }
  }

  /**
   * Appends a compensating REVERSAL entry for a prior non-transfer movement.
   * Locks the original movement row FOR UPDATE to prevent concurrent duplicate reversals.
   */
  async reverseMovement(
    auth: AuthContext,
    movementId: string,
    input: { reason: string; idempotencyKey: string },
    correlationId: string,
  ): Promise<{ idempotentReplay: boolean; movement: unknown }> {
    if (!hasPermission(auth.role, 'inventory:adjust')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires inventory:adjust permission',
      });
    }
    const includeCost = hasPermission(auth.role, 'inventory:cost:read');
    const op = 'REVERSE_MOVEMENT';
    const reversePayload = {
      movementId,
      reason: input.reason.trim(),
    };
    const payloadHash = computeIdempotencyHash(op, reversePayload);

    return this.runWithRetry(auth.organizationId, async (tx) => {
      // Serialize concurrent reversals of the same movement (sidomni_app has no UPDATE privilege on append-only inventory_movements, so use advisory lock + balance FOR UPDATE + DB unique index)
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${auth.organizationId}:rev:${movementId}`}))`;

      const origRows = await tx.$queryRaw<LockedMovementRow[]>`
        SELECT id, variant_id, location_id, bin_id, related_location_id, movement_type,
               quantity_delta, reserved_delta, damaged_delta, in_transit_delta,
               unit_cost_exact, unit_cost_paise, total_cost_paise,
               idempotency_operation, idempotency_hash
        FROM public.inventory_movements
        WHERE id = ${movementId}::uuid
          AND organization_id = ${auth.organizationId}::uuid
      `;
      const original = origRows[0];
      if (!original) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Movement not found' });
      }

      // Authorize location access BEFORE checking idempotency replay
      await this.locationsService.assertLocationAccess(tx, auth, original.location_id);

      const replay = await tx.inventoryMovement.findUnique({
        where: {
          organizationId_idempotencyKey: {
            organizationId: auth.organizationId,
            idempotencyKey: input.idempotencyKey,
          },
        },
      });
      if (replay) {
        if (replay.idempotencyOperation !== op || !matchesInventoryIdempotencyHash(replay.idempotencyHash, op, reversePayload)) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: 'Idempotency key reused with a conflicting operation or payload',
          });
        }
        return { idempotentReplay: true, movement: serializeMovement(replay, includeCost) };
      }

      if (
        original.movement_type === 'REVERSAL' ||
        original.movement_type === 'TRANSFER_DISPATCH' ||
        original.movement_type === 'TRANSFER_RECEIPT'
      ) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: `Movements of type ${original.movement_type} cannot be reversed directly`,
        });
      }

      const alreadyReversed = await tx.inventoryMovement.findFirst({
        where: { organizationId: auth.organizationId, reversedMovementId: movementId },
      });
      if (alreadyReversed) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: 'Movement has already been reversed',
        });
      }

      const locked = await this.lockOrCreateBalance(
        tx,
        auth.organizationId,
        original.variant_id,
        original.location_id,
        original.bin_id,
      );

      const revQtyDelta = -original.quantity_delta;
      const revResDelta = -original.reserved_delta;
      const revDmgDelta = -original.damaged_delta;
      const revTransitDelta = -original.in_transit_delta;

      const newPhysical = locked.physical_qty + revQtyDelta;
      const newReserved = locked.reserved_qty + revResDelta;
      const newDamaged = locked.damaged_qty + revDmgDelta;
      const newInTransit = locked.in_transit_qty + revTransitDelta;

      if (
        newPhysical < 0 ||
        newReserved < 0 ||
        newDamaged < 0 ||
        newInTransit < 0 ||
        newPhysical - newReserved - newDamaged < 0
      ) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.NEGATIVE_STOCK_BLOCKED,
          message: 'Reversal would result in invalid or negative stock balance',
        });
      }

      const revCostDelta = revQtyDelta !== 0 ? -original.total_cost_paise : 0n;
      let newTotalValue = locked.total_value_paise + revCostDelta;
      if (newPhysical === 0 || newTotalValue < 0n) {
        newTotalValue = 0n;
      }
      const newAvgScaled =
        newPhysical === 0 ? 0n : (newTotalValue * 1_000_000n + BigInt(newPhysical) / 2n) / BigInt(newPhysical);
      const newAvgPaise = roundHalfUpFromScaled(newAvgScaled);

      await tx.inventoryBalance.update({
        where: { id: locked.id },
        data: {
          physicalQty: newPhysical,
          reservedQty: newReserved,
          damagedQty: newDamaged,
          inTransitQty: newInTransit,
          totalValuePaise: newTotalValue,
          avgCostExact: new Prisma.Decimal(formatScaledDecimal(newAvgScaled)),
          avgCostPaise: newAvgPaise,
        },
      });

      const reversal = await tx.inventoryMovement.create({
        data: {
          organizationId: auth.organizationId,
          variantId: original.variant_id,
          locationId: original.location_id,
          binId: original.bin_id,
          relatedLocationId: original.related_location_id,
          movementType: 'REVERSAL',
          quantityDelta: revQtyDelta,
          reservedDelta: revResDelta,
          damagedDelta: revDmgDelta,
          inTransitDelta: revTransitDelta,
          unitCostExact: original.unit_cost_exact,
          unitCostPaise: original.unit_cost_paise,
          totalCostPaise: revCostDelta,
          balanceAfterPhysical: newPhysical,
          balanceAfterReserved: newReserved,
          balanceAfterDamaged: newDamaged,
          balanceAfterInTransit: newInTransit,
          reversedMovementId: original.id,
          referenceType: 'reversal',
          referenceId: original.id,
          reason: input.reason.trim(),
          actorUserId: auth.userId,
          idempotencyKey: input.idempotencyKey,
          idempotencyOperation: op,
          idempotencyHash: payloadHash,
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'INVENTORY_REVERSAL',
          resourceType: 'inventory_movement',
          resourceId: reversal.id,
          correlationId,
          metadata: { reversedMovementId: original.id, reason: input.reason.trim() },
        },
      });

      return { idempotentReplay: false, movement: serializeMovement(reversal, includeCost) };
    });
  }

  // --- Stock Transfers ---
  async listTransfers(auth: AuthContext, page = 1, limit = 25): Promise<unknown> {
    if (!hasPermission(auth.role, 'inventory:read')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires inventory:read permission',
      });
    }
    const skip = (page - 1) * limit;
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const allowedLocs = await this.locationsService.getAuthorizedLocationIds(tx, auth);
      const allowedArr = allowedLocs ? Array.from(allowedLocs) : null;
      const where: Prisma.StockTransferWhereInput = {
        organizationId: auth.organizationId,
        ...(allowedArr
          ? {
              OR: [
                { sourceLocationId: { in: allowedArr } },
                { destinationLocationId: { in: allowedArr } },
              ],
            }
          : {}),
      };

      const [items, total] = await Promise.all([
        tx.stockTransfer.findMany({
          where,
          skip,
          take: limit,
          orderBy: { createdAt: 'desc' },
          include: {
            sourceLocation: { select: { id: true, code: true, name: true } },
            destinationLocation: { select: { id: true, code: true, name: true } },
            items: {
              include: { variant: { select: { id: true, masterSku: true, variantName: true } } },
            },
          },
        }),
        tx.stockTransfer.count({ where }),
      ]);
      const includeCost = hasPermission(auth.role, 'inventory:cost:read');
      return {
        data: items.map((t) => ({
          ...t,
          items: t.items.map((it) => ({
            id: it.id,
            variantId: it.variantId,
            quantity: it.quantity,
            variant: it.variant,
            ...(includeCost
              ? { unitCostExact: it.unitCostExact.toString(), totalCostPaise: safePaiseOut(it.totalCostPaise) }
              : {}),
          })),
        })),
        meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      };
    });
  }

  private async executeDispatchInTx(
    tx: Prisma.TransactionClient,
    auth: AuthContext,
    transferId: string,
    idempotencyKey: string,
    correlationId: string,
  ) {
    const tRows = await tx.$queryRaw<LockedTransferRow[]>`
      SELECT id, transfer_number, source_location_id, destination_location_id, status
      FROM public.stock_transfers
      WHERE id = ${transferId}::uuid AND organization_id = ${auth.organizationId}::uuid
      FOR UPDATE
    `;
    const transfer = tRows[0];
    if (!transfer) {
      throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Transfer not found' });
    }
    await this.locationsService.assertLocationAccess(tx, auth, transfer.source_location_id);

    if (transfer.status !== 'DRAFT') {
      throw new ConflictException({
        errorCode: API_ERROR_CODES.CONFLICT,
        message: `Transfer is ${transfer.status}; only DRAFT transfers can be dispatched`,
      });
    }

    const items = await tx.stockTransferItem.findMany({
      where: { organizationId: auth.organizationId, transferId: transfer.id },
      orderBy: { variantId: 'asc' },
    });
    const now = new Date();

    for (const item of items) {
      const movKey = `${idempotencyKey}:out:${item.variantId}`;
      const op = 'TRANSFER_DISPATCH';
      const payloadHash = computeIdempotencyHash(op, {
        transferId: transfer.id,
        variantId: item.variantId,
        quantity: item.quantity,
      });

      const lockOrder =
        transfer.source_location_id < transfer.destination_location_id
          ? [transfer.source_location_id, transfer.destination_location_id]
          : [transfer.destination_location_id, transfer.source_location_id];

      const lockedMap = new Map<string, LockedBalanceRow>();
      for (const locId of lockOrder) {
        lockedMap.set(
          locId,
          await this.lockOrCreateBalance(tx, auth.organizationId, item.variantId, locId, null),
        );
      }

      const srcBal = lockedMap.get(transfer.source_location_id);
      const dstBal = lockedMap.get(transfer.destination_location_id);
      if (!srcBal || !dstBal) {
        throw new Error('Failed to lock source or destination balance');
      }

      const avail = srcBal.physical_qty - srcBal.reserved_qty - srcBal.damaged_qty;
      if (item.quantity > avail) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.NEGATIVE_STOCK_BLOCKED,
          message: `Insufficient stock at source for variant ${item.variantId} (requested ${String(item.quantity)}, available ${String(avail)})`,
        });
      }

      const outVal = computeOutgoingCost({
        currentQty: srcBal.physical_qty,
        currentTotalValuePaise: srcBal.total_value_paise,
        currentAvgCostExact: srcBal.avg_cost_exact.toString(),
        removedQty: item.quantity,
      });

      await tx.inventoryBalance.update({
        where: { id: srcBal.id },
        data: {
          physicalQty: outVal.newQty,
          avgCostExact: new Prisma.Decimal(outVal.newAvgCostExact),
          avgCostPaise: outVal.newAvgCostPaise,
          totalValuePaise: outVal.newTotalValuePaise,
        },
      });

      await tx.inventoryBalance.update({
        where: { id: dstBal.id },
        data: { inTransitQty: dstBal.in_transit_qty + item.quantity },
      });

      await tx.stockTransferItem.update({
        where: { id: item.id },
        data: {
          unitCostExact: new Prisma.Decimal(outVal.removedUnitCostExact),
          totalCostPaise: outVal.removedTotalCostPaise,
        },
      });

      await tx.inventoryMovement.create({
        data: {
          organizationId: auth.organizationId,
          variantId: item.variantId,
          locationId: transfer.source_location_id,
          relatedLocationId: transfer.destination_location_id,
          movementType: 'TRANSFER_DISPATCH',
          quantityDelta: -item.quantity,
          reservedDelta: 0,
          damagedDelta: 0,
          inTransitDelta: 0,
          unitCostExact: new Prisma.Decimal(outVal.removedUnitCostExact),
          unitCostPaise: outVal.removedUnitCostPaise,
          totalCostPaise: -outVal.removedTotalCostPaise,
          balanceAfterPhysical: outVal.newQty,
          balanceAfterReserved: srcBal.reserved_qty,
          balanceAfterDamaged: srcBal.damaged_qty,
          balanceAfterInTransit: srcBal.in_transit_qty,
          referenceType: 'stock_transfer',
          referenceId: transfer.id,
          reason: `Transfer ${transfer.transfer_number} dispatched`,
          actorUserId: auth.userId,
          idempotencyKey: movKey,
          idempotencyOperation: op,
          idempotencyHash: payloadHash,
        },
      });
    }

    const updated = await tx.stockTransfer.update({
      where: { id: transfer.id },
      data: { status: 'DISPATCHED', dispatchedAt: now },
      include: { items: true },
    });

    await tx.auditLog.create({
      data: {
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'STOCK_TRANSFER_DISPATCHED',
        resourceType: 'stock_transfer',
        resourceId: transfer.id,
        correlationId,
      },
    });

    const includeCost = hasPermission(auth.role, 'inventory:cost:read');
    return serializeTransfer(updated, includeCost);
  }

  private async executeReceiveInTx(
    tx: Prisma.TransactionClient,
    auth: AuthContext,
    transferId: string,
    idempotencyKey: string,
    correlationId: string,
  ) {
    const tRows = await tx.$queryRaw<LockedTransferRow[]>`
      SELECT id, transfer_number, source_location_id, destination_location_id, status
      FROM public.stock_transfers
      WHERE id = ${transferId}::uuid AND organization_id = ${auth.organizationId}::uuid
      FOR UPDATE
    `;
    const transfer = tRows[0];
    if (!transfer) {
      throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Transfer not found' });
    }
    await this.locationsService.assertLocationAccess(tx, auth, transfer.destination_location_id);

    if (transfer.status !== 'DISPATCHED') {
      throw new ConflictException({
        errorCode: API_ERROR_CODES.CONFLICT,
        message: `Transfer is ${transfer.status}; only DISPATCHED transfers can be received`,
      });
    }

    const items = await tx.stockTransferItem.findMany({
      where: { organizationId: auth.organizationId, transferId: transfer.id },
      orderBy: { variantId: 'asc' },
    });
    const now = new Date();

    for (const item of items) {
      const movKey = `${idempotencyKey}:in:${item.variantId}`;
      const op = 'TRANSFER_RECEIPT';
      const payloadHash = computeIdempotencyHash(op, {
        transferId: transfer.id,
        variantId: item.variantId,
        quantity: item.quantity,
      });

      const dstBal = await this.lockOrCreateBalance(
        tx,
        auth.organizationId,
        item.variantId,
        transfer.destination_location_id,
        null,
      );
      const newInTransit = Math.max(0, dstBal.in_transit_qty - item.quantity);

      const inVal = computeWeightedAverageCost({
        currentQty: dstBal.physical_qty,
        currentTotalValuePaise: dstBal.total_value_paise,
        addedQty: item.quantity,
        addedTotalCostPaise: item.totalCostPaise,
      });

      await tx.inventoryBalance.update({
        where: { id: dstBal.id },
        data: {
          physicalQty: inVal.newQty,
          inTransitQty: newInTransit,
          avgCostExact: new Prisma.Decimal(inVal.newAvgCostExact),
          avgCostPaise: inVal.newAvgCostPaise,
          totalValuePaise: inVal.newTotalValuePaise,
        },
      });

      await tx.inventoryMovement.create({
        data: {
          organizationId: auth.organizationId,
          variantId: item.variantId,
          locationId: transfer.destination_location_id,
          relatedLocationId: transfer.source_location_id,
          movementType: 'TRANSFER_RECEIPT',
          quantityDelta: item.quantity,
          reservedDelta: 0,
          damagedDelta: 0,
          inTransitDelta: 0,
          unitCostExact: item.unitCostExact,
          unitCostPaise: roundHalfUpFromScaled(parseScaledDecimal(item.unitCostExact.toString())),
          totalCostPaise: item.totalCostPaise,
          balanceAfterPhysical: inVal.newQty,
          balanceAfterReserved: dstBal.reserved_qty,
          balanceAfterDamaged: dstBal.damaged_qty,
          balanceAfterInTransit: newInTransit,
          referenceType: 'stock_transfer',
          referenceId: transfer.id,
          reason: `Transfer ${transfer.transfer_number} received`,
          actorUserId: auth.userId,
          idempotencyKey: movKey,
          idempotencyOperation: op,
          idempotencyHash: payloadHash,
        },
      });
    }

    const updated = await tx.stockTransfer.update({
      where: { id: transfer.id },
      data: { status: 'RECEIVED', receivedAt: now },
      include: { items: true },
    });

    await tx.auditLog.create({
      data: {
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'STOCK_TRANSFER_RECEIVED',
        resourceType: 'stock_transfer',
        resourceId: transfer.id,
        correlationId,
      },
    });

    const includeCost = hasPermission(auth.role, 'inventory:cost:read');
    return serializeTransfer(updated, includeCost);
  }

  async createTransfer(
    auth: AuthContext,
    input: {
      sourceLocationId: string;
      destinationLocationId: string;
      notes?: string;
      immediate?: boolean;
      idempotencyKey?: string;
      items: Array<{ variantId: string; quantity: number }>;
    },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'inventory:transfer')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires inventory:transfer permission',
      });
    }
    if (input.sourceLocationId === input.destinationLocationId) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Source and destination locations must be different',
      });
    }
    const transferNumber = `TRF-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;

    return this.runWithRetry(auth.organizationId, async (tx) => {
      await this.locationsService.assertLocationAccess(tx, auth, input.sourceLocationId);
      await this.locationsService.assertLocationAccess(tx, auth, input.destinationLocationId);

      const [src, dst] = await Promise.all([
        tx.location.findFirst({ where: { id: input.sourceLocationId, organizationId: auth.organizationId, isActive: true } }),
        tx.location.findFirst({ where: { id: input.destinationLocationId, organizationId: auth.organizationId, isActive: true } }),
      ]);
      if (!src || !dst) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'Source and destination locations must exist and be active',
        });
      }

      const created = await tx.stockTransfer.create({
        data: {
          organizationId: auth.organizationId,
          transferNumber,
          sourceLocationId: input.sourceLocationId,
          destinationLocationId: input.destinationLocationId,
          status: 'DRAFT',
          notes: input.notes?.trim() || null,
          createdByUserId: auth.userId,
          items: {
            create: input.items.map((it) => ({
              variantId: it.variantId,
              quantity: it.quantity,
            })),
          },
        },
        include: { items: true },
      });

      if (input.immediate) {
        const key = input.idempotencyKey ?? `imm-${created.id}`;
        await this.executeDispatchInTx(tx, auth, created.id, `${key}-dispatch`, correlationId);
        return this.executeReceiveInTx(tx, auth, created.id, `${key}-receive`, correlationId);
      }

      return serializeTransfer(created, hasPermission(auth.role, 'inventory:cost:read'));
    });
  }

  async dispatchTransfer(
    auth: AuthContext,
    transferId: string,
    idempotencyKey: string,
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'inventory:transfer')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires inventory:transfer permission',
      });
    }
    return this.runWithRetry(auth.organizationId, (tx) =>
      this.executeDispatchInTx(tx, auth, transferId, idempotencyKey, correlationId),
    );
  }

  async receiveTransfer(
    auth: AuthContext,
    transferId: string,
    idempotencyKey: string,
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'inventory:transfer')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires inventory:transfer permission',
      });
    }
    return this.runWithRetry(auth.organizationId, (tx) =>
      this.executeReceiveInTx(tx, auth, transferId, idempotencyKey, correlationId),
    );
  }

  /**
   * Prepared atomic component reservation interface for Phase 03 OMS.
   * Locks all component balances in deterministic order at a single fulfillment location.
   */
  async reserveBundleComponentsForLocation(
    auth: AuthContext,
    bundleVariantId: string,
    locationId: string,
    bundleQty: number,
    idempotencyKey: string,
    correlationId: string,
  ): Promise<{ reservedComponents: Array<{ variantId: string; quantity: number }> }> {
    if (!hasPermission(auth.role, 'inventory:adjust') && !hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Insufficient permissions for component reservation',
      });
    }
    return this.runWithRetry(auth.organizationId, async (tx) => {
      await this.locationsService.assertLocationAccess(tx, auth, locationId);
      const components = await tx.bundleComponent.findMany({
        where: { organizationId: auth.organizationId, bundleVariantId },
        orderBy: { componentVariantId: 'asc' },
      });
      if (components.length === 0) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'Bundle has no configured components',
        });
      }

      const reservedComponents: Array<{ variantId: string; quantity: number }> = [];
      for (const comp of components) {
        const reqQty = comp.quantity * bundleQty;
        const locked = await this.lockOrCreateBalance(
          tx,
          auth.organizationId,
          comp.componentVariantId,
          locationId,
          null,
        );
        const avail = locked.physical_qty - locked.reserved_qty - locked.damaged_qty;
        if (reqQty > avail) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.INSUFFICIENT_STOCK,
            message: `Insufficient component ${comp.componentVariantId} at location (need ${String(reqQty)}, avail ${String(avail)})`,
          });
        }
        const newReserved = locked.reserved_qty + reqQty;
        await tx.inventoryBalance.update({
          where: { id: locked.id },
          data: { reservedQty: newReserved },
        });
        await tx.inventoryMovement.create({
          data: {
            organizationId: auth.organizationId,
            variantId: comp.componentVariantId,
            locationId,
            movementType: 'RESERVE',
            quantityDelta: 0,
            reservedDelta: reqQty,
            damagedDelta: 0,
            inTransitDelta: 0,
            balanceAfterPhysical: locked.physical_qty,
            balanceAfterReserved: newReserved,
            balanceAfterDamaged: locked.damaged_qty,
            balanceAfterInTransit: locked.in_transit_qty,
            referenceType: 'bundle_reservation',
            referenceId: bundleVariantId,
            reason: `Bundle component reservation (${correlationId})`,
            actorUserId: auth.userId,
            idempotencyKey: `${idempotencyKey}:${comp.componentVariantId}`,
            idempotencyOperation: 'BUNDLE_RESERVE',
            idempotencyHash: computeIdempotencyHash('BUNDLE_RESERVE', {
              bundleVariantId,
              locationId,
              componentVariantId: comp.componentVariantId,
              reqQty,
            }),
          },
        });
        reservedComponents.push({ variantId: comp.componentVariantId, quantity: reqQty });
      }
      return { reservedComponents };
    });
  }

  /**
   * Full inventory & valuation reconciliation inside a consistent REPEATABLE READ snapshot.
   * Reconciles physical, reserved, damaged, in-transit, total_value_paise, orphan ledger keys, and orphan balances.
   * Never silently repairs historical records.
   */
  async reconcileBalancesWithLedger(auth: AuthContext) {
    if (!hasPermission(auth.role, 'inventory:read')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires inventory:read permission',
      });
    }
    const includeCost = hasPermission(auth.role, 'inventory:cost:read');

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_org_id', ${auth.organizationId}, true)`;
      const allowedLocs = await this.locationsService.getAuthorizedLocationIds(tx, auth);
      const allowedArr = allowedLocs ? Array.from(allowedLocs) : null;

      const [balances, ledgerSums, pendingTransitRows] = await Promise.all([
        tx.inventoryBalance.findMany({
          where: {
            organizationId: auth.organizationId,
            ...(allowedArr ? { locationId: { in: allowedArr } } : {}),
          },
        }),
        tx.$queryRaw<
          Array<{
            variant_id: string;
            location_id: string;
            bin_id: string | null;
            row_count: bigint;
            sum_physical: bigint;
            sum_reserved: bigint;
            sum_damaged: bigint;
            sum_value_paise: bigint;
          }>
        >`
          SELECT variant_id, location_id, bin_id,
                 COUNT(*) AS row_count,
                 COALESCE(SUM(quantity_delta), 0) AS sum_physical,
                 COALESCE(SUM(reserved_delta), 0) AS sum_reserved,
                 COALESCE(SUM(damaged_delta), 0) AS sum_damaged,
                 COALESCE(SUM(CASE WHEN quantity_delta <> 0 THEN total_cost_paise ELSE 0 END), 0) AS sum_value_paise
          FROM public.inventory_movements
          WHERE organization_id = ${auth.organizationId}::uuid
            ${allowedArr ? Prisma.sql`AND location_id = ANY(${allowedArr}::uuid[])` : Prisma.empty}
          GROUP BY variant_id, location_id, bin_id
        `,
        tx.$queryRaw<
          Array<{
            variant_id: string;
            destination_location_id: string;
            sum_in_transit: bigint;
          }>
        >`
          SELECT sti.variant_id, st.destination_location_id,
                 COALESCE(SUM(sti.quantity), 0) AS sum_in_transit
          FROM public.stock_transfers st
          INNER JOIN public.stock_transfer_items sti
            ON sti.transfer_id = st.id AND sti.organization_id = st.organization_id
          WHERE st.organization_id = ${auth.organizationId}::uuid
            AND st.status = 'DISPATCHED'
            ${allowedArr ? Prisma.sql`AND st.destination_location_id = ANY(${allowedArr}::uuid[])` : Prisma.empty}
          GROUP BY sti.variant_id, st.destination_location_id
        `,
      ]);

      const keyOf = (v: string, l: string, b: string | null) => `${v}:${l}:${b ?? ''}`;
      const ledgerMap = new Map(ledgerSums.map((r) => [keyOf(r.variant_id, r.location_id, r.bin_id), r]));
      const transitMap = new Map(pendingTransitRows.map((r) => [`${r.variant_id}:${r.destination_location_id}:`, Number(r.sum_in_transit)]));
      const balanceKeys = new Set<string>();
      const mismatches: Array<Record<string, unknown>> = [];

      for (const bal of balances) {
        const key = keyOf(bal.variantId, bal.locationId, bal.binId);
        balanceKeys.add(key);
        const sum = ledgerMap.get(key);
        const ledPhy = Number(sum?.sum_physical ?? 0n);
        const ledRes = Number(sum?.sum_reserved ?? 0n);
        const ledDmg = Number(sum?.sum_damaged ?? 0n);
        const ledVal = BigInt(sum?.sum_value_paise ?? 0);
        const expectedTransit = bal.binId === null ? (transitMap.get(key) ?? 0) : 0;

        if (!sum && (bal.physicalQty !== 0 || bal.reservedQty !== 0 || bal.damagedQty !== 0 || bal.totalValuePaise !== 0n)) {
          mismatches.push({
            mismatchType: 'ORPHAN_BALANCE_RECORD',
            explanation: 'Non-zero balance exists with zero ledger movement records',
            variantId: bal.variantId,
            locationId: bal.locationId,
            binId: bal.binId,
            balance: { physical: bal.physicalQty, reserved: bal.reservedQty, damaged: bal.damagedQty },
          });
          continue;
        }

        const valueDiff = bal.totalValuePaise !== ledVal;
        if (
          bal.physicalQty !== ledPhy ||
          bal.reservedQty !== ledRes ||
          bal.damagedQty !== ledDmg ||
          bal.inTransitQty !== expectedTransit ||
          valueDiff
        ) {
          mismatches.push({
            mismatchType: 'BALANCE_LEDGER_DIVERGENCE',
            explanation: 'Balance quantities or valuation differ from append-only ledger / dispatched transfers',
            variantId: bal.variantId,
            locationId: bal.locationId,
            binId: bal.binId,
            balance: {
              physical: bal.physicalQty,
              reserved: bal.reservedQty,
              damaged: bal.damagedQty,
              inTransit: bal.inTransitQty,
              ...(includeCost ? { totalValuePaise: bal.totalValuePaise.toString() } : {}),
            },
            ledger: {
              physical: ledPhy,
              reserved: ledRes,
              damaged: ledDmg,
              inTransit: expectedTransit,
              ...(includeCost ? { totalValuePaise: ledVal.toString() } : {}),
            },
          });
        }
      }

      // Check ledger records without corresponding balance records
      for (const [key, sum] of ledgerMap.entries()) {
        if (!balanceKeys.has(key)) {
          mismatches.push({
            mismatchType: 'ORPHAN_LEDGER_RECORD',
            explanation: 'Ledger movements exist with no corresponding inventory_balances row',
            variantId: sum.variant_id,
            locationId: sum.location_id,
            binId: sum.bin_id,
            ledger: {
              physical: Number(sum.sum_physical),
              reserved: Number(sum.sum_reserved),
              damaged: Number(sum.sum_damaged),
            },
          });
        }
      }

      // Check dispatched transfers destined for locations without balance rows
      for (const tr of pendingTransitRows) {
        const key = `${tr.variant_id}:${tr.destination_location_id}:`;
        if (!balanceKeys.has(key) && Number(tr.sum_in_transit) > 0) {
          mismatches.push({
            mismatchType: 'ORPHAN_IN_TRANSIT_TRANSFER',
            explanation: 'Dispatched transfer exists without a destination inventory_balances row',
            variantId: tr.variant_id,
            locationId: tr.destination_location_id,
            expectedInTransit: Number(tr.sum_in_transit),
          });
        }
      }

      return {
        balanced: mismatches.length === 0,
        checkedBalances: balances.length,
        checkedLedgerGroups: ledgerSums.length,
        mismatches,
      };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
