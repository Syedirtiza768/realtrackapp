import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import {
  AddStoreListItemsDto,
  RemoveStoreListItemsDto,
  StoreListItemsQueryDto,
  StoreListProductsQueryDto,
  StoreListScopeDto,
} from './store-lists.dto.js';
import { StoreListsService } from './store-lists.service.js';

/**
 * Store lists: the parts each eBay store's team picked from PIM.
 * Rules: docs/product/store-lists.md.
 */
@ApiTags('store-lists')
@ApiBearerAuth()
@Controller('store-lists')
export class StoreListsController {
  constructor(private readonly lists: StoreListsService) {}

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
  items(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: StoreListItemsQueryDto,
  ) {
    return this.lists.items(user, storeId, query);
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
}
