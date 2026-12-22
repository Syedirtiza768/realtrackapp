import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { StockScope } from './stock-access.service.js';

/** What the SKU match says about one warehouse item. */
export type PimLinkState =
  /** Already linked. */
  | 'linked'
  /** Exactly one PIM product and one item share the SKU. */
  | 'linkable'
  /** Several PIM products differ only by case or spaces. */
  | 'duplicate_pim_sku'
  /** Several items differ only by case or spaces. */
  | 'duplicate_item_sku'
  /** The product with this SKU is already linked to another item. */
  | 'product_taken'
  /** No PIM product has this SKU. */
  | 'no_pim_product';

export interface PimLinkReport {
  dryRun: boolean;
  linkedNow: number;
  /** Warehouse items (Auto Parts, not archived) by state. */
  items: Partial<Record<PimLinkState, number>>;
  /** Up to 10 SKUs for each state that needs a person. */
  samples: Array<{ state: PimLinkState; sku: string }>;
  /** Linked or linkable items: what PIM says against what is on the shelf. */
  quantities: {
    compared: number;
    different: number;
    pimUnits: number;
    onHandUnits: number;
  };
  /** Every PIM product by stock source, and how many have a warehouse item. */
  products: Array<{
    stockSource: string | null;
    products: number;
    units: number;
    withItem: number;
  }>;
}

const SAMPLES_PER_STATE = 10;

/** One row per Auto Parts item of organization $1, with its match and state. */
const MATCHES = `
  WITH items AS (
    SELECT i.id, i.sku, i.pim_product_id, lower(btrim(i.sku)) AS k,
           count(*) OVER (PARTITION BY lower(btrim(i.sku))) AS same_sku
      FROM inventory_items i
     WHERE i.organization_id = $1 AND i.vertical = 'automotive' AND i.status <> 'archived'
  ), pim AS (
    SELECT lower(btrim(p.sku)) AS k, min(p.id) AS id, count(*) AS n
      FROM pim_products p
     WHERE lower(btrim(p.sku)) IN (SELECT k FROM items)
     GROUP BY 1
  ), matches AS (
    SELECT i.id AS item_id, i.sku, coalesce(i.pim_product_id, pim.id) AS product_id,
           CASE
             WHEN i.pim_product_id IS NOT NULL THEN 'linked'
             WHEN pim.id IS NULL THEN 'no_pim_product'
             WHEN pim.n > 1 THEN 'duplicate_pim_sku'
             WHEN i.same_sku > 1 THEN 'duplicate_item_sku'
             WHEN EXISTS (SELECT 1 FROM inventory_items o
                           WHERE o.organization_id = $1 AND o.pim_product_id = pim.id) THEN 'product_taken'
             ELSE 'linkable'
           END AS state
      FROM items i LEFT JOIN pim ON pim.k = i.k
  )`;

/**
 * Links existing warehouse items to PIM products by SKU (case and outer spaces
 * ignored). It never creates items and never changes a quantity: an item with
 * no counted stock would turn each sale of that part into a backorder, and
 * PimSaleStockService would stop lowering its PIM quantity. New items come
 * with a physical count.
 */
@Injectable()
export class PimStockLinkService {
  private readonly logger = new Logger(PimStockLinkService.name);

  constructor(private readonly db: DataSource) {}

  report(scope: StockScope): Promise<PimLinkReport> {
    return this.build(this.db.manager, scope.organizationId, true, 0);
  }

  async link(scope: StockScope, dryRun: boolean): Promise<PimLinkReport> {
    if (dryRun) return this.report(scope);
    const org = scope.organizationId;
    return this.db.transaction(async (em) => {
      const rows = await em.query<Array<{ n: number }>>(
        `${MATCHES}, updated AS (
           UPDATE inventory_items i SET pim_product_id = m.product_id, updated_at = now()
             FROM matches m
            WHERE m.state = 'linkable' AND i.id = m.item_id
           RETURNING i.id
         ) SELECT count(*)::int AS n FROM updated`,
        [org],
      );
      const linkedNow = rows[0].n;
      this.logger.log(`Linked ${linkedNow} item(s) of ${org} to PIM products`);
      return this.build(em, org, false, linkedNow);
    });
  }

  private async build(
    em: EntityManager,
    org: string,
    dryRun: boolean,
    linkedNow: number,
  ): Promise<PimLinkReport> {
    const states = await em.query<Array<{ state: PimLinkState; n: number }>>(
      `${MATCHES} SELECT state, count(*)::int AS n FROM matches GROUP BY state`,
      [org],
    );
    const samples = await em.query<PimLinkReport['samples']>(
      `${MATCHES} SELECT state, sku FROM (
         SELECT state, sku, row_number() OVER (PARTITION BY state ORDER BY sku) AS r
           FROM matches WHERE state NOT IN ('linked', 'linkable')
       ) s WHERE r <= ${SAMPLES_PER_STATE} ORDER BY state, sku`,
      [org],
    );
    const [quantities] = await em.query<Array<PimLinkReport['quantities']>>(
      `${MATCHES} SELECT count(*)::int AS compared,
              (count(*) FILTER (WHERE p.quantity <> coalesce(l.on_hand, 0)))::int AS different,
              coalesce(sum(p.quantity), 0)::int AS "pimUnits",
              coalesce(sum(l.on_hand), 0)::int AS "onHandUnits"
         FROM matches m
         JOIN pim_products p ON p.id = m.product_id
         LEFT JOIN (SELECT inventory_item_id, sum(on_hand) AS on_hand
                      FROM stock_levels WHERE organization_id = $1 GROUP BY 1) l
           ON l.inventory_item_id = m.item_id
        WHERE m.state IN ('linked', 'linkable')`,
      [org],
    );
    const products = await em.query<PimLinkReport['products']>(
      `${MATCHES} SELECT p.stock_source AS "stockSource", count(*)::int AS products,
              coalesce(sum(p.quantity), 0)::int AS units, count(m.product_id)::int AS "withItem"
         FROM pim_products p
         LEFT JOIN (SELECT DISTINCT product_id FROM matches WHERE product_id IS NOT NULL) m
           ON m.product_id = p.id
        GROUP BY 1 ORDER BY 2 DESC`,
      [org],
    );
    return {
      dryRun,
      linkedNow,
      items: Object.fromEntries(states.map((s) => [s.state, s.n])),
      samples,
      quantities,
      products,
    };
  }
}
