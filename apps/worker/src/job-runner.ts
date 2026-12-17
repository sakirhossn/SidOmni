import { z } from 'zod';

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
