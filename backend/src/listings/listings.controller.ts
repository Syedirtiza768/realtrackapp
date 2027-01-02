import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { BulkUpdateDto } from './dto/bulk-update.dto';
import { BulkProfilesDto } from './dto/bulk-profiles.dto';
import { CreateListingDto } from './dto/create-listing.dto';
import { ListingsQueryDto } from './dto/listings-query.dto';
import { PatchStatusDto } from './dto/patch-status.dto';
import { SearchQueryDto } from './dto/search-query.dto';
import { SaveProductDto } from './dto/save-product.dto.js';
import { ReviewMarksDto, ReviewSaveDto } from './dto/review.dto.js';
import { UpdateListingDto } from './dto/update-listing.dto';
import { ListingsService } from './listings.service';
import { SearchService } from './search.service';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';

/**
 * Reviewing a list means many requests in a row, so the routes it uses get
 * more room than the default 10/s, 100/min and 1,000/hour. Each throttler has
 * to be named here, or the unnamed default still applies.
 */
const REVIEW_THROTTLE = {
  short: { limit: 50, ttl: 1_000 },
  medium: { limit: 600, ttl: 60_000 },
  long: { limit: 10_000, ttl: 3_600_000 },
};

@Controller('listings')
export class ListingsController {
  constructor(
    private readonly listingsService: ListingsService,
    private readonly searchService: SearchService,
  ) {}

  /* ── Advanced search (FTS + fuzzy + filters + scoring) ── */

  @Get('search')
  @RequirePermissions('listings.view')
  search(@Query() query: SearchQueryDto, @CurrentUser() user: User) {
    return this.searchService.search(query, user);
  }

  @Get('search/suggest')
  @RequirePermissions('listings.view')
  suggest(
    @Query('q') q: string,
    @Query('limit') limit?: string,
    @CurrentUser() user?: User,
  ) {
    return this.searchService.suggest(q ?? '', Number(limit) || 10, user);
  }

  @Get('search/facets')
  @RequirePermissions('listings.view')
  dynamicFacets(@Query() query: SearchQueryDto, @CurrentUser() user: User) {
    return this.searchService.dynamicFacets(query, user);
  }

  /* ── Review list ── */

  @Get('review')
  @RequirePermissions('listings.view')
  reviewRows(@Query() query: SearchQueryDto, @CurrentUser() user: User) {
    return this.searchService.reviewRows(query, user);
  }

  @Post('review-save')
  @RequirePermissions('listings.update')
  @Throttle(REVIEW_THROTTLE)
  reviewSave(@Body() dto: ReviewSaveDto, @CurrentUser() user: User) {
    return this.listingsService.saveProducts(dto, user);
  }

  @Put('review-marks')
  @RequirePermissions('listings.update')
  @Throttle(REVIEW_THROTTLE)
  reviewMarks(@Body() dto: ReviewMarksDto, @CurrentUser() user: User) {
    return this.listingsService.setReviewMarks(dto, user);
  }

  /* ── CRUD endpoints (Module 1) ── */

  @Post()
  @RequirePermissions('listings.create')
  create(@Body() dto: CreateListingDto, @CurrentUser() user: User) {
    return this.listingsService.create(dto, user);
  }

  @Put(':id')
  @RequirePermissions('listings.update')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateListingDto,
    @CurrentUser() user: User,
  ) {
    return this.listingsService.update(id, dto, user);
  }

  /**
   * One save for the Catalog detail panel and the product editor
   * (Phase 3 slice 3c): this version's own fields plus the product's shared
   * fields, each written where it belongs. See ListingsService.saveProduct.
   */
  @Patch(':id/product')
  @RequirePermissions('listings.update')
  @Throttle(REVIEW_THROTTLE)
  saveProduct(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveProductDto,
    @CurrentUser() user: User,
  ) {
    return this.listingsService.saveProduct(id, dto, user);
  }

  @Patch(':id/status')
  @RequirePermissions('listings.update')
  patchStatus(
    @Param('id') id: string,
    @Body() dto: PatchStatusDto,
    @CurrentUser() user: User,
  ) {
    return this.listingsService.patchStatus(id, dto, user);
  }

  @Delete(':id')
  @RequirePermissions('listings.delete')
  softDelete(@Param('id') id: string, @CurrentUser() user: User) {
    return this.listingsService.softDelete(id, user);
  }

  @Post(':id/restore')
  @RequirePermissions('listings.update')
  restore(@Param('id') id: string, @CurrentUser() user: User) {
    return this.listingsService.restore(id, user);
  }

  @Post('bulk')
  @RequirePermissions('listings.update')
  bulkUpdate(@Body() dto: BulkUpdateDto, @CurrentUser() user: User) {
    return this.listingsService.bulkUpdate(dto, user);
  }

  @Post('bulk-profiles')
  @RequirePermissions('listings.update')
  bulkApplyProfiles(@Body() dto: BulkProfilesDto, @CurrentUser() user: User) {
    return this.listingsService.bulkApplyProfiles(dto, user);
  }

  @Post('bulk-delete')
  @RequirePermissions('listings.delete')
  bulkDelete(@Body() body: { ids: string[] }, @CurrentUser() user: User) {
    return this.listingsService.bulkSoftDelete(body.ids, user);
  }

  @Get('export')
  @RequirePermissions('listings.export')
  async exportCsv(
    @Query() query: SearchQueryDto,
    @Res() res: Response,
    @CurrentUser() user: User,
  ) {
    const csv = await this.listingsService.exportCsv(query, user);
    const dateStr = new Date().toISOString().slice(0, 10);
    res.set({
      'Content-Type': 'text/csv',
      'Content-Disposition': `attachment; filename="listings-export-${dateStr}.csv"`,
    });
    res.send(csv);
  }

  @Get(':id/revisions')
  @RequirePermissions('listings.view')
  getRevisions(
    @Param('id') id: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @CurrentUser() user?: User,
  ) {
    return this.listingsService.getRevisions(
      id,
      Number(limit) || 20,
      Number(offset) || 0,
      user,
    );
  }

  /* ── Legacy endpoints (kept for backward compatibility) ─ */

  @Get()
  @RequirePermissions('listings.view')
  findAll(@Query() query: ListingsQueryDto, @CurrentUser() user: User) {
    return this.listingsService.findAll(query, user);
  }

  @Get('summary')
  @RequirePermissions('listings.view')
  getSummary(
    @CurrentUser() user: User,
    @Query('vertical') vertical?: string,
  ) {
    return this.listingsService.getSummary(user, vertical);
  }

  @Get('facets')
  @RequirePermissions('listings.view')
  getFacets(@CurrentUser() user: User) {
    return this.listingsService.getFacets(user);
  }

  @Get(':id/unsent-changes')
  @RequirePermissions('listings.view')
  unsentChanges(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
  ) {
    return this.listingsService.unsentChanges(id, user);
  }

  // The catalogue opens one listing per row, so a busy user exceeded the
  // default 10/s, 100/min and 1,000/hour limits (429s on 2026-12-31). Each
  // throttler has to be named here, or the unnamed default still applies.
  @Get(':id')
  @RequirePermissions('listings.view')
  @Throttle(REVIEW_THROTTLE)
  findOne(@Param('id') id: string, @CurrentUser() user: User) {
    return this.listingsService.findOne(id, user);
  }

  @Post('import')
  @RequirePermissions('listings.import')
  importListings() {
    const folder =
      process.env.LISTINGS_FOLDER_PATH ??
      '../files/_same_structure_as_B20_eBay_Verified_2-Oct';

    return this.listingsService.importFromFolder(folder);
  }
}
