import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import { RbacService } from '../rbac/rbac.service.js';
import { StoreListsService } from './store-lists.service.js';

/** Kept from My Store so that customised production roles need no change. */
export const SEE_EVERYONE = 'virtual_store.view_all';

export const OVERVIEW_METRICS = [
  /** Parts put into the list by a person. */
  'added',
  /** Parts whose store text, specifics or vehicles came from an import or an assistant. */
  'improved',
  /** Parts whose store price was set, reset or sent to eBay. */
  'priced',
  /** Parts that went live, from the list, the Catalog or an assistant. */
  'published',
  /** Parts eBay refused and that did not go live later in the period. */
  'failed',
  /** Live listings edited, relisted or given other photos or policies. */
  'changed',
  /** Live listings ended. */
  'ended',
  /** Orders and returns acted on: sent, cancelled, refunded, answered. */
  'orders',
  /** Units sold; credited to whoever last published the part to that store. */
  'sold',
] as const;
export type OverviewMetric = (typeof OVERVIEW_METRICS)[number];

export type OverviewRow = {
  storeId: string;
  /** `person`: one user. `others`: everyone else. `unknown`: nobody on record. */
  who: 'person' | 'others' | 'unknown';
  userId: string | null;
  name: string | null;
  /** Tells people with the same name apart. */
  email: string | null;
} & Partial<Record<OverviewMetric, number>>;

/**
 * What happened in the store lists over the last days, per store and person.
 * How many parts are in each stage right now comes with the store list
 * (`StoreListsService.stores`).
 */
@Injectable()
export class StoreListOverviewService {
  constructor(
    private readonly db: DataSource,
    private readonly lists: StoreListsService,
    private readonly rbac: RbacService,
  ) {}

  async overview(user: User, org: string, days: number) {
    const [storeIds, keys] = await Promise.all([
      this.lists.visibleStoreIds(user, org),
      this.rbac.getPermissionKeysForUser(user.id),
    ]);
    const seesEveryone = keys.has(SEE_EVERYONE);
    const rows = storeIds.length
      ? await this.db.query<
          Array<{
            store_id: string;
            who: OverviewRow['who'];
            user_id: string | null;
            name: string | null;
            email: string | null;
            counts: Partial<Record<OverviewMetric, number>>;
          }>
        >(OVERVIEW_SQL, [org, storeIds, days, seesEveryone ? null : user.id])
      : [];
    return {
      days,
      seesEveryone,
      rows: rows.map(
        (r): OverviewRow => ({
          storeId: r.store_id,
          who: r.who,
          userId: r.user_id,
          name: r.name,
          email: r.email,
          ...r.counts,
        }),
      ),
    };
  }
}

/** $1 workspace, $2 stores, $3 days, $4 the only person to name, or null for all. */
const OVERVIEW_SQL = `
WITH work AS (
  SELECT e.store_id, e.actor_user_id AS user_id,
         CASE WHEN e.action = 'added' THEN 'added' WHEN e.action = 'import' THEN 'improved' ELSE 'priced' END AS metric,
         count(DISTINCT e.catalog_product_id)::int AS n
    FROM store_list_events e
   WHERE e.organization_id = $1 AND e.store_id = ANY($2::uuid[]) AND e.created_at > now() - make_interval(days => $3)
     AND e.action IN ('added', 'import', 'price_set', 'price_reset', 'price_sent')
   GROUP BY 1, 2, 3
  UNION ALL
  SELECT store_id, user_id, CASE WHEN ok THEN 'published' ELSE 'failed' END, count(*)::int
    FROM (SELECT a.primary_store_id AS store_id, j.requested_by_user_id AS user_id,
                 bool_or(t.status = 'success') AS ok,
                 bool_or(bool_or(t.status = 'success')) OVER (PARTITION BY a.primary_store_id, t.catalog_product_id) AS anyone
            FROM ebay_listing_jobs j
            JOIN ebay_listing_job_targets t ON t.listing_job_id = j.id AND t.status IN ('success', 'failed')
            JOIN connected_ebay_accounts a ON a.id = t.ebay_account_id
           WHERE j.organization_id = $1 AND a.primary_store_id = ANY($2::uuid[])
             AND j.created_at > now() - make_interval(days => $3)
           GROUP BY a.primary_store_id, j.requested_by_user_id, t.catalog_product_id) p
   WHERE ok OR NOT anyone
   GROUP BY 1, 2, 3
  UNION ALL
  SELECT store_id, requested_by, CASE WHEN action = 'end' THEN 'ended' ELSE 'changed' END,
         count(DISTINCT ebay_item_id)::int
    FROM store_live_changes
   WHERE store_id = ANY($2::uuid[]) AND created_at > now() - make_interval(days => $3)
     AND status = 'done' AND action <> 'refresh'
   GROUP BY 1, 2, 3
  UNION ALL
  SELECT store_id, requested_by, 'orders', count(DISTINCT subject)::int
    FROM store_order_actions
   WHERE store_id = ANY($2::uuid[]) AND created_at > now() - make_interval(days => $3) AND status = 'done'
   GROUP BY 1, 2
  UNION ALL
  SELECT o.store_id, w.user_id, 'sold', sum(oi.quantity)::int
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    LEFT JOIN catalog_products p ON p.sku = oi.sku
    LEFT JOIN LATERAL (
      SELECT j.requested_by_user_id AS user_id
        FROM ebay_listing_job_targets t
        JOIN ebay_listing_jobs j ON j.id = t.listing_job_id
        JOIN connected_ebay_accounts a ON a.id = t.ebay_account_id AND a.primary_store_id = o.store_id
       WHERE t.catalog_product_id = p.id AND t.status = 'success' AND t.created_at <= o.ordered_at
       ORDER BY t.created_at DESC LIMIT 1) w ON true
   WHERE o.store_id = ANY($2::uuid[]) AND o.ordered_at > now() - make_interval(days => $3)
     AND o.status NOT IN ('cancelled', 'refunded')
     AND COALESCE(o.channel_status, '') NOT IN ('cancelled', 'refunded')
   GROUP BY 1, 2
), named AS (
  SELECT store_id, metric, n,
         CASE WHEN user_id IS NULL THEN 'unknown' WHEN $4::uuid IS NULL OR user_id = $4 THEN 'person' ELSE 'others' END AS who,
         CASE WHEN $4::uuid IS NULL OR user_id = $4 THEN user_id END AS user_id
    FROM work
), counted AS (
  SELECT store_id, who, user_id, metric, sum(n)::int AS n FROM named GROUP BY 1, 2, 3, 4
)
SELECT c.store_id, c.who, c.user_id, COALESCE(NULLIF(trim(u.name), ''), u.email) AS name, u.email,
       json_object_agg(c.metric, c.n) AS counts
  FROM counted c LEFT JOIN users u ON u.id = c.user_id
 GROUP BY 1, 2, 3, 4, 5
 ORDER BY 1, 4 NULLS LAST`;
