import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import { EbayIntegrationPermissionsService } from '../integrations/ebay/services/ebay-integration-permissions.service.js';
import {
  CALLS_PER_CHANGE,
  STORE_LIVE_QUEUE,
  StoreLiveService,
} from './store-live.service.js';
import type { TableEditDto, TableEditsDto } from './store-table-edits.dto.js';

type Row = {
  id: string;
  storeId: string;
  store: string;
  item: string | null;
  sku: string | null;
  title: string | null;
  currency: string;
  status: string;
  connected: boolean;
};

/**
 * Editing many rows of the Published Listings table at once, each with its own
 * title, price and quantity, across stores of every vertical. The changes go
 * through the same queue, eBay read-back and log as Store lists
 * (StoreLiveService). Rules: docs/product/published-listings-table.md.
 */
@Injectable()
export class StoreTableEditsService {
  constructor(
    private readonly db: DataSource,
    private readonly orgs: EbayIntegrationPermissionsService,
    private readonly access: StoreAccessService,
    private readonly live: StoreLiveService,
    @InjectQueue(STORE_LIVE_QUEUE)
    private readonly queue: Queue<{ changeId: string }>,
  ) {}

  /** Queues the rows that can be changed and names the reason for the others. */
  async request(user: User, dto: TableEditsDto) {
    const { organizationId: org } = await this.orgs.resolveOrganization(
      user.id,
      dto.organizationId,
    );
    const rows = await this.db.query<Row[]>(
      `SELECT l.id, l.store_id AS "storeId", s.store_name AS store, l.ebay_item_id AS item, l.sku, l.title, l.currency, l.listing_status AS status,
              EXISTS (SELECT 1 FROM connected_ebay_accounts a WHERE a.id = l.ebay_account_id
                         AND a.primary_store_id = l.store_id AND a.connection_status = 'active') AS connected
         FROM ebay_published_listings l JOIN stores s ON s.id = l.store_id
        WHERE l.id = ANY($1::uuid[]) AND l.organization_id = $2`,
      [dto.edits.map((e) => e.listingId), org],
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    const operate = await this.access.getStoreIdsAtLevel(user, 'operate');
    const refused: Array<{ listingId: string; reason: string }> = [];
    const accepted: Array<{ row: Row; edit: TableEditDto }> = [];
    for (const edit of dto.edits) {
      const row = byId.get(edit.listingId);
      const reason = this.refusal(row, edit, operate);
      if (reason || !row)
        refused.push({ listingId: edit.listingId, reason: reason ?? '' });
      else accepted.push({ row, edit });
    }
    const batchId = randomUUID();
    if (!accepted.length) return { batchId, queued: [] as string[], refused };

    await this.live.assertAllowance(
      accepted.length * CALLS_PER_CHANGE,
      `Changing ${accepted.length} listing${accepted.length === 1 ? '' : 's'}`,
    );
    await this.live.closeStuck([
      ...new Set(accepted.map(({ row }) => row.storeId)),
    ]);
    const inserted = await this.db.query<
      Array<{ id: string; listingId: string }>
    >(
      `INSERT INTO store_live_changes (batch_id, organization_id, store_id, ebay_item_id, sku, title, action, payload, requested_by)
       SELECT $1, $2, x.store, x.item, x.sku, x.title, 'edit', x.payload, $3
         FROM unnest($4::uuid[], $5::text[], $6::text[], $7::text[], $8::jsonb[]) AS x(store, item, sku, title, payload)
       ON CONFLICT (store_id, ebay_item_id) WHERE status IN ('queued','running') DO NOTHING
       RETURNING id, payload->>'listingId' AS "listingId"`,
      [
        batchId,
        org,
        user.id,
        accepted.map(({ row }) => row.storeId),
        accepted.map(({ row }) => row.item),
        accepted.map(({ row }) => row.sku),
        accepted.map(({ row }) => row.title),
        accepted.map(({ row, edit }) =>
          JSON.stringify({
            listingId: row.id,
            currency: row.currency,
            title: edit.title?.trim(),
            price: edit.price,
            quantity: edit.quantity,
            shown: edit.shown,
            confirmLow: edit.confirmLow,
          }),
        ),
      ],
    );
    const queued = new Set(inserted.map((r) => r.listingId));
    for (const { row } of accepted)
      if (!queued.has(row.id))
        refused.push({
          listingId: row.id,
          reason:
            'Another change to this listing is still being carried out. Try again in a minute.',
        });
    await this.queue.addBulk(
      inserted.map((r) => ({
        name: 'edit',
        data: { changeId: r.id },
        // Not retried: the person sees the reason and decides.
        opts: { attempts: 1, removeOnComplete: 500, removeOnFail: 500 },
      })),
    );
    return { batchId, queued: [...queued], refused };
  }

  private refusal(
    row: Row | undefined,
    edit: TableEditDto,
    operate: Set<string>,
  ): string | null {
    if (!row) return 'This listing was not found';
    if (!operate.has(row.storeId))
      return `You can't change listings of ${row.store}`;
    if (!row.connected)
      return `The eBay login of ${row.store} has expired. Reconnect it first.`;
    if (!row.item || !['active', 'out_of_stock'].includes(row.status))
      return 'This listing has ended on eBay';
    if (edit.title == null && edit.price == null && edit.quantity == null)
      return 'Nothing was changed';
    return null;
  }

  private async visible(user: User, organizationId: string) {
    const { organizationId: org } = await this.orgs.resolveOrganization(
      user.id,
      organizationId,
    );
    const stores = await this.access.getStoreIdsAtLevel(user, 'view');
    return { org, stores: [...stores] };
  }

  /** How far a save is, with the values Omni now holds for each row. */
  async progress(user: User, organizationId: string, batchId: string) {
    const { org, stores } = await this.visible(user, organizationId);
    await this.live.closeStuck(stores);
    const rows = await this.db.query<
      Array<{
        listingId: string;
        status: 'queued' | 'running' | 'done' | 'failed';
        result: string | null;
        title: string | null;
        price: string | null;
        quantity: number | null;
        listingStatus: string | null;
      }>
    >(
      // The date keeps this on idx_slc_store_created.
      `SELECT c.payload->>'listingId' AS "listingId", c.status, c.result, l.title, l.price,
              l.quantity_available AS quantity, l.listing_status AS "listingStatus"
         FROM store_live_changes c
         LEFT JOIN ebay_published_listings l ON l.id = (c.payload->>'listingId')::uuid
        WHERE c.store_id = ANY($1::uuid[]) AND c.created_at > now() - interval '1 day'
          AND c.batch_id = $2 AND c.organization_id = $3 AND c.payload ? 'listingId'`,
      [stores, batchId, org],
    );
    return {
      rows,
      open: rows.filter((r) => r.status === 'queued' || r.status === 'running')
        .length,
    };
  }

  /** The latest edits made in the table, newest first. */
  async history(user: User, organizationId: string) {
    const { org, stores } = await this.visible(user, organizationId);
    return {
      items: await this.db.query<Array<Record<string, unknown>>>(
        `SELECT c.id, c.payload->>'listingId' AS "listingId", c.ebay_item_id AS "itemId", c.sku, c.title, s.store_name AS store,
                c.status, c.result, c.created_at AS "createdAt", c.payload->>'currency' AS currency,
                COALESCE(NULLIF(trim(u.name), ''), u.email) AS "by",
                jsonb_strip_nulls(jsonb_build_object('title', c.payload->'title', 'price', c.payload->'price', 'quantity', c.payload->'quantity')) AS wanted,
                jsonb_build_object('title', COALESCE(c.before->'title', c.payload->'shown'->'title'),
                                   'price', COALESCE(c.before->'price', c.payload->'shown'->'price'),
                                   'quantity', COALESCE(c.before->'quantity', c.payload->'shown'->'quantity')) AS before
           FROM store_live_changes c JOIN stores s ON s.id = c.store_id
           LEFT JOIN users u ON u.id = c.requested_by
          WHERE c.store_id = ANY($1::uuid[]) AND c.organization_id = $2
            AND c.created_at > now() - interval '90 days' AND c.payload ? 'listingId'
          ORDER BY c.created_at DESC, c.id LIMIT 200`,
        [stores, org],
      ),
    };
  }
}
