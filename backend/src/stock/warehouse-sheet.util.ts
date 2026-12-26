/** The source of item locations read from a warehouse's own stock sheet. */
export const SHEET_SOURCE = 'warehouse_sheet';

/**
 * A SKU with every run of spaces and signs turned into one "-": people type
 * "FA25 -5511", "AV10--1424" and "AV1-018 " for the same items. The dash stays,
 * because AV1-018 and AV10-18 are different items.
 */
export const skuKey = (sku: string) =>
  sku
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** The same rule in SQL. `item_locations.sku_key` stores it. */
export const skuKeySql = (column: string) =>
  `btrim(regexp_replace(upper(${column}), '[^A-Z0-9]+', '-', 'g'), '-')`;

/**
 * Bin code of a box as people write it: "Box# 31", "BOX-1 ", "Box # K", "21".
 * null when there is no box ("", "0").
 */
export function boxCode(box: string | null | undefined): string | null {
  const name = (box ?? '')
    .toUpperCase()
    .replace(/^\s*B[O0]X/, '')
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return !name || /^0+$/.test(name) ? null : `BOX-${name}`.slice(0, 20);
}

/**
 * Where an item stands, worked out from Omni's own orders each time it is read, so
 * a new sale, a shipment or a cancellation counts at once and nothing can run
 * twice. `$1` = organization id.
 *
 * Rows with a known quantity take part: those of a warehouse sheet and those
 * added by hand with a quantity. SellerPundit rows never do: that system keeps
 * its own stock.
 *
 * - An order that is paid or waiting for payment reserves its items; a shipped one
 *   takes them out, also when it was refunded later (`fulfillment` keeps that).
 *   Cancelled orders, failed payments and refunds before shipping free the item.
 * - An item that sits in two places while only part of it is sold is `check`: an
 *   order does not say which place it leaves from.
 */
const TRACKED = (il: string) =>
  `(${il}.source = '${SHEET_SOURCE}' OR (${il}.source = 'omni' AND ${il}.source_quantity IS NOT NULL))`;

export const LOCATION_STATE_SQL = `
  sales AS MATERIALIZED (
    SELECT ${skuKeySql('i.sku')} AS key, GREATEST(COALESCE(i.quantity, 1), 1) AS qty, o.ordered_at,
           CASE
             WHEN o.channel_status = 'shipped' OR o.channel_status_detail->>'fulfillment' = 'FULFILLED'
               OR (o.channel_status IS NULL AND o.shipped_at IS NOT NULL) THEN 'sent'
             WHEN o.channel_status IN ('cancelled', 'refunded', 'payment_failed') OR o.cancelled_at IS NOT NULL THEN 'free'
             ELSE 'reserved'
           END AS what
      FROM order_items i
      JOIN orders o ON o.id = i.order_id
      JOIN stores s ON s.id = o.store_id
     WHERE s.organization_id = $1 AND i.sku IS NOT NULL
       AND EXISTS (SELECT 1 FROM item_locations t WHERE t.organization_id = $1 AND ${TRACKED('t')})
  ),
  used AS (
    SELECT t.id, COALESCE(sum(x.qty) FILTER (WHERE x.what = 'sent'), 0)::int AS sent,
           COALESCE(sum(x.qty) FILTER (WHERE x.what = 'reserved'), 0)::int AS reserved
      FROM item_locations t
      JOIN sales x ON x.key = t.sku_key AND x.ordered_at >= COALESCE(t.sales_from, '-infinity'::timestamptz)
     WHERE t.organization_id = $1 AND ${TRACKED('t')}
     GROUP BY t.id
  ),
  places AS (
    SELECT t.id, COALESCE(t.source_quantity, 1) AS quantity, COALESCE(u.sent, 0) AS sent, COALESCE(u.reserved, 0) AS reserved,
           count(*) FILTER (WHERE COALESCE(t.source_quantity, 1) > 0) OVER w AS places,
           sum(COALESCE(t.source_quantity, 1)) OVER w AS total
      FROM item_locations t
      LEFT JOIN used u ON u.id = t.id
     WHERE t.organization_id = $1 AND ${TRACKED('t')}
    WINDOW w AS (PARTITION BY t.sku_key)
  ),
  st AS (
    SELECT p.id,
           CASE
             WHEN p.quantity <= 0 THEN 'removed'
             WHEN p.sent >= p.total THEN 'sent'
             WHEN p.places > 1 AND p.sent + p.reserved BETWEEN 1 AND p.total - 1 THEN 'check'
             WHEN p.sent + p.reserved >= p.total THEN 'reserved'
             ELSE 'in_stock'
           END AS state,
           CASE WHEN p.places > 1 AND p.sent < p.total THEN GREATEST(p.quantity, 0)
                ELSE GREATEST(p.quantity - p.sent, 0) END AS on_hand,
           CASE WHEN p.places > 1 THEN LEAST(p.reserved, p.quantity)
                ELSE LEAST(p.reserved, GREATEST(p.quantity - p.sent, 0)) END AS reserved
      FROM places p
  )`;

/** States of items that are no longer in the warehouse. */
export const GONE_STATES = ['sent', 'removed'];
/** Left join `st` first. Rows without a state (SellerPundit) always stay. */
export const STILL_THERE = `COALESCE(st.state, '') NOT IN ('sent', 'removed')`;
