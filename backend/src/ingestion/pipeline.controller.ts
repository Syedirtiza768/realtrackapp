import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Response } from 'express';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PipelineService } from './pipeline.service.js';
import { SHEET_UPLOADED } from '../photo-listings/sheet.js';
import type { CreateSingleListingDto } from './pipeline.service.js';
import type { PipelineImportMode } from './pipeline.service.js';
import {
  parsePreEnrichedFebestWorkbook,
  PRE_ENRICHED_FEBEST_MODE,
} from './pre-enriched-febest.js';
import { SingleListingFormService } from './services/single-listing-form.service.js';
import type { PartLookupDto } from './services/single-listing-form.service.js';
import { AddIntakePartDto } from './dto/add-intake-part.dto.js';
import type { ListingQualityProfile } from './enterprise-listing-intelligence.service.js';
import type { CombinedOptimizationResult } from './pipeline.service.js';
import type { EnterpriseOptimizationResult } from './pipeline.service.js';
import {
  RequirePermissions,
  RequireAnyPermission,
} from '../rbac/decorators/require-permissions.decorator.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import {
  isPipelineMarketplaceCode,
  type PipelineMarketplaceCode,
} from '../common/marketplaces/pipeline-marketplaces.js';
import { User } from '../auth/entities/user.entity.js';
import { RbacService } from '../rbac/rbac.service.js';
import { TeamsService } from '../teams/teams.service.js';
import {
  DEFAULT_PRODUCT_VERTICAL,
  isProductVertical,
  type ProductVertical,
} from '../verticals/vertical.types.js';

/**
 * PipelineController — REST endpoints for the enrichment pipeline.
 *
 * This is ADDITIVE — registered alongside the existing IngestionController.
 * All routes are under /api/pipeline (separate from /api/ingestion).
 */
@ApiTags('Pipeline')
@Controller('pipeline')
export class PipelineController {
  constructor(
    private readonly pipelineService: PipelineService,
    private readonly singleListingForm: SingleListingFormService,
    private readonly rbac: RbacService,
    private readonly teamsService: TeamsService,
    private readonly events: EventEmitter2,
  ) {}

  @Post('jobs/:id/enterprise-optimize')
  @Throttle({ medium: { limit: 5, ttl: 60_000 } })
  @RequirePermissions('pipeline.run')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Generate enterprise-grade AI listing optimization, compliance scoring, and upload payloads',
  })
  async generateEnterpriseOptimization(
    @Param('id') id: string,
    @Body()
    body?: {
      marketplace?: 'US' | 'DE' | 'AU';
      limit?: number;
      aiBudgetListings?: number;
      listingQualityProfile?: ListingQualityProfile;
    },
  ): Promise<EnterpriseOptimizationResult> {
    return this.pipelineService.generateEnterpriseOptimization(id, body);
  }

  @Get('jobs/:id/optimization')
  // The pipeline job page polls this every ~1s alongside jobs/:id and the
  // image-enrichment status endpoint. The default 'short' bucket (10 req/s
  // per user) is shared across every tab that user has open on any job page
  // — two or three tabs on the same job legitimately exceeds it, wedging
  // the page on "Loading job..." forever with a silent 429.
  @Throttle({ short: { limit: 30, ttl: 1000 } })
  @RequirePermissions('pipeline.view')
  @ApiOperation({
    summary: 'Get mandatory listing optimization status for a pipeline job',
  })
  async getOptimizationStatus(
    @Param('id') id: string,
    @Query('marketplace') marketplace?: string,
  ) {
    return this.pipelineService.getOptimizationStatus(id, marketplace);
  }

  @Get('jobs/:id/products/:productId/optimization')
  @RequirePermissions('pipeline.view')
  @ApiOperation({
    summary: 'Get optimization details for a single catalog product',
  })
  async getProductOptimization(
    @Param('id') _jobId: string,
    @Param('productId') productId: string,
  ) {
    return this.pipelineService.getProductOptimization(productId);
  }

  @Post('jobs/:id/products/:productId/rerun-optimization')
  @RequirePermissions('pipeline.run')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin/debug: force re-run optimization for one product',
  })
  async rerunProductOptimization(
    @Param('productId') productId: string,
    @Body() body?: { marketplace?: 'US' | 'DE' | 'AU' },
  ) {
    const product = await this.pipelineService.rerunProductOptimization(
      productId,
      body?.marketplace ?? 'US',
    );
    return { product };
  }

  @Post('jobs/:id/products/:productId/manual-review')
  @RequirePermissions('pipeline.review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send product to manual review queue' })
  async markManualReview(
    @Param('productId') productId: string,
    @Body() body?: { enabled?: boolean },
  ) {
    const product = await this.pipelineService.markProductManualReview(
      productId,
      body?.enabled !== false,
    );
    return { product };
  }

  @Post('jobs/:id/verify-titles')
  @Throttle({ medium: { limit: 5, ttl: 60_000 } })
  @RequirePermissions('pipeline.review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Text-only AI consistency check: does each product title match its identified part (partType/mpn/brand/category)? Flags mismatches for manual review; does not call the eBay Browse API.',
  })
  async verifyTitles(@Param('id') id: string) {
    return this.pipelineService.verifyJobTitles(id);
  }

  @Post('jobs/:id/bypass-optimization')
  @RequirePermissions('pipeline.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Bypass mandatory optimization — mark all products as completed so downloads unlock',
  })
  async bypassOptimization(@Param('id') id: string) {
    return this.pipelineService.bypassJobOptimization(id);
  }

  @Post('jobs/:id/optimize-all')
  @Throttle({ medium: { limit: 5, ttl: 60_000 } })
  @RequirePermissions('pipeline.run')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Re-run mandatory listing optimization for entire job (admin/debug)',
  })
  async runCombinedOptimization(
    @Param('id') id: string,
    @Body()
    body?: {
      marketplace?: 'US' | 'DE' | 'AU';
      limit?: number;
      aiBudgetListings?: number;
      listingQualityProfile?: ListingQualityProfile;
    },
  ): Promise<CombinedOptimizationResult> {
    return this.pipelineService.runCombinedOptimization(id, body);
  }

  @Post('upload')
  @Throttle({ medium: { limit: 3, ttl: 60_000 } })
  @RequirePermissions('pipeline.run')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Upload an Excel/CSV file and start the enrichment pipeline; supports legacy_gridx and pre_enriched_febest_v1',
  })
  async uploadAndStart(
    @UploadedFile() file: Express.Multer.File,
    @Body('teamId') teamId: string,
    @Body('conditionLabel') conditionLabel: string,
    @Body('marketplace') marketplace: string,
    @Body('storeId') storeId: string,
    @Body('shippingProfileName') shippingProfileName: string,
    @Body('returnProfileName') returnProfileName: string,
    @Body('paymentProfileName') paymentProfileName: string,
    @Body('fulfillmentPolicyId') fulfillmentPolicyId: string | undefined,
    @Body('paymentPolicyId') paymentPolicyId: string | undefined,
    @Body('returnPolicyId') returnPolicyId: string | undefined,
    @Body('vertical') verticalRaw: string | undefined,
    @Body('importMode') importModeRaw: string | undefined,
    @CurrentUser() user: User,
  ) {
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }
    if (!isPipelineMarketplaceCode(marketplace?.trim())) {
      throw new BadRequestException('marketplace must be US, UK, AU, or DE');
    }
    const marketplaceCode = marketplace.trim() as PipelineMarketplaceCode;
    const verticalValue = verticalRaw?.trim() || DEFAULT_PRODUCT_VERTICAL;
    if (!isProductVertical(verticalValue)) {
      throw new BadRequestException(
        'vertical must be automotive, business_industrial, or fashion',
      );
    }
    const vertical = verticalValue;

    const manageAllTeams = await this.rbac.userHasPermission(
      user.id,
      'teams.manage',
    );
    const job = await this.pipelineService.createJobFromUpload(
      file.originalname,
      file.buffer,
      user.id,
      teamId,
      conditionLabel,
      manageAllTeams,
      {
        marketplace: marketplaceCode,
        storeId: storeId?.trim(),
        shippingProfileName: shippingProfileName?.trim(),
        returnProfileName: returnProfileName?.trim(),
        paymentProfileName: paymentProfileName?.trim(),
        fulfillmentPolicyId: fulfillmentPolicyId?.trim(),
        paymentPolicyId: paymentPolicyId?.trim(),
        returnPolicyId: returnPolicyId?.trim(),
      },
      user,
      vertical,
      (importModeRaw?.trim() || 'legacy_gridx') as PipelineImportMode,
    );
    // Its SKUs with photos in Image Drive are enriched from sheet and photos.
    this.events.emit(SHEET_UPLOADED, {
      jobId: job.id,
      filename: file.originalname,
      buffer: file.buffer,
      vertical,
    });

    return { job };
  }

  @Post('pre-enriched-febest/dry-run')
  @Throttle({ medium: { limit: 5, ttl: 60_000 } })
  @RequirePermissions('pipeline.run')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Validate a pre_enriched_febest_v1 workbook without creating a job or writing production data',
  })
  async dryRunPreEnrichedFebest(
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }
    const validation = parsePreEnrichedFebestWorkbook(file.buffer);
    return {
      mode: PRE_ENRICHED_FEBEST_MODE,
      filename: file.originalname,
      validation,
    };
  }
  @Get('single-listing/brands')
  @RequirePermissions('listings.create')
  @ApiOperation({
    summary:
      'List brand/make options (catalog + static OEM list) for new listing form',
  })
  async singleListingBrands(@Query('q') q?: string) {
    return this.singleListingForm.listBrands(q);
  }

  @Get('single-listing/lookup-pricing')
  @RequirePermissions('listings.create')
  @ApiOperation({
    summary:
      'Estimated OpenRouter cost for single-listing part lookup at scale',
  })
  async singleListingLookupPricing() {
    return this.singleListingForm.getLookupPricing();
  }

  @Post('single-listing/part-lookup')
  @Throttle({ medium: { limit: 10, ttl: 60_000 } })
  @RequireAnyPermission('inventory.enrich', 'listings.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'AI part lookup from OEM + brand (+ photos when provided). Text-only when no images.',
  })
  async singleListingPartLookup(@Body() body: PartLookupDto) {
    return this.singleListingForm.lookupPart(body);
  }

  @Post('single-listing/add-part')
  @Throttle({ medium: { limit: 20, ttl: 60_000 } })
  @RequirePermissions('listings.create')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Warehouse intake — save part type, condition, price, and identity as draft inventory',
  })
  async addIntakePart(
    @Body() body: AddIntakePartDto,
    @CurrentUser() user: User,
  ) {
    const result = await this.singleListingForm.createIntakePart(body);
    const listing = result.listing;
    if (listing.customLabelSku) {
      // Warehouse stock (StockModule) receives the part into the default warehouse;
      // ignored when the user's workspace has not set up stock. `location` doubles as bin code.
      this.events.emit('stock.intake.received', {
        userId: user.id,
        sku: listing.customLabelSku,
        vertical: 'automotive',
        quantity: listing.quantityNum ?? 1,
        listingRecordId: listing.id,
        title: listing.title,
        imageUrl: listing.itemPhotoUrl?.split('|')[0] ?? null,
        binCode: body.location ?? null,
        conditionId: body.conditionId,
        idempotencyKey: `auto-parts-intake:${listing.id}`,
      });
    }
    return result;
  }

  @Post('single')
  @Throttle({ medium: { limit: 5, ttl: 60_000 } })
  @RequirePermissions('pipeline.run')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Submit a single listing for pipeline enrichment (generates a single-row CSV internally)',
  })
  async createSingleListing(
    @Body() body: CreateSingleListingDto,
    @CurrentUser() user: User,
  ) {
    const job = await this.pipelineService.createSingleJob(body, user.id);
    return { job };
  }

  @Get('jobs')
  @RequirePermissions('pipeline.view')
  @ApiOperation({ summary: 'List pipeline jobs' })
  async listJobs(
    @CurrentUser() user: User,
    @Query('status') status?: string,
    @Query('displayStatus') displayStatus?: string,
    @Query('teamIds') teamIds?: string,
    @Query('limit') limit?: number,
    @Query('offset') offset?: number,
  ) {
    const viewAll = await this.rbac.userHasPermission(user.id, 'users.view');
    const manageAllTeams = await this.rbac.userHasPermission(
      user.id,
      'teams.manage',
    );
    const parsedTeamIds = teamIds
      ? teamIds
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    if (parsedTeamIds?.length) {
      await this.teamsService.assertUserCanAccessTeams(
        user.id,
        parsedTeamIds,
        manageAllTeams,
      );
    }
    return this.pipelineService.listJobs(
      status,
      limit ?? 20,
      offset ?? 0,
      user.id,
      viewAll,
      displayStatus,
      parsedTeamIds,
    );
  }

  @Get('jobs/:id')
  @Throttle({ short: { limit: 30, ttl: 1000 } })
  @RequirePermissions('pipeline.view')
  @ApiOperation({ summary: 'Get pipeline job details' })
  async getJob(@Param('id') id: string, @CurrentUser() user: User) {
    const viewAll = await this.rbac.userHasPermission(user.id, 'users.view');
    const job = await this.pipelineService.getJob(id, user.id, viewAll);
    return { job };
  }

  @Post('jobs/:id/retry')
  @RequirePermissions('pipeline.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retry a failed pipeline job' })
  async retryJob(@Param('id') id: string, @CurrentUser() user: User) {
    const viewAll = await this.rbac.userHasPermission(user.id, 'users.view');
    const job = await this.pipelineService.retryJob(id, user.id, viewAll);
    return { job };
  }

  @Post('jobs/:id/cancel')
  @RequirePermissions('pipeline.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel a pending/processing pipeline job' })
  async cancelJob(@Param('id') id: string, @CurrentUser() user: User) {
    const viewAll = await this.rbac.userHasPermission(user.id, 'users.view');
    const job = await this.pipelineService.cancelJob(id, user.id, viewAll);
    return { job };
  }

  @Post('jobs/:id/resume-import')
  @RequirePermissions('pipeline.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Resume catalog import for a job that finished enrichment but got stuck during import (reuses on-disk output, does not re-run enrichment)',
  })
  async resumeImport(@Param('id') id: string, @CurrentUser() user: User) {
    const viewAll = await this.rbac.userHasPermission(user.id, 'users.view');
    const job = await this.pipelineService.resumeImport(id, user.id, viewAll);
    return { job };
  }

  @Post('jobs/:id/delete')
  @RequirePermissions('pipeline.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Permanently delete a pipeline job and its uploads',
  })
  async deleteJob(@Param('id') id: string, @CurrentUser() user: User) {
    const viewAll = await this.rbac.userHasPermission(user.id, 'users.view');
    await this.pipelineService.deleteJob(id, user.id, viewAll);
    return { deleted: true };
  }

  @Get('stats')
  @RequirePermissions('pipeline.view')
  @ApiOperation({ summary: 'Get pipeline aggregate stats' })
  async getStats() {
    return this.pipelineService.getStats();
  }

  @Get('jobs/:id/download/:template')
  @RequirePermissions('pipeline.export')
  @ApiOperation({
    summary: 'Download pipeline output file (us, uk, au, de, report)',
  })
  async downloadOutput(
    @Param('id') id: string,
    @Param('template') template: string,
    @Res() res: Response,
  ) {
    const job = await this.pipelineService.getJob(id);

    let filePath: string | null = null;
    let filename: string;

    switch (template) {
      case 'us':
        filePath = job.outputUsPath;
        filename = `US-Motors-Listings-${job.id.slice(0, 8)}.xlsx`;
        break;
      case 'au':
        filePath = job.outputAuPath;
        filename = `AU-Category-Listings-${job.id.slice(0, 8)}.xlsx`;
        break;
      case 'de':
        filePath = job.outputDePath;
        filename = `DE-Category-Listings-${job.id.slice(0, 8)}.xlsx`;
        break;
      case 'uk':
        filePath = job.outputUkPath;
        filename = `UK-Category-Listings-${job.id.slice(0, 8)}.xlsx`;
        break;
      case 'report':
        filePath = job.reportPath;
        filename = `Enrichment-Report-${job.id.slice(0, 8)}.json`;
        break;
      case 'input':
        filePath = job.storedFilePath;
        filename = job.originalFilename;
        break;
      default:
        throw new Error(
          `Unknown template: ${template}. Use: us, uk, au, de, report, input`,
        );
    }

    if (!filePath || !fs.existsSync(filePath)) {
      res.status(404).json({
        message: `Output file not yet available for template: ${template}`,
      });
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    let mimeType: string;
    if (ext === '.json') {
      mimeType = 'application/json';
    } else if (ext === '.csv') {
      mimeType = 'text/csv';
    } else if (ext === '.xls') {
      mimeType = 'application/vnd.ms-excel';
    } else {
      mimeType =
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    }

    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    fs.createReadStream(filePath).pipe(res);
  }
}
