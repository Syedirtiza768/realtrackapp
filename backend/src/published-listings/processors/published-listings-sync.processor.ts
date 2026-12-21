import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { DelayedError, Job } from 'bullmq';
import { StoreReadPausedError } from '../services/published-listings-store-read.service.js';
import {
  PublishedListingsSyncService,
  type PublishedListingsSyncJobPayload,
} from '../services/published-listings-sync.service.js';

@Processor('published-listings-sync', {
  concurrency: 1,
  // The lock is renewed while the job runs, so it only has to outlast a slow
  // query. It was 2 hours: after a restart the job sat untouched that long.
  lockDuration: 10 * 60 * 1000,
  stalledInterval: 60 * 1000,
  // Every restart counts as one stall. The default of 1 dropped a store's read
  // at the second release of the day; the job goes on from its last page.
  maxStalledCount: 200,
})
export class PublishedListingsSyncProcessor extends WorkerHost {
  private readonly logger = new Logger(PublishedListingsSyncProcessor.name);

  constructor(private readonly sync: PublishedListingsSyncService) {
    super();
  }

  async process(job: Job<PublishedListingsSyncJobPayload>, token?: string) {
    this.logger.log(
      `Processing published listings sync job ${job.id} for account ${job.data.ebayAccountId}`,
    );
    try {
      return await this.sync.syncAccount(job.data, (progress) =>
        job.updateData({ ...job.data, progress }),
      );
    } catch (e) {
      if (!(e instanceof StoreReadPausedError)) throw e;
      await job.moveToDelayed(e.until.getTime(), token);
      throw new DelayedError();
    }
  }
}
