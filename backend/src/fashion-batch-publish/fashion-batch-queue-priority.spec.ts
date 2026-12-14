import { BULK_PROCESS_PRIORITY, FashionBatchPublishService } from './fashion-batch-publish.service.js';

/**
 * BullMQ takes jobs from the plain wait list before prioritized ones. Bulk
 * 'process' jobs carry BULK_PROCESS_PRIORITY so 'sync' jobs (which record an
 * eBay result) and single-item retries are never stuck behind a whole run.
 */
describe('Fashion batch queue ordering', () => {
  it('queues bulk process jobs with a priority', () => {
    expect(BULK_PROCESS_PRIORITY).toBeGreaterThan(0);
  });

  it('queues a retry without a priority so it runs before queued bulk work', async () => {
    const queue = { add: jest.fn().mockResolvedValue(undefined) };
    const item = { id: 'item-1', batchId: 'batch-1', catalogProductId: 'p-1', state: 'FAILED', error: 'x', finishedAt: new Date() };
    const pipeline = { catalogProductId: 'p-1', activeBatchId: 'batch-1', state: 'FAILED', listingJobId: 'job-1', publishAttempt: 0, lastError: 'x' };
    const svc = Object.create(FashionBatchPublishService.prototype) as FashionBatchPublishService & Record<string, unknown>;
    Object.assign(svc, {
      queue,
      org: jest.fn().mockResolvedValue('org-1'),
      itemRepo: { findOneBy: jest.fn().mockResolvedValue(item), save: jest.fn() },
      pipelineRepo: { findOneByOrFail: jest.fn().mockResolvedValue(pipeline), save: jest.fn() },
      batchRepo: { update: jest.fn() },
    });
    await svc.retryItem({ id: 'u-1' } as never, 'item-1');
    expect(queue.add).toHaveBeenCalledTimes(1);
    const opts = queue.add.mock.calls[0][2] as Record<string, unknown>;
    expect(opts.priority).toBeUndefined();
    expect(pipeline.publishAttempt).toBe(1);
  });
});
