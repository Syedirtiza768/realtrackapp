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
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import {
  AddStoreListItemsDto,
  ApplyImportDto,
  ExportPartsDto,
  ImportRowsQueryDto,
  PreviewImportDto,
  PriceRuleDto,
  RemoveStoreListItemsDto,
  SendPricesDto,
  SetPricesDto,
  StoreListItemsQueryDto,
  StoreListPartsDto,
  StoreListProductsQueryDto,
  StoreListScopeDto,
} from './store-lists.dto.js';
import { StoreListEnrichService } from './store-list-enrich.service.js';
import { StoreListPricesService } from './store-list-prices.service.js';
import { StoreListPublishService } from './store-list-publish.service.js';
import { StoreListsService } from './store-lists.service.js';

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
    private readonly enrich: StoreListEnrichService,
  ) {}

  @Get('stores')
  @RequirePermissions('pim.claim')
  stores(@CurrentUser() user: User, @Query() scope: StoreListScopeDto) {
    return this.lists.stores(user, scope.organizationId);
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
      this.prices.pricesFor(page.store, ids),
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
}
