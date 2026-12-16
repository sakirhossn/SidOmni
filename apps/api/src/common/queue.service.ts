import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PgBoss } from 'pg-boss';

/**
 * Single managed PgBoss queue client per API process.
 * Prevents duplicate connection pools across Orders, Channels, and Imports services
 * and serializes initialization with a shared promise.
 */
@Injectable()
export class QueueService implements OnModuleDestroy {
  private static sharedFallback: QueueService | null = null;
  private boss: PgBoss | null = null;
  private initPromise: Promise<PgBoss | null> | null = null;
  private readonly ensuredQueues = new Set<string>();

  static getSharedFallback(): QueueService {
    if (!QueueService.sharedFallback) {
      QueueService.sharedFallback = new QueueService();
    }
    return QueueService.sharedFallback;
  }

  async getBoss(queueName?: string): Promise<PgBoss | null> {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl || process.env.SKIP_DB_CONNECT === 'true') return null;

    if (!this.boss) {
      if (!this.initPromise) {
        this.initPromise = (async () => {
          try {
            const instance = new PgBoss({ connectionString: dbUrl, createSchema: false });
            await instance.start();
            this.boss = instance;
            return instance;
          } catch {
            return null;
          } finally {
            this.initPromise = null;
          }
        })();
      }
      await this.initPromise;
    }

    if (this.boss && queueName && !this.ensuredQueues.has(queueName)) {
      try {
        await this.boss.createQueue(queueName);
        this.ensuredQueues.add(queueName);
      } catch {
        // Queue may already exist or creation may be deferred to worker
      }
    }

    return this.boss;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.boss) {
      await this.boss.stop({ graceful: true, timeout: 5000 }).catch(() => undefined);
      this.boss = null;
      this.ensuredQueues.clear();
    }
  }
}
