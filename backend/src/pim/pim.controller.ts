import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import * as archiver from 'archiver';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import {
  PimAggregateDto,
  PimAssignStockDto,
  PimEbayExportDto,
  PimFilterDto,
  PimSearchDto,
  PimStockNameDto,
  PimSuggestionDecisionDto,
  PimSuggestionQueryDto,
} from './pim.dto.js';
import { PimStockSourcesService } from './pim-stock-sources.service.js';
import { PimService } from './pim.service.js';

/**
 * Product Information Management (`/auto-parts/pim` in the SPA).
 * Prefix: /api/pim (the global `api` prefix supplies `/api`).
 *
 * Reading needs `pim.view`. Running the analysis and applying or rejecting
 * enrichment suggestions needs `pim.manage`. The product master is one data
 * set for the whole installation, not per workspace: it is loaded from one
 * PIM export by the `pim:import` script.
 */
@ApiTags('pim')
@Controller('pim')
@RequirePermissions('pim.view')
export class PimController {
  constructor(
    private readonly pim: PimService,
    private readonly stock: PimStockSourcesService,
  ) {}

  @Get('overview')
  @ApiOperation({
    summary:
      'Digest of the product master: eBay readiness, quality, coverage, findings',
  })
  overview() {
    return this.pim.overview();
  }

  @Get('products')
  @Throttle({
    short: { limit: 10, ttl: 1000 },
    medium: { limit: 300, ttl: 60_000 },
  })
  search(@Query() dto: PimSearchDto) {
    return this.pim.search(dto);
  }

  @Get('products/facets')
  facets(@Query() dto: PimFilterDto) {
    return this.pim.facets(dto);
  }

  @Get('export/stores')
  @ApiOperation({
    summary:
      'Connected eBay stores for the Seller Hub export, each with usable=false and a reason when it cannot be used',
  })
  sellerHubStores() {
    return this.pim.sellerHubStores();
  }

  @Get('products/export.csv')
  @Throttle({ medium: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'CSV of every product matching the filters (at most 100,000 rows)',
  })
  async exportCsv(@Query() dto: PimFilterDto, @Res() res: Response) {
    const rows = this.pim.exportRows(dto);
    // The filters are checked on this first read, before any header is sent.
    const header = await rows.next();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="pim-products-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    // A byte-order mark lets Excel read the UTF-8 text correctly.
    res.write(`﻿${header.value}`);
    try {
      for await (const chunk of rows) res.write(chunk);
    } finally {
      res.end();
    }
  }

  @Get('products/export-ebay.zip')
  @Throttle({ medium: { limit: 6, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'eBay Seller Hub upload files (zip): listings with item specifics, photos and vehicle compatibility rows, plus a per-SKU report',
  })
  async exportSellerHub(@Query() dto: PimEbayExportDto, @Res() res: Response) {
    const stamp = new Date().toISOString().slice(0, 10);
    const files = this.pim.sellerHubFiles(dto, stamp);
    // The filters are checked on this first read, before any header is sent.
    const first = await files.next();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="pim-ebay-seller-hub-${stamp}.zip"`,
    );
    const zip = archiver.default('zip', { zlib: { level: 6 } });
    zip.on('error', (error) => res.destroy(error));
    zip.pipe(res);
    // One file in the zip at a time, so a large export never sits in memory.
    const add = (file: { name: string; content: string }) =>
      new Promise<void>((resolve) => {
        zip.once('entry', () => resolve());
        zip.append(Buffer.from(file.content, 'utf8'), { name: file.name });
      });
    try {
      if (!first.done) await add(first.value);
      for await (const file of files) {
        if (res.destroyed) break;
        await add(file);
      }
      await zip.finalize();
    } catch (error) {
      zip.abort();
      res.destroy(error as Error);
    }
  }

  @Get('products/:id')
  detail(@Param('id') id: string) {
    if (!/^\d{1,18}$/.test(id))
      throw new BadRequestException('Invalid product id');
    return this.pim.detail(id);
  }

  @Get('aggregate')
  @ApiOperation({
    summary: 'Grouped metrics (columns and rows), for analysis and AI tools',
  })
  aggregate(@Query() dto: PimAggregateDto) {
    return this.pim.aggregate(dto);
  }

  @Get('stock-sources')
  @ApiOperation({
    summary:
      'Every stock source with its vendors and product counts (0 where empty)',
  })
  stockSources() {
    return this.stock.list();
  }

  @Post('stock-sources')
  @RequirePermissions('pim.view', 'pim.manage')
  createStockSource(@Body() dto: PimStockNameDto) {
    return this.stock.createSource(dto.name);
  }

  @Patch('stock-sources/:id')
  @RequirePermissions('pim.view', 'pim.manage')
  renameStockSource(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PimStockNameDto,
  ) {
    return this.stock.renameSource(id, dto.name);
  }

  @Delete('stock-sources/:id')
  @RequirePermissions('pim.view', 'pim.manage')
  deleteStockSource(@Param('id', ParseIntPipe) id: number) {
    return this.stock.deleteSource(id);
  }

  @Post('stock-sources/:id/vendors')
  @RequirePermissions('pim.view', 'pim.manage')
  createStockVendor(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PimStockNameDto,
  ) {
    return this.stock.createVendor(id, dto.name);
  }

  @Patch('stock-vendors/:id')
  @RequirePermissions('pim.view', 'pim.manage')
  renameStockVendor(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PimStockNameDto,
  ) {
    return this.stock.renameVendor(id, dto.name);
  }

  @Delete('stock-vendors/:id')
  @RequirePermissions('pim.view', 'pim.manage')
  deleteStockVendor(@Param('id', ParseIntPipe) id: number) {
    return this.stock.deleteVendor(id);
  }

  @Post('products/stock-source')
  @HttpCode(200)
  @RequirePermissions('pim.view', 'pim.manage')
  @Throttle({ medium: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Set the stock source and vendor of ticked products (ids) or of everything matching filters (with expectedCount)',
  })
  assignStock(@Body() dto: PimAssignStockDto) {
    return this.stock.assign(dto);
  }

  @Get('suggestions')
  suggestions(@Query() dto: PimSuggestionQueryDto) {
    return this.pim.suggestions(dto);
  }

  @Post('suggestions/apply')
  @HttpCode(200)
  @RequirePermissions('pim.view', 'pim.manage')
  apply(@Body() dto: PimSuggestionDecisionDto, @CurrentUser() user?: User) {
    return this.pim.applySuggestions(dto, user?.id ?? null);
  }

  @Post('suggestions/reject')
  @HttpCode(200)
  @RequirePermissions('pim.view', 'pim.manage')
  reject(@Body() dto: PimSuggestionDecisionDto, @CurrentUser() user?: User) {
    return this.pim.rejectSuggestions(dto, user?.id ?? null);
  }

  @Post('analysis/run')
  @HttpCode(200)
  @RequirePermissions('pim.view', 'pim.manage')
  @Throttle({ medium: { limit: 6, ttl: 60_000 } })
  runAnalysis(@CurrentUser() user?: User) {
    return this.pim.startAnalysis(user?.id ?? null);
  }
}
