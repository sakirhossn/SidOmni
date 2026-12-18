import {
  RateLimitedError,
  decryptChannelCredentials,
  getChannelAdapter,
  isLocalhostTestAllowed,
  type ChannelCredentialsPayload,
  type ChannelPlatform,
  type EncryptedCredentialsEnvelope,
  type NormalizedChannelOrder,
  type NormalizedChannelShipmentUpdate,
} from '@sidomni/channel-adapters';
import { Prisma, type PrismaClient } from '@prisma/client';
import { hasPermission, type RoleCode } from '@sidomni/shared';
import { createHash, randomUUID } from 'node:crypto';
import {
  computeVariantAvailableToSellInTx,
  resolveAuthorizedLocationScope,
} from './inventory-core';
import {
  cancelOrderInTx,
  getVirtualKitSnapshotInTx,
  lockOrderAndItemsForUpdate,
  reserveOrderItemInTx,
} from './oms-core';
import { runInTenantTransaction } from './tenant-context';

const SYNCABLE_API_PLATFORMS = new Set<ChannelPlatform>([
  'SHOPIFY',
  'WOOCOMMERCE',
  'CUSTOM_WEB',
  'AMAZON',
  'FLIPKART',
]);

export class ChannelSyncLeaseLostError extends Error {}

async function assertAndRenewLease(
  tx: Prisma.TransactionClient,
  organizationId: string,
  jobId: string,
  workerId: string,
  leaseToken: string,
): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    UPDATE public.channel_sync_jobs
    SET claimed_at = NOW()
    WHERE id = ${jobId}::uuid
      AND organization_id = ${organizationId}::uuid
      AND claimed_by = ${workerId}
      AND lease_token = ${leaseToken}
      AND status = 'PROCESSING'
    RETURNING id
  `;
  if (!rows[0]) {
    throw new ChannelSyncLeaseLostError(`Lease lost for channel sync job ${jobId}`);
  }
}

export interface ChannelSyncCounts {
  imported: number;
  updated: number;
  skipped: number;
  failed: number;
  pending: number;
}

/**
 * Authoritative single-path normalized channel order ingestion used by API, Worker, and Exception Resolution.
 */
export async function ingestNormalizedChannelOrderInTx(
  tx: Prisma.TransactionClient,
  params: {
    organizationId: string;
    account: {
      id: string;
      platform: string;
      defaultLocationId: string | null;
      createdByUserId: string;
    };
    normOrder: NormalizedChannelOrder;
  actorUserId: string;
  actorRole?: RoleCode;
  correlationId: string;
}): Promise<{ outcome: 'IMPORTED' | 'UPDATED' | 'SKIPPED' | 'EXCEPTION'; orderId?: string; exceptionCount: number }> {
  const { organizationId, account, normOrder, actorUserId, actorRole = 'OPS_MANAGER', correlationId } = params;
  const platform = account.platform as ChannelPlatform;
  const extUpdatedAt = new Date(normOrder.updatedAt || normOrder.createdAt || new Date().toISOString());

  // 1. Validate currency & original channel financial consistency (never silently recalculate)
  const expectedTotal =
    normOrder.subtotalPaise - normOrder.discountPaise + normOrder.taxPaise + normOrder.shippingPaise;
  if (
    normOrder.currency.toUpperCase() !== 'INR' ||
    normOrder.totalPaise < 0 ||
    (normOrder.subtotalPaise > 0 && Math.abs(expectedTotal - normOrder.totalPaise) > 100)
  ) {
    await tx.channelOrderException.upsert({
      where: {
        organizationId_channelAccountId_externalOrderId_externalSku: {
          organizationId,
          channelAccountId: account.id,
          externalOrderId: normOrder.externalOrderId,
          externalSku: '__ORDER_FINANCIAL__',
        },
      },
      update: {
        exceptionType: 'DATA_INCONSISTENCY',
        reason: `Inconsistent channel financial totals or unsupported currency (${normOrder.currency}, total=${String(normOrder.totalPaise)}, expected=${String(expectedTotal)})`,
        payloadJson: normOrder as unknown as Prisma.InputJsonValue,
        status: 'OPEN',
      },
      create: {
        organizationId,
        channelAccountId: account.id,
        externalOrderId: normOrder.externalOrderId,
        externalSku: '__ORDER_FINANCIAL__',
        exceptionType: 'DATA_INCONSISTENCY',
        reason: `Inconsistent channel financial totals or unsupported currency (${normOrder.currency}, total=${String(normOrder.totalPaise)}, expected=${String(expectedTotal)})`,
        payloadJson: normOrder as unknown as Prisma.InputJsonValue,
        status: 'OPEN',
      },
    });
    return { outcome: 'EXCEPTION', exceptionCount: 1 };
  }

  // Lock existing order row BEFORE reading mutable state, then revalidate after locking
  const existingLookup = await tx.order.findFirst({
    where: { organizationId, channelAccountId: account.id, externalOrderId: normOrder.externalOrderId },
    select: { id: true },
  });
  if (existingLookup) {
    await lockOrderAndItemsForUpdate(tx, organizationId, existingLookup.id);
  }
  const existing = existingLookup
    ? await tx.order.findFirst({
        where: { id: existingLookup.id, organizationId },
        include: { items: true },
      })
    : null;

  // 2. Prevent delayed events from resurrecting cancelled orders or applying stale updates
  if (existing?.status === 'CANCELLED') {
    return { outcome: 'SKIPPED', orderId: existing.id, exceptionCount: 0 };
  }
  if (existing?.externalUpdatedAt && extUpdatedAt <= existing.externalUpdatedAt) {
    return { outcome: 'SKIPPED', orderId: existing.id, exceptionCount: 0 };
  }

  // 3. Cancellation handling (authoritative OMS cancellation + pre-creation tombstone)
  if (normOrder.fulfilmentStatus === 'CANCELLED') {
    if (!existing) {
      // Persist external cancellation state even before internal order creation so delayed events cannot resurrect it
      const orderNumber = `ORD-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
      const cancelledOrder = await tx.order.create({
        data: {
          organizationId,
          orderNumber,
          externalOrderId: normOrder.externalOrderId,
          sourceType: ['AMAZON', 'FLIPKART', 'MEESHO'].includes(platform) ? 'MARKETPLACE' : 'WEBSITE',
          channelCode: platform,
          channelAccountId: account.id,
          status: 'CANCELLED',
          cancelledAt: new Date(),
          externalUpdatedAt: extUpdatedAt,
          allocatedLocationId: account.defaultLocationId,
          currency: normOrder.currency.slice(0, 3),
          subtotalPaise: BigInt(normOrder.subtotalPaise),
          discountPaise: BigInt(normOrder.discountPaise),
          taxPaise: BigInt(normOrder.taxPaise),
          shippingPaise: BigInt(normOrder.shippingPaise),
          totalPaise: BigInt(normOrder.totalPaise),
          gstType: normOrder.gstType,
          sourceSnapshotJson: {
            externalOrderNumber: normOrder.externalOrderNumber,
            financialStatus: normOrder.financialStatus,
            fulfilmentStatus: normOrder.fulfilmentStatus,
            fulfilmentChannel: normOrder.fulfilmentChannel ?? null,
            preCreationCancellation: true,
          },
          idempotencyKey: `ch-ord:${account.id}:${normOrder.externalOrderId}`,
          createdByUserId: actorUserId,
        },
      });
      await tx.orderEvent.create({
        data: {
          organizationId,
          orderId: cancelledOrder.id,
          eventType: 'ORDER_CANCELLED',
          toStatus: 'CANCELLED',
          summary: `Persisted pre-creation cancellation from ${platform} (${normOrder.externalOrderNumber})`,
          actorUserId,
          correlationId,
        },
      });
      return { outcome: 'UPDATED', orderId: cancelledOrder.id, exceptionCount: 0 };
    }
    if (!['CANCELLED', 'DELIVERED', 'RETURNED'].includes(existing.status)) {
      await cancelOrderInTx(tx, {
        organizationId,
        orderId: existing.id,
        actorUserId,
        actorRole,
        reason: `Channel cancellation (${platform})`,
        idempotencyKey: `ch-can:${account.id}:${normOrder.externalOrderId}:${extUpdatedAt.toISOString()}`,
        correlationId,
        externalUpdatedAt: extUpdatedAt,
        systemInternal: true,
      });
      return { outcome: 'UPDATED', orderId: existing.id, exceptionCount: 0 };
    }
    return { outcome: 'SKIPPED', orderId: existing.id, exceptionCount: 0 };
  }

  if (existing) {
    await tx.order.update({
      where: { id: existing.id },
      data: { externalUpdatedAt: extUpdatedAt },
    });
    return { outcome: 'UPDATED', orderId: existing.id, exceptionCount: 0 };
  }

  // 4. Resolve SKU mappings & record UNMAPPED_SKU exceptions if any item is unmapped
  const isAlreadyFulfilled = normOrder.fulfilmentStatus === 'FULFILLED';
  const isPartiallyFulfilled = normOrder.fulfilmentStatus === 'PARTIAL';
  const isMarketplaceFulfilled = normOrder.fulfilmentChannel === 'AFN';

  const mappedItems: Array<{
    variantId: string;
    externalLineId: string | null;
    skuSnapshot: string;
    productNameSnapshot: string;
    hsnCodeSnapshot: string | null;
    gstRateBps: number;
    quantity: number;
    shippedQty: number;
    unitPricePaise: bigint;
    discountPaise: bigint;
    taxablePaise: bigint;
    cgstPaise: bigint;
    sgstPaise: bigint;
    igstPaise: bigint;
    lineTotalPaise: bigint;
    componentSnapshotsJson: Array<{ componentVariantId: string; ratioQty: number }>;
  }> = [];
  let exceptionCount = 0;

  for (const item of normOrder.items) {
    const sku = item.externalSku.trim();
    const mapping = sku
      ? await tx.channelSkuMapping.findFirst({
          where: { organizationId, channelAccountId: account.id, externalSku: sku, isActive: true },
        })
      : null;

    const variant = mapping
      ? await tx.productVariant.findFirst({
          where: { id: mapping.variantId, organizationId },
          include: { product: true, bundleComponents: { orderBy: { componentVariantId: 'asc' } } },
        })
      : sku
        ? await tx.productVariant.findUnique({
            where: { organizationId_masterSku: { organizationId, masterSku: sku.toUpperCase() } },
            include: { product: true, bundleComponents: { orderBy: { componentVariantId: 'asc' } } },
          })
        : null;

    if (!variant || variant.status !== 'ACTIVE' || variant.product.status !== 'ACTIVE') {
      exceptionCount++;
      await tx.channelOrderException.upsert({
        where: {
          organizationId_channelAccountId_externalOrderId_externalSku: {
            organizationId,
            channelAccountId: account.id,
            externalOrderId: normOrder.externalOrderId,
            externalSku: sku || item.externalLineId,
          },
        },
        update: {
          exceptionType: 'UNMAPPED_SKU',
          reason: `Unmapped or inactive SKU '${sku || item.externalLineId}'`,
          payloadJson: normOrder as unknown as Prisma.InputJsonValue,
          status: 'OPEN',
        },
        create: {
          organizationId,
          channelAccountId: account.id,
          externalOrderId: normOrder.externalOrderId,
          externalSku: sku || item.externalLineId,
          exceptionType: 'UNMAPPED_SKU',
          reason: `Unmapped or inactive SKU '${sku || item.externalLineId}'`,
          payloadJson: normOrder as unknown as Prisma.InputJsonValue,
          status: 'OPEN',
        },
      });
    } else {
      const kitSnap = await getVirtualKitSnapshotInTx(tx, organizationId, variant.id);
      const gross = BigInt(item.quantity) * BigInt(item.unitPricePaise);
      const taxable = gross - BigInt(item.discountPaise);
      const itemTax = BigInt(item.taxPaise);
      const igstPaise = normOrder.gstType === 'INTER_STATE' ? itemTax : 0n;
      const cgstPaise = normOrder.gstType === 'INTRA_STATE' ? itemTax / 2n : 0n;
      const sgstPaise = normOrder.gstType === 'INTRA_STATE' ? itemTax - cgstPaise : 0n;
      const shippedQty = isAlreadyFulfilled
        ? item.quantity
        : isPartiallyFulfilled
          ? Math.min(item.quantity, Math.max(0, item.fulfilledQuantity ?? 0))
          : 0;
      mappedItems.push({
        variantId: variant.id,
        externalLineId: item.externalLineId || null,
        skuSnapshot: variant.masterSku,
        productNameSnapshot: `${variant.product.name} — ${variant.variantName}`,
        hsnCodeSnapshot: variant.product.hsnCode,
        gstRateBps: variant.product.gstRateBps,
        quantity: item.quantity,
        shippedQty,
        unitPricePaise: BigInt(item.unitPricePaise),
        discountPaise: BigInt(item.discountPaise),
        taxablePaise: taxable,
        cgstPaise,
        sgstPaise,
        igstPaise,
        lineTotalPaise: taxable + itemTax,
        componentSnapshotsJson: kitSnap,
      });
    }
  }

  if (exceptionCount > 0 || mappedItems.length === 0) {
    return { outcome: 'EXCEPTION', exceptionCount: Math.max(1, exceptionCount) };
  }

  // 5. Upsert Customer scoped by channel account (minimizing PII) & snapshot shipping address
  let customerId: string | null = null;
  if (normOrder.customer?.fullName) {
    const acctPrefix = account.id.replace(/-/g, '').slice(0, 8).toUpperCase();
    const custDigest = normOrder.customer.externalCustomerId
      ? createHash('sha256').update(`${account.id}:${normOrder.customer.externalCustomerId}`).digest('hex').slice(0, 14).toUpperCase()
      : createHash('sha256').update(`${account.id}:${normOrder.customer.fullName}`).digest('hex').slice(0, 14).toUpperCase();
    const custCode = `CH-${acctPrefix}-${custDigest}`.slice(0, 64);
    const cust = await tx.customer.upsert({
      where: { organizationId_customerCode: { organizationId, customerCode: custCode } },
      update: { fullName: normOrder.customer.fullName.slice(0, 160) },
      create: {
        organizationId,
        customerCode: custCode,
        fullName: normOrder.customer.fullName.slice(0, 160),
        customerType: 'RETAIL',
      },
    });
    customerId = cust.id;
  }

  const isMarketplaceOrder = ['AMAZON', 'FLIPKART', 'MEESHO'].includes(platform);
  const initialStatus = isAlreadyFulfilled
    ? 'DELIVERED'
    : isPartiallyFulfilled
      ? 'PARTIALLY_SHIPPED'
      : 'CONFIRMED';

  const orderNumber = `ORD-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
  const order = await tx.order.create({
    data: {
      organizationId,
      orderNumber,
      externalOrderId: normOrder.externalOrderId,
      sourceType: isMarketplaceOrder ? 'MARKETPLACE' : 'WEBSITE',
      channelCode: platform,
      channelAccountId: account.id,
      status: initialStatus,
      customerId,
      shippingSnapshotJson: normOrder.shippingAddress
        ? (normOrder.shippingAddress as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull,
      sourceSnapshotJson: {
        externalOrderNumber: normOrder.externalOrderNumber,
        financialStatus: normOrder.financialStatus,
        fulfilmentStatus: normOrder.fulfilmentStatus,
        fulfilmentChannel: normOrder.fulfilmentChannel ?? null,
        currency: normOrder.currency,
        subtotalPaise: normOrder.subtotalPaise,
        discountPaise: normOrder.discountPaise,
        taxPaise: normOrder.taxPaise,
        shippingPaise: normOrder.shippingPaise,
        totalPaise: normOrder.totalPaise,
      },
      externalUpdatedAt: extUpdatedAt,
      allocatedLocationId: isMarketplaceFulfilled ? null : account.defaultLocationId,
      currency: normOrder.currency.slice(0, 3),
      subtotalPaise: BigInt(normOrder.subtotalPaise),
      discountPaise: BigInt(normOrder.discountPaise),
      taxPaise: BigInt(normOrder.taxPaise),
      shippingPaise: BigInt(normOrder.shippingPaise),
      totalPaise: BigInt(normOrder.totalPaise),
      gstType: normOrder.gstType,
      idempotencyKey: `ch-ord:${account.id}:${normOrder.externalOrderId}`,
      createdByUserId: actorUserId,
      confirmedAt: new Date(),
      items: {
        create: mappedItems.map((m) => ({
          ...m,
          componentSnapshotsJson: m.componentSnapshotsJson,
        })),
      },
    },
    include: { items: true },
  });

  await tx.orderEvent.create({
    data: {
      organizationId,
      orderId: order.id,
      eventType: 'ORDER_CREATED',
      toStatus: order.status,
      summary: `Imported ${orderNumber} from ${platform} (${normOrder.externalOrderNumber})`,
      actorUserId,
      correlationId,
    },
  });

  // 6. Reserve stock only for remaining unfulfilled seller-fulfilled quantities (never for AFN/FBA or already-fulfilled).
  // Never suppress stock shortage errors: create an explicit STOCK_SHORTAGE exception and report accurate shortage count!
  let shortageExceptionCount = 0;
  if (!isAlreadyFulfilled && !isMarketplaceFulfilled && account.defaultLocationId) {
    let allReserved = true;
    for (const oi of order.items) {
      const qtyToReserve = oi.quantity - oi.shippedQty - oi.cancelledQty;
      if (qtyToReserve <= 0) continue;
      let reserved = false;
      let resErrMsg = 'Insufficient stock for channel reservation';
      await tx.$executeRaw`SAVEPOINT sp_ch_res`;
      try {
        await reserveOrderItemInTx(tx, {
          organizationId,
          orderId: order.id,
          orderNumber,
          item: oi,
          locationId: account.defaultLocationId,
          actorUserId,
          actorRole,
          idempotencyPrefix: 'ch-res',
          idempotencySeed: account.id,
          correlationId,
          reason: `Channel reserve for ${orderNumber}`,
          systemInternal: true,
        });
        await tx.$executeRaw`RELEASE SAVEPOINT sp_ch_res`;
        reserved = true;
      } catch (resErr) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_ch_res`;
        await tx.$executeRaw`RELEASE SAVEPOINT sp_ch_res`;
        if (resErr instanceof Error) {
          resErrMsg = resErr.message;
        }
      }
      if (!reserved) {
        allReserved = false;
        shortageExceptionCount++;
        await tx.channelOrderException.upsert({
          where: {
            organizationId_channelAccountId_externalOrderId_externalSku: {
              organizationId,
              channelAccountId: account.id,
              externalOrderId: normOrder.externalOrderId,
              externalSku: oi.skuSnapshot,
            },
          },
          update: {
            exceptionType: 'STOCK_SHORTAGE',
            reason: resErrMsg,
            payloadJson: normOrder as unknown as Prisma.InputJsonValue,
            status: 'OPEN',
            resolvedOrderId: order.id,
          },
          create: {
            organizationId,
            channelAccountId: account.id,
            externalOrderId: normOrder.externalOrderId,
            externalSku: oi.skuSnapshot,
            exceptionType: 'STOCK_SHORTAGE',
            reason: resErrMsg,
            payloadJson: normOrder as unknown as Prisma.InputJsonValue,
            status: 'OPEN',
            resolvedOrderId: order.id,
          },
        });
      }
    }
    if (allReserved && !isPartiallyFulfilled) {
      await tx.order.update({ where: { id: order.id }, data: { status: 'ALLOCATED' } });
    }
  }

  return { outcome: 'IMPORTED', orderId: order.id, exceptionCount: shortageExceptionCount };
}

/**
 * Single authoritative channel synchronization engine used by API, Background Worker, and Tests.
 */
export async function executeChannelSyncJob(
  prisma: PrismaClient,
  organizationId: string,
  jobId: string,
  workerId: string,
  correlationId: string,
): Promise<{ status: string; counts: ChannelSyncCounts; summary?: Record<string, unknown> }> {
  const leaseToken = randomUUID();
  const counts: ChannelSyncCounts = { imported: 0, updated: 0, skipped: 0, failed: 0, pending: 0 };

  const claimed = await runInTenantTransaction(prisma, organizationId, async (tx) => {
    const rows = await tx.$queryRaw<
      Array<{
        id: string;
        channel_account_id: string;
        job_type: string;
        attempts: number;
        max_attempts: number;
        payload_json: Record<string, unknown>;
        created_by_user_id: string | null;
        expected_credential_revision: number | null;
      }>
    >`
      UPDATE public.channel_sync_jobs
      SET status = 'PROCESSING', claimed_at = NOW(), claimed_by = ${workerId},
          lease_token = ${leaseToken}, attempts = attempts + 1
      WHERE id = ${jobId}::uuid
        AND organization_id = ${organizationId}::uuid
        AND (
          status = 'QUEUED'
          OR (status = 'PROCESSING' AND claimed_at < NOW() - INTERVAL '5 minutes')
        )
        AND (next_retry_at IS NULL OR next_retry_at <= NOW())
      RETURNING id, channel_account_id, job_type, attempts, max_attempts, payload_json, created_by_user_id, expected_credential_revision
    `;
    return rows[0] ?? null;
  });

  if (!claimed) {
    return { status: 'SKIPPED_ALREADY_CLAIMED', counts };
  }

  let accountIdForError = claimed.channel_account_id;
  let expectedRevForError: number | null = claimed.expected_credential_revision;

  try {
    // Revalidate account status, credential revision, integration mode, and actor permissions/location scope
    const { acct, actorRole } = await runInTenantTransaction(prisma, organizationId, async (tx) => {
      await assertAndRenewLease(tx, organizationId, claimed.id, workerId, leaseToken);
      const found = await tx.channelAccount.findFirst({
        where: { id: claimed.channel_account_id, organizationId },
      });
      if (!found || !found.encryptedCredentialsJson || !SYNCABLE_API_PLATFORMS.has(found.platform as ChannelPlatform)) {
        throw new Error('Channel account missing credentials or unsupported platform for API sync');
      }
      if (found.integrationMode === 'FILE_BASED' || found.status === 'FILE_BASED' || found.status === 'API_ACCESS_PENDING') {
        throw new Error(`Channel account is ${found.status}; live API synchronization is not enabled`);
      }
      if (['REVOKED', 'DISCONNECTED', 'AUTH_EXPIRED', 'PAUSED'].includes(found.status)) {
        throw new Error(`Channel account is ${found.status}; synchronization aborted`);
      }
      if (
        claimed.expected_credential_revision !== null &&
        found.credentialRevision !== claimed.expected_credential_revision
      ) {
        throw new Error(
          `Channel credential revision changed (expected=${String(claimed.expected_credential_revision)}, current=${String(found.credentialRevision)}); synchronization aborted`,
        );
      }

      const actorId = claimed.created_by_user_id ?? found.createdByUserId;
      const membership = await tx.orgMembership.findUnique({
        where: { organizationId_userId: { organizationId, userId: actorId } },
        select: { isActive: true, role: { select: { code: true } } },
      });
      if (!membership || !membership.isActive) {
        throw new Error('Channel sync actor membership is inactive or revoked; synchronization aborted');
      }
      const role = membership.role.code as RoleCode;
      if (
        !hasPermission(role, 'order:manage') &&
        !hasPermission(role, 'channel:credentials') &&
        !hasPermission(role, 'warehouse:operate')
      ) {
        throw new Error(`User role ${role} lacks synchronization permission; synchronization aborted`);
      }
      if (found.defaultLocationId) {
        const scope = await resolveAuthorizedLocationScope(tx, organizationId, actorId, role);
        if (scope.locationIds !== null && !scope.locationIds.has(found.defaultLocationId)) {
          throw new Error('Actor lacks authorized warehouse location access for this channel account');
        }
      }

      await tx.channelAccount.updateMany({
        where: {
          id: found.id,
          organizationId,
          credentialRevision: found.credentialRevision,
          status: { notIn: ['REVOKED', 'DISCONNECTED', 'PAUSED', 'API_ACCESS_PENDING', 'FILE_BASED'] },
        },
        data: { status: 'SYNCHRONIZING' },
      });
      return { acct: found, actorRole: role };
    });
    accountIdForError = acct.id;
    expectedRevForError = acct.credentialRevision;

    const platform = acct.platform as ChannelPlatform;
    const adapter = getChannelAdapter(platform);
    const creds = decryptChannelCredentials(
      organizationId,
      acct.id,
      acct.encryptedCredentialsJson as unknown as EncryptedCredentialsEnvelope,
    ) as ChannelCredentialsPayload;

    const allowInsecure = isLocalhostTestAllowed(Boolean(claimed.payload_json.allowInsecureLocalhostForTest));
    const ctx = {
      organizationId,
      accountId: acct.id,
      platform,
      credentials: creds,
      allowInsecureLocalhostForTest: allowInsecure,
    };
    const actorUserId = claimed.created_by_user_id ?? acct.createdByUserId;

    if (claimed.job_type === 'ORDER_PULL' || claimed.job_type === 'RECONCILE') {
      const since = acct.ordersLastSyncAt
        ? new Date(acct.ordersLastSyncAt.getTime() - 15 * 60_000)
        : undefined;
      let cursor: string | undefined = undefined;
      let lastCursor: string | null = acct.ordersCursor;

      do {
        await runInTenantTransaction(prisma, organizationId, async (tx) => {
          await assertAndRenewLease(tx, organizationId, claimed.id, workerId, leaseToken);
        });
        const page = await adapter.fetchOrders(ctx, { since, cursor, limit: 100 });
        await runInTenantTransaction(prisma, organizationId, async (tx) => {
          await assertAndRenewLease(tx, organizationId, claimed.id, workerId, leaseToken);
          // Revalidate credentials, revision, and membership were not revoked mid-sync
          const freshAcct = await tx.channelAccount.findFirst({
            where: { id: acct.id, organizationId },
            select: { status: true, encryptedCredentialsJson: true, credentialRevision: true },
          });
          if (
            !freshAcct?.encryptedCredentialsJson ||
            ['REVOKED', 'DISCONNECTED', 'PAUSED'].includes(freshAcct.status) ||
            freshAcct.credentialRevision !== acct.credentialRevision
          ) {
            throw new Error('Channel credentials or status changed/revoked during synchronization');
          }

          for (const ord of page.items) {
            const res = await ingestNormalizedChannelOrderInTx(tx, {
              organizationId,
              account: acct,
              normOrder: ord,
              actorUserId,
              actorRole,
              correlationId,
            });
            if (res.outcome === 'IMPORTED') {
              counts.imported++;
              if (res.exceptionCount > 0) counts.failed += res.exceptionCount;
            } else if (res.outcome === 'UPDATED') counts.updated++;
            else if (res.outcome === 'SKIPPED') counts.skipped++;
            else counts.failed += res.exceptionCount;
          }
          if (page.nextCursor) {
            lastCursor = page.nextCursor;
            await tx.channelAccount.updateMany({
              where: {
                id: acct.id,
                organizationId,
                credentialRevision: acct.credentialRevision,
                status: { notIn: ['REVOKED', 'DISCONNECTED', 'PAUSED', 'API_ACCESS_PENDING', 'FILE_BASED'] },
              },
              data: { ordersCursor: lastCursor, syncCursor: lastCursor },
            });
          }
        });
        cursor = page.nextCursor ?? undefined;
      } while (cursor);

      await runInTenantTransaction(prisma, organizationId, async (tx) => {
        await assertAndRenewLease(tx, organizationId, claimed.id, workerId, leaseToken);
        await tx.channelAccount.updateMany({
          where: {
            id: acct.id,
            organizationId,
            credentialRevision: acct.credentialRevision,
            status: { notIn: ['REVOKED', 'DISCONNECTED', 'PAUSED', 'API_ACCESS_PENDING', 'FILE_BASED'] },
          },
          data: {
            status: counts.failed > 0 ? 'PARTIALLY_SYNCED' : 'CONNECTED',
            lastSyncAt: new Date(),
            ordersLastSyncAt: new Date(),
            ordersCursor: lastCursor,
            syncCursor: lastCursor,
            lastError: null,
          },
        });
      });
    } else if (claimed.job_type === 'CATALOGUE_PULL') {
      let cursor: string | undefined = undefined;
      let lastCursor: string | null = acct.catalogueCursor;
      do {
        await runInTenantTransaction(prisma, organizationId, async (tx) => {
          await assertAndRenewLease(tx, organizationId, claimed.id, workerId, leaseToken);
        });
        const page = await adapter.fetchListings(ctx, { cursor, limit: 100 });
        await runInTenantTransaction(prisma, organizationId, async (tx) => {
          await assertAndRenewLease(tx, organizationId, claimed.id, workerId, leaseToken);
          for (const listing of page.items) {
            if (!listing.externalSku) {
              counts.skipped++;
              continue;
            }
            const existingMap = await tx.channelSkuMapping.findUnique({
              where: {
                organizationId_channelAccountId_externalSku: {
                  organizationId,
                  channelAccountId: acct.id,
                  externalSku: listing.externalSku,
                },
              },
            });
            const variant = existingMap
              ? await tx.productVariant.findFirst({ where: { id: existingMap.variantId, organizationId } })
              : await tx.productVariant.findUnique({
                  where: { organizationId_masterSku: { organizationId, masterSku: listing.externalSku.toUpperCase() } },
                });
            if (!variant) {
              // Record unmapped catalogue item for explicit review and mapping workflow
              await tx.channelOrderException.upsert({
                where: {
                  organizationId_channelAccountId_externalOrderId_externalSku: {
                    organizationId,
                    channelAccountId: acct.id,
                    externalOrderId: `CAT:${listing.externalProductId}`,
                    externalSku: listing.externalSku,
                  },
                },
                update: {
                  exceptionType: 'UNMAPPED_CATALOGUE_SKU',
                  reason: `Unmapped channel listing '${listing.title}' (SKU: ${listing.externalSku})`,
                  payloadJson: listing as unknown as Prisma.InputJsonValue,
                  status: 'OPEN',
                },
                create: {
                  organizationId,
                  channelAccountId: acct.id,
                  externalOrderId: `CAT:${listing.externalProductId}`,
                  externalSku: listing.externalSku,
                  exceptionType: 'UNMAPPED_CATALOGUE_SKU',
                  reason: `Unmapped channel listing '${listing.title}' (SKU: ${listing.externalSku})`,
                  payloadJson: listing as unknown as Prisma.InputJsonValue,
                  status: 'OPEN',
                },
              });
              counts.pending++;
              continue;
            }
            await tx.channelSkuMapping.upsert({
              where: {
                organizationId_channelAccountId_externalSku: {
                  organizationId,
                  channelAccountId: acct.id,
                  externalSku: listing.externalSku,
                },
              },
              update: {
                externalProductId: listing.externalProductId,
                externalVariantId: listing.externalVariantId,
                externalInventoryItemId: listing.externalInventoryItemId ?? null,
                externalTitle: listing.title.slice(0, 255),
                externalPricePaise: BigInt(Math.max(0, listing.pricePaise)),
                lastSyncedAt: new Date(),
              },
              create: {
                organizationId,
                channelAccountId: acct.id,
                variantId: variant.id,
                externalProductId: listing.externalProductId,
                externalVariantId: listing.externalVariantId,
                externalInventoryItemId: listing.externalInventoryItemId ?? null,
                externalSku: listing.externalSku,
                externalTitle: listing.title.slice(0, 255),
                externalPricePaise: BigInt(Math.max(0, listing.pricePaise)),
                lastSyncedAt: new Date(),
              },
            });
            if (existingMap) counts.updated++;
            else counts.imported++;
          }
          if (page.nextCursor) {
            lastCursor = page.nextCursor;
            await tx.channelAccount.updateMany({
              where: {
                id: acct.id,
                organizationId,
                credentialRevision: acct.credentialRevision,
                status: { notIn: ['REVOKED', 'DISCONNECTED', 'PAUSED', 'API_ACCESS_PENDING', 'FILE_BASED'] },
              },
              data: { catalogueCursor: lastCursor, syncCursor: lastCursor },
            });
          }
        });
        cursor = page.nextCursor ?? undefined;
      } while (cursor);

      await runInTenantTransaction(prisma, organizationId, async (tx) => {
        await assertAndRenewLease(tx, organizationId, claimed.id, workerId, leaseToken);
        await tx.channelAccount.updateMany({
          where: {
            id: acct.id,
            organizationId,
            credentialRevision: acct.credentialRevision,
            status: { notIn: ['REVOKED', 'DISCONNECTED', 'PAUSED', 'API_ACCESS_PENDING', 'FILE_BASED'] },
          },
          data: {
            status: counts.pending > 0 ? 'PARTIALLY_SYNCED' : 'CONNECTED',
            lastSyncAt: new Date(),
            catalogueLastSyncAt: new Date(),
            catalogueCursor: lastCursor,
            lastError: null,
          },
        });
      });
    } else if (claimed.job_type === 'INVENTORY_PUSH') {
      if (!acct.defaultLocationId) {
        throw new Error('Default warehouse location is required for INVENTORY_PUSH');
      }
      const defaultLocId = acct.defaultLocationId;
      const updates = await runInTenantTransaction(prisma, organizationId, async (tx) => {
        await assertAndRenewLease(tx, organizationId, claimed.id, workerId, leaseToken);
        const freshAcct = await tx.channelAccount.findFirst({
          where: { id: acct.id, organizationId },
          select: { status: true, encryptedCredentialsJson: true, credentialRevision: true },
        });
        if (
          !freshAcct?.encryptedCredentialsJson ||
          ['REVOKED', 'DISCONNECTED', 'PAUSED'].includes(freshAcct.status) ||
          freshAcct.credentialRevision !== acct.credentialRevision
        ) {
          throw new Error('Channel credentials or status changed/revoked before inventory push');
        }
        const mappings = await tx.channelSkuMapping.findMany({
          where: { organizationId, channelAccountId: acct.id, isActive: true, syncInventory: true },
        });
        const out: Array<{
          externalProductId?: string;
          externalVariantId?: string;
          externalInventoryItemId?: string;
          externalSku: string;
          availableQty: number;
          locationExternalId?: string;
        }> = [];
        for (const m of mappings) {
          const ats = await computeVariantAvailableToSellInTx(tx, organizationId, m.variantId, defaultLocId);
          out.push({
            externalProductId: m.externalProductId ?? undefined,
            externalVariantId: m.externalVariantId ?? undefined,
            externalInventoryItemId: m.externalInventoryItemId ?? undefined,
            externalSku: m.externalSku,
            availableQty: ats,
            locationExternalId: acct.externalLocationId ?? undefined,
          });
        }
        return out;
      });
      const pushRes = await adapter.updateInventory(ctx, updates);
      if (!pushRes.success) {
        throw new Error(pushRes.message || `Inventory push failed (${pushRes.errorCode ?? 'UPSTREAM_ERROR'})`);
      }
      counts.updated = pushRes.processedCount;

      await runInTenantTransaction(prisma, organizationId, async (tx) => {
        await assertAndRenewLease(tx, organizationId, claimed.id, workerId, leaseToken);
        await tx.channelAccount.updateMany({
          where: {
            id: acct.id,
            organizationId,
            credentialRevision: acct.credentialRevision,
            status: { notIn: ['REVOKED', 'DISCONNECTED', 'PAUSED', 'API_ACCESS_PENDING', 'FILE_BASED'] },
          },
          data: { status: 'CONNECTED', lastSyncAt: new Date(), inventoryLastSyncAt: new Date(), lastError: null },
        });
      });
    } else if (claimed.job_type === 'TRACKING_PUSH') {
      const shipment = claimed.payload_json.shipment as NormalizedChannelShipmentUpdate | undefined;
      if (!shipment?.externalOrderId || !shipment.trackingNumber) {
        throw new Error('TRACKING_PUSH payload requires shipment.externalOrderId and trackingNumber');
      }
      const res = await adapter.updateTracking(ctx, shipment);
      if (!res.success) {
        throw new Error(res.message || `Tracking push failed (${res.errorCode ?? 'UPSTREAM_ERROR'})`);
      }
      counts.updated = res.processedCount;
      await runInTenantTransaction(prisma, organizationId, async (tx) => {
        await assertAndRenewLease(tx, organizationId, claimed.id, workerId, leaseToken);
        await tx.channelAccount.updateMany({
          where: {
            id: acct.id,
            organizationId,
            credentialRevision: acct.credentialRevision,
            status: { notIn: ['REVOKED', 'DISCONNECTED', 'PAUSED', 'API_ACCESS_PENDING', 'FILE_BASED'] },
          },
          data: { status: 'CONNECTED', lastSyncAt: new Date(), lastError: null },
        });
      });
    } else if (claimed.job_type === 'WEBHOOK_PROCESS') {
      const webhookEventId =
        typeof claimed.payload_json.webhookEventId === 'string' ? claimed.payload_json.webhookEventId : '';
      await runInTenantTransaction(prisma, organizationId, async (tx) => {
        await assertAndRenewLease(tx, organizationId, claimed.id, workerId, leaseToken);
        const ev = await tx.channelWebhookEvent.findFirst({ where: { id: webhookEventId, organizationId } });
        if (ev) {
          const parsed = ev.payloadJson as { order?: NormalizedChannelOrder };
          if (parsed.order) {
            const res = await ingestNormalizedChannelOrderInTx(tx, {
              organizationId,
              account: acct,
              normOrder: parsed.order,
              actorUserId,
              actorRole,
              correlationId,
            });
            if (res.outcome === 'IMPORTED') {
              counts.imported++;
              if (res.exceptionCount > 0) counts.failed += res.exceptionCount;
            } else if (res.outcome === 'UPDATED') counts.updated++;
            else if (res.outcome === 'SKIPPED') counts.skipped++;
            else counts.failed += res.exceptionCount;
          }
          await tx.channelWebhookEvent.update({
            where: { id: ev.id },
            data: { status: 'PROCESSED', processedAt: new Date() },
          });
        }
        await tx.channelAccount.updateMany({
          where: {
            id: acct.id,
            organizationId,
            credentialRevision: acct.credentialRevision,
            status: { notIn: ['REVOKED', 'DISCONNECTED', 'PAUSED', 'API_ACCESS_PENDING', 'FILE_BASED'] },
          },
          data: { status: counts.failed > 0 ? 'PARTIALLY_SYNCED' : 'CONNECTED', lastSyncAt: new Date(), lastError: null },
        });
      });
    }

    await runInTenantTransaction(prisma, organizationId, async (tx) => {
      await tx.channelSyncJob.updateMany({
        where: { id: claimed.id, organizationId, claimedBy: workerId, leaseToken },
        data: {
          status: 'COMPLETED',
          importedCount: counts.imported,
          updatedCount: counts.updated,
          skippedCount: counts.skipped,
          failedCount: counts.failed,
          pendingCount: counts.pending,
          summaryJson: counts as unknown as Prisma.InputJsonValue,
          completedAt: new Date(),
          lastError: null,
        },
      });
    });

    return { status: 'COMPLETED', counts, summary: counts as unknown as Record<string, unknown> };
  } catch (err) {
    if (err instanceof ChannelSyncLeaseLostError) {
      return { status: 'LEASE_LOST', counts };
    }
    const msg = err instanceof Error ? err.message : 'Channel sync failed';
    const isAuthErr = msg.includes('401') || msg.includes('403') || msg.includes('AUTH_') || msg.includes('revoked');
    const isDeterministicConfigErr =
      msg.includes('missing credentials') ||
      msg.includes('unsupported platform') ||
      msg.includes('live API synchronization is not enabled') ||
      msg.includes('synchronization aborted') ||
      msg.includes('lacks synchronization permission') ||
      msg.includes('lacks authorized warehouse');
    const isExhausted = claimed.attempts >= claimed.max_attempts || isAuthErr || isDeterministicConfigErr;
    const retrySeconds =
      err instanceof RateLimitedError
        ? err.retryAfterSeconds
        : Math.min(300, 15 * 2 ** Math.max(0, claimed.attempts - 1));
    const nextRetryAt = isExhausted ? null : new Date(Date.now() + retrySeconds * 1000);
    const nextStatus = isExhausted ? 'DEAD_LETTER' : 'QUEUED';
    const nextAccountStatus = isAuthErr
      ? 'AUTH_EXPIRED'
      : msg.includes('missing credentials')
        ? 'API_ACCESS_PENDING'
        : 'SYNC_FAILED';

    await runInTenantTransaction(prisma, organizationId, async (tx) => {
      await tx.channelSyncJob.updateMany({
        where: { id: claimed.id, organizationId, claimedBy: workerId, leaseToken },
        data: {
          status: nextStatus,
          lastError: msg,
          nextRetryAt,
          failedCount: counts.failed + 1,
          ...(isExhausted ? { deadLetteredAt: new Date(), completedAt: new Date() } : {}),
        },
      });
      await tx.channelAccount.updateMany({
        where: {
          id: accountIdForError,
          organizationId,
          ...(expectedRevForError !== null ? { credentialRevision: expectedRevForError } : {}),
          status: { notIn: ['REVOKED', 'DISCONNECTED', 'PAUSED', 'API_ACCESS_PENDING', 'FILE_BASED'] },
        },
        data: {
          status: nextAccountStatus,
          lastError: msg,
        },
      });
    });
    return { status: nextStatus, counts };
  }
}
