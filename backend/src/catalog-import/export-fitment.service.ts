import { Injectable } from '@nestjs/common';
import { EbayPublishService } from '../channels/ebay/ebay-publish.service.js';
import { EbayMvlService } from '../fitment/ebay-mvl.service.js';
import {
  resolveListingFitment,
  type ListingFitment,
} from '../fitment/listing-fitment.js';
import type { CatalogProduct } from './entities/catalog-product.entity.js';
import type {
  ExportFitment,
  TemplateFormat,
} from './template-generator.service.js';

/**
 * Works out each export file's compatibility before the files are written,
 * with the same rule publishing uses (`fitment/listing-fitment.ts`).
 */
@Injectable()
export class ExportFitmentService {
  constructor(
    private readonly mvl: EbayMvlService,
    private readonly publish: EbayPublishService,
  ) {}

  async forProducts(
    products: CatalogProduct[],
    formats: TemplateFormat[],
  ): Promise<ExportFitment> {
    const found = new Map<CatalogProduct, Map<TemplateFormat, ListingFitment>>();
    for (const product of products) {
      const us = await resolveListingFitment(product, (rows, category, opts) =>
        this.mvl.validateFitmentData(rows, category, opts),
      );
      const byFormat = new Map<TemplateFormat, ListingFitment>();
      for (const format of formats) {
        if (format === 'us' || !us.payload) byFormat.set(format, us);
        else if (format === 'au')
          byFormat.set(
            format,
            await this.publish.auFitmentFor(us.payload, product.categoryId),
          );
        else byFormat.set(format, { gap: 'marketplace_unsupported' });
      }
      found.set(product, byFormat);
    }
    return (product, format) => found.get(product)?.get(format);
  }
}
