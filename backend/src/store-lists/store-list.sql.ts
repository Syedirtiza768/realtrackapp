/**
 * Where a list item stands (docs/product/store-lists.md, rule 7). Aliases:
 * `i` = store_list_items, `p` = catalog_products. Stock is shared, so sold out
 * follows the catalogue.
 */
export const STAGE_SQL = `CASE
  WHEN i.live_status = 'live' THEN 'live'
  WHEN i.publish_status = 'queued' THEN 'publishing'
  WHEN COALESCE(p.quantity, 0) <= 0 THEN 'sold_out'
  WHEN i.publish_status = 'failed' THEN 'failed'
  WHEN i.check_status = 'blocked' THEN 'needs_work'
  WHEN i.check_status = 'ready' THEN 'ready'
  WHEN i.live_status = 'ended' THEN 'ended'
  ELSE 'picked' END`;

/** The same, for parts that may not be in the list yet (LEFT JOIN on `i`). */
export const STAGE_OR_NEW_SQL = `CASE
  WHEN i.id IS NULL AND COALESCE(p.quantity, 0) > 0 THEN 'not_added'
  WHEN i.id IS NULL THEN 'sold_out'
  ELSE ${STAGE_SQL} END`;

/** Auto parts stores only: fashion and B&I stores carry an owner vertical. Alias `s` = stores. */
export const AUTO_STORE_SQL = `s.channel = 'ebay' AND s.status = 'active'
  AND COALESCE(s.vertical_config->>'ownerVertical', s.vertical_config->>'defaultVertical', 'automotive') = 'automotive'`;

/**
 * The listing row a publish to the store starts from: the SKU's own row for
 * the store's marketplace, else its US row, else the latest. It decides the
 * text and price sent, like the Catalog's Publish dialog. Needs alias `p` and
 * the marketplace key (US, AU, DE, GB) as parameter `key`.
 */
export const sourceRowJoin = (key: string) => `LEFT JOIN LATERAL (
    SELECT r.id, r."startPriceNum" AS price, r.marketplace
      FROM (SELECT l.id, l."startPriceNum", l.marketplace, l."publishedAt", l."updatedAt",
                   upper(regexp_replace(COALESCE(l.marketplace, ''), '^EBAY_', '', 'i')) AS mkt
              FROM listing_records l
             WHERE l."customLabelSku" = p.sku AND l."deletedAt" IS NULL
               AND (l.vertical IS NULL OR l.vertical = 'automotive')) r
     ORDER BY (r.mkt = ${key} OR (${key} = 'US' AND r.mkt = '') OR (${key} = 'GB' AND r.mkt = 'UK')) DESC, (r.mkt IN ('', 'US')) DESC,
              r."publishedAt" DESC NULLS LAST, r."updatedAt" DESC
     LIMIT 1
  ) src ON true`;
