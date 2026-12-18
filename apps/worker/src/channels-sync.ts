import {
  executeChannelSyncJob,
  runInTenantTransaction,
  type createPrismaClient,
} from '@sidomni/database';
import type { PgBoss } from 'pg-boss';
import { randomUUID } from 'node:crypto';
import { logStructured } from './logger';

export async function processChannelSyncJob(
  prisma: ReturnType<typeof createPrismaClient>,
  payload: { organizationId: string; jobId: string },
  workerId: string,
  correlationId: string,
) {
  return executeChannelSyncJob(prisma, payload.organizationId, payload.jobId, workerId, correlationId);
}

export async function recoverAbandonedChannelSyncJobs(
  prisma: ReturnType<typeof createPrismaClient>,
  boss: PgBoss,
  workerId: string,
): Promise<number> {
  const orgs = await prisma.organization.findMany({ where: { isActive: true }, select: { id: true } });
  let count = 0;

  for (const org of orgs) {
    // 1. Move exhausted stuck jobs to DEAD_LETTER
    await runInTenantTransaction(prisma, org.id, (tx) =>
      tx.$executeRaw`
        UPDATE public.channel_sync_jobs
        SET status = 'DEAD_LETTER',
            dead_lettered_at = COALESCE(dead_lettered_at, NOW()),
            completed_at = COALESCE(completed_at, NOW()),
            last_error = COALESCE(last_error, 'Recovery attempts exhausted')
        WHERE organization_id = ${org.id}::uuid
          AND status IN ('QUEUED', 'PROCESSING')
          AND attempts >= max_attempts
          AND (
            (status = 'QUEUED' AND created_at < NOW() - INTERVAL '5 seconds')
            OR (status = 'PROCESSING' AND claimed_at < NOW() - INTERVAL '5 minutes')
          )
      `,
    );

    // 2. Select undispatched outbox, stale dispatches, due retry-scheduled, or stale PROCESSING jobs
    const candidates = await runInTenantTransaction(prisma, org.id, (tx) =>
      tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM public.channel_sync_jobs
        WHERE organization_id = ${org.id}::uuid
          AND attempts < max_attempts
          AND (
            (status = 'QUEUED' AND (outbox_dispatched_at IS NULL OR outbox_dispatched_at < NOW() - INTERVAL '2 minutes') AND (next_retry_at IS NULL OR next_retry_at <= NOW()) AND created_at < NOW() - INTERVAL '5 seconds')
            OR (status = 'QUEUED' AND next_retry_at IS NOT NULL AND next_retry_at <= NOW() AND (outbox_dispatched_at IS NULL OR outbox_dispatched_at < next_retry_at))
            OR (status = 'PROCESSING' AND claimed_at < NOW() - INTERVAL '5 minutes')
          )
        ORDER BY created_at ASC
        LIMIT 20
        FOR UPDATE SKIP LOCKED
      `,
    );

    for (const c of candidates) {
      try {
        const sentId = await boss.send('channel.sync', { organizationId: org.id, jobId: c.id }, { singletonKey: c.id });
        if (sentId) {
          await runInTenantTransaction(prisma, org.id, (tx) =>
            tx.$executeRaw`
              UPDATE public.channel_sync_jobs
              SET outbox_dispatched_at = NOW()
              WHERE id = ${c.id}::uuid AND organization_id = ${org.id}::uuid
            `,
          );
          count++;
          logStructured('info', 'Recovered channel sync job', { organizationId: org.id, jobId: c.id, workerId });
        }
      } catch (err) {
        logStructured('warn', 'Channel sync outbox dispatch failed; leaving job eligible for retry', {
          organizationId: org.id,
          jobId: c.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  return count;
}

export async function scheduleChannelReconciliation(
  prisma: ReturnType<typeof createPrismaClient>,
  boss: PgBoss,
  workerId: string,
): Promise<number> {
  const orgs = await prisma.organization.findMany({ where: { isActive: true }, select: { id: true } });
  let scheduled = 0;

  for (const org of orgs) {
    const accounts = await runInTenantTransaction(prisma, org.id, (tx) =>
      tx.$queryRaw<Array<{ id: string; created_by_user_id: string }>>`
        SELECT ca.id, ca.created_by_user_id
        FROM public.channel_accounts ca
        WHERE ca.organization_id = ${org.id}::uuid
          AND ca.integration_mode = 'API'
          AND ca.platform IN ('AMAZON', 'FLIPKART', 'SHOPIFY', 'WOOCOMMERCE')
          AND ca.encrypted_credentials_json IS NOT NULL
          AND ca.status IN ('CONNECTED', 'PARTIALLY_SYNCED')
          AND (ca.orders_last_sync_at IS NULL OR ca.orders_last_sync_at < NOW() - INTERVAL '15 minutes')
          AND NOT EXISTS (
            SELECT 1 FROM public.channel_sync_jobs j
            WHERE j.organization_id = ca.organization_id
              AND j.channel_account_id = ca.id
              AND j.job_type = 'RECONCILE'
              AND j.status IN ('QUEUED', 'PROCESSING')
          )
        LIMIT 10
        FOR UPDATE OF ca SKIP LOCKED
      `,
    );

    for (const acct of accounts) {
      const job = await runInTenantTransaction(prisma, org.id, (tx) =>
        tx.channelSyncJob.create({
          data: {
            organizationId: org.id,
            channelAccountId: acct.id,
            jobType: 'RECONCILE',
            direction: 'INBOUND',
            status: 'QUEUED',
            idempotencyKey: `rec:${acct.id}:${randomUUID()}`,
            payloadJson: {},
            createdByUserId: acct.created_by_user_id,
          },
        }),
      );
      const sentId = await boss.send('channel.sync', { organizationId: org.id, jobId: job.id }, { singletonKey: job.id });
      if (sentId) {
        await runInTenantTransaction(prisma, org.id, (tx) =>
          tx.channelSyncJob.update({
            where: { id: job.id },
            data: { outboxDispatchedAt: new Date() },
          }),
        );
      }
      scheduled++;
      logStructured('info', 'Scheduled channel reconciliation', {
        organizationId: org.id,
        accountId: acct.id,
        jobId: job.id,
        workerId,
      });
    }
  }
  return scheduled;
}
