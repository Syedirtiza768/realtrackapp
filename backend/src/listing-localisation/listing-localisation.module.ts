import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { OpenAiModule } from '../common/openai/openai.module.js';
import { ListingRecord } from '../listings/listing-record.entity.js';
import { ListingLocalisationController } from './listing-localisation.controller.js';
import { ListingLocalisationService } from './listing-localisation.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([CatalogProduct, ListingRecord]), AuthModule, OpenAiModule],
  controllers: [ListingLocalisationController],
  providers: [ListingLocalisationService],
})
export class ListingLocalisationModule {}
