import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module.js';
import { AnthropicModule } from '../common/anthropic/anthropic.module.js';
import { FitmentModule } from '../fitment/fitment.module.js';
import { ListingOptimizationModule } from '../listing-optimization/listing-optimization.module.js';
import { PimModule } from '../pim/pim.module.js';
import { StorageModule } from '../storage/storage.module.js';
import {
  PhotoListingsController,
  PhotoListingsWorkerController,
  PhotoWorkerGuard,
} from './photo-listings.controller.js';
import { FolderStickersService } from './folder-stickers.service.js';
import { PhotoDraftsService } from './photo-drafts.service.js';
import { PhotoListingsService } from './photo-listings.service.js';
import { SheetFinishService } from './sheet-finish.service.js';

/**
 * Image Drive part folders become catalogue listings. The server reads
 * the photos for the pipeline sheet and finishes uploaded rows; the owner's PC
 * (tools/photo-listings-worker) does the folders without a sheet row. See docs/architecture/PHOTO_LISTINGS.md.
 */
@Module({
  imports: [
    AnthropicModule,
    ChannelsModule,
    FitmentModule,
    ListingOptimizationModule,
    PimModule,
    StorageModule,
  ],
  controllers: [PhotoListingsWorkerController, PhotoListingsController],
  providers: [
    FolderStickersService,
    PhotoDraftsService,
    PhotoListingsService,
    PhotoWorkerGuard,
    SheetFinishService,
  ],
})
export class PhotoListingsModule {}
