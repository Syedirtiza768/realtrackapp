import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { StoreListScopeDto } from './store-lists.dto.js';
import {
  AnswerReturnDto,
  CancelOrderDto,
  RefundOrderDto,
  RETURN_KINDS,
  ShipOrderDto,
  StoreOrdersQueryDto,
  StoreReturnsQueryDto,
  type ReturnKind,
} from './store-orders.dto.js';
import { StoreOrdersService } from './store-orders.service.js';
import { StoreReturnsService } from './store-returns.service.js';

const kindPipe = new ParseEnumPipe(
  Object.fromEntries(RETURN_KINDS.map((k) => [k, k])),
);
/** eBay ids are digits; anything else would change the address that is called. */
const idPipe = {
  transform: (v: string) => {
    if (!/^\d{1,30}$/.test(v)) throw new BadRequestException('Unknown number');
    return v;
  },
};

/**
 * Orders and returns of one store. Rules: docs/product/store-workspace.md.
 * Actions that give money back also check orders.refund in the services.
 */
@ApiTags('store-lists')
@ApiBearerAuth()
@Controller('store-lists/:storeId')
export class StoreOrdersController {
  constructor(
    private readonly orders: StoreOrdersService,
    private readonly returns: StoreReturnsService,
  ) {}

  @Get('orders')
  @RequirePermissions('pim.claim', 'orders.view')
  list(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: StoreOrdersQueryDto,
  ) {
    return this.orders.list(user, storeId, query);
  }

  @Get('orders/:id')
  @RequirePermissions('pim.claim', 'orders.view')
  order(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.orders.details(user, scope.organizationId, storeId, id);
  }

  @Post('orders/:id/ship')
  @RequirePermissions('pim.claim', 'orders.ship')
  ship(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ShipOrderDto,
  ) {
    return this.orders.ship(user, storeId, id, dto);
  }

  @Post('orders/:id/cancel')
  @RequirePermissions('pim.claim', 'orders.refund')
  cancel(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelOrderDto,
  ) {
    return this.orders.cancel(user, storeId, id, dto);
  }

  @Post('orders/:id/refund')
  @RequirePermissions('pim.claim', 'orders.refund')
  refund(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RefundOrderDto,
  ) {
    return this.orders.refund(user, storeId, id, dto);
  }

  @Get('returns')
  @RequirePermissions('pim.claim', 'orders.view')
  returnList(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: StoreReturnsQueryDto,
  ) {
    return this.returns.list(user, storeId, query);
  }

  @Get('returns/return/:id/photos')
  @RequirePermissions('pim.claim', 'orders.view')
  photos(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', idPipe) id: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.returns.photos(user, scope.organizationId, storeId, id);
  }

  @Get('returns/:kind/:id')
  @RequirePermissions('pim.claim', 'orders.view')
  returnDetails(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('kind', kindPipe) kind: ReturnKind,
    @Param('id', idPipe) id: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.returns.details(user, scope.organizationId, storeId, kind, id);
  }

  @Post('returns/:kind/:id')
  @RequirePermissions('pim.claim', 'orders.update')
  answer(
    @CurrentUser() user: User,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('kind', kindPipe) kind: ReturnKind,
    @Param('id', idPipe) id: string,
    @Body() dto: AnswerReturnDto,
  ) {
    return this.returns.answer(user, storeId, kind, id, dto);
  }
}
