import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  Matches,
} from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import {
  LiveFitmentReviseService,
  type LiveFitmentMarketplace,
} from './live-fitment-revise.service.js';

const MARKETPLACES = ['US', 'GB', 'DE', 'AU'] as const;

class LiveFitmentQueryDto {
  @IsOptional()
  @IsIn(MARKETPLACES)
  marketplace?: LiveFitmentMarketplace;
}

class LiveFitmentReviseDto {
  @IsOptional()
  @IsIn(MARKETPLACES)
  marketplace?: LiveFitmentMarketplace;

  /** eBay item ids to revise; default every live listing of the product. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @Matches(/^\d{6,20}$/, { each: true })
  @Type(() => String)
  itemIds?: string[];
}

/**
 * Live eBay listings of an auto-parts catalogue product and a revise-only
 * update of their vehicle compatibility (2026-12-19). Used by the MCP
 * assistant after approved fitment changes.
 */
@ApiTags('eBay fitment')
@Controller('ebay-fitment')
export class LiveFitmentReviseController {
  constructor(private readonly service: LiveFitmentReviseService) {}

  @Get('products/:id/targets')
  @RequirePermissions('listings.view', 'catalog.view')
  @ApiOperation({
    summary:
      'Live eBay listings of a catalogue product (Omni channels and synced listings with the same SKU) and the compatibility rows publishing would send',
  })
  targets(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: LiveFitmentQueryDto,
  ) {
    return this.service.targets(user, id, query.marketplace ?? 'US');
  }

  @Post('products/:id/revise')
  @HttpCode(200)
  @RequirePermissions('listings.view', 'catalog.view', 'listings.revise')
  @ApiOperation({
    summary:
      'Revise the vehicle compatibility of the product’s live eBay listings (revise only, verified with GetItem; never re-creates listings)',
  })
  revise(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LiveFitmentReviseDto,
  ) {
    return this.service.revise(user, id, dto.marketplace ?? 'US', dto.itemIds);
  }
}
