# Background Jobs

> **Note**: Extracted from `docs/architecture/integrations.md` and `docs/SYSTEM_OVERVIEW.md` (2026-05-29).
> For the architecture-level integration overview, see [/docs/architecture/INTEGRATIONS.md](../architecture/INTEGRATIONS.md).

---

## BullMQ Queues (~16)

All queues run on Redis 7, configured globally in `app.module.ts` via `BullModule.forRootAsync`. Queue registrations and processors (`@Processor`) are module-specific.

| Queue | Processor Location | Concurrency | Purpose |
|-------|-------------------|-------------|---------|
| `pipeline` | `ingestion/processors/pipeline.processor.ts` | `MAX_CONCURRENT_PIPELINE_JOBS` (default `2`) | Enrichment pipeline; enqueues `listing-optimization` |
| `listing-optimization` | `listing-optimization/` | 3 by default (`LISTING_OPTIMIZATION_CONCURRENCY`) | Listing optimization and validated pending-fitment publishing |
| `catalog-import` | `catalog-import/processors/csv-import.processor.ts` | 1 | CSV/catalog import (memory-heavy) |
| `fitment` | `fitment/processors/fitment-import.processor.ts` | 1 | Fitment import |
| `inventory` | `inventory/processors/inventory-sync.processor.ts` | 1 | Inventory sync |
| `orders` | `orders/processors/order-import.processor.ts` | 1 | Order import |
| `dashboard` | `dashboard/processors/aggregation.processor.ts` | 1 | KPI aggregation |
| `channels` | `channels/processors/channel-publish.processor.ts` | 2 | Channel publish |
| `storage-thumbnails` | `storage/processors/thumbnail.processor.ts` | 5 | Thumbnail generation |
| `storage-cleanup` | `storage/processors/cleanup.processor.ts` | 1 | Orphan cleanup |
| `ebay-inventory-sync` | `integrations/ebay/processors/ebay-inventory-sync.processor.ts` | default | eBay inventory sync |
| `ebay-order-sync` | `integrations/ebay/processors/ebay-order-sync.processor.ts` | default | eBay order pull |
| `ebay-listing-publish` | `integrations/ebay/processors/ebay-listing-publish.processor.ts` | default | eBay listing publish (once one target hits eBay's selling limit, 21919188, the job's other targets for that account fail without an eBay call) |

Removed 2026-12-19 (unused; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)): queues `ingestion`, `openai` (`OpenAiQueueService`), `motors-pipeline`, and the registered-but-never-used `ebay-listing-validation` and `ebay-listing-revision`.

---

## Scheduled Jobs

`common/scheduler/scheduler.service.ts` uses `@nestjs/schedule` cron to enqueue work into:

- `storage-cleanup` — periodic orphan asset cleanup
- `inventory` — inventory reconciliation
- `orders` — order import from channels
- `dashboard` — KPI aggregation

The `listing-refresh-48h` and `channel-inventory-sync` crons (which enqueued `channels` jobs that did nothing) were removed 2026-12-19; the scheduler no longer enqueues into `channels`.

---

## Realtime / Events

- **WebSocket**: Socket.IO `notifications` namespace (`notifications/notifications.gateway.ts`). Pushes live notifications to the frontend.
- **EventEmitter2** (`@nestjs/event-emitter`) for in-process domain events (e.g., `notification.created`).

---

## Stock channel sync (2026-10-05)

- Queue `stock-channel-sync` (concurrency 1). Jobs: `sweep` (debounced per org via jobId `sweep-<orgId>`, 3 s delay, triggered by `stock.changed`) and `drift` (nightly).
- Cron (leader-only): `stock-channel-sync-sweep` every 2 min, `stock-channel-drift-check` 02:30.
- Event listeners: `order.new`, `order.cancelled`, `order.shipped`, `stock.received`, `stock.order-line.updated`, `stock.intake.received`, `stock.bi-units.saved`, `stock.fashion-warehouse.saved`.

## Adding a New Queue

1. Register in the owning module:
   ```typescript
   BullModule.registerQueue({ name: 'new-queue' })
   ```
2. Create a processor:
   ```typescript
   @Processor('new-queue')
   export class NewProcessor {
     @Process() async handle(job: Job) { ... }
   }
   ```
3. Inject the queue where you need to add jobs:
   ```typescript
   constructor(@InjectQueue('new-queue') private queue: Queue) {}
   ```
4. Redis connection comes from `REDIS_HOST/PORT/PASSWORD` (configured globally in `app.module.ts`)
5. Document here and in [/docs/architecture/INTEGRATIONS.md](../architecture/INTEGRATIONS.md)

---

## Performance Considerations

- **CSV import** (`catalog-import` queue) is memory-heavy — requires elevated heap (`NODE_OPTIONS=--max-old-space-size=8192`)
- **Thumbnail** queue runs at concurrency 5 (CPU-bound, parallelizable)
- All processing is idempotent — retries are safe
- Redis persistence (`redisdata` volume) ensures queue durability across restarts
- Pending fitment repair/publish jobs are enqueued with stable IDs by
  `backend/src/scripts/queue-pending-fitment-publish.ts`; the processor forces
  MVL validation and never sends rejected or review-only rows to eBay.

---

*Created: 2026-06-06.*

## Google Drive photo sync (cron, no queue)

`google-drive-image-sync` runs every 10 minutes in `image-drive-sync/google-drive-sync.service.ts` when it is set up: at most 8 minutes a run, one instance at a time, one photo at a time. Its thumbnail jobs go to `storage-thumbnails` with priority 10, behind jobs from people's own uploads. See [IMAGE_DRIVE_GOOGLE_SYNC.md](../architecture/IMAGE_DRIVE_GOOGLE_SYNC.md).
