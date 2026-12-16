import {
  Body,
  Controller,
  Headers,
  Get,
  HttpCode,
  Param,
  ParseBoolPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { EbayIntegrationPermissionsService } from '../integrations/ebay/services/ebay-integration-permissions.service.js';
import {
  BulkPublishedListingsDto,
  PrimemotiveSaleWebhookDto,
  PublishedListingsQueryDto,
  ReconcileListingLivenessDto,
  ReconcilePimListingsDto,
  RevisePublishedListingDto,
  SyncPublishedListingsDto,
  UpdatePoliciesDto,
} from './dto/published-listings.dto.js';
import { PublishedListingsService } from './services/published-listings.service.js';
import { PublishedListingsSyncService } from './services/published-listings-sync.service.js';
import { PublishedListingsActionService } from './services/published-listings-action.service.js';
import { PublishedListingsBulkService } from './services/published-listings-bulk.service.js';
import { PublishedListingsAuditService } from './services/published-listings-audit.service.js';
import { PublishedListingsPricingService } from './services/published-listings-pricing.service.js';
import { PublishedListingsTradingEnrichmentService } from './services/published-listings-trading-enrichment.service.js';
import { PrimemotiveListingChangesService } from './services/primemotive-listing-changes.service.js';
import { ListingLivenessService } from './services/listing-liveness.service.js';

@ApiTags('published-listings')
@ApiBearerAuth()
@Controller('published-listings')
@RequirePermissions('published_listings.view')
export class PublishedListingsController {
  constructor(
    private readonly listings: PublishedListingsService,
    private readonly sync: PublishedListingsSyncService,
    private readonly actions: PublishedListingsActionService,
    private readonly bulk: PublishedListingsBulkService,
    private readonly audit: PublishedListingsAuditService,
    private readonly pricing: PublishedListingsPricingService,
    private readonly permissions: EbayIntegrationPermissionsService,
    private readonly tradingEnrichment: PublishedListingsTradingEnrichmentService,
    private readonly primemotiveChanges: PrimemotiveListingChangesService,
    private readonly liveness: ListingLivenessService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List published eBay listings across connected stores',
  })
  async list(
    @Query() query: PublishedListingsQueryDto,
    @CurrentUser() user: User,
  ) {
    const { organizationId } = await this.permissions.resolveOrganization(
      user.id,
      query.organizationId,
    );
    return this.listings.list(organizationId, user, query);
  }

  @Get('primemotive')
  @RequirePermissions('published_listings.external_feed')
  @ApiOperation({
    summary: 'List active published eBay listings from the Primemotive store',
  })
  async listPrimemotive(
    @Query() query: PublishedListingsQueryDto,
    @CurrentUser() user: User,
  ) {
    const { organizationId } = await this.permissions.resolveOrganization(
      user.id,
      query.organizationId,
    );
    return this.listings.listPrimemotive(organizationId, user, query);
  }

  @Get('primemotive/sales-events')
  @ApiOperation({
    summary: 'List recorded external sale events for Primemotive listings',
  })
  async listPrimemotiveSalesEvents(
    @Query() query: PublishedListingsQueryDto,
    @CurrentUser() user: User,
  ) {
    const { organizationId } = await this.permissions.resolveOrganization(
      user.id,
      query.organizationId,
    );
    return this.listings.listPrimemotiveSalesEvents(
      organizationId,
      user,
      query,
    );
  }

  @Get('primemotive/changes')
  @RequirePermissions('published_listings.external_feed')
  @ApiOperation({
    summary: 'Read added, updated, and removed Primemotive listing changes',
  })
  async listPrimemotiveChanges(
    @Query() query: PublishedListingsQueryDto,
    @CurrentUser() user: User,
  ) {
    const { organizationId } = await this.permissions.resolveOrganization(
      user.id,
      query.organizationId,
    );
    return this.primemotiveChanges.listChanges(organizationId, user, query);
  }

  @Post('primemotive/webhooks/sales')
  @RequirePermissions('published_listings.sales.notify')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Record a sale reported by the external Primemotive listing app',
  })
  async recordPrimemotiveSale(
    @Body() dto: PrimemotiveSaleWebhookDto,
    @Query('organizationId') organizationId: string | undefined,
    @Headers('x-primemotive-timestamp') timestamp: string | undefined,
    @Headers('x-primemotive-signature') signature: string | undefined,
    @Req() request: RawBodyRequest<Request>,
    @CurrentUser() user: User,
  ) {
    const resolved = await this.permissions.resolveOrganization(
      user.id,
      organizationId,
    );
    return this.listings.recordPrimemotiveSaleEvent(
      resolved.organizationId,
      user,
      dto,
      request.rawBody ?? Buffer.alloc(0),
      timestamp,
      signature,
    );
  }

  @Get('export')
  @RequirePermissions('published_listings.export')
  @ApiOperation({ summary: 'Export published listings as CSV' })
  async exportCsv(
    @Query() query: PublishedListingsQueryDto,
    @Res() res: Response,
    @CurrentUser() user: User,
  ) {
    const { organizationId } = await this.permissions.resolveOrganization(
      user.id,
      query.organizationId,
    );
    const csv = await this.listings.exportCsv(organizationId, user, query);
    const dateStr = new Date().toISOString().slice(0, 10);
    const page = query.page ?? 1;
    res.set({
      'Content-Type': 'text/csv',
      'Content-Disposition': `attachment; filename="published-listings-export-${dateStr}-page-${page}.csv"`,
      'X-Export-Page': String(page),
      'X-Export-Page-Size': '10000',
    });
    res.send(csv);
  }

  @Get('summary')
  @ApiOperation({ summary: 'Dashboard summary counts for published listings' })
  async summary(
    @Query('organizationId') organizationId: string | undefined,
    @Query('ebayAccountId') ebayAccountId: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    return this.listings.getSummary(orgId, user, ebayAccountId);
  }

  @Get('stores')
  @ApiOperation({
    summary:
      'Discover connected stores with published-listing counts (reader-safe)',
  })
  async stores(
    @Query('organizationId') organizationId: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    return this.listings.listStores(orgId, user);
  }

  @Post('pim-reconciliation')
  @HttpCode(200)
  @RequirePermissions('published_listings.view')
  async reconcilePim(@CurrentUser() user: User, @Body() dto: ReconcilePimListingsDto) {
    const { organizationId } = await this.permissions.resolveOrganization(user.id, dto.organizationId);
    return this.listings.reconcilePim(organizationId, user, dto.storeId, dto.skus);
  }

  @Get('sync-status')
  @ApiOperation({
    summary: 'Per-store published-listings sync health for marketplace readers',
  })
  async syncStatus(
    @Query('organizationId') organizationId: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    return this.listings.getSyncStatus(orgId, user);
  }

  @Get('sync-logs')
  @ApiOperation({ summary: 'Recent published listing sync logs' })
  async syncLogs(
    @Query('organizationId') organizationId: string | undefined,
    @Query('ebayAccountId') ebayAccountId: string | undefined,
    @Query('limit') limit = '20',
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    const items = await this.sync.getSyncLogs(
      orgId,
      ebayAccountId,
      Number(limit) || 20,
    );
    return { items };
  }

  @Post('sync')
  @RequirePermissions('published_listings.sync')
  @ApiOperation({ summary: 'Enqueue sync of published listings from eBay' })
  async syncListings(
    @Body() dto: SyncPublishedListingsDto,
    @CurrentUser() user: User,
  ) {
    const { organizationId } = await this.permissions.resolveOrganization(
      user.id,
      dto.organizationId,
    );
    return this.sync.enqueueSync({
      organizationId,
      ebayAccountId: dto.ebayAccountId,
      marketplaceId: dto.marketplaceId,
      userId: user.id,
      syncMode: dto.syncMode,
    });
  }

  @Post('liveness/reconcile')
  @RequirePermissions('published_listings.sync')
  @ApiOperation({
    summary:
      'Mark listings that ended on eBay as ended in Omni (listing mirror + Inventory offers; Trading-only listings with `trading`), in the background',
  })
  async reconcileLiveness(
    @Body() dto: ReconcileListingLivenessDto,
    @CurrentUser() user: User,
  ) {
    const { organizationId } = await this.permissions.resolveOrganization(
      user.id,
      dto.organizationId,
    );
    return this.liveness.startInBackground({
      organizationId,
      skipOffers: dto.skipOffers,
      trading: dto.trading,
    });
  }

  @Get('liveness/last')
  @RequirePermissions('published_listings.sync')
  @ApiOperation({ summary: 'Status and result of the last listing liveness run' })
  livenessLastRun() {
    return this.liveness.lastRun();
  }

  @Post('competitor-pricing/refresh')
  @RequirePermissions('published_listings.sync')
  @ApiOperation({ summary: 'Refresh competitor pricing via Browse API' })
  async refreshCompetitorPricing(
    @Body() dto: SyncPublishedListingsDto,
    @CurrentUser() user: User,
  ) {
    const { organizationId } = await this.permissions.resolveOrganization(
      user.id,
      dto.organizationId,
    );
    if (dto.ebayAccountId) {
      return this.pricing.refreshForAccount(organizationId, dto.ebayAccountId);
    }
    return this.pricing.refreshForOrganization(organizationId);
  }

  @Post('bulk')
  @RequirePermissions('published_listings.bulk')
  @ApiOperation({ summary: 'Enqueue bulk action on selected listings' })
  async bulkAction(
    @Body() dto: BulkPublishedListingsDto,
    @CurrentUser() user: User,
  ) {
    const { organizationId } = await this.permissions.resolveOrganization(
      user.id,
      dto.organizationId,
    );
    const job = await this.bulk.createBulkJob(organizationId, user, dto);
    return { jobId: job.id, status: job.status, totalItems: job.totalItems };
  }

  @Get('bulk/:jobId')
  @ApiOperation({ summary: 'Get bulk job status and per-listing results' })
  async bulkStatus(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Query('organizationId') organizationId: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    return this.bulk.getJob(jobId, orgId);
  }

  @Get('trading-enrichment/budget')
  @ApiOperation({
    summary: 'Check Trading API enrichment rate-limit budget status',
  })
  async tradingEnrichmentBudget() {
    return this.tradingEnrichment.getBudgetStatus();
  }

  @Post('trading-enrichment/batch')
  @RequirePermissions('published_listings.sync')
  @ApiOperation({
    summary:
      'Pre-enrich a batch of listings via Trading API. ' +
      'Call with listing IDs to warm the cache before PartsBazar360 traffic.',
  })
  async batchTradingEnrichment(
    @Body() dto: { listingIds: string[]; force?: boolean },
    @Query('organizationId') organizationId: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    const listings = await this.listings.getByIdsRaw(
      dto.listingIds,
      orgId,
      user,
    );
    return this.tradingEnrichment.preEnrichBatch(listings, {
      force: dto.force,
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get published listing detail' })
  async getOne(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') organizationId: string | undefined,
    @Query('includeCatalogData', new ParseBoolPipe({ optional: true }))
    includeCatalogData: boolean | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    return this.listings.getById(
      id,
      orgId,
      user,
      includeCatalogData === true,
    );
  }

  @Get(':id/trading-enrichment')
  @ApiOperation({
    summary:
      'Fetch Trading API enrichment for a listing (images, compatibility, description, item specifics). ' +
      'Returns cached data when fresh (<7 days); fetches from eBay Trading API on cache miss. ' +
      'Rate-limited to ~4,500 calls/day across all listings.',
  })
  async getTradingEnrichment(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') organizationId: string | undefined,
    @Query('force') force: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    const listing = await this.listings.getByIdRaw(id, orgId, user);
    return this.tradingEnrichment.enrich(listing, {
      force: force === 'true' || force === '1',
    });
  }

  @Get(':id/revisions')
  @ApiOperation({ summary: 'Listing revision / audit history' })
  async revisions(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') organizationId: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    await this.listings.getById(id, orgId, user);
    const items = await this.audit.listRevisions(id, orgId);
    return { items };
  }

  @Patch(':id')
  @RequirePermissions('published_listings.manage')
  @ApiOperation({ summary: 'Revise a published listing on eBay' })
  async revise(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RevisePublishedListingDto,
    @Query('organizationId') organizationId: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    return this.actions.revise(id, orgId, user, dto);
  }

  @Patch(':id/policies')
  @RequirePermissions('published_listings.manage')
  @ApiOperation({
    summary:
      'Update business policies (shipping/return/payment) on a published eBay listing',
  })
  async updatePolicies(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePoliciesDto,
    @Query('organizationId') organizationId: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    return this.actions.updatePolicies(id, orgId, user, dto);
  }

  @Post(':id/competitor-pricing')
  @RequirePermissions('published_listings.sync')
  @ApiOperation({ summary: 'Refresh competitor pricing for one listing' })
  async refreshListingCompetitorPricing(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') organizationId: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    return this.pricing.refreshCompetitorPricing(id, orgId);
  }

  @Post(':id/end')
  @RequirePermissions('published_listings.manage')
  @ApiOperation({ summary: 'End a published listing on eBay' })
  async end(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') organizationId: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    return this.actions.endListing(id, orgId, user);
  }

  @Post(':id/relist')
  @RequirePermissions('published_listings.manage')
  @ApiOperation({ summary: 'Relist an ended listing on eBay' })
  async relist(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') organizationId: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    return this.actions.relist(id, orgId, user);
  }

  @Post(':id/refresh')
  @RequirePermissions('published_listings.sync')
  @ApiOperation({ summary: 'Refresh a single listing from eBay' })
  async refresh(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') organizationId: string | undefined,
    @CurrentUser() user: User,
  ) {
    const { organizationId: orgId } =
      await this.permissions.resolveOrganization(user.id, organizationId);
    return this.actions.refreshListing(id, orgId, user);
  }
}
