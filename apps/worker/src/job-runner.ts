import { z } from 'zod';

export const tenantJobPayloadSchema = z.object({
  organizationId: z.uuid(),
  correlationId: z.string().min(8).max(64),
});

export const QUEUE_LEASE_SECONDS = 300;
export const MAX_OUTBOX_ATTEMPTS = 5;

export const DEFAULT_JOB_RETRY_OPTIONS = {
  retryLimit: MAX_OUTBOX_ATTEMPTS,
  retryDelay: 15,
  retryBackoff: true,
  expireInSeconds: QUEUE_LEASE_SECONDS,
} as const;
