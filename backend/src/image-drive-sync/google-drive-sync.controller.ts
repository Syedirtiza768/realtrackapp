import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { GoogleDriveSyncService } from './google-drive-sync.service.js';
import {
  summaryRange,
  SyncSummaryQueryDto,
} from './google-drive-sync.summary.js';

@ApiTags('Image Drive')
@Controller('image-drive/google-sync')
@RequirePermissions('image_drive.view')
export class GoogleDriveSyncController {
  constructor(private readonly sync: GoogleDriveSyncService) {}

  @Get()
  @ApiOperation({ summary: 'Google Drive sync status and last run' })
  status() {
    return this.sync.status();
  }

  @Get('summary')
  @ApiOperation({ summary: 'Photos synced between two times' })
  summary(@Query() query: SyncSummaryQueryDto) {
    return this.sync.summary(summaryRange(query));
  }

  @Post('run')
  @RequirePermissions('image_drive.upload')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Start a Google Drive sync run now' })
  run() {
    return this.sync.startNow();
  }
}
