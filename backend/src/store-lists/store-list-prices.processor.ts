import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import {
  STORE_LIST_PRICE_QUEUE,
  StoreListPricesService,
  type PriceSendJob,
} from './store-list-prices.service.js';

/** Sends confirmed store prices to live eBay listings, two at a time. */
@Processor(STORE_LIST_PRICE_QUEUE, { concurrency: 2 })
export class StoreListPricesProcessor extends WorkerHost {
  constructor(private readonly prices: StoreListPricesService) {
    super();
  }

  process(job: Job<PriceSendJob>): Promise<void> {
    return this.prices.sendOne(job.data);
  }
}
