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
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { User } from '../../auth/entities/user.entity.js';
import { RequirePermissions } from '../../rbac/decorators/require-permissions.decorator.js';
import {
  PimCatalogQueryDto,
  PimDraftQueryDto,
  PimDraftReviewDto,
  PimDraftSkusDto,
  PimInquiryDto,
  PimLookupDto,
  PimProductPatchDto,
  PimReviewDto,
  PimScopeDto,
} from './pim.dto.js';
import { PimService } from './pim.service.js';

@Controller('pim-operations')
export class PimController {
  constructor(private readonly pim: PimService) {}

  @Get('workspaces')
  @RequirePermissions('catalog.view')
  workspaces(@CurrentUser() user: User) {
    return this.pim.workspaces(user);
  }

  @Get('products')
  @RequirePermissions('catalog.view')
  list(@CurrentUser() user: User, @Query() query: PimCatalogQueryDto) {
    return this.pim.list(user, query);
  }

  @Get('production')
  @RequirePermissions('catalog.view')
  production(@CurrentUser() user: User, @Query() scope: PimScopeDto) {
    return this.pim.production(user, scope.organizationId);
  }

  @Patch('products/:id')
  @RequirePermissions('catalog.update')
  patch(
    @CurrentUser() user: User,
    @Query() scope: PimScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PimProductPatchDto,
  ) {
    return this.pim.patch(user, scope.organizationId, id, dto);
  }

  @Post('products/:id/submit')
  @RequirePermissions('catalog.update')
  submit(
    @CurrentUser() user: User,
    @Query() scope: PimScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PimReviewDto,
  ) {
    return this.pim.review(user, scope.organizationId, id, dto.note);
  }

  @Post('products/:id/approve')
  @RequirePermissions('pim.review.approve')
  approve(
    @CurrentUser() user: User,
    @Query() scope: PimScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.pim.review(user, scope.organizationId, id);
  }

  @Get('inquiries')
  @RequirePermissions('pim.stock.lookup')
  inquiries(@CurrentUser() user: User, @Query() scope: PimScopeDto) {
    return this.pim.inquiries(user, scope.organizationId);
  }

  @Post('inquiries')
  @RequirePermissions('pim.inquiries.receive')
  receive(
    @CurrentUser() user: User,
    @Query() scope: PimScopeDto,
    @Body() dto: PimInquiryDto,
  ) {
    return this.pim.receive(user, scope.organizationId, dto);
  }

  @Post('lookup')
  @RequirePermissions('pim.stock.lookup')
  lookupVehicle(@CurrentUser() user: User, @Body() query: PimLookupDto) {
    return this.pim.lookupRequest(
      user,
      query.organizationId,
      query.partNumber,
      query.vin,
    );
  }

  @Get('inquiries/:eventId/matches')
  @RequirePermissions('pim.stock.lookup')
  inquiryMatches(
    @CurrentUser() user: User,
    @Query() scope: PimScopeDto,
    @Param('eventId') eventId: string,
  ) {
    return this.pim.inquiryMatches(user, scope.organizationId, eventId);
  }

  @Get('stores/:storeId/drafts')
  @RequirePermissions('catalog.view', 'published_listings.view')
  draftBatches(
    @CurrentUser() user: User,
    @Query() scope: PimScopeDto,
    @Param('storeId', ParseUUIDPipe) storeId: string,
  ) {
    return this.pim.draftBatches(user, scope.organizationId, storeId);
  }

  @Post('stores/:storeId/drafts')
  @RequirePermissions('catalog.update', 'published_listings.view')
  stageDrafts(
    @CurrentUser() user: User,
    @Query() scope: PimScopeDto,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: PimDraftSkusDto,
  ) {
    return this.pim.stageDrafts(user, scope.organizationId, storeId, dto.skus);
  }

  @Get('stores/:storeId/drafts/:batchId')
  @RequirePermissions('catalog.view', 'published_listings.view')
  draftRows(
    @CurrentUser() user: User,
    @Query() query: PimDraftQueryDto,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('batchId', ParseUUIDPipe) batchId: string,
  ) {
    return this.pim.draftRows(user, storeId, batchId, query);
  }

  @Patch('stores/:storeId/drafts/:batchId/:productId')
  @RequirePermissions('catalog.update', 'published_listings.view')
  reviewDraft(
    @CurrentUser() user: User,
    @Query() scope: PimScopeDto,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: PimDraftReviewDto,
  ) {
    return this.pim.reviewDraft(
      user,
      scope.organizationId,
      storeId,
      batchId,
      productId,
      dto,
    );
  }

  @Get('stores/:storeId/drafts/:batchId/:productId/sales')
  @RequirePermissions('catalog.view', 'published_listings.view', 'orders.view')
  draftSales(
    @CurrentUser() user: User,
    @Query() scope: PimScopeDto,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.pim.draftSales(
      user,
      scope.organizationId,
      storeId,
      batchId,
      productId,
    );
  }
}
