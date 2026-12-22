import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from './rbac/guards/permissions.guard.js';
import { RbacModule } from './rbac/rbac.module.js';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { UserThrottlerGuard } from './common/guards/user-throttler.guard.js';
import { AppRedisModule } from './common/redis/app-redis.module.js';
import { RequestTimingInterceptor } from './common/observability/request-timing.interceptor.js';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { ListingLocalisationModule } from './listing-localisation/listing-localisation.module.js';
import { ChannelsModule } from './channels/channels.module';
import { SchedulerModule } from './common/scheduler/scheduler.module';
import { FeatureFlagModule } from './common/feature-flags/feature-flag.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { FashionInsightsModule } from './fashion-insights/fashion-insights.module';
import { FitmentModule } from './fitment/fitment.module';
import { HealthModule } from './health/health.module';
import { CatalogImportModule } from './catalog-import/catalog-import.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { InventoryModule } from './inventory/inventory.module';
import { ListingRecord } from './listings/listing-record.entity';
import { ListingRevision } from './listings/listing-revision.entity';
import { ListingCompliance } from './listings/listing-compliance.entity';
import { ListingsModule } from './listings/listings.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OrdersModule } from './orders/orders.module';
import { PartsbazarOrdersModule } from './integrations/partsbazar-orders/partsbazar-orders.module';
import { SettingsModule } from './settings/settings.module';
import { StorageModule } from './storage/storage.module';
import { OpenAiModule } from './common/openai/openai.module';
import { PricingIntelligenceModule } from './pricing-intelligence/pricing-intelligence.module';
import { EbayIntegrationsModule } from './integrations/ebay/ebay-integrations.module';
import { EbayAccountDeletionModule } from './integrations/ebay/account-deletion/ebay-account-deletion.module';
import { McpModule } from './mcp/mcp.module.js';
import { ClientSettingsModule } from './client-settings/client-settings.module.js';
import { PublishedListingsModule } from './published-listings/published-listings.module.js';
import { TeamsModule } from './teams/teams.module.js';
import { VerticalsModule } from './verticals/verticals.module.js';
import { FashionBatchPublishModule } from './fashion-batch-publish/fashion-batch-publish.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { StockModule } from './stock/stock.module.js';
import { PartsSearchModule } from './parts-search/parts-search.module.js';
import { PimModule } from './pim/pim.module.js';
import { PimOperationsModule } from './catalog-import/pim/pim.module.js';
import { StoreListsModule } from './store-lists/store-lists.module.js';
import { WatiAssistantModule } from './wati-assistant/wati-assistant.module.js';
import { ImageDriveSyncModule } from './image-drive-sync/image-drive-sync.module.js';
import { SalvageosSyncModule } from './salvageos-sync/salvageos-sync.module.js';
import { PhotoListingsModule } from './photo-listings/photo-listings.module.js';
import { MotoarkModule } from './integrations/motoark/motoark.module.js';

@Module({
  imports: [
    MotoarkModule,
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: process.env.IGNORE_ENV_FILE === 'true',
    }),
    AppRedisModule,
    EventEmitterModule.forRoot(),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([
      { name: 'short', ttl: 1000, limit: 10 },
      { name: 'medium', ttl: 60000, limit: 100 },
      { name: 'long', ttl: 3600000, limit: 1000 },
    ]),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('DB_HOST', 'localhost'),
        port: Number(config.get<string>('DB_PORT', '5432')),
        username: config.get<string>('DB_USER', 'postgres'),
        password: config.get<string>('DB_PASSWORD', 'postgres'),
        database: config.get<string>('DB_NAME', 'listingpro'),
        autoLoadEntities: true,
        entities: [ListingRecord, ListingRevision, ListingCompliance],
        synchronize: config.get<string>('DB_SYNCHRONIZE', 'false') === 'true',
        migrationsRun:
          config.get<string>('DB_MIGRATIONS_RUN', 'false') === 'true' &&
          config.get<string>('DB_MIGRATIONS_AT_ENTRYPOINT', 'false') !== 'true',
        migrations: [__dirname + '/migrations/*{.ts,.js}'],
        migrationsTableName: 'typeorm_migrations',
        // ─── Connection pool tuning ───
        extra: {
          max: Number(config.get<string>('DB_POOL_MAX', '20')),
          min: Number(config.get<string>('DB_POOL_MIN', '5')),
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 5_000,
          statement_timeout: 30_000,
        },
        logging: config.get<string>('DB_LOGGING', 'false') === 'true',
      }),
    }),
    // ─── BullMQ (Redis) for background job queues ───
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.get<string>('REDIS_HOST', 'localhost'),
          port: Number(config.get<string>('REDIS_PORT', '6379')),
          password: config.get<string>('REDIS_PASSWORD', '') || undefined,
        },
        defaultJobOptions: {
          attempts: 3,
          // Without a backoff BullMQ retries at once, so a job that failed on
          // an eBay rate limit hit eBay again immediately.
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: { count: 100 },
          removeOnFail: { count: 200 },
        },
      }),
    }),
    ListingsModule,
    HealthModule,
    RbacModule,
    AuthModule,
    StorageModule,
    IngestionModule,
    CatalogImportModule,
    FitmentModule,
    ChannelsModule,
    ListingLocalisationModule,
    InventoryModule,
    OrdersModule,
    PartsbazarOrdersModule,
    DashboardModule,
    FashionInsightsModule,
    SettingsModule,
    NotificationsModule,
    SchedulerModule,
    FeatureFlagModule,
    OpenAiModule,
    PricingIntelligenceModule,
    EbayIntegrationsModule,
    EbayAccountDeletionModule,
    McpModule,
    ClientSettingsModule,
    PublishedListingsModule,
    TeamsModule,
    VerticalsModule,
    FashionBatchPublishModule,
    CatalogModule,
    StockModule,
    PartsSearchModule,
    PimModule,
    PimOperationsModule,
    StoreListsModule,
    WatiAssistantModule,
    ImageDriveSyncModule,
    SalvageosSyncModule,
    PhotoListingsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_INTERCEPTOR, useClass: RequestTimingInterceptor },
  ],
})
export class AppModule {}
