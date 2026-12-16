import { runInTenantTransaction, type Prisma, type PrismaClient } from '@sidomni/database';
import { z } from 'zod';
import { logStructured } from './logger';

export const tenantJobPayloadSchema = z.object({
  organizationId: z.uuid(),
  correlationId: z.string().min(8).max(64),
});

export const DEFAULT_JOB_RETRY_OPTIONS = {
  retryLimit: 5,
  retryDelay: 15,
  retryBackoff: true,
  expireInSeconds: 300,
} as const;

export async function executeTenantSafeJob<TPayload extends z.infer<typeof tenantJobPayloadSchema>>(
  prisma: PrismaClient,
  jobId: string,
  jobName: string,
  payload: TPayload,
  handler: (tx: Prisma.TransactionClient, data: TPayload) => Promise<void>,
): Promise<void> {
  const validated = tenantJobPayloadSchema.parse(payload);
  logStructured('info', 'Starting tenant job', {
    jobId,
    jobName,
    organizationId: validated.organizationId,
    correlationId: validated.correlationId,
  });

  await runInTenantTransaction(prisma, validated.organizationId, async (tx) => {
    await handler(tx, payload);
  });

  logStructured('info', 'Completed tenant job', {
    jobId,
    jobName,
    organizationId: validated.organizationId,
    correlationId: validated.correlationId,
  });
}
