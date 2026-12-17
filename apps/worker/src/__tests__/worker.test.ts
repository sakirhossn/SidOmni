import { describe, expect, it, vi } from 'vitest';
import type { PgBoss } from 'pg-boss';
import { recoverAbandonedChannelSyncJobs } from '../channels-sync';
import { MAX_OUTBOX_ATTEMPTS, QUEUE_LEASE_SECONDS, tenantJobPayloadSchema } from '../job-runner';
import { logStructured } from '../logger';
import { recoverAbandonedOutboxJobs } from '../main';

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

  it('standardizes queue lease and outbox retry constants', () => {
    expect(QUEUE_LEASE_SECONDS).toBe(300);
    expect(MAX_OUTBOX_ATTEMPTS).toBe(5);
  });

  it('does not mark channel sync job dispatched when boss.send fails, allowing subsequent recovery', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const jobId = '22222222-2222-4222-8222-222222222222';
    let dispatched = false;

    const tx = {
      $executeRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('SET outbox_dispatched_at = NOW()')) {
          dispatched = true;
        }
        return Promise.resolve(1);
      }),
      $queryRaw: vi.fn(() => Promise.resolve(dispatched ? [] : [{ id: jobId }])),
    };

    const prisma = {
      organization: { findMany: vi.fn(() => Promise.resolve([{ id: orgId }])) },
      $transaction: vi.fn((cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as Parameters<typeof recoverAbandonedChannelSyncJobs>[0];

    const bossFail = {
      send: vi.fn(() => Promise.reject(new Error('transient pg-boss failure'))),
    } as unknown as PgBoss;

    const firstCount = await recoverAbandonedChannelSyncJobs(prisma, bossFail, 'worker-test');
    expect(firstCount).toBe(0);
    expect(dispatched).toBe(false);

    const sendOk = vi.fn(() => Promise.resolve('pgb-1'));
    const bossOk = { send: sendOk } as unknown as PgBoss;

    const secondCount = await recoverAbandonedChannelSyncJobs(prisma, bossOk, 'worker-test');
    expect(secondCount).toBe(1);
    expect(dispatched).toBe(true);
    expect(sendOk).toHaveBeenCalledWith(
      'channel.sync',
      { organizationId: orgId, jobId },
      { singletonKey: jobId },
    );
  });

  it('does not mark import job dispatched when boss.send returns null/throws, allowing subsequent recovery', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const jobId = '33333333-3333-4333-8333-333333333333';
    const userId = '44444444-4444-4444-8444-444444444444';
    let dispatched = false;
    let queryCall = 0;

    const tx = {
      $executeRaw: vi.fn((strings: TemplateStringsArray) => {
        const sql = strings.join('');
        if (sql.includes('SET outbox_dispatched_at = NOW()')) {
          dispatched = true;
        }
        return Promise.resolve(1);
      }),
      $queryRaw: vi.fn(() => {
        queryCall++;
        // Odd calls are exhausted-update RETURNING, even calls are candidate SELECTs
        if (queryCall % 2 === 1) return Promise.resolve([]);
        return Promise.resolve(dispatched ? [] : [{ id: jobId, created_by_user_id: userId }]);
      }),
    };

    const prisma = {
      organization: { findMany: vi.fn(() => Promise.resolve([{ id: orgId }])) },
      $transaction: vi.fn((cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as Parameters<typeof recoverAbandonedOutboxJobs>[0];

    const bossFail = {
      send: vi.fn(() => Promise.resolve(null)),
    } as unknown as PgBoss;

    const firstCount = await recoverAbandonedOutboxJobs(prisma, bossFail, 'worker-test');
    expect(firstCount).toBe(0);
    expect(dispatched).toBe(false);

    const sendOk = vi.fn(() => Promise.resolve('pgb-2'));
    const bossOk = { send: sendOk } as unknown as PgBoss;

    const secondCount = await recoverAbandonedOutboxJobs(prisma, bossOk, 'worker-test');
    expect(secondCount).toBe(1);
    expect(dispatched).toBe(true);
    expect(sendOk).toHaveBeenCalledWith(
      'import.execute',
      { organizationId: orgId, jobId, actorUserId: userId },
      { singletonKey: jobId },
    );
  });
});
