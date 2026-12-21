import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SchedulerModule } from '../common/scheduler/scheduler.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { GoogleDriveSyncFile } from './entities/google-drive-sync-file.entity.js';
import { GoogleDriveSyncController } from './google-drive-sync.controller.js';
import { GoogleDriveSyncService } from './google-drive-sync.service.js';
import { GoogleDriveClient } from './google-drive.client.js';

/** Separate from StorageModule, which SchedulerModule itself depends on. */
@Module({
  imports: [
    TypeOrmModule.forFeature([GoogleDriveSyncFile]),
    StorageModule,
    SchedulerModule,
  ],
  controllers: [GoogleDriveSyncController],
  providers: [GoogleDriveClient, GoogleDriveSyncService],
})
export class ImageDriveSyncModule {}
