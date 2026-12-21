import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { STORE_LIVE_QUEUE, StoreLiveService } from './store-live.service.js';

/** Carries out changes to live eBay listings, two at a time. */
@Processor(STORE_LIVE_QUEUE, { concurrency: 2 })
export class StoreLiveProcessor extends WorkerHost {
  constructor(private readonly live: StoreLiveService) {
    super();
  }

  process(job: Job<{ changeId: string }>): Promise<void> {
    return this.live.run(job.data.changeId);
  }
}
