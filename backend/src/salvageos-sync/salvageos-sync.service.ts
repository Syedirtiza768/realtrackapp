import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ITEM_SPECIFICS_KEY } from '../channels/ebay/ebay-listing-aspects.util.js';
import { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';
import { pimImageBase } from '../pim/pim-sources.js';
import {
  buildProduct,
  matchPolicies,
  type SalvageosProduct,
  type SalvageosSourceRow,
} from './salvageos-payload.js';
import { SalvageosClient } from './salvageos.client.js';

const LOCK = 'salvageos-sync';
const LOCK_TTL_SECONDS = 1800;
const PER_RUN = 500;
const BATCH = 100;
const DEFAULT_SINCE = '2026-12-22T00:00:00Z';

/** `sent` is ours to update. `exists` and `skipped` are never written again. */
export type SalvageosStatus = 'sent' | 'exists' | 'skipped' | 'error';

export interface SalvageosRunResult {
  sent: number;
  exists: number;
  skipped: number;
  unchanged: number;
  error: number;
}

interface Candidate extends SalvageosSourceRow {
  source_updated_at: string;
  status: SalvageosStatus | null;
  payload_hash: string | null;
}

/**
 * Pipeline (Studio) products that are new, or changed since they were last
 * looked at. A product must be left alone for ten minutes first, so that one
 * still being processed is not sent half done. The rows of a pipeline run wait
 * for the whole run; one that has been silent for six hours counts as over.
 */
const CANDIDATES_SQL = `
  WITH c AS (
    SELECT DISTINCT ON (btrim(sku)) *
      FROM catalog_products
     WHERE pipeline_job_id IS NOT NULL
       AND coalesce(vertical, 'automotive') = 'automotive'
       AND coalesce(vertical_validation_status, '') <> 'deleted'
       AND coalesce(btrim(sku), '') <> '' AND length(btrim(sku)) <= 200
       AND coalesce(btrim(title), '') <> ''
       AND "updatedAt" >= $1::timestamptz
     ORDER BY btrim(sku), "updatedAt" DESC)
  SELECT btrim(c.sku) AS sku, c.title, c.description, c.brand, c.mpn, c.part_type,
         c.placement, c.material, c.features, c.country_of_origin, c.oem_part_number,
         c.price, c.quantity, c.condition_id, c.condition_label, c.category_id,
         c.category_name, c.image_urls, c.weight, c.donor_make, c.fitment_rows,
         c.fitment_data, c.shipping_profile, c.return_profile, c.payment_profile,
         c.vertical_attributes -> '${ITEM_SPECIFICS_KEY}' AS item_specifics,
         p.car_make, p.specifics,
         date_trunc('milliseconds', c."updatedAt")::text AS source_updated_at,
         s.status, s.payload_hash
    FROM c
    LEFT JOIN salvageos_sync s ON s.sku = btrim(c.sku)
    LEFT JOIN pim_products p ON p.sku = btrim(c.sku)
   WHERE c."updatedAt" < now() - interval '10 minutes'
     AND NOT EXISTS (
       SELECT 1 FROM pipeline_jobs j
        WHERE j.id = c.pipeline_job_id
          AND j.status NOT IN ('completed', 'failed', 'cancelled')
          AND j.updated_at > now() - interval '6 hours')
     AND (s.sku IS NULL
       OR (s.status IN ('sent', 'error')
           AND s.source_updated_at < date_trunc('milliseconds', c."updatedAt")))
   ORDER BY c."updatedAt"
   LIMIT $2`;

const SAVE_SQL = `
  INSERT INTO salvageos_sync (sku, status, payload_hash, error, source_updated_at, sent_at)
  VALUES ($1, $2::text, $3, $4, $5::timestamptz, CASE WHEN $2::text = 'sent' THEN now() END)
  ON CONFLICT (sku) DO UPDATE SET
    status = EXCLUDED.status, payload_hash = EXCLUDED.payload_hash,
    error = EXCLUDED.error, source_updated_at = EXCLUDED.source_updated_at,
    sent_at = coalesce(EXCLUDED.sent_at, salvageos_sync.sent_at), checked_at = now()`;

/**
 * Sends every auto part that goes through the pipeline (Studio) to Salvage OS,
 * every ten minutes. A SKU Salvage OS already had from elsewhere is left alone.
 * Off until SALVAGEOS_IRTZA_API_KEY is set.
 * See docs/architecture/SALVAGEOS_PRODUCT_SYNC.md.
 */
@Injectable()
export class SalvageosSyncService {
  private readonly logger = new Logger(SalvageosSyncService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly config: ConfigService,
    private readonly client: SalvageosClient,
    private readonly leader: SchedulerLeaderService,
  ) {}

  @Cron('*/10 * * * *', { name: LOCK })
  async scheduled(): Promise<void> {
    if (!this.client.configured()) return;
    try {
      await this.leader.runIfLeader(LOCK, LOCK_TTL_SECONDS, async () => {
        const run = await this.run();
        if (run.sent || run.error || run.exists || run.skipped) {
          this.logger.log(`Salvage OS sync: ${JSON.stringify(run)}`);
        }
      });
    } catch (err) {
      // Nothing was recorded for what failed, so the next run takes it again.
      this.logger.error(`Salvage OS sync failed: ${(err as Error).message}`);
    }
  }

  async run(limit = PER_RUN): Promise<SalvageosRunResult> {
    const result = { sent: 0, exists: 0, skipped: 0, unchanged: 0, error: 0 };
    const since =
      this.config.get<string>('SALVAGEOS_SYNC_SINCE', '').trim() ||
      DEFAULT_SINCE;
    const rows = await this.db.query<Candidate[]>(CANDIDATES_SQL, [
      since,
      limit,
    ]);
    if (!rows.length) return result;
    // If the list cannot be read, the run stops here and the next one retries:
    // products sent without their policies would not be sent again.
    const policies = await this.client.policies();
    const unknownPolicies = new Set<string>();
    const imageBase = pimImageBase();
    let batch: Array<{
      row: Candidate;
      product: SalvageosProduct;
      hash: string;
    }> = [];

    const flush = async () => {
      if (!batch.length) return;
      const answers = new Map(
        (await this.client.send(batch.map((b) => b.product))).map((r) => [
          r.sku,
          r,
        ]),
      );
      for (const { row, hash } of batch) {
        const answer = answers.get(row.sku);
        if (!answer) continue;
        const status: SalvageosStatus =
          answer.status === 'created' || answer.status === 'updated'
            ? 'sent'
            : answer.status;
        result[status]++;
        await this.save(
          row,
          status,
          hash,
          answer.errors?.join('; ').slice(0, 1000) ?? null,
        );
      }
      batch = [];
    };

    for (const row of rows) {
      const { matched, unknown } = matchPolicies(row, policies);
      const product = { ...buildProduct(row, imageBase), ...matched };
      const hash = createHash('sha1')
        .update(JSON.stringify(product))
        .digest('hex');
      if (row.status && row.payload_hash === hash) {
        result.unchanged++;
        await this.save(row, row.status, hash, null);
        continue;
      }
      if (!row.status) {
        const theirs = await this.client.find(row.sku);
        // "irtza" marks a product that Omni Core itself sent earlier.
        if (theirs && theirs.enrichment_source !== 'irtza') {
          result.exists++;
          await this.save(row, 'exists', null, null);
          continue;
        }
      }
      unknown.forEach((name) => unknownPolicies.add(name));
      batch.push({ row, product, hash });
      if (batch.length >= BATCH) await flush();
    }
    await flush();
    if (unknownPolicies.size) {
      this.logger.warn(
        `Salvage OS does not list these policies, so they were left out: ${[...unknownPolicies].join(', ')}`,
      );
    }
    return result;
  }

  private async save(
    row: Candidate,
    status: SalvageosStatus,
    hash: string | null,
    error: string | null,
  ): Promise<void> {
    await this.db.query(SAVE_SQL, [
      row.sku,
      status,
      hash,
      error,
      row.source_updated_at,
    ]);
  }
}
