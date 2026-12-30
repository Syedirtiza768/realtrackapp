import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { diskStorage } from 'multer';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { FashionInsightsService } from './fashion-insights.service.js';
import { FashionInsightsImportService } from './fashion-insights-import.service.js';
import { FashionInsightsSyncService } from './fashion-insights-sync.service.js';

const UPLOAD_DIR =
  process.env.FASHION_INSIGHTS_UPLOAD_DIR ??
  path.join(os.tmpdir(), 'fashion-insights');

/**
 * Fashion sales insights. Reading needs the Fashion dashboard permission;
 * loading a 3Dsellers baseline or asking for a sync now needs Fashion import.
 */
@ApiTags('Fashion insights')
@Controller('fashion/insights')
@RequirePermissions('fashion.access')
export class FashionInsightsController {
  constructor(
    private readonly insights: FashionInsightsService,
    private readonly importer: FashionInsightsImportService,
    private readonly sync: FashionInsightsSyncService,
  ) {}

  @Get()
  @RequirePermissions('fashion.access', 'fashion.dashboard.view')
  @ApiOperation({
    summary:
      'Fashion sales, listings and order insights (3Dsellers baseline + live eBay sync)',
  })
  get(@Query('days') days?: string, @Query('account') account?: string) {
    const d = days === undefined || days === '' ? 90 : Number(days);
    return this.insights.getInsights({
      days: Number.isFinite(d) ? d : 90,
      account: account ?? null,
    });
  }

  @Post('import')
  @HttpCode(200)
  @RequirePermissions('fashion.access', 'fashion.import')
  @Throttle({ medium: { limit: 40, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Load one 3Dsellers export file (listings or orders) as the baseline',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          fs.mkdirSync(UPLOAD_DIR, { recursive: true });
          cb(null, UPLOAD_DIR);
        },
        filename: (_req, file, cb) =>
          cb(
            null,
            `${Date.now()}_${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`,
          ),
      }),
      limits: { fileSize: 150 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        if (file.originalname.toLowerCase().endsWith('.csv')) cb(null, true);
        else
          cb(
            new BadRequestException('Upload the 3Dsellers CSV files (.csv)'),
            false,
          );
      },
    }),
  )
  async import(
    @CurrentUser() user: User,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body('exportedAt') exportedAt?: string,
  ) {
    if (!file?.path) throw new BadRequestException('No file uploaded');
    try {
      let exported: Date | null = exportedAt ? new Date(exportedAt) : null;
      if (
        exported &&
        (Number.isNaN(exported.getTime()) ||
          exported.getTime() > Date.now() + 60_000)
      )
        exported = null;
      return await this.importer.importFile({
        filePath: file.path,
        fileName: file.originalname,
        userId: user?.id ?? null,
        exportedAt: exported,
      });
    } finally {
      this.insights.clearCache();
      // The order files contain buyer details: never keep the upload.
      fs.promises.unlink(file.path).catch(() => undefined);
    }
  }

  @Get('imports')
  @RequirePermissions('fashion.access', 'fashion.dashboard.view')
  imports() {
    return this.importer.recentImports();
  }

  @Post('sync')
  @HttpCode(200)
  @RequirePermissions('fashion.access', 'fashion.import')
  @Throttle({ medium: { limit: 3, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Pull the latest orders and listing changes for every Fashion eBay store now',
  })
  async syncNow() {
    if (this.sync.isRunning())
      throw new ConflictException(
        'A sync is already running; try again in a minute',
      );
    try {
      const results = await this.sync.syncAll({ full: false });
      return { results };
    } finally {
      this.insights.clearCache();
    }
  }
}
