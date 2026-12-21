import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module.js';
import { FitmentModule } from '../fitment/fitment.module.js';
import { ListingOptimizationModule } from '../listing-optimization/listing-optimization.module.js';
import { PimModule } from '../pim/pim.module.js';
import { StorageModule } from '../storage/storage.module.js';
import {
  PhotoListingsController,
  PhotoListingsWorkerController,
  PhotoWorkerGuard,
} from './photo-listings.controller.js';
import { PhotoListingsService } from './photo-listings.service.js';

/**
 * Image Drive part folders become catalogue listings. The AI work runs on the
 * owner's PC (tools/photo-listings-worker); this module is the queue, the
 * checks and the writes. See docs/architecture/PHOTO_LISTINGS.md.
 */
@Module({
  imports: [
    ChannelsModule,
    FitmentModule,
    ListingOptimizationModule,
    PimModule,
    StorageModule,
  ],
  controllers: [PhotoListingsWorkerController, PhotoListingsController],
  providers: [PhotoListingsService, PhotoWorkerGuard],
})
export class PhotoListingsModule {}
