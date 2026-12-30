import {
  BadRequestException,
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Public } from '../auth/decorators/public.decorator.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import {
  ClaimDto,
  FailDto,
  HeartbeatDto,
  ListPhotoItemsDto,
  LookupDto,
  ONE_OR_TWO_DAYS,
  PipelineSheetQueryDto,
  ResolveDto,
  ResultDto,
  StickersReadDto,
  VehicleResultDto,
} from './dto/photo-listings.dto.js';
import { FolderStickersService } from './folder-stickers.service.js';
import { PhotoDraftsService } from './photo-drafts.service.js';
import { PhotoListingsService } from './photo-listings.service.js';

const sha = (value: string) => createHash('sha256').update(value).digest();

/**
 * The PC worker's key (PHOTO_LISTINGS_WORKER_TOKEN). It opens only the worker
 * routes below, and nothing at all while the variable is empty.
 */
@Injectable()
export class PhotoWorkerGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config
      .get<string>('PHOTO_LISTINGS_WORKER_TOKEN', '')
      .trim();
    const header =
      context.switchToHttp().getRequest<Request>().headers.authorization ?? '';
    const given = header.replace(/^Bearer\s+/i, '');
    if (expected.length < 32 || !timingSafeEqual(sha(expected), sha(given))) {
      throw new UnauthorizedException();
    }
    return true;
  }
}

@ApiExcludeController()
@Controller('photo-listings/worker')
@Public()
@UseGuards(PhotoWorkerGuard)
@SkipThrottle({ short: true, medium: true, long: true })
export class PhotoListingsWorkerController {
  constructor(
    private readonly service: PhotoListingsService,
    private readonly stickers: FolderStickersService,
    private readonly drafts: PhotoDraftsService,
  ) {}

  @Post('heartbeat')
  @HttpCode(HttpStatus.NO_CONTENT)
  heartbeat(@Body() dto: HeartbeatDto) {
    return this.service.heartbeat(dto);
  }

  @Post('claim')
  @HttpCode(HttpStatus.OK)
  claim(@Body() dto: ClaimDto) {
    return this.service.claim(dto.limit ?? 2);
  }

  @Post('stickers/claim')
  @HttpCode(HttpStatus.OK)
  claimStickers(@Body() dto: ClaimDto) {
    // The server reads them itself; the PC only when that is switched off.
    return this.drafts.isOn() ? { folders: [] } : this.stickers.claim(dto.limit ?? 1);
  }

  @Post('stickers/:id/result')
  @HttpCode(HttpStatus.OK)
  stickersRead(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StickersReadDto,
  ) {
    return this.stickers.save(id, dto.photoIds, dto.skus);
  }

  @Post('stickers/:id/release')
  @HttpCode(HttpStatus.NO_CONTENT)
  releaseStickers(@Param('id', ParseUUIDPipe) id: string) {
    return this.stickers.release(id);
  }

  @Post('vehicles/claim')
  @HttpCode(HttpStatus.OK)
  vehicleTasks(@Body() dto: ClaimDto) {
    return this.service.vehicleTasks(dto.limit ?? 4);
  }

  @Post('vehicles/:id/result')
  @HttpCode(HttpStatus.OK)
  vehicleResult(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VehicleResultDto,
  ) {
    return this.service.saveVehicles(id, dto);
  }

  @Post('jobs/:id/lookup')
  @HttpCode(HttpStatus.OK)
  lookup(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LookupDto) {
    return this.service.lookup(id, dto.claimToken, dto);
  }

  @Post('jobs/:id/result')
  @HttpCode(HttpStatus.OK)
  result(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ResultDto) {
    return this.service.saveResult(id, dto.claimToken, dto.items);
  }

  @Post('jobs/:id/fail')
  @HttpCode(HttpStatus.NO_CONTENT)
  fail(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FailDto) {
    return this.service.fail(
      id,
      dto.claimToken,
      dto.error,
      dto.release === true,
    );
  }
}

@ApiTags('Photo listings')
@Controller('photo-listings')
@RequirePermissions('image_drive.view')
export class PhotoListingsController {
  constructor(
    private readonly service: PhotoListingsService,
    private readonly drafts: PhotoDraftsService,
  ) {}

  @Get('summary')
  @ApiOperation({
    summary: 'Queue, outcomes and the PC worker’s last check-in',
  })
  summary() {
    return this.service.summary();
  }

  @Post('pipeline-sheet/prepare')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Read the photos of these folders and look them up on eBay, before others',
  })
  prepareSheet(@Body() filter: PipelineSheetQueryDto) {
    return this.drafts.prepare(oneOrTwoDays(filter));
  }

  @Get('pipeline-sheet/progress')
  @ApiOperation({ summary: 'How far the folders of a pipeline sheet are' })
  sheetProgress(@Query() filter: PipelineSheetQueryDto) {
    return this.drafts.progress(oneOrTwoDays(filter));
  }

  @Get('pipeline-sheet')
  @ApiOperation({
    summary: 'Pipeline upload sheet with the part number and SKU of photo folders',
  })
  async pipelineSheet(@Query() query: PipelineSheetQueryDto) {
    return new StreamableFile(await this.service.pipelineSheet(oneOrTwoDays(query)), {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: 'attachment; filename="image-drive-pipeline.xlsx"',
    });
  }

  @Get('items')
  @ApiOperation({ summary: 'Items found in photo folders, by outcome' })
  items(@Query() query: ListPhotoItemsDto) {
    return this.service.listItems(query.outcome ?? 'review', query.page ?? 1);
  }

  @Get('failed')
  @ApiOperation({ summary: 'Folders that could not be processed' })
  failed() {
    return this.service.listFailed();
  }

  @Post('failed/retry')
  @RequirePermissions('listings.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Queue all failed folders again' })
  retryFailed() {
    return this.service.retryFailed();
  }

  @Post('queue-existing')
  @RequirePermissions('listings.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Queue every folder that was never looked at' })
  queueExisting() {
    return this.service.queueExisting();
  }

  @Post('items/:id/resolve')
  @RequirePermissions('listings.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Create, dismiss or retry an item under review' })
  resolve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolveDto) {
    return this.service.resolve(id, dto);
  }
}

/** Reading costs money, so a sheet covers two days at most (an hour more when clocks change). */
function oneOrTwoDays(filter: PipelineSheetQueryDto): PipelineSheetQueryDto {
  const hours = (Date.parse(filter.to) - Date.parse(filter.from)) / 3_600_000;
  if (!(hours > 0 && hours <= 49)) throw new BadRequestException(ONE_OR_TWO_DAYS);
  return filter;
}
