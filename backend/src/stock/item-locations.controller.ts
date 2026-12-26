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
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import {
  CreateItemLocationDto,
  ImportLocationRowsDto,
  ImportStructureDto,
  ItemLocationsBySkuDto,
  ItemLocationsQueryDto,
  UpdateItemLocationDto,
} from './dto/item-locations.dto.js';
import { ImportWarehouseSheetDto } from './dto/warehouse-sheet.dto.js';
import { ItemLocationsService } from './item-locations.service.js';
import { StockAccessService } from './stock-access.service.js';

/**
 * A full SellerPundit export is ~150 batches of 1,000 rows, sent back to back by the
 * browser (once for the check, once for the import). The global per-user limits
 * (100/min, 1,000/h) would stop it part way, so the import routes allow more.
 */
const IMPORT_LIMITS = {
  short: { limit: 20, ttl: 1000 },
  medium: { limit: 400, ttl: 60_000 },
  long: { limit: 4000, ttl: 3_600_000 },
};

/**
 * Item locations: which warehouse / bin each SKU sits in (SellerPundit / SalvageOS
 * import plus edits made in Omni Core). Prefix: /api/stock/item-locations.
 * Reads need stock.view; moving needs stock.move; importing needs stock.warehouses.manage.
 */
@ApiTags('stock')
@Controller('stock/item-locations')
@RequirePermissions('stock.view')
export class ItemLocationsController {
  constructor(
    private readonly access: StockAccessService,
    private readonly locations: ItemLocationsService,
  ) {}

  @Get()
  async list(@CurrentUser() user: User, @Query() q: ItemLocationsQueryDto) {
    return this.locations.list(
      await this.access.scope(user, q.organizationId),
      q,
    );
  }

  @Get('summary')
  async summary(
    @CurrentUser() user: User,
    @Query('organizationId') org?: string,
  ) {
    return this.locations.summary(await this.access.scope(user, org));
  }

  @Get('by-sku')
  async bySku(@CurrentUser() user: User, @Query() q: ItemLocationsBySkuDto) {
    return this.locations.bySkus(
      await this.access.scope(user, q.organizationId),
      q.skus.split(','),
    );
  }

  @Get(':id')
  async get(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') org?: string,
  ) {
    return this.locations.get(await this.access.scope(user, org), id);
  }

  @Get(':id/history')
  async history(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') org?: string,
  ) {
    return this.locations.history(await this.access.scope(user, org), id);
  }

  @Post()
  @RequirePermissions('stock.view', 'stock.move')
  async create(
    @CurrentUser() user: User,
    @Body() dto: CreateItemLocationDto,
    @Query('organizationId') org?: string,
  ) {
    return this.locations.create(await this.access.scope(user, org), dto);
  }

  @Patch(':id')
  @RequirePermissions('stock.view', 'stock.move')
  async update(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateItemLocationDto,
    @Query('organizationId') org?: string,
  ) {
    return this.locations.update(await this.access.scope(user, org), id, dto);
  }

  @Post('import/structure')
  @Throttle(IMPORT_LIMITS)
  @RequirePermissions('stock.view', 'stock.warehouses.manage')
  async importStructure(
    @CurrentUser() user: User,
    @Body() dto: ImportStructureDto,
    @Query('organizationId') org?: string,
  ) {
    return this.locations.importStructure(
      await this.access.scope(user, org),
      dto,
    );
  }

  @Post('import/rows')
  @Throttle(IMPORT_LIMITS)
  @RequirePermissions('stock.view', 'stock.warehouses.manage')
  async importRows(
    @CurrentUser() user: User,
    @Body() dto: ImportLocationRowsDto,
    @Query('organizationId') org?: string,
  ) {
    return this.locations.importRows(await this.access.scope(user, org), dto);
  }

  /** A warehouse's own stock sheet, read in the browser and sent whole. */
  @Post('import/sheet')
  @RequirePermissions('stock.view', 'stock.warehouses.manage')
  async importSheet(
    @CurrentUser() user: User,
    @Body() dto: ImportWarehouseSheetDto,
    @Query('organizationId') org?: string,
  ) {
    return this.locations.importSheet(await this.access.scope(user, org), dto);
  }
}
