import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { ListingRecord } from '../listings/listing-record.entity.js';
import { PipelineJob } from '../ingestion/entities/pipeline-job.entity.js';
import { EbayCategoryMapping } from '../motors-intelligence/entities/ebay-category-mapping.entity.js';
import { FitmentModule } from '../fitment/fitment.module.js';
import { ChannelsModule } from '../channels/channels.module.js';
import { OpenAiModule } from '../common/openai/openai.module.js';
import { EnterpriseListingIntelligenceService } from '../ingestion/enterprise-listing-intelligence.service.js';
import { FitmentDiscoveryService } from './fitment-discovery.service.js';
import { ListingOptimizationService } from './listing-optimization.service.js';
import { ListingOptimizationProcessor } from './processors/listing-optimization.processor.js';
import { TitleVerificationService } from './title-verification/title-verification.service.js';
import { EbayFitmentPublishService } from './ebay-fitment-publish.service.js';
import { OemFitmentLookupService } from './oem-fitment-lookup.service.js';
import { LiveFitmentReviseService } from './live-fitment-revise.service.js';
import { LiveFitmentReviseController } from './live-fitment-revise.controller.js';
import { AuthModule } from '../auth/auth.module.js';
import { EbayTradingQuotaService } from '../integrations/ebay/services/ebay-trading-quota.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      CatalogProduct,
      ListingRecord,
      PipelineJob,
      EbayCategoryMapping,
    ]),
    BullModule.registerQueue({
      name: 'listing-optimization',
      defaultJobOptions: {
        removeOnComplete: { count: 50 },
        removeOnFail: { count: 100 },
      },
    }),
    FitmentModule,
    ChannelsModule,
    OpenAiModule,
    AuthModule,
  ],
  controllers: [LiveFitmentReviseController],
  providers: [
    FitmentDiscoveryService,
    OemFitmentLookupService,
    ListingOptimizationService,
    ListingOptimizationProcessor,
    EnterpriseListingIntelligenceService,
    TitleVerificationService,
    EbayFitmentPublishService,
    LiveFitmentReviseService,
    // Reads the shared Trading allowance (only needs EbayAuthService).
    EbayTradingQuotaService,
  ],
  exports: [
    ListingOptimizationService,
    EnterpriseListingIntelligenceService,
    FitmentDiscoveryService,
    TitleVerificationService,
  ],
})
export class ListingOptimizationModule {}
