import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { loadLocalDevEnv } from '@sidomni/database';
import { validateServerEnv } from '@sidomni/shared';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  loadLocalDevEnv(__dirname);
  const env = validateServerEnv(process.env);
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- NestApplicationOptions extends NestApplicationContextOptions class in @nestjs/common
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    rawBody: true,
  });

  const trustProxyHops = env.TRUST_PROXY_HOPS ?? (env.NODE_ENV === 'production' ? 1 : 0);
  if (trustProxyHops > 0) {
    app.set('trust proxy', trustProxyHops);
  }
  app.disable('x-powered-by');
  app.setGlobalPrefix('api/v1');
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '8mb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '8mb' });
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      hsts: { maxAge: 31_536_000, includeSubDomains: true },
    }),
  );

  app.enableCors({
    origin: env.CORS_ALLOWED_ORIGINS,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'X-Organization-Id', 'X-Correlation-Id'],
  });

  if (env.NODE_ENV !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('SidOmni API')
      .setDescription('SidOmni Unified Commerce Management System — Phase 02 PIM & Inventory API')
      .setVersion('1.0.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
  }

  app.enableShutdownHooks();
  await app.listen(env.PORT_API);
  Logger.log(`SidOmni API listening on port ${String(env.PORT_API)}`, 'Bootstrap');
}

bootstrap().catch((err: unknown) => {
  console.error('Fatal API bootstrap error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
