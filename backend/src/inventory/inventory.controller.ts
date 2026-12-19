import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  ParseUUIDPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { InventoryService } from './inventory.service.js';
import { InventoryWorkbenchService } from './inventory-workbench.service.js';
import { InventoryAutoTriggerService } from './inventory-auto-trigger.service.js';
import { EnrichmentRetryService } from './enrichment-retry.service.js';
import {
  AdjustInventoryDto,
  ReserveInventoryDto,
  ReleaseInventoryDto,
  ReconcileDto,
  LowStockQueryDto,
  InventoryEventsQueryDto,
} from './dto/inventory.dto.js';
import {
  InventoryListingsQueryDto,
  InventoryPartLookupDto,
  InventoryBulkPartLookupDto,
  InventoryEnrichDto,
  UpdateListingImagesDto,
  ReorderImagesDto,
  UpdateDonorVehicleDto,
  InventoryInlineEnrichDto,
  InventorySendToCatalogDto,
} from './dto/inventory-workbench.dto.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { InventoryAccessService } from './inventory-access.service.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';

@ApiTags('inventory')
@Controller('inventory')
export class InventoryController {
  constructor(
    private readonly inventoryService: InventoryService,
    private readonly workbench: InventoryWorkbenchService,
    private readonly autoTrigger: InventoryAutoTriggerService,
    private readonly retryService: EnrichmentRetryService,
    private readonly access: InventoryAccessService,
  ) {}

  /* ── Workbench (must be registered before :listingId routes) ── */

  @Get('listings/:listingId/enrichment-status')
  @RequirePermissions('inventory.view')
  @ApiOperation({
    summary:
      'Get current enrichment status + stage for a listing (idle/ready/enriching/completed/failed + stage name)',
  })
  async getEnrichmentStatus(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.autoTrigger.queryStatusWithStage(listingId);
  }

  @Get('listings')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'List catalog listings for inventory workbench' })
  listWorkbenchListings(
    @Query() query: InventoryListingsQueryDto,
    @CurrentUser() user: User,
  ) {
    return this.workbench.listListings(query, user);
  }

  @Get('listings/facets')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Dynamic facet counts for inventory filters' })
  listFacets(
    @Query() query: InventoryListingsQueryDto,
    @CurrentUser() user: User,
  ) {
    return this.workbench.listFacets(query, user);
  }

  @Post('listings/bulk-delete')
  @RequirePermissions('inventory.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Soft-delete multiple inventory listings' })
  async bulkSoftDeleteListings(
    @Body() body: { ids: string[] },
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(body.ids ?? [], user);
    return this.workbench.bulkSoftDeleteListings(body.ids ?? []);
  }

  @Get('listings/:listingId/detail')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Full part detail for inventory workbench modal' })
  async getListingDetail(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.workbench.getListingDetail(listingId);
  }

  @Delete('listings/:listingId')
  @RequirePermissions('inventory.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Soft-delete an inventory listing (recoverable via listings restore)',
  })
  async softDeleteListing(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.workbench.softDeleteListing(listingId);
  }

  @Patch('listings/:listingId/images')
  @RequirePermissions('listings.update')
  @ApiOperation({
    summary: 'Attach uploaded photos to an inventory draft listing',
  })
  async updateListingImages(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Body() dto: UpdateListingImagesDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.workbench.updateListingImages(
      listingId,
      dto.imageUrls,
      dto.uploadedAssetIds,
      dto.autoEnrich !== false,
    );
  }

  @Patch('listings/:listingId/images/reorder')
  @RequirePermissions('listings.update')
  @ApiOperation({
    summary:
      'Reorder or remove images for a listing. Pass the complete desired URL array.',
  })
  async reorderImages(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Body() dto: ReorderImagesDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.workbench.reorderListingImages(listingId, dto.imageUrls);
  }

  @Patch('listings/:listingId/donor-vehicle')
  @RequirePermissions('listings.update')
  @ApiOperation({
    summary:
      'Set the donor vehicle (VIN/Year/Make/Model) for a listing and re-run fitment + title optimization',
  })
  async updateDonorVehicle(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Body() dto: UpdateDonorVehicleDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.workbench.updateDonorVehicle(listingId, dto);
  }

  @Post('part-lookup')
  @Throttle({ medium: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('inventory.enrich')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Vision-first fetch details for one inventory part (OEM + brand + photos → title, category, SEO notes)',
  })
  async lookupPart(
    @Body() dto: InventoryPartLookupDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(dto.listingId, user);
    return this.workbench.lookupPartForListing(dto.listingId);
  }

  @Post('part-lookup/bulk')
  @Throttle({ medium: { limit: 3, ttl: 60_000 } })
  @RequirePermissions('inventory.enrich')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Vision-first fetch details for multiple inventory parts',
  })
  async bulkLookupParts(
    @Body() dto: InventoryBulkPartLookupDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(dto.listingIds, user);
    return this.workbench.bulkLookupParts(dto.listingIds);
  }

  @Post('inline-enrich')
  @Throttle({ medium: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('inventory.enrich')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      'Enqueue background inline enrichment (vision lookup + AI + US/AU/DE). Poll enrichment-status for progress.',
  })
  async inlineEnrich(
    @Body() dto: InventoryInlineEnrichDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(dto.listingId, user);
    const result = await this.autoTrigger.enqueueAutoEnrich(dto.listingId, {
      force: dto.force,
    });
    return { listingId: dto.listingId, ...result };
  }

  @Post('listings/:listingId/retry-enrichment')
  @Throttle({ medium: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('inventory.enrich')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      'Force re-enqueue inline enrichment for a stuck or incomplete listing',
  })
  async retryEnrichment(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    const result = await this.autoTrigger.enqueueAutoEnrich(listingId, {
      force: true,
    });
    return { listingId, ...result };
  }

  @Get('listings/:listingId/enrichment-retry-status')
  @RequirePermissions('inventory.view')
  @ApiOperation({
    summary:
      'Get enrichment retry status — shows retry count, failure reason, next retry time, and permanent failure flag',
  })
  async getEnrichmentRetryStatus(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    const status = await this.retryService.getRetryStatus(listingId);
    if (!status) {
      return { listingId, found: false };
    }
    return { listingId, found: true, ...status };
  }

  @Post('listings/:listingId/reset-enrichment-retry')
  @Throttle({ medium: { limit: 5, ttl: 60_000 } })
  @RequirePermissions('inventory.enrich')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Reset a permanently failed enrichment — clears retry count and failure flags, allowing auto-retry to resume',
  })
  async resetEnrichmentRetry(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    const reset = await this.retryService.overridePermanentFailure(listingId);
    return { listingId, reset };
  }

  /* ── Filter metadata ───────────────────────────────────── */

  @Get('filters/brands')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Distinct brand values from listing records' })
  getFilterBrands(@CurrentUser() user: User) {
    return this.workbench.getFilterBrands(user);
  }

  @Get('filters/makes')
  @RequirePermissions('inventory.view')
  @ApiOperation({
    summary: 'Distinct extracted make values from listing records',
  })
  getFilterMakes(@CurrentUser() user: User) {
    return this.workbench.getFilterMakes(user);
  }

  @Get('filters/models')
  @RequirePermissions('inventory.view')
  @ApiOperation({
    summary: 'Distinct extracted model values, optionally filtered by make',
  })
  getFilterModels(
    @CurrentUser() user: User,
    @Query('make') make?: string,
  ) {
    return this.workbench.getFilterModels(make, user);
  }

  @Get('filters/categories')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Distinct category names from listing records' })
  getFilterCategories(@CurrentUser() user: User) {
    return this.workbench.getFilterCategories(user);
  }

  /* ── Send to Catalog ───────────────────────────────────── */

  @Post('send-to-catalog')
  @Throttle({ medium: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('inventory.enrich')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Create/update catalog products from enriched listing data',
  })
  async sendToCatalog(
    @Body() dto: InventorySendToCatalogDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(dto.listingIds, user);
    return this.workbench.sendToCatalog(dto.listingIds);
  }

  @Post('send-to-pipeline')
  @Throttle({ medium: { limit: 5, ttl: 60_000 } })
  @RequirePermissions('inventory.enrich')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Send selected inventory parts to enrichment pipeline (one batch job, vision on photos)',
  })
  async sendToPipeline(
    @Body() dto: InventoryEnrichDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(dto.listingIds, user);
    return this.workbench.sendToPipeline(dto.listingIds, user.id);
  }

  @Post('enrich')
  @Throttle({ medium: { limit: 5, ttl: 60_000 } })
  @RequirePermissions('inventory.enrich')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Alias for send-to-pipeline (deprecated)' })
  async enrichListings(
    @Body() dto: InventoryEnrichDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(dto.listingIds, user);
    return this.workbench.sendToPipeline(dto.listingIds, user.id);
  }

  @Get(':listingId')
  @RequirePermissions('inventory.view')
  @ApiOperation({
    summary: 'Get inventory ledger and recent events for a listing',
  })
  async getLedger(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.inventoryService.getLedger(listingId);
  }

  @Post(':listingId/adjust')
  @RequirePermissions('inventory.adjust')
  @ApiOperation({ summary: 'Adjust inventory quantity (idempotent)' })
  async adjust(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Body() dto: AdjustInventoryDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.inventoryService.adjustQuantity(
      listingId,
      dto.change,
      dto.reason,
      dto.idempotencyKey,
      dto.sourceChannel,
    );
  }

  @Post(':listingId/reserve')
  @RequirePermissions('inventory.allocate')
  @ApiOperation({ summary: 'Reserve inventory for a pending order' })
  async reserve(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Body() dto: ReserveInventoryDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.inventoryService.reserveQuantity(
      listingId,
      dto.quantity,
      dto.orderId,
    );
  }

  @Post(':listingId/release')
  @RequirePermissions('inventory.allocate')
  @ApiOperation({ summary: 'Release a reservation (e.g. order cancelled)' })
  async release(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Body() dto: ReleaseInventoryDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.inventoryService.releaseReservation(
      listingId,
      dto.quantity,
      dto.orderId,
    );
  }

  @Get('alerts/low-stock')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Get items below low-stock threshold' })
  lowStock(@Query() dto: LowStockQueryDto) {
    return this.inventoryService.getLowStock(dto.threshold, dto.limit);
  }

  @Post('reconcile')
  @RequirePermissions('inventory.reconcile')
  @ApiOperation({ summary: 'Reconcile inventory for specified listings' })
  async reconcile(@Body() dto: ReconcileDto, @CurrentUser() user: User) {
    await this.access.assertAccessible(dto.listingIds, user);
    return this.inventoryService.reconcile(dto.listingIds);
  }

  @Get('events/log')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Query inventory events' })
  async events(
    @Query() dto: InventoryEventsQueryDto,
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(dto.listingId, user);
    return this.inventoryService.getEvents(
      dto.listingId,
      dto.type,
      dto.since,
      dto.limit,
      dto.offset,
    );
  }

  @Get('duplicates/scan')
  @RequirePermissions('inventory.view')
  @ApiOperation({
    summary: 'Find duplicate listings by SKU/MPN/title similarity',
  })
  duplicates(@Query('confidence') confidence?: string) {
    return this.inventoryService.findDuplicates(
      confidence ? parseFloat(confidence) : undefined,
    );
  }

  // ─── Per-Store Allocation (gated by per_store_inventory flag) ───

  @Get(':listingId/allocations')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Get per-store allocations for a listing' })
  async getAllocations(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @CurrentUser() user: User,
    @Query('storeId') storeId?: string,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.inventoryService.getAllocations(listingId, storeId);
  }

  @Post(':listingId/allocations')
  @RequirePermissions('inventory.allocate')
  @ApiOperation({ summary: 'Allocate inventory to a specific store' })
  async allocateToStore(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Body() body: { storeId: string; quantity: number },
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.inventoryService.allocateToStore(
      listingId,
      body.storeId,
      body.quantity,
    );
  }

  @Post(':listingId/allocations/reserve')
  @RequirePermissions('inventory.allocate')
  @ApiOperation({
    summary: 'Reserve from store allocation (order placed on store)',
  })
  async reserveFromStore(
    @Param('listingId', ParseUUIDPipe) listingId: string,
    @Body() body: { storeId: string; quantity: number; orderId: string },
    @CurrentUser() user: User,
  ) {
    await this.access.assertAccessible(listingId, user);
    return this.inventoryService.reserveFromStore(
      listingId,
      body.storeId,
      body.quantity,
      body.orderId,
    );
  }
}
