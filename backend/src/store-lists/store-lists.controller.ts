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
  PriceRuleDto,
  RemoveStoreListItemsDto,
  SendPricesDto,
  SetPricesDto,
  StoreListItemsQueryDto,
  StoreListPartsDto,
  StoreListProductsQueryDto,
  StoreListScopeDto,
} from './store-lists.dto.js';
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
    const prices = await this.prices.pricesFor(
      page.store,
      page.items.map((i) => i.catalogProductId),
    );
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
}
