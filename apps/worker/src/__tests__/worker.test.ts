import { describe, expect, it, vi } from 'vitest';
import { tenantJobPayloadSchema } from '../job-runner';
import { logStructured } from '../logger';

describe('Worker tenant job payload validation and redaction', () => {
  it('requires valid organizationId UUID and correlationId', () => {
    expect(() =>
      tenantJobPayloadSchema.parse({
        organizationId: 'not-a-uuid',
        correlationId: 'corr-12345678',
      }),
    ).toThrow();

    const valid = tenantJobPayloadSchema.parse({
      organizationId: '123e4567-e89b-12d3-a456-426614174000',
      correlationId: 'corr-12345678',
    });
    expect(valid.organizationId).toBe('123e4567-e89b-12d3-a456-426614174000');
  });

  it('redacts sensitive fields in structured logs', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    logStructured('info', 'Test log', { token: 'secret-token-value', jobId: 'job-1' });
    const logged = String(spy.mock.calls[0]?.[0] ?? '');
    expect(logged).toContain('[REDACTED]');
    expect(logged).not.toContain('secret-token-value');
    spy.mockRestore();
  });
});
