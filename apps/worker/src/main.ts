import {
  REQUIRED_IMPORT_PERMISSION,
  createPrismaClient,
  executeImportRowInTx,
  executeStockMutationInTx,
  loadLocalDevEnv,
  recalculateOrderFulfilmentStatusInTx,
  runInTenantTransaction,
} from '@sidomni/database';
import {
  ROLE_PERMISSIONS,
  hasPermission,
  validateServerEnv,
  type RoleCode,
} from '@sidomni/shared';
import { PgBoss } from 'pg-boss';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { DEFAULT_JOB_RETRY_OPTIONS, MAX_OUTBOX_ATTEMPTS, QUEUE_LEASE_SECONDS } from './job-runner';
import {
  processChannelSyncJob,
  recoverAbandonedChannelSyncJobs,
  scheduleChannelReconciliation,
} from './channels-sync';
import { logStructured } from './logger';

interface ImportWorkerPayload {
  organizationId: string;
  jobId: string;
  actorUserId?: string;
}

class LeaseLostError extends Error {
  constructor(message = 'Worker lease lost or stolen') {
    super(message);
  }
}

class PermissionRevokedError extends Error {}

export async function processQueuedImportJob(
  prisma: ReturnType<typeof createPrismaClient>,
  payload: ImportWorkerPayload,
  workerId: string,
  correlationId: string,
): Promise<{ status: string; applied: number; failed: number }> {
  const { organizationId, jobId } = payload;
  const leaseToken = randomUUID();

  // Step 1: Claim job with exclusive lease token, bind to persisted creator identity, revalidate permissions
  const claimResult = await runInTenantTransaction(prisma, organizationId, async (tx) => {
    const claimedRows = await tx.$queryRaw<
      Array<{ id: string; job_type: string; import_mode: string; status: string; created_by_user_id: string }>
    >`
      UPDATE public.import_jobs
      SET status = 'PROCESSING', claimed_at = NOW(), claimed_by = ${workerId}, lease_token = ${leaseToken}
      WHERE id = ${jobId}::uuid
        AND organization_id = ${organizationId}::uuid
        AND (
          status = 'QUEUED'
          OR (status = 'PROCESSING' AND claimed_at < NOW() - INTERVAL '2 minutes')
        )
      RETURNING id, job_type, import_mode, status, created_by_user_id
    `;
    const job = claimedRows[0];
    if (!job) {
      return { kind: 'SKIPPED' as const };
    }

    // Bind strictly to persisted creator identity from import_jobs
    const persistedCreatorId = job.created_by_user_id;
    const membership = await tx.orgMembership.findUnique({
      where: { organizationId_userId: { organizationId, userId: persistedCreatorId } },
      include: { role: true, user: true },
    });

    const roleCode = membership?.role.code as RoleCode | undefined;
    const reqPerm = REQUIRED_IMPORT_PERMISSION[job.job_type] ?? 'catalogue:write';
    if (
      !membership ||
      !membership.isActive ||
      !membership.user.isActive ||
      !roleCode ||
      !(roleCode in ROLE_PERMISSIONS) ||
      !hasPermission(roleCode, 'import:execute') ||
      !hasPermission(roleCode, reqPerm)
    ) {
      const msg = `Actor lacks active membership or required permission (${reqPerm})`;
      await tx.importJob.update({
        where: { id: job.id },
        data: {
          status: 'FAILED',
          lastError: msg,
          errorsJson: [{ row: 0, message: msg }],
          completedAt: new Date(),
        },
      });
      return { kind: 'UNAUTHORIZED' as const };
    }

    const pendingRows = await tx.importJobRow.findMany({
      where: { organizationId, jobId: job.id, status: 'PENDING' },
      orderBy: { rowNumber: 'asc' },
    });

    return {
      kind: 'CLAIMED' as const,
      job,
      persistedCreatorId,
      pendingRows: pendingRows.map((r) => ({
        id: r.id,
        rowNumber: r.rowNumber,
        rowData: r.rowData as Record<string, string>,
      })),
    };
  });

  if (claimResult.kind === 'SKIPPED') {
    return { status: 'SKIPPED_ALREADY_CLAIMED', applied: 0, failed: 0 };
  }
  if (claimResult.kind === 'UNAUTHORIZED') {
    return { status: 'FAILED', applied: 0, failed: 1 };
  }

  const { job, persistedCreatorId, pendingRows } = claimResult;
  const reqPerm = REQUIRED_IMPORT_PERMISSION[job.job_type] ?? 'catalogue:write';

  // Step 2: Execute each pending row in its own isolated tenant transaction,
  // fencing on leaseToken, revalidating membership/permissions, and locking the row FOR UPDATE.
  for (const rr of pendingRows) {
    try {
      await runInTenantTransaction(prisma, organizationId, async (tx) => {
        const leaseRows = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE public.import_jobs
          SET claimed_at = NOW()
          WHERE id = ${job.id}::uuid
            AND organization_id = ${organizationId}::uuid
            AND claimed_by = ${workerId}
            AND lease_token = ${leaseToken}
            AND status = 'PROCESSING'
          RETURNING id
        `;
        if (!leaseRows[0]) {
          throw new LeaseLostError();
        }

        const membership = await tx.orgMembership.findUnique({
          where: { organizationId_userId: { organizationId, userId: persistedCreatorId } },
          include: { role: true, user: true },
        });
        const currentRole = membership?.role.code as RoleCode | undefined;
        if (
          !membership ||
          !membership.isActive ||
          !membership.user.isActive ||
          !currentRole ||
          !(currentRole in ROLE_PERMISSIONS) ||
          !hasPermission(currentRole, 'import:execute') ||
          !hasPermission(currentRole, reqPerm)
        ) {
          throw new PermissionRevokedError(
            `Creator membership or permission (${reqPerm}) was revoked during active import`,
          );
        }

        const lockedRows = await tx.$queryRaw<Array<{ id: string; status: string }>>`
          SELECT id, status
          FROM public.import_job_rows
          WHERE id = ${rr.id}::uuid AND organization_id = ${organizationId}::uuid
          FOR UPDATE
        `;
        const lockedRow = lockedRows[0];
        if (!lockedRow || lockedRow.status !== 'PENDING') {
          return;
        }

        await executeImportRowInTx(tx, {
          organizationId,
          actorUserId: persistedCreatorId,
          actorRole: currentRole,
          jobId: job.id,
          jobType: job.job_type,
          importMode: job.import_mode,
          rowId: rr.id,
          rowNumber: rr.rowNumber,
          rowData: rr.rowData,
          correlationId,
        });
        await tx.importJobRow.update({
          where: { id: rr.id },
          data: { status: 'APPLIED', errorMessage: null, appliedAt: new Date() },
        });
      });
    } catch (err) {
      if (err instanceof LeaseLostError) {
        logStructured('warn', 'Import worker lease lost; halting job', {
          organizationId,
          jobId: job.id,
          workerId,
        });
        return { status: 'LEASE_LOST', applied: 0, failed: 0 };
      }
      if (err instanceof PermissionRevokedError) {
        const msg = err.message;
        await runInTenantTransaction(prisma, organizationId, async (tx) => {
          await tx.$executeRaw`
            UPDATE public.import_jobs
            SET status = 'FAILED', last_error = ${msg}, completed_at = NOW()
            WHERE id = ${job.id}::uuid
              AND organization_id = ${organizationId}::uuid
              AND claimed_by = ${workerId}
              AND lease_token = ${leaseToken}
          `;
        });
        return { status: 'FAILED', applied: 0, failed: 1 };
      }
      const msg = err instanceof Error ? err.message : 'Worker row failed';
      await runInTenantTransaction(prisma, organizationId, async (tx) => {
        await tx.importJobRow.updateMany({
          where: { id: rr.id, organizationId, status: 'PENDING' },
          data: { status: 'FAILED', errorMessage: msg },
        });
      });
    }
  }

  // Step 3: Finalize job status only if we still hold the exclusive lease and no PENDING rows remain
  return runInTenantTransaction(prisma, organizationId, async (tx) => {
    const leaseRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM public.import_jobs
      WHERE id = ${job.id}::uuid
        AND organization_id = ${organizationId}::uuid
        AND claimed_by = ${workerId}
        AND lease_token = ${leaseToken}
        AND status = 'PROCESSING'
      FOR UPDATE
    `;
    if (!leaseRows[0]) {
      return { status: 'LEASE_LOST', applied: 0, failed: 0 };
    }

    const counts = await tx.importJobRow.groupBy({
      by: ['status'],
      where: { organizationId, jobId: job.id },
      _count: { _all: true },
    });
    const countMap = new Map(counts.map((c) => [c.status, c._count._all]));
    const totalPending = countMap.get('PENDING') ?? 0;
    if (totalPending > 0) {
      return { status: 'PROCESSING', applied: countMap.get('APPLIED') ?? 0, failed: countMap.get('FAILED') ?? 0 };
    }

    const totalApplied = countMap.get('APPLIED') ?? 0;
    const totalFailed = countMap.get('FAILED') ?? 0;
    const totalSkipped = countMap.get('SKIPPED') ?? 0;
    const finalStatus =
      totalFailed === 0 ? 'COMPLETED' : totalApplied > 0 ? 'PARTIALLY_FAILED' : 'FAILED';

    const failedRowsList = await tx.importJobRow.findMany({
      where: { organizationId, jobId: job.id, status: 'FAILED' },
      orderBy: { rowNumber: 'asc' },
      select: { rowNumber: true, errorMessage: true },
    });
    const consolidatedErrors = failedRowsList.map((f) => ({
      row: f.rowNumber,
      message: f.errorMessage ?? 'Row failed',
    }));

    await tx.importJob.update({
      where: { id: job.id },
      data: {
        status: finalStatus,
        appliedRows: totalApplied,
        skippedRows: totalSkipped,
        failedRows: totalFailed,
        errorRows: totalFailed,
        errorsJson: consolidatedErrors,
        lastError: consolidatedErrors[0]?.message ?? null,
        completedAt: new Date(),
      },
    });

    await tx.auditLog.create({
      data: {
        organizationId,
        actorUserId: persistedCreatorId,
        action: 'IMPORT_JOB_WORKER_PROCESSED',
        resourceType: 'import_job',
        resourceId: jobId,
        correlationId,
        metadata: { finalStatus, totalApplied, totalSkipped, totalFailed },
      },
    });

    return { status: finalStatus, applied: totalApplied, failed: totalFailed };
  });
}

/**
 * Durable outbox & abandoned-lease recovery poller.
 * Transitions jobs with exhausted recovery attempts (>= 5) to a visible recoverable FAILED state.
 */
export async function recoverAbandonedOutboxJobs(
  prisma: ReturnType<typeof createPrismaClient>,
  boss: PgBoss,
  workerId: string,
): Promise<number> {
  const orgs = await prisma.organization.findMany({
    where: { isActive: true },
    select: { id: true },
  });
  let recovered = 0;

  for (const org of orgs) {
    // 1. Mark jobs with exhausted recovery attempts (>= 5) as visibly FAILED
    await runInTenantTransaction(prisma, org.id, async (tx) => {
      const exhausted = await tx.$queryRaw<Array<{ id: string; created_by_user_id: string }>>`
        UPDATE public.import_jobs
        SET status = 'FAILED',
            last_error = 'Background worker recovery attempts exhausted; retry manually',
            completed_at = NOW()
        WHERE organization_id = ${org.id}::uuid
          AND (
            (status = 'QUEUED' AND (outbox_dispatched_at IS NULL OR outbox_dispatched_at < NOW() - INTERVAL '2 minutes') AND created_at < NOW() - INTERVAL '5 seconds')
            OR (status = 'PROCESSING' AND claimed_at < NOW() - INTERVAL '5 minutes')
          )
          AND outbox_attempts >= ${MAX_OUTBOX_ATTEMPTS}
        RETURNING id, created_by_user_id
      `;
      for (const job of exhausted) {
        await tx.auditLog.create({
          data: {
            organizationId: org.id,
            actorUserId: job.created_by_user_id,
            action: 'IMPORT_JOB_RECOVERY_EXHAUSTED',
            resourceType: 'import_job',
            resourceId: job.id,
            correlationId: workerId,
            metadata: { reason: 'outbox_attempts >= 5' },
          },
        });
      }
    });

    // 2. Select eligible abandoned/undispatched jobs (mark outbox_dispatched_at only after boss.send succeeds)
    const candidates = await runInTenantTransaction(prisma, org.id, async (tx) => {
      return tx.$queryRaw<Array<{ id: string; created_by_user_id: string }>>`
        SELECT id, created_by_user_id
        FROM public.import_jobs
        WHERE organization_id = ${org.id}::uuid
          AND (
            (status = 'QUEUED' AND (outbox_dispatched_at IS NULL OR outbox_dispatched_at < NOW() - INTERVAL '2 minutes') AND created_at < NOW() - INTERVAL '5 seconds')
            OR (status = 'PROCESSING' AND claimed_at < NOW() - INTERVAL '5 minutes')
          )
          AND outbox_attempts < ${MAX_OUTBOX_ATTEMPTS}
        ORDER BY created_at ASC
        LIMIT 20
        FOR UPDATE SKIP LOCKED
      `;
    });

    for (const c of candidates) {
      try {
        const sentId = await boss.send(
          'import.execute',
          {
            organizationId: org.id,
            jobId: c.id,
            actorUserId: c.created_by_user_id,
          },
          { singletonKey: c.id },
        );
        if (sentId) {
          await runInTenantTransaction(prisma, org.id, async (tx) => {
            await tx.$executeRaw`
              UPDATE public.import_jobs
              SET outbox_dispatched_at = NOW(), outbox_attempts = outbox_attempts + 1
              WHERE id = ${c.id}::uuid AND organization_id = ${org.id}::uuid
            `;
          });
          recovered++;
          logStructured('info', 'Recovered abandoned/undispatched import job', {
            organizationId: org.id,
            jobId: c.id,
            workerId,
          });
        }
      } catch (sendErr) {
        logStructured('warn', 'Import outbox dispatch failed; leaving job eligible for retry', {
          organizationId: org.id,
          jobId: c.id,
          error: sendErr instanceof Error ? sendErr.message : String(sendErr),
        });
      }
    }
  }
  return recovered;
}

/**
 * Durable reservation expiration and automatic release sweep.
 * Releases expired ACTIVE order_reservations back to Available-to-Sell.
 */
export async function releaseExpiredOrderReservations(
  prisma: ReturnType<typeof createPrismaClient>,
  workerId: string,
): Promise<number> {
  const orgs = await prisma.organization.findMany({
    where: { isActive: true },
    select: { id: true },
  });
  let expiredCount = 0;

  for (const org of orgs) {
    const candidates = await runInTenantTransaction(prisma, org.id, async (tx) => {
      return tx.$queryRaw<Array<{ id: string; order_id: string }>>`
        SELECT id, order_id
        FROM public.order_reservations
        WHERE organization_id = ${org.id}::uuid
          AND status = 'ACTIVE'
          AND expires_at IS NOT NULL
          AND expires_at <= NOW()
        ORDER BY expires_at ASC
        LIMIT 50
      `;
    });

    for (const cand of candidates) {
      const didExpire = await runInTenantTransaction(prisma, org.id, async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM public.orders
          WHERE id = ${cand.order_id}::uuid AND organization_id = ${org.id}::uuid
          FOR UPDATE
        `;
        await tx.$queryRaw`
          SELECT id FROM public.order_items
          WHERE order_id = ${cand.order_id}::uuid AND organization_id = ${org.id}::uuid
          ORDER BY id ASC
          FOR UPDATE
        `;
        const resRows = await tx.$queryRaw<
          Array<{
            id: string;
            order_id: string;
            order_item_id: string;
            variant_id: string;
            location_id: string;
            reserved_qty: number;
            status: string;
            is_expired: boolean;
            component_snapshots_json: unknown;
          }>
        >`
          SELECT id, order_id, order_item_id, variant_id, location_id, reserved_qty, status,
                 (expires_at IS NOT NULL AND expires_at <= NOW()) AS is_expired,
                 component_snapshots_json
          FROM public.order_reservations
          WHERE id = ${cand.id}::uuid AND organization_id = ${org.id}::uuid
          FOR UPDATE
        `;
        const res = resRows[0];
        if (!res || res.status !== 'ACTIVE' || !res.is_expired) {
          return false;
        }

        const ord = await tx.order.findFirst({
          where: { id: res.order_id, organizationId: org.id },
          select: { id: true, orderNumber: true, createdByUserId: true },
        });
        if (!ord) return false;

        if (res.reserved_qty > 0) {
          let components: Array<{ variantId: string; quantity: number }>;
          if (Array.isArray(res.component_snapshots_json) && res.component_snapshots_json.length > 0) {
            components = (res.component_snapshots_json as Array<{ componentVariantId: string; ratioQty: number }>).map(
              (c) => ({ variantId: c.componentVariantId, quantity: res.reserved_qty * c.ratioQty }),
            );
          } else {
            const variant = await tx.productVariant.findFirst({
              where: { id: res.variant_id, organizationId: org.id },
              include: {
                product: { select: { productType: true, bundleMode: true } },
                bundleComponents: { orderBy: { componentVariantId: 'asc' } },
              },
            });
            components =
              variant?.product.productType === 'BUNDLE' && variant.product.bundleMode === 'VIRTUAL_KIT'
                ? variant.bundleComponents.map((c) => ({
                    variantId: c.componentVariantId,
                    quantity: res.reserved_qty * c.quantity,
                  }))
                : [{ variantId: res.variant_id, quantity: res.reserved_qty }];
          }

          for (const comp of components) {
            await executeStockMutationInTx(tx, {
              organizationId: org.id,
              actorUserId: ord.createdByUserId,
              actorRole: 'ORG_OWNER',
              variantId: comp.variantId,
              locationId: res.location_id,
              movementType: 'RELEASE',
              quantity: comp.quantity,
              reason: `Expired reservation auto-released for order ${ord.orderNumber}`,
              referenceType: 'order_reservation_expiry',
              referenceId: ord.id,
              idempotencyKey: `res-exp:${createHash('sha256').update(`${res.id}:${comp.variantId}`).digest('hex').slice(0, 48)}`,
              correlationId: workerId,
              allowOrderReservationRelease: true,
              systemInternal: true,
            });
          }

          await tx.$executeRaw`
            UPDATE public.order_items
            SET reserved_qty = GREATEST(0, reserved_qty - ${res.reserved_qty})
            WHERE id = ${res.order_item_id}::uuid AND organization_id = ${org.id}::uuid
          `;
        }

        await tx.orderReservation.update({
          where: { id: res.id },
          data: { status: 'EXPIRED', reservedQty: 0 },
        });

        const statusUpdate = await recalculateOrderFulfilmentStatusInTx(tx, org.id, ord.id);

        await tx.orderEvent.create({
          data: {
            organizationId: org.id,
            orderId: ord.id,
            eventType: 'RESERVATION_EXPIRED',
            fromStatus: statusUpdate.changed ? statusUpdate.previousStatus : undefined,
            toStatus: statusUpdate.changed ? statusUpdate.nextStatus : undefined,
            summary: statusUpdate.changed
              ? `Expired reservation (${String(res.reserved_qty)} unit(s)) automatically released; order status reverted from ${statusUpdate.previousStatus} to ${statusUpdate.nextStatus}`
              : `Expired reservation (${String(res.reserved_qty)} unit(s)) automatically released`,
            metadata: {
              reservationId: res.id,
              variantId: res.variant_id,
              locationId: res.location_id,
              statusChanged: statusUpdate.changed,
              previousStatus: statusUpdate.previousStatus,
              nextStatus: statusUpdate.nextStatus,
            },
            correlationId: workerId,
          },
        });
        return true;
      });
      if (didExpire) expiredCount++;
    }
  }

  return expiredCount;
}

async function bootstrap(): Promise<void> {
  loadLocalDevEnv(__dirname);
  const env = validateServerEnv(process.env);
  const prisma = createPrismaClient(env.DATABASE_URL);
  await prisma.$connect();

  const boss = new PgBoss({
    connectionString: env.DATABASE_URL,
    createSchema: false,
  });

  (boss as unknown as { on(event: string, listener: (err: Error) => void): void }).on(
    'error',
    (error: Error) => {
      logStructured('error', 'pg-boss error', { error: error.message });
    },
  );

  const workerId = `worker-${hostname()}-${String(process.pid)}`;
  let activeJobs = 0;
  let shuttingDown = false;

  await boss.start();
  await boss.createQueue('import.execute', DEFAULT_JOB_RETRY_OPTIONS);
  await boss.createQueue('channel.sync', { expireInSeconds: QUEUE_LEASE_SECONDS });
  await boss.work<ImportWorkerPayload>('import.execute', { batchSize: 10 }, async (jobs) => {
    for (const job of jobs) {
      activeJobs++;
      try {
        const res = await processQueuedImportJob(prisma, job.data, workerId, job.id);
        logStructured('info', 'Processed tenant-scoped import job', {
          organizationId: job.data.organizationId,
          jobId: job.data.jobId,
          ...res,
        });
      } finally {
        activeJobs--;
      }
    }
  });
  await boss.work<{ organizationId: string; jobId: string }>('channel.sync', { batchSize: 10 }, async (jobs) => {
    for (const job of jobs) {
      activeJobs++;
      try {
        const res = await processChannelSyncJob(prisma, job.data, workerId, job.id);
        logStructured('info', 'Processed tenant-scoped channel sync job', {
          organizationId: job.data.organizationId,
          jobId: job.data.jobId,
          ...res,
        });
      } finally {
        activeJobs--;
      }
    }
  });

  const writeHeartbeat = async (status: 'HEALTHY' | 'STOPPING') => {
    try {
      await prisma.workerHeartbeat.upsert({
        where: { workerId },
        update: { status, lastSeenAt: new Date(), activeJobs },
        create: { workerId, status, lastSeenAt: new Date(), activeJobs },
      });
    } catch (err) {
      logStructured('warn', 'Failed to write worker heartbeat', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  await writeHeartbeat('HEALTHY');
  const heartbeatTimer = setInterval(() => {
    void writeHeartbeat('HEALTHY');
  }, env.WORKER_HEARTBEAT_INTERVAL_MS);

  const recoveryTimer = setInterval(() => {
    if (shuttingDown) return;
    void recoverAbandonedOutboxJobs(prisma, boss, workerId).catch((err: unknown) => {
      logStructured('warn', 'Outbox recovery poll failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    void recoverAbandonedChannelSyncJobs(prisma, boss, workerId).catch((err: unknown) => {
      logStructured('warn', 'Channel outbox recovery poll failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }, 10_000);

  const expiryTimer = setInterval(() => {
    if (shuttingDown) return;
    void releaseExpiredOrderReservations(prisma, workerId).catch((err: unknown) => {
      logStructured('warn', 'Reservation expiry sweep failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }, 30_000);

  const reconcileTimer = setInterval(() => {
    if (shuttingDown) return;
    void scheduleChannelReconciliation(prisma, boss, workerId).catch((err: unknown) => {
      logStructured('warn', 'Scheduled channel reconciliation failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }, 300_000);

  logStructured('info', 'SidOmni worker started', {
    workerId,
    heartbeatIntervalMs: env.WORKER_HEARTBEAT_INTERVAL_MS,
    retryLimit: DEFAULT_JOB_RETRY_OPTIONS.retryLimit,
  });

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logStructured('info', 'Shutdown signal received', { signal, workerId });
    clearInterval(heartbeatTimer);
    clearInterval(recoveryTimer);
    clearInterval(expiryTimer);
    clearInterval(reconcileTimer);
    await writeHeartbeat('STOPPING');
    await boss.stop({ graceful: true, timeout: 15_000 });
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

if (require.main === module) {
  bootstrap().catch((err: unknown) => {
    logStructured('error', 'Fatal worker startup error', {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}
