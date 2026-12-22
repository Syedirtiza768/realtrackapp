import {
  Body,
  Controller,
  Get,
  Logger,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import * as express from 'express';
import { CatalogProductService } from './catalog-product.service.js';
import type { UpdateProductDto } from './catalog-product.service.js';
import { TemplateGeneratorService } from './template-generator.service.js';
import { ExportFitmentService } from './export-fitment.service.js';
import { parseCatalogProductListQuery } from './utils/catalog-product-list-query.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { CategoryLookupService } from './services/category-lookup.service.js';
import { ListingsService } from '../listings/listings.service.js';
import { EbayMediaApiService } from '../channels/ebay/ebay-media-api.service.js';
import { StoresService } from '../channels/stores.service.js';
import { hostExportProductPhotos } from './utils/export-photo-hosting.util.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';

@Controller('catalog-products')
@RequirePermissions('catalog.view')
export class CatalogProductController {
  private readonly logger = new Logger(CatalogProductController.name);

  constructor(
    private readonly productService: CatalogProductService,
    private readonly templateService: TemplateGeneratorService,
    private readonly categoryLookup: CategoryLookupService,
    private readonly listingsService: ListingsService,
    private readonly ebayMedia: EbayMediaApiService,
    private readonly storesService: StoresService,
    private readonly exportFitment: ExportFitmentService,
  ) {}

  @Get()
  async list(
    @Query() query: Record<string, string | undefined>,
    @CurrentUser() user: User,
  ) {
    const params = parseCatalogProductListQuery(query);
    return this.productService.findAll(params, user);
  }

  @Patch('by-sku/:sku')
  @RequirePermissions('catalog.update')
  async updateBySku(
    @Param('sku') sku: string,
    @Body() dto: Record<string, unknown>,
    @CurrentUser() user: User,
  ) {
    return this.productService.updateBySku(sku, dto, user);
  }

  @Get(':id')
  async getOne(@Param('id') id: string, @CurrentUser() user: User) {
    return this.productService.findOne(id, user);
  }

  @Patch(':id')
  @RequirePermissions('catalog.update')
  async update(
    @Param('id') id: string,
    @Body() dto: Record<string, unknown>,
    @CurrentUser() user: User,
  ) {
    return this.productService.update(id, dto, user);
  }

  @Post('fix-condition-titles')
  @RequirePermissions('catalog.clear')
  async fixConditionTitles(@Body() body: { pipelineJobId: string }) {
    return this.productService.bulkFixConditionMismatchTitles(
      body.pipelineJobId,
    );
  }

  @Post('sanitize-titles')
  @RequirePermissions('catalog.clear')
  async sanitizeTitles(@Body() body: { pipelineJobId: string }) {
    return this.productService.bulkSanitizeTitles(body.pipelineJobId);
  }

  @Post('backfill-categories')
  @RequirePermissions('catalog.clear')
  async backfillCategories(
    @Body()
    body: {
      batchSize?: number;
      concurrency?: number;
      includeListings?: boolean;
    },
  ) {
    const catalogResult = await this.categoryLookup.backfillMissingCategories(
      body.batchSize ?? 10,
      body.concurrency ?? 2,
    );

    let listingResult = { scanned: 0, updated: 0, failed: 0 };
    if (body.includeListings !== false) {
      listingResult = await this.categoryLookup.backfillListingRecords(
        body.batchSize ?? 10,
        body.concurrency ?? 2,
      );
    }

    return {
      catalog: catalogResult,
      listings: listingResult,
      total: {
        scanned: catalogResult.scanned + listingResult.scanned,
        updated: catalogResult.updated + listingResult.updated,
        failed: catalogResult.failed + listingResult.failed,
      },
    };
  }

  /**
   * Store whose seller token hosts the photos when the caller names none:
   * the first active eBay store this user can access.
   */
  private async defaultEbayStoreId(user: User): Promise<string | null> {
    const stores = await this.storesService.getStoresByChannel('ebay', user);
    const active = stores.find((store) => store.status === 'active');
    return active?.id ?? null;
  }

  @Post('export-templates')
  @RequirePermissions('catalog.export')
  async exportTemplates(
    @Body()
    body: {
      ids?: string[];
      listingIds?: string[];
      formats?: ('us' | 'au' | 'de')[];
      shippingProfile?: string;
      returnProfile?: string;
      paymentProfile?: string;
      persistProfiles?: boolean;
      teamIds?: string[];
      /** eBay store whose seller token hosts the photos on Picture Services. */
      storeId?: string;
    },
    @CurrentUser() user: User,
    @Res() res: express.Response,
  ) {
    let products = body.ids?.length
      ? await this.productService.findByIds(body.ids, user)
      : [];

    // Also support listing record IDs — look up by SKU
    if (body.listingIds?.length && products.length === 0) {
      products = await this.productService.findByListingIds(
        body.listingIds,
        user,
      );
    }

    if (!products.length) {
      res
        .status(404)
        .json({ error: 'No catalog products found for given IDs' });
      return;
    }

    if (body.persistProfiles && body.listingIds?.length) {
      await this.listingsService.bulkApplyProfiles(
        {
          ids: body.listingIds,
          shippingProfile: body.shippingProfile,
          returnProfile: body.returnProfile,
          paymentProfile: body.paymentProfile,
          teamIds: body.teamIds,
        },
        user,
      );
    }

    const profileOverrides = {
      shippingProfile: body.shippingProfile,
      returnProfile: body.returnProfile,
      paymentProfile: body.paymentProfile,
    };
    products = this.productService.applyProfileOverrides(
      products,
      profileOverrides,
    );

    // Seller Hub fetches the photo URLs in the file itself. Our S3 photos are
    // private, so copy each one to eBay Picture Services first.
    const storeId = body.storeId ?? (await this.defaultEbayStoreId(user));
    if (!storeId) {
      res.status(422).json({
        error:
          'No active eBay store to upload to. Connect an eBay store, or choose one in the export',
      });
      return;
    }
    const hosted = await hostExportProductPhotos(products, (sourceUrls) =>
      this.ebayMedia.hostImages(storeId, sourceUrls),
    );
    if (hosted.failedPhotoCount > 0 || hosted.excludedSkus.length > 0) {
      this.logger.warn(
        `Seller Hub export: ${hosted.failedPhotoCount} photo(s) could not be hosted; ` +
          `${hosted.excludedSkus.length} product(s) left out: ${hosted.excludedSkus.join(', ')}`,
      );
    }
    if (!hosted.products.length) {
      res.status(422).json({
        error: 'None of the selected products has a photo eBay can use',
        excludedSkus: hosted.excludedSkus,
      });
      return;
    }

    const formats = body.formats || ['us', 'au', 'de'];
    const fitment = await this.exportFitment.forProducts(
      hosted.products,
      formats,
    );
    const zip = await this.templateService.generateTemplatesZip(
      hosted.products,
      formats,
      fitment,
    );
    const withoutFitment = hosted.products.filter((product) =>
      formats.some((format) => !fitment(product, format)?.payload),
    ).length;

    const dateStr = new Date().toISOString().slice(0, 10);
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="listings-${dateStr}.zip"`,
      'X-Excluded-Skus': hosted.excludedSkus.join(',').slice(0, 2000),
      'X-Failed-Photo-Count': String(hosted.failedPhotoCount),
      'X-No-Fitment-Count': String(withoutFitment),
    });
    res.send(zip);
  }
}
