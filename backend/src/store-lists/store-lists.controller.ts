import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { IMAGE_UPLOAD_MULTER_OPTIONS } from '../storage/upload-limits.js';
import {
  AddStoreListItemsDto,
  ChoosePhotoTemplateDto,
  CopyDesignDto,
  DefaultDesignDto,
  LiveChangesDto,
  LiveChangesQueryDto,
  LiveListingsQueryDto,
  PhotoSettingsDto,
  PreviewPhotosDto,
  ApplyImportDto,
  ExportPartsDto,
  ImportRowsQueryDto,
  PreviewDesignDto,
  PreviewImportDto,
  PriceRuleDto,
  RemoveStoreListItemsDto,
  SaveDesignDto,
  SavePhotoTemplateDto,
  SendPricesDto,
  SetPricesDto,
  StoreListFacetsQueryDto,
  StoreListItemsQueryDto,
  StoreListOverviewQueryDto,
  StoreListPartsDto,
  StoreListProductsQueryDto,
  StoreListScopeDto,
  UploadPhotoQueryDto,
} from './store-lists.dto.js';
import { StoreListDesignsService } from './store-list-designs.service.js';
import { StoreListEnrichService } from './store-list-enrich.service.js';
import { StoreListOverviewService } from './store-list-overview.service.js';
import { StoreListPricesService } from './store-list-prices.service.js';
import { StoreListPublishService } from './store-list-publish.service.js';
import { StoreListsService } from './store-lists.service.js';
import { StoreLiveService } from './store-live.service.js';
import { StorePhotoTemplatesService } from './store-photo-templates.service.js';

/**
 * Store lists: the parts each eBay store's team picked from PIM.
 * Rules: docs/product/store-lists.md.
 */
@ApiTags('store-lists')
@ApiBearerAuth()
@Controller('store-lists')
export class StoreListsController {
  constructor(
    private readonly lists: StoreListsService,
    private readonly prices: StoreListPricesService,
    private readonly publishing: StoreListPublishService,
    private readonly live: StoreLiveService,
    private readonly templates: StorePhotoTemplatesService,
    private readonly enrich: StoreListEnrichService,
    private readonly designs: StoreListDesignsService,
    private readonly activity: StoreListOverviewService,
  ) {}

  @Get('stores')
  @RequirePermissions('pim.claim')
  stores(@CurrentUser() user: User, @Query() scope: StoreListScopeDto) {
    return this.lists.stores(user, scope.organizationId);
  }

  /** What was done in the last days, per store and person. */
  @Get('overview')
  @RequirePermissions('pim.claim')
  overview(
    @CurrentUser() user: User,
    @Query() query: StoreListOverviewQueryDto,
  ) {
    return this.activity.overview(user, query.organizationId, query.days ?? 30);
  }

  @Get('products')
  @RequirePermissions('catalog.view')
  products(
    @CurrentUser() user: User,
    @Query() query: StoreListProductsQueryDto,
  ) {
    const ids = query.ids
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^[0-9a-f-]{36}$/i.test(s));
    return this.lists.products(user, query.organizationId, ids);
  }

  @Get(':storeId/items')
  @RequirePermissions('pim.claim')
  async items(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: StoreListItemsQueryDto,
  ) {
    const page = await this.lists.items(user, storeId, query);
    const ids = page.items.map((i) => i.catalogProductId);
    const [prices, own] = await Promise.all([
      this.prices.pricesFor(page.store, ids, true),
      this.enrich.ownContent(page.store, ids),
    ]);
    return {
      ...page,
      items: page.items.map((i) => {
        const p = prices.get(i.catalogProductId);
        return {
          ...i,
          pimPrice: p?.pimPrice ?? null,
          storePrice: p?.storePrice ?? null,
          priceSource: p?.priceSource ?? 'pim',
          pimPriceMoved: p?.pimPriceMoved ?? false,
          ownTitle: own.get(i.catalogProductId)?.title ?? null,
          ownFields: own.get(i.catalogProductId)?.fields ?? [],
        };
      }),
    };
  }

  /** Suggestions for the filter boxes. */
  @Get(':storeId/facets')
  @RequirePermissions('pim.claim')
  facets(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: StoreListFacetsQueryDto,
  ) {
    return this.lists.facets(user, storeId, query);
  }

  // ─── Live on eBay ───

  @Get(':storeId/live')
  @RequirePermissions('pim.claim')
  liveListings(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: LiveListingsQueryDto,
  ) {
    return this.live.list(user, storeId, query);
  }

  @Get(':storeId/live/changes')
  @RequirePermissions('pim.claim')
  liveChanges(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: LiveChangesQueryDto,
  ) {
    return this.live.changes(
      user,
      query.organizationId,
      storeId,
      query.batchId,
    );
  }

  @Post(':storeId/live/changes')
  @RequirePermissions('pim.claim', 'ebay.publish')
  changeLive(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: LiveChangesDto,
  ) {
    return this.live.request(user, storeId, dto);
  }

  @Post(':storeId/live/refresh')
  @RequirePermissions('pim.claim', 'ebay.publish')
  refreshLive(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() scope: StoreListScopeDto,
  ) {
    return this.live.refreshStore(user, scope.organizationId, storeId);
  }

  /** Reads one listing from eBay for editing. */
  @Get(':storeId/live/:itemId')
  @RequirePermissions('pim.claim', 'ebay.publish')
  liveListing(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('itemId') itemId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.live.details(user, scope.organizationId, storeId, itemId);
  }

  @Get(':storeId/policies')
  @RequirePermissions('pim.claim')
  policies(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.live.policies(user, scope.organizationId, storeId);
  }

  // ─── Photo templates ───

  @Get(':storeId/photo-templates')
  @RequirePermissions('pim.claim')
  photoTemplates(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.templates.overview(user, scope.organizationId, storeId);
  }

  @Post(':storeId/photo-templates/upload')
  @RequirePermissions('pim.claim', 'ebay.publish')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', IMAGE_UPLOAD_MULTER_OPTIONS))
  uploadPhotoTemplate(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: UploadPhotoQueryDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.templates.upload(
      user,
      query.organizationId,
      storeId,
      file?.buffer,
      query.kind,
    );
  }

  @Post(':storeId/photo-templates/preview')
  @RequirePermissions('pim.claim')
  previewPhotos(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: PreviewPhotosDto,
  ) {
    return this.templates.preview(
      user,
      dto.organizationId,
      storeId,
      dto.catalogProductId,
      dto.template,
    );
  }

  @Put(':storeId/photo-templates/settings')
  @RequirePermissions('pim.claim', 'ebay.publish')
  photoSettings(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: PhotoSettingsDto,
  ) {
    return this.templates.saveSettings(user, storeId, dto);
  }

  @Post(':storeId/photo-templates')
  @RequirePermissions('pim.claim', 'ebay.publish')
  addPhotoTemplate(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: SavePhotoTemplateDto,
  ) {
    return this.templates.save(user, storeId, dto);
  }

  @Put(':storeId/photo-templates/:id')
  @RequirePermissions('pim.claim', 'ebay.publish')
  changePhotoTemplate(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SavePhotoTemplateDto,
  ) {
    return this.templates.save(user, storeId, dto, id);
  }

  @Delete(':storeId/photo-templates/:id')
  @RequirePermissions('pim.claim', 'ebay.publish')
  removePhotoTemplate(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.templates.remove(user, scope.organizationId, storeId, id);
  }

  /** The design chosen parts are published with. */
  @Put(':storeId/items/photo-template')
  @RequirePermissions('pim.claim', 'ebay.publish')
  choosePhotoTemplate(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: ChoosePhotoTemplateDto,
  ) {
    return this.templates.choose(
      user,
      dto.organizationId,
      storeId,
      dto.catalogProductIds,
      dto.template,
    );
  }

  @Post(':storeId/items')
  @RequirePermissions('pim.claim')
  add(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: AddStoreListItemsDto,
  ) {
    return this.lists.add(user, storeId, dto);
  }

  @Post(':storeId/items/remove')
  @RequirePermissions('pim.claim')
  remove(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: RemoveStoreListItemsDto,
  ) {
    return this.lists.remove(
      user,
      dto.organizationId,
      storeId,
      dto.catalogProductIds,
    );
  }

  @Post(':storeId/sync')
  @RequirePermissions('pim.claim')
  sync(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() scope: StoreListScopeDto,
  ) {
    return this.lists.startSync(user, scope.organizationId, storeId);
  }

  @Get(':storeId/price-rule')
  @RequirePermissions('pim.claim')
  priceRule(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.prices.rule(user, scope.organizationId, storeId);
  }

  @Put(':storeId/price-rule')
  @RequirePermissions('pim.claim', 'ebay.publish')
  setPriceRule(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: PriceRuleDto,
  ) {
    return this.prices.setRule(user, dto.organizationId, storeId, {
      percent: dto.percent,
      amount: dto.amount,
      rounding: dto.rounding,
      minimum: dto.minimum ?? null,
    });
  }

  @Delete(':storeId/price-rule')
  @RequirePermissions('pim.claim', 'ebay.publish')
  clearPriceRule(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.prices.setRule(user, scope.organizationId, storeId, null);
  }

  @Post(':storeId/prices')
  @RequirePermissions('pim.claim', 'ebay.publish')
  setPrices(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: SetPricesDto,
  ) {
    return this.prices.setPrices(user, storeId, dto);
  }

  @Post(':storeId/prices/send')
  @RequirePermissions('pim.claim', 'ebay.publish')
  sendPrices(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: SendPricesDto,
  ) {
    return this.prices.send(user, storeId, dto);
  }

  @Post(':storeId/check')
  @RequirePermissions('pim.claim', 'ebay.publish')
  check(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: StoreListPartsDto,
  ) {
    return this.publishing.check(
      user,
      dto.organizationId,
      storeId,
      dto.catalogProductIds,
    );
  }

  @Post(':storeId/publish')
  @RequirePermissions('pim.claim', 'ebay.publish')
  publish(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: StoreListPartsDto,
  ) {
    return this.publishing.publish(
      user,
      dto.organizationId,
      storeId,
      dto.catalogProductIds,
    );
  }

  // ─── Export and import ───

  /** Reads parts for an enrichment file; changes nothing. */
  @Post(':storeId/export')
  @RequirePermissions('pim.claim')
  export(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: ExportPartsDto,
  ) {
    return this.enrich.export(user, storeId, dto);
  }

  @Get(':storeId/imports')
  @RequirePermissions('pim.claim')
  imports(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.enrich.imports(user, scope.organizationId, storeId);
  }

  /** Checks a filled-in file. Nothing is saved to the parts. */
  @Post(':storeId/imports')
  @RequirePermissions('pim.claim', 'ebay.publish')
  previewImport(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: PreviewImportDto,
  ) {
    return this.enrich.preview(user, storeId, dto);
  }

  @Get(':storeId/imports/:importId')
  @RequirePermissions('pim.claim')
  importRows(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
    @Query() query: ImportRowsQueryDto,
  ) {
    return this.enrich.rows(user, storeId, importId, query);
  }

  @Post(':storeId/imports/:importId/apply')
  @RequirePermissions('pim.claim', 'ebay.publish')
  applyImport(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
    @Body() dto: ApplyImportDto,
  ) {
    return this.enrich.apply(user, storeId, importId, dto);
  }

  @Post(':storeId/imports/:importId/undo')
  @RequirePermissions('pim.claim', 'ebay.publish')
  undoImport(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
    @Body() scope: StoreListScopeDto,
  ) {
    return this.enrich.undo(user, scope.organizationId, storeId, importId);
  }

  // ─── Listing designs ───

  @Get(':storeId/designs')
  @RequirePermissions('pim.claim')
  designsOverview(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.designs.overview(user, scope.organizationId, storeId);
  }

  @Post(':storeId/designs/preview')
  @RequirePermissions('pim.claim')
  previewDesign(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: PreviewDesignDto,
  ) {
    return this.designs.preview(user, storeId, dto);
  }

  @Put(':storeId/designs/default')
  @RequirePermissions('pim.claim', 'ebay.publish')
  defaultDesign(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: DefaultDesignDto,
  ) {
    return this.designs.setDefault(
      user,
      dto.organizationId,
      storeId,
      dto.id ?? null,
    );
  }

  @Post(':storeId/designs')
  @RequirePermissions('pim.claim', 'ebay.publish')
  addDesign(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: SaveDesignDto,
  ) {
    return this.designs.save(user, storeId, dto);
  }

  @Put(':storeId/designs/:id')
  @RequirePermissions('pim.claim', 'ebay.publish')
  changeDesign(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveDesignDto,
  ) {
    return this.designs.save(user, storeId, dto, id);
  }

  @Delete(':storeId/designs/:id')
  @RequirePermissions('pim.claim', 'ebay.publish')
  removeDesign(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.designs.remove(user, scope.organizationId, storeId, id);
  }

  @Post(':storeId/designs/:id/copy')
  @RequirePermissions('pim.claim', 'ebay.publish')
  copyDesign(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CopyDesignDto,
  ) {
    return this.designs.copy(
      user,
      dto.organizationId,
      storeId,
      id,
      dto.targetStoreId,
    );
  }

  @Post(':storeId/designs/upload')
  @RequirePermissions('pim.claim', 'ebay.publish')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', IMAGE_UPLOAD_MULTER_OPTIONS))
  uploadDesignImage(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() scope: StoreListScopeDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.designs.upload(
      user,
      scope.organizationId,
      storeId,
      file?.buffer,
    );
  }
}
