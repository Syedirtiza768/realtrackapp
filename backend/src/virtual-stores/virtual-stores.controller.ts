import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import {
  AvailabilityQueryDto,
  ClaimQueryDto,
  CreateClaimsDto,
  PublishClaimDto,
  ReassignClaimDto,
  ReleaseClaimDto,
  UpdateClaimDto,
  VirtualStoreScopeDto,
} from './virtual-stores.dto.js';
import { VirtualStoresService } from './virtual-stores.service.js';

/**
 * Personal virtual stores: pick PIM stock into "My Store" and publish it to
 * the eBay stores assigned to you. Rules: docs/product/virtual-stores.md.
 */
@ApiTags('virtual-stores')
@ApiBearerAuth()
@Controller('virtual-stores')
export class VirtualStoresController {
  constructor(private readonly stores: VirtualStoresService) {}

  @Get('stores')
  @RequirePermissions('pim.claim')
  myStores(@CurrentUser() user: User, @Query() scope: VirtualStoreScopeDto) {
    return this.stores.publishableStores(user, scope.organizationId);
  }

  @Get('availability')
  @RequirePermissions('catalog.view')
  availability(
    @CurrentUser() user: User,
    @Query() query: AvailabilityQueryDto,
  ) {
    const list = (query.ids ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^[0-9a-f-]{36}$/i.test(s));
    return this.stores.availability(user, query.organizationId, list);
  }

  @Get('claims')
  @RequirePermissions('pim.claim')
  list(@CurrentUser() user: User, @Query() query: ClaimQueryDto) {
    return this.stores.list(user, query);
  }

  @Post('claims')
  @RequirePermissions('pim.claim')
  claim(@CurrentUser() user: User, @Body() dto: CreateClaimsDto) {
    return this.stores.claim(user, dto.organizationId, dto.items);
  }

  @Get('team')
  @RequirePermissions('virtual_store.view_all')
  team(@CurrentUser() user: User, @Query() scope: VirtualStoreScopeDto) {
    return this.stores.team(user, scope.organizationId);
  }

  @Get('people')
  @RequirePermissions('virtual_store.manage')
  people(@CurrentUser() user: User, @Query() scope: VirtualStoreScopeDto) {
    return this.stores.people(user, scope.organizationId);
  }

  @Get('claims/:id/history')
  @RequirePermissions('pim.claim')
  history(
    @CurrentUser() user: User,
    @Query() scope: VirtualStoreScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.stores.history(user, scope.organizationId, id);
  }

  @Patch('claims/:id')
  @RequirePermissions('pim.claim')
  setQuantity(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateClaimDto,
  ) {
    return this.stores.setQuantity(user, dto.organizationId, id, dto.qty);
  }

  @Post('claims/:id/release')
  @RequirePermissions('pim.claim')
  release(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReleaseClaimDto,
  ) {
    return this.stores.release(user, dto.organizationId, id, dto);
  }

  @Post('claims/:id/reassign')
  @RequirePermissions('virtual_store.manage')
  reassign(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReassignClaimDto,
  ) {
    return this.stores.reassign(user, dto.organizationId, id, dto.toUserId);
  }

  @Post('claims/:id/publish')
  @RequirePermissions('pim.claim', 'ebay.publish')
  publish(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PublishClaimDto,
  ) {
    return this.stores.publish(user, dto.organizationId, id, dto.targets);
  }

  @Post('listings/:id/end')
  @RequirePermissions('pim.claim', 'ebay.publish')
  endListing(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() scope: VirtualStoreScopeDto,
  ) {
    return this.stores.endListing(user, scope.organizationId, id);
  }
}
