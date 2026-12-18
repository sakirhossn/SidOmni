import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { CorrelationMiddleware } from './common/correlation.middleware';
import { QueueService } from './common/queue.service';
import { SafeExceptionFilter } from './common/safe-exception.filter';
import { AdminController } from './modules/admin/admin.controller';
import { AuthController } from './modules/auth/auth.controller';
import { CatalogueController } from './modules/catalogue/catalogue.controller';
import { CatalogueService } from './modules/catalogue/catalogue.service';
import { ChannelsWebhooksController } from './modules/channels/channels-webhooks.controller';
import { ChannelsController } from './modules/channels/channels.controller';
import { ChannelsService } from './modules/channels/channels.service';
import { FinanceController } from './modules/finance/finance.controller';
import { FinanceService } from './modules/finance/finance.service';
import { HealthController } from './modules/health/health.controller';
import { ImportsController } from './modules/imports/imports.controller';
import { ImportsService } from './modules/imports/imports.service';
import { InventoryController } from './modules/inventory/inventory.controller';
import { InventoryService } from './modules/inventory/inventory.service';
import { LocationsController } from './modules/locations/locations.controller';
import { LocationsService } from './modules/locations/locations.service';
import { OrdersController } from './modules/orders/orders.controller';
import { OrdersService } from './modules/orders/orders.service';
import { PosController } from './modules/pos/pos.controller';
import { PosService } from './modules/pos/pos.service';
import { PurchasingController } from './modules/purchasing/purchasing.controller';
import { PurchasingService } from './modules/purchasing/purchasing.service';
import { SettingsController } from './modules/settings/settings.controller';
import { SettingsService } from './modules/settings/settings.service';
import { WmsController } from './modules/wms/wms.controller';
import { WmsService } from './modules/wms/wms.service';
import { PrismaService } from './prisma/prisma.service';
import { AuthGuard } from './security/auth.guard';
import { CsrfMiddleware } from './security/csrf.middleware';
import { JwtVerifierService } from './security/jwt-verifier.service';
import { RbacGuard } from './security/rbac.guard';

@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 120,
      },
    ]),
  ],
  controllers: [
    HealthController,
    AuthController,
    AdminController,
    LocationsController,
    CatalogueController,
    InventoryController,
    ImportsController,
    OrdersController,
    ChannelsController,
    ChannelsWebhooksController,
    WmsController,
    PurchasingController,
    PosController,
    FinanceController,
    SettingsController,
  ],
  providers: [
    PrismaService,
    QueueService,
    JwtVerifierService,
    LocationsService,
    CatalogueService,
    InventoryService,
    ImportsService,
    OrdersService,
    ChannelsService,
    WmsService,
    PurchasingService,
    PosService,
    FinanceService,
    SettingsService,
    { provide: APP_FILTER, useClass: SafeExceptionFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: RbacGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationMiddleware, CsrfMiddleware).forRoutes('*');
  }
}
