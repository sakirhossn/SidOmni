import { Prisma } from '@prisma/client';
import {
  API_ERROR_CODES,
  computeOutgoingCost,
  computeWeightedAverageCost,
  formatScaledDecimal,
  generateInternalCode128,
  hasPermission,
  parseInrToPaise,
  parseScaledDecimal,
  roundHalfUpFromScaled,
  serializeCanonicalPayload,
  type PermissionCode,
  type RoleCode,
} from '@sidomni/shared';
import { createHash, randomUUID } from 'node:crypto';

export type LocationScopeType = 'ALL_LOCATIONS' | 'ASSIGNED_LOCATIONS' | 'NO_LOCATIONS';

export type CoreStockMutationType =
  | 'OPENING_STOCK'
  | 'STOCK_RECEIPT'
  | 'STOCK_ISSUE'
  | 'POSITIVE_ADJUSTMENT'
  | 'NEGATIVE_ADJUSTMENT'
  | 'DAMAGE_MARK'
  | 'DAMAGE_RECOVER'
  | 'RESERVE'
  | 'RELEASE';

export class DomainError extends Error {
  constructor(
    public readonly statusCode: 400 | 403 | 404 | 409,
    public readonly errorCode: string,
    message: string,
  ) {
    super(message);
  }
}

export interface LockedBalanceRow {
  id: string;
  physical_qty: number;
  reserved_qty: number;
  damaged_qty: number;
  in_transit_qty: number;
  avg_cost_paise: bigint;
  avg_cost_exact: Prisma.Decimal;
  total_value_paise: bigint;
}

export function computeIdempotencyHash(operation: string, payload: Record<string, unknown>): string {
  const canonical = serializeCanonicalPayload(operation, payload);
  return `v2:${createHash('sha256').update(canonical).digest('hex').slice(0, 61)}`;
}

export function matchesInventoryIdempotencyHash(
  storedHash: string | null,
  operation: string,
  payload: Record<string, unknown>,
): boolean {
  if (!storedHash) return false;
  const canonical = serializeCanonicalPayload(operation, payload);
  const canonicalDigest = createHash('sha256').update(canonical).digest('hex');
  if (storedHash.startsWith('v2:')) {
    return storedHash === `v2:${canonicalDigest.slice(0, 61)}`;
  }
  // Phase 08.1 unversioned canonical 64-hex hash
  if (storedHash === canonicalDigest) {
    return true;
  }
  // Original legacy flat 64-hex hash: strictly reject if payload has nested objects/arrays
  for (const v of Object.values(payload)) {
    if (v !== null && typeof v === 'object') {
      return false;
    }
  }
  const obj = { operation, ...payload };
  const legacyCanonical = JSON.stringify(obj, Object.keys(obj).sort());
  return storedHash === createHash('sha256').update(legacyCanonical).digest('hex');
}

export const parseInrToPaiseStrict = (raw: string): number | null => parseInrToPaise(raw);

/**
 * Resolves explicit location authorization scope for a user in an organization.
 * Zero rows in user_location_access NEVER grants unrestricted access unless locationScope === 'ALL_LOCATIONS'.
 */
export async function resolveAuthorizedLocationScope(
  tx: Prisma.TransactionClient,
  organizationId: string,
  userId: string,
  role: RoleCode,
): Promise<{ scope: LocationScopeType; locationIds: Set<string> | null }> {
  if (role === 'ORG_OWNER' || role === 'ADMIN') {
    return { scope: 'ALL_LOCATIONS', locationIds: null };
  }

  const membership = await tx.orgMembership.findUnique({
    where: { organizationId_userId: { organizationId, userId } },
    select: { isActive: true, locationScope: true },
  });
  if (!membership || !membership.isActive) {
    return { scope: 'NO_LOCATIONS', locationIds: new Set<string>() };
  }

  if (membership.locationScope === 'ALL_LOCATIONS') {
    return { scope: 'ALL_LOCATIONS', locationIds: null };
  }
  if (membership.locationScope === 'NO_LOCATIONS') {
    return { scope: 'NO_LOCATIONS', locationIds: new Set<string>() };
  }

  const entries = await tx.userLocationAccess.findMany({
    where: { organizationId, userId },
    select: { locationId: true },
  });
  return {
    scope: 'ASSIGNED_LOCATIONS',
    locationIds: new Set(entries.map((e) => e.locationId)),
  };
}

export async function assertAuthorizedLocation(
  tx: Prisma.TransactionClient,
  organizationId: string,
  userId: string,
  role: RoleCode,
  locationId: string,
): Promise<void> {
  const { locationIds } = await resolveAuthorizedLocationScope(tx, organizationId, userId, role);
  if (locationIds !== null && !locationIds.has(locationId)) {
    throw new DomainError(
      403,
      API_ERROR_CODES.LOCATION_ACCESS_DENIED,
      'You do not have access to this location',
    );
  }
}

export async function lockOrCreateBalanceInTx(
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

export interface ExecuteStockMutationInput {
  organizationId: string;
  actorUserId: string;
  actorRole: RoleCode;
  variantId: string;
  locationId: string;
  binId?: string | null;
  movementType: CoreStockMutationType;
  quantity: number;
  unitCostPaise?: number;
  reason: string;
  referenceType?: string;
  referenceId?: string;
  idempotencyKey: string;
  correlationId: string;
  allowOrderReservationRelease?: boolean;
  omsAuthorized?: boolean;
  systemInternal?: boolean;
}

const OMS_RESERVATION_REF_TYPES = new Set([
  'order_shipment',
  'order_cancel',
  'order_reservation_expiry',
]);

/**
 * Single authoritative transactional stock mutation used by both API and Background Worker.
 */
export async function executeStockMutationInTx(
  tx: Prisma.TransactionClient,
  input: ExecuteStockMutationInput,
) {
  if (!input.systemInternal && !input.omsAuthorized && !hasPermission(input.actorRole, 'inventory:adjust')) {
    throw new DomainError(403, API_ERROR_CODES.FORBIDDEN, 'Requires inventory:adjust permission');
  }
  if (!Number.isInteger(input.quantity) || input.quantity <= 0 || input.quantity > 10_000_000) {
    throw new DomainError(
      400,
      API_ERROR_CODES.VALIDATION_ERROR,
      'Quantity must be a positive integer (<= 10,000,000)',
    );
  }
  if (
    input.unitCostPaise !== undefined &&
    (!Number.isInteger(input.unitCostPaise) || input.unitCostPaise < 0)
  ) {
    throw new DomainError(
      400,
      API_ERROR_CODES.VALIDATION_ERROR,
      'unitCostPaise must be a non-negative integer',
    );
  }

  // 1. Enforce location authorization BEFORE checking idempotency replay
  if (!input.systemInternal) {
    await assertAuthorizedLocation(
      tx,
      input.organizationId,
      input.actorUserId,
      input.actorRole,
      input.locationId,
    );
  }

  const op = `MUTATE:${input.movementType}`;
  const payloadObj = {
    variantId: input.variantId,
    locationId: input.locationId,
    binId: input.binId ?? null,
    quantity: input.quantity,
    unitCostPaise: input.unitCostPaise ?? null,
    reason: input.reason.trim(),
  };
  const payloadHash = computeIdempotencyHash(op, payloadObj);

  const existingMovement = await tx.inventoryMovement.findUnique({
    where: {
      organizationId_idempotencyKey: {
        organizationId: input.organizationId,
        idempotencyKey: input.idempotencyKey,
      },
    },
  });
  if (existingMovement) {
    if (
      existingMovement.idempotencyOperation !== op ||
      !matchesInventoryIdempotencyHash(existingMovement.idempotencyHash, op, payloadObj)
    ) {
      throw new DomainError(
        409,
        API_ERROR_CODES.CONFLICT,
        'Idempotency key reused with a conflicting operation or payload',
      );
    }
    return { idempotentReplay: true, movement: existingMovement };
  }

  const [variant, location] = await Promise.all([
    tx.productVariant.findFirst({
      where: { id: input.variantId, organizationId: input.organizationId },
      include: { product: { select: { productType: true, bundleMode: true } } },
    }),
    tx.location.findFirst({
      where: { id: input.locationId, organizationId: input.organizationId },
    }),
  ]);

  if (!variant) {
    throw new DomainError(404, API_ERROR_CODES.NOT_FOUND, 'Variant not found');
  }
  if (variant.product.productType === 'BUNDLE' && variant.product.bundleMode === 'VIRTUAL_KIT') {
    throw new DomainError(
      400,
      API_ERROR_CODES.VALIDATION_ERROR,
      'Virtual kits derive stock from components and cannot hold independent stock',
    );
  }
  if (!location || !location.isActive) {
    throw new DomainError(400, API_ERROR_CODES.VALIDATION_ERROR, 'Location not found or inactive');
  }

  const binId = input.binId ?? null;
  if (binId) {
    const bin = await tx.warehouseBin.findFirst({
      where: {
        id: binId,
        organizationId: input.organizationId,
        locationId: input.locationId,
        isActive: true,
      },
    });
    if (!bin) {
      throw new DomainError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        'Bin does not belong to target location or is inactive',
      );
    }
  }

  const locked = await lockOrCreateBalanceInTx(
    tx,
    input.organizationId,
    input.variantId,
    input.locationId,
    binId,
  );

  let newPhysical = locked.physical_qty;
  let newReserved = locked.reserved_qty;
  let newDamaged = locked.damaged_qty;
  const newInTransit = locked.in_transit_qty;

  let quantityDelta = 0;
  let reservedDelta = 0;
  let damagedDelta = 0;

  let newAvgCostExact = locked.avg_cost_exact.toString();
  let newAvgCostPaise = locked.avg_cost_paise;
  let newTotalValuePaise = locked.total_value_paise;
  let movUnitCostExact = '0.000000';
  let movUnitCostPaise = 0n;
  let movTotalCostPaise = 0n;

  const qty = input.quantity;
  const isIncoming =
    input.movementType === 'OPENING_STOCK' ||
    input.movementType === 'STOCK_RECEIPT' ||
    input.movementType === 'POSITIVE_ADJUSTMENT';
  const isOutgoing =
    input.movementType === 'STOCK_ISSUE' || input.movementType === 'NEGATIVE_ADJUSTMENT';

  if (isIncoming) {
    const unitCost =
      input.unitCostPaise !== undefined ? BigInt(input.unitCostPaise) : locked.avg_cost_paise;
    const val = computeWeightedAverageCost({
      currentQty: locked.physical_qty,
      currentTotalValuePaise: locked.total_value_paise,
      addedQty: qty,
      addedUnitCostPaise: unitCost,
    });
    quantityDelta = qty;
    newPhysical = val.newQty;
    newAvgCostExact = val.newAvgCostExact;
    newAvgCostPaise = val.newAvgCostPaise;
    newTotalValuePaise = val.newTotalValuePaise;
    movUnitCostExact = val.addedUnitCostExact;
    movUnitCostPaise = unitCost;
    movTotalCostPaise = val.addedTotalCostPaise;
  } else if (isOutgoing) {
    const availableUnreserved = locked.physical_qty - locked.reserved_qty - locked.damaged_qty;
    if (qty > availableUnreserved) {
      throw new DomainError(
        409,
        API_ERROR_CODES.NEGATIVE_STOCK_BLOCKED,
        `Insufficient sellable unreserved stock (requested ${String(qty)}, available ${String(availableUnreserved)})`,
      );
    }
    const val = computeOutgoingCost({
      currentQty: locked.physical_qty,
      currentTotalValuePaise: locked.total_value_paise,
      currentAvgCostExact: locked.avg_cost_exact.toString(),
      removedQty: qty,
    });
    quantityDelta = -qty;
    newPhysical = val.newQty;
    newAvgCostExact = val.newAvgCostExact;
    newAvgCostPaise = val.newAvgCostPaise;
    newTotalValuePaise = val.newTotalValuePaise;
    movUnitCostExact = val.removedUnitCostExact;
    movUnitCostPaise = val.removedUnitCostPaise;
    movTotalCostPaise = -val.removedTotalCostPaise;
  } else if (input.movementType === 'DAMAGE_MARK') {
    const availableUnreserved = locked.physical_qty - locked.reserved_qty - locked.damaged_qty;
    if (qty > availableUnreserved) {
      throw new DomainError(
        409,
        API_ERROR_CODES.INSUFFICIENT_STOCK,
        `Cannot mark ${String(qty)} units damaged; only ${String(availableUnreserved)} unreserved good units available`,
      );
    }
    damagedDelta = qty;
    newDamaged = locked.damaged_qty + qty;
    const avgScaled = parseScaledDecimal(locked.avg_cost_exact.toString());
    movUnitCostExact = formatScaledDecimal(avgScaled);
    movUnitCostPaise = locked.avg_cost_paise;
    movTotalCostPaise = roundHalfUpFromScaled(avgScaled * BigInt(qty));
  } else if (input.movementType === 'DAMAGE_RECOVER') {
    if (qty > locked.damaged_qty) {
      throw new DomainError(
        409,
        API_ERROR_CODES.INSUFFICIENT_STOCK,
        `Cannot recover ${String(qty)} units; only ${String(locked.damaged_qty)} damaged units recorded`,
      );
    }
    damagedDelta = -qty;
    newDamaged = locked.damaged_qty - qty;
    const avgScaled = parseScaledDecimal(locked.avg_cost_exact.toString());
    movUnitCostExact = formatScaledDecimal(avgScaled);
    movUnitCostPaise = locked.avg_cost_paise;
    movTotalCostPaise = roundHalfUpFromScaled(avgScaled * BigInt(qty));
  } else if (input.movementType === 'RESERVE') {
    const availableUnreserved = locked.physical_qty - locked.reserved_qty - locked.damaged_qty;
    if (qty > availableUnreserved) {
      throw new DomainError(
        409,
        API_ERROR_CODES.INSUFFICIENT_STOCK,
        `Cannot reserve ${String(qty)} units; only ${String(availableUnreserved)} unreserved sellable units available`,
      );
    }
    reservedDelta = qty;
    newReserved = locked.reserved_qty + qty;
  } else if (input.movementType === 'RELEASE') {
    if (qty > locked.reserved_qty) {
      throw new DomainError(
        409,
        API_ERROR_CODES.INSUFFICIENT_STOCK,
        `Cannot release ${String(qty)} units; only ${String(locked.reserved_qty)} units reserved`,
      );
    }
    const isAuthorizedOmsRelease =
      Boolean(input.allowOrderReservationRelease) &&
      Boolean(input.referenceType && OMS_RESERVATION_REF_TYPES.has(input.referenceType));
    if (!isAuthorizedOmsRelease) {
      const ownedRows = await tx.$queryRaw<Array<{ owned_qty: bigint | number }>>`
        SELECT (
          COALESCE((
            SELECT SUM(reserved_qty)
            FROM public.order_reservations
            WHERE organization_id = ${input.organizationId}::uuid
              AND variant_id = ${input.variantId}::uuid
              AND location_id = ${input.locationId}::uuid
              AND status = 'ACTIVE'
          ), 0)
          +
          COALESCE((
            SELECT SUM(r.reserved_qty * (comp->>'ratioQty')::int)
            FROM public.order_reservations r,
                 jsonb_array_elements(r.component_snapshots_json) AS comp
            WHERE r.organization_id = ${input.organizationId}::uuid
              AND r.location_id = ${input.locationId}::uuid
              AND r.status = 'ACTIVE'
              AND (comp->>'componentVariantId')::uuid = ${input.variantId}::uuid
          ), 0)
        )::bigint AS owned_qty
      `;
      const ownedQty = Number(ownedRows[0]?.owned_qty ?? 0);
      const releasableUnowned = Math.max(0, locked.reserved_qty - ownedQty);
      if (qty > releasableUnowned) {
        throw new DomainError(
          409,
          API_ERROR_CODES.CONFLICT,
          `Cannot release ${String(qty)} unit(s) via direct inventory operation; ${String(ownedQty)} unit(s) are owned by active order reservations`,
        );
      }
    }
    reservedDelta = -qty;
    newReserved = locked.reserved_qty - qty;
  }

  await tx.inventoryBalance.update({
    where: { id: locked.id },
    data: {
      physicalQty: newPhysical,
      reservedQty: newReserved,
      damagedQty: newDamaged,
      inTransitQty: newInTransit,
      avgCostExact: new Prisma.Decimal(newAvgCostExact),
      avgCostPaise: newAvgCostPaise,
      totalValuePaise: newTotalValuePaise,
    },
  });

  if (isIncoming && newAvgCostPaise > 0n) {
    await tx.productVariant.update({
      where: { id: input.variantId },
      data: {
        avgCostExact: new Prisma.Decimal(newAvgCostExact),
        avgCostPaise: newAvgCostPaise,
      },
    });
  }

  const movement = await tx.inventoryMovement.create({
    data: {
      organizationId: input.organizationId,
      variantId: input.variantId,
      locationId: input.locationId,
      binId,
      movementType: input.movementType,
      quantityDelta,
      reservedDelta,
      damagedDelta,
      inTransitDelta: 0,
      unitCostExact: new Prisma.Decimal(movUnitCostExact),
      unitCostPaise: movUnitCostPaise,
      totalCostPaise: movTotalCostPaise,
      balanceAfterPhysical: newPhysical,
      balanceAfterReserved: newReserved,
      balanceAfterDamaged: newDamaged,
      balanceAfterInTransit: newInTransit,
      referenceType: input.referenceType ?? null,
      referenceId: input.referenceId ?? null,
      reason: input.reason.trim(),
      actorUserId: input.actorUserId,
      idempotencyKey: input.idempotencyKey,
      idempotencyOperation: op,
      idempotencyHash: payloadHash,
    },
  });

  await tx.auditLog.create({
    data: {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      action: `INVENTORY_${input.movementType}`,
      resourceType: 'inventory_movement',
      resourceId: movement.id,
      correlationId: input.correlationId,
      metadata: {
        variantId: input.variantId,
        locationId: input.locationId,
        quantity: qty,
        idempotencyKey: input.idempotencyKey,
      },
    },
  });

  return { idempotentReplay: false, movement };
}

/**
 * Authoritative Available-to-Sell (ATS) calculation for a variant at a warehouse location.
 * Aggregates across all bins, excludes reserved and damaged stock, subtracts variant safetyStock,
 * and computes component-limited ATS for VIRTUAL_KIT bundles.
 */
export async function computeVariantAvailableToSellInTx(
  tx: Prisma.TransactionClient,
  organizationId: string,
  variantId: string,
  locationId: string,
): Promise<number> {
  const variant = await tx.productVariant.findFirst({
    where: { id: variantId, organizationId },
    include: {
      product: { select: { productType: true, bundleMode: true } },
      bundleComponents: { orderBy: { componentVariantId: 'asc' } },
    },
  });
  if (!variant || variant.status !== 'ACTIVE') {
    return 0;
  }

  if (variant.product.productType === 'BUNDLE' && variant.product.bundleMode === 'VIRTUAL_KIT') {
    if (variant.bundleComponents.length === 0) return 0;
    let minKitAts = Number.MAX_SAFE_INTEGER;
    for (const comp of variant.bundleComponents) {
      const compAts = await computeVariantAvailableToSellInTx(
        tx,
        organizationId,
        comp.componentVariantId,
        locationId,
      );
      const possible = Math.floor(compAts / comp.quantity);
      if (possible < minKitAts) minKitAts = possible;
    }
    return Math.max(0, minKitAts - variant.safetyStock);
  }

  const rows = await tx.$queryRaw<Array<{ net_qty: bigint | number }>>`
    SELECT COALESCE(SUM(physical_qty - reserved_qty - damaged_qty), 0)::bigint AS net_qty
    FROM public.inventory_balances
    WHERE organization_id = ${organizationId}::uuid
      AND variant_id = ${variantId}::uuid
      AND location_id = ${locationId}::uuid
  `;
  const netQty = Number(rows[0]?.net_qty ?? 0);
  return Math.max(0, netQty - variant.safetyStock);
}

export const REQUIRED_IMPORT_PERMISSION: Record<string, PermissionCode> = {
  PRODUCTS: 'catalogue:write',
  VARIANTS: 'catalogue:write',
  OPENING_STOCK: 'inventory:adjust',
  STOCK_ADJUSTMENTS: 'inventory:adjust',
  LOCATIONS: 'location:manage',
};

const VALID_STOCK_ADJUSTMENT_TYPES = new Set<CoreStockMutationType>([
  'POSITIVE_ADJUSTMENT',
  'NEGATIVE_ADJUSTMENT',
  'STOCK_RECEIPT',
  'STOCK_ISSUE',
]);

/**
 * Single authoritative import row executor used by BOTH API synchronous/retry imports AND pg-boss worker.
 * Must be called inside its own per-row runInTenantTransaction so a failed row never corrupts prior rows
 * and APPLIED status is committed atomically with the business mutation.
 */
export async function executeImportRowInTx(
  tx: Prisma.TransactionClient,
  params: {
    organizationId: string;
    actorUserId: string;
    actorRole: RoleCode;
    jobId: string;
    jobType: string;
    importMode: string;
    rowId: string;
    rowNumber: number;
    rowData: Record<string, string>;
    correlationId: string;
  },
): Promise<void> {
  const { organizationId, actorUserId, actorRole, jobId, jobType, importMode, rowNumber, rowData, correlationId } = params;
  const reqPerm = REQUIRED_IMPORT_PERMISSION[jobType];
  if (!reqPerm) {
    throw new DomainError(400, API_ERROR_CODES.VALIDATION_ERROR, `Unsupported import job type '${jobType}'`);
  }
  if (!hasPermission(actorRole, 'import:execute') || !hasPermission(actorRole, reqPerm)) {
    throw new DomainError(403, API_ERROR_CODES.FORBIDDEN, `Requires import:execute and ${reqPerm} permissions`);
  }

  if (jobType === 'LOCATIONS') {
    const code = (rowData.code ?? '').trim().toUpperCase();
    const name = (rowData.name ?? '').trim();
    const locType = (rowData.location_type ?? '').trim().toUpperCase();
    if (!code || !name || !['WAREHOUSE', 'RETAIL_STORE', 'STORAGE_LOCATION'].includes(locType)) {
      throw new DomainError(400, API_ERROR_CODES.VALIDATION_ERROR, 'Valid code, name, and location_type are required');
    }
    const existing = await tx.location.findUnique({
      where: { organizationId_code: { organizationId, code } },
    });
    if (existing && importMode === 'CREATE_ONLY') {
      throw new DomainError(409, API_ERROR_CODES.CONFLICT, `Location '${code}' already exists`);
    }
    if (!existing && importMode === 'UPDATE_EXISTING') {
      throw new DomainError(404, API_ERROR_CODES.NOT_FOUND, `Location '${code}' not found`);
    }
    if (existing) {
      await assertAuthorizedLocation(tx, organizationId, actorUserId, actorRole, existing.id);
      await tx.location.update({
        where: { id: existing.id },
        data: {
          name,
          locationType: locType as 'WAREHOUSE' | 'RETAIL_STORE' | 'STORAGE_LOCATION',
          city: rowData.city?.trim() ?? existing.city,
          state: rowData.state?.trim() ?? existing.state,
          pincode: rowData.pincode?.trim() ?? existing.pincode,
          isActive: (rowData.is_active ?? 'true').toLowerCase() !== 'false',
        },
      });
    } else {
      await tx.location.create({
        data: {
          organizationId,
          code,
          name,
          locationType: locType as 'WAREHOUSE' | 'RETAIL_STORE' | 'STORAGE_LOCATION',
          city: rowData.city?.trim() || null,
          state: rowData.state?.trim() || null,
          pincode: rowData.pincode?.trim() || null,
          isActive: (rowData.is_active ?? 'true').toLowerCase() !== 'false',
        },
      });
    }
  } else if (jobType === 'PRODUCTS') {
    const sku = (rowData.master_sku ?? '').trim().toUpperCase();
    const name = (rowData.product_name ?? '').trim();
    const mrpPaise = parseInrToPaiseStrict(rowData.mrp_inr ?? '');
    const sellingPricePaise = parseInrToPaiseStrict(rowData.selling_price_inr ?? '');
    const gstRaw = (rowData.gst_rate_pct ?? '0').trim();
    const gstValid = gstRaw === '' || (/^\d+(\.\d{1,2})?$/.test(gstRaw) && Number(gstRaw) >= 0 && Number(gstRaw) <= 100);
    const rawProdType = (rowData.product_type ?? 'SIMPLE').trim().toUpperCase();
    const rawStatus = (rowData.status ?? 'ACTIVE').trim().toUpperCase();
    const hsnRaw = (rowData.hsn_code ?? '').trim();
    if (
      !name ||
      !sku ||
      mrpPaise === null ||
      sellingPricePaise === null ||
      !gstValid ||
      !['SIMPLE', 'VARIABLE'].includes(rawProdType) ||
      !['ACTIVE', 'INACTIVE', 'ARCHIVED'].includes(rawStatus) ||
      (hsnRaw !== '' && !/^\d{4,8}$/.test(hsnRaw))
    ) {
      throw new DomainError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        'Invalid product_name, product_type, master_sku, price, hsn_code (4-8 digits), gst_rate_pct (0-100), or status',
      );
    }
    const gstBps = gstRaw === '' ? 0 : Math.round(Number(gstRaw) * 100);
    const uom = (rowData.unit_of_measurement || 'PCS').trim().toUpperCase();
    const existingVar = await tx.productVariant.findUnique({
      where: { organizationId_masterSku: { organizationId, masterSku: sku } },
    });
    if (existingVar && importMode === 'CREATE_ONLY') {
      throw new DomainError(409, API_ERROR_CODES.CONFLICT, `SKU '${sku}' already exists`);
    }
    if (!existingVar && importMode === 'UPDATE_EXISTING') {
      throw new DomainError(404, API_ERROR_CODES.NOT_FOUND, `SKU '${sku}' not found`);
    }
    if (existingVar) {
      await tx.product.update({
        where: { id: existingVar.productId },
        data: {
          name,
          status: rawStatus as 'ACTIVE' | 'INACTIVE' | 'ARCHIVED',
          hsnCode: hsnRaw || null,
          gstRateBps: gstBps,
          unitOfMeasurement: uom,
        },
      });
      await tx.productVariant.update({
        where: { id: existingVar.id },
        data: {
          variantName: rowData.variant_name?.trim() || existingVar.variantName,
          mrpPaise: BigInt(mrpPaise),
          sellingPricePaise: BigInt(sellingPricePaise),
        },
      });
    } else {
      const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'item';
      const slugCollision = await tx.product.findUnique({
        where: { organizationId_slug: { organizationId, slug: baseSlug } },
      });
      const slug = slugCollision ? `${baseSlug}-${randomUUID().slice(0, 6)}` : baseSlug;
      const prod = await tx.product.create({
        data: {
          organizationId,
          name,
          slug,
          productType: rawProdType as 'SIMPLE' | 'VARIABLE',
          status: rawStatus as 'ACTIVE' | 'INACTIVE' | 'ARCHIVED',
          hsnCode: hsnRaw || null,
          gstRateBps: gstBps,
          unitOfMeasurement: uom,
        },
      });
      const variant = await tx.productVariant.create({
        data: {
          organizationId,
          productId: prod.id,
          masterSku: sku,
          variantName: rowData.variant_name?.trim() || name,
          mrpPaise: BigInt(mrpPaise),
          sellingPricePaise: BigInt(sellingPricePaise),
        },
      });
      await tx.productBarcode.create({
        data: {
          organizationId,
          variantId: variant.id,
          barcodeValue: generateInternalCode128(sku),
          barcodeType: 'INTERNAL_CODE128',
          isInternal: true,
          isPrimary: true,
          allowShared: false,
        },
      });
    }
  } else if (jobType === 'VARIANTS') {
    const slug = (rowData.product_slug ?? '').trim().toLowerCase();
    const sku = (rowData.master_sku ?? '').trim().toUpperCase();
    const mrpPaise = parseInrToPaiseStrict(rowData.mrp_inr ?? '');
    const sellingPricePaise = parseInrToPaiseStrict(rowData.selling_price_inr ?? '');
    const weightRaw = (rowData.weight_grams ?? '').trim();
    const reorderRaw = (rowData.reorder_level ?? '').trim();
    const safetyRaw = (rowData.safety_stock ?? '').trim();
    const weightGrams = weightRaw === '' ? null : Number(weightRaw);
    const reorderLevel = reorderRaw === '' ? 0 : Number(reorderRaw);
    const safetyStock = safetyRaw === '' ? 0 : Number(safetyRaw);
    if (
      !slug ||
      !sku ||
      mrpPaise === null ||
      sellingPricePaise === null ||
      (weightGrams !== null && (!Number.isInteger(weightGrams) || weightGrams < 0)) ||
      !Number.isInteger(reorderLevel) ||
      reorderLevel < 0 ||
      !Number.isInteger(safetyStock) ||
      safetyStock < 0
    ) {
      throw new DomainError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        'Valid product_slug, master_sku, prices, and non-negative integer weight_grams/reorder_level/safety_stock are required',
      );
    }
    const existingVar = await tx.productVariant.findUnique({
      where: { organizationId_masterSku: { organizationId, masterSku: sku } },
    });
    if (existingVar && importMode === 'CREATE_ONLY') {
      throw new DomainError(409, API_ERROR_CODES.CONFLICT, `SKU '${sku}' already exists`);
    }
    if (!existingVar && importMode === 'UPDATE_EXISTING') {
      throw new DomainError(404, API_ERROR_CODES.NOT_FOUND, `SKU '${sku}' not found`);
    }
    if (existingVar) {
      await tx.productVariant.update({
        where: { id: existingVar.id },
        data: {
          variantName: rowData.variant_name?.trim() || existingVar.variantName,
          mrpPaise: BigInt(mrpPaise),
          sellingPricePaise: BigInt(sellingPricePaise),
          ...(weightRaw !== '' ? { weightGrams } : {}),
          ...(reorderRaw !== '' ? { reorderLevel } : {}),
          ...(safetyRaw !== '' ? { safetyStock } : {}),
        },
      });
    } else {
      const prod = await tx.product.findUnique({
        where: { organizationId_slug: { organizationId, slug } },
      });
      if (!prod) {
        throw new DomainError(404, API_ERROR_CODES.NOT_FOUND, `Product slug '${slug}' not found`);
      }
      if (prod.productType !== 'VARIABLE') {
        throw new DomainError(400, API_ERROR_CODES.VALIDATION_ERROR, 'Additional variants can only be added to VARIABLE products');
      }
      await tx.productVariant.create({
        data: {
          organizationId,
          productId: prod.id,
          masterSku: sku,
          variantName: rowData.variant_name?.trim() || sku,
          mrpPaise: BigInt(mrpPaise),
          sellingPricePaise: BigInt(sellingPricePaise),
          weightGrams,
          reorderLevel,
          safetyStock,
        },
      });
    }
  } else {
    // OPENING_STOCK or STOCK_ADJUSTMENTS
    const sku = (rowData.master_sku ?? '').trim().toUpperCase();
    const locCode = (rowData.location_code ?? '').trim().toUpperCase();
    const qty = Number(rowData.quantity);
    if (!sku || !locCode || !Number.isInteger(qty) || qty <= 0) {
      throw new DomainError(400, API_ERROR_CODES.VALIDATION_ERROR, 'master_sku, location_code, and positive integer quantity are required');
    }
    const [variant, location] = await Promise.all([
      tx.productVariant.findUnique({
        where: { organizationId_masterSku: { organizationId, masterSku: sku } },
      }),
      tx.location.findUnique({
        where: { organizationId_code: { organizationId, code: locCode } },
      }),
    ]);
    if (!variant) throw new DomainError(404, API_ERROR_CODES.NOT_FOUND, `SKU '${sku}' not found`);
    if (!location || !location.isActive) {
      throw new DomainError(404, API_ERROR_CODES.NOT_FOUND, `Active location '${locCode}' not found`);
    }

    const costRaw = (rowData.unit_cost_inr ?? '').trim();
    let unitCostPaise: number | undefined;
    if (costRaw !== '') {
      const parsedCost = parseInrToPaiseStrict(costRaw);
      if (parsedCost === null) {
        throw new DomainError(400, API_ERROR_CODES.VALIDATION_ERROR, `Invalid unit_cost_inr '${costRaw}'`);
      }
      unitCostPaise = parsedCost;
    }

    let movementType: CoreStockMutationType = 'OPENING_STOCK';
    if (jobType === 'STOCK_ADJUSTMENTS') {
      const rawType = (rowData.movement_type ?? 'POSITIVE_ADJUSTMENT').trim().toUpperCase() as CoreStockMutationType;
      if (!VALID_STOCK_ADJUSTMENT_TYPES.has(rawType)) {
        throw new DomainError(400, API_ERROR_CODES.VALIDATION_ERROR, `Invalid movement_type '${rawType}'`);
      }
      movementType = rawType;
    }

    await executeStockMutationInTx(tx, {
      organizationId,
      actorUserId,
      actorRole,
      variantId: variant.id,
      locationId: location.id,
      movementType,
      quantity: qty,
      unitCostPaise,
      reason: rowData.reason?.trim() || `Import job ${jobId}`,
      referenceType: 'import_job',
      referenceId: jobId,
      idempotencyKey: `imp:${jobId}:row:${String(rowNumber)}`,
      correlationId,
    });
  }

  await tx.importJobRow.update({
    where: { id: params.rowId },
    data: { status: 'APPLIED', errorMessage: null, appliedAt: new Date() },
  });
}
