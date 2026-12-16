import { Controller, ForbiddenException, Get, Headers, Inject } from '@nestjs/common';
import { API_ERROR_CODES } from '@sidomni/shared';
import { timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { Public } from '../../security/decorators';

@Controller('health')
export class HealthController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Public()
  @Get('live')
  live() {
    return { status: 'ok', service: 'sidomni-api', timestamp: new Date().toISOString() };
  }

  @Public()
  @Get('ready')
  async ready(@Headers('x-health-token') healthToken?: string) {
    const expected = process.env.HEALTH_CHECK_TOKEN;
    if (expected) {
      const providedBuf = Buffer.from(healthToken ?? '', 'utf8');
      const expectedBuf = Buffer.from(expected, 'utf8');
      if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.FORBIDDEN,
          message: 'Health check token required',
        });
      }
    }

    await this.prisma.$queryRaw`SELECT 1`;
    const workerHeartbeats = await this.prisma.workerHeartbeat.findMany({
      orderBy: { lastSeenAt: 'desc' },
      take: 3,
      select: { workerId: true, status: true, lastSeenAt: true, activeJobs: true },
    });

    return {
      status: 'ready',
      database: 'connected',
      workers: workerHeartbeats,
      timestamp: new Date().toISOString(),
    };
  }
}
