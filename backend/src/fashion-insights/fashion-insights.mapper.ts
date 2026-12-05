import { createHash } from 'crypto';

/**
 * Pure mapping for the Fashion sales insights data:
 *  - 3Dsellers export rows (the baseline) → listing / order-line records;
 *  - eBay Trading XML items (the live sync) → listing records;
 *  - Omni order rows (the live 1-minute poll) → order-line records.
 *
 * Buyer names, addresses, phone numbers and emails are never mapped: only the
 * ship-to country and state, and a one-way hash of the buyer's eBay login so
 * repeat buyers can be counted.
 */

export type InsightsListingStatus = 'active' | 'ended';

export type InsightsListing = {
  itemId: string;
  sellerId: string;
  marketplace: string;
  status: InsightsListingStatus;
  sku: string | null;
  title: string;
  url: string | null;
  price: number | null;
  currency: string;
  quantity: number;
  quantitySold: number;
  startTime: Date | null;
  endTime: Date | null;
  lastSaleAt: Date | null;
  categoryId: string | null;
  categoryPath: string | null;
  categoryLeaf: string | null;
  department: string | null;
  productType: string | null;
  brand: string | null;
  size: string | null;
  color: string | null;
  condition: string | null;
  itemLocation: string | null;
  tags: string | null;
  imageCount: number;
  specificsCount: number;
  watchCount: number | null;
};

export type InsightsOrderStatus =
  | 'awaiting_payment'
  | 'awaiting_shipment'
  | 'shipped'
  | 'cancel_requested'
  | 'cancelled'
  | 'refunded'
  | 'not_tracked';

export type InsightsOrderLine = {
  lineId: string;
  orderId: string;
  sellerId: string;
  marketplace: string;
  orderedAt: Date;
  paidAt: Date | null;
  shippedAt: Date | null;
  status: InsightsOrderStatus;
  returnStatus: string | null;
  currency: string;
  itemId: string | null;
  sku: string | null;
  title: string | null;
  quantity: number;
  lineTotal: number;
  orderTotal: number | null;
  fee: number | null;
  profit: number | null;
  refund: number;
  shipCountry: string | null;
  shipState: string | null;
  buyerKey: string | null;
  shippingService: string | null;
};

/* ── Small helpers ── */

const TITLE_MAX = 300;

function clean(value: string | null | undefined, max = 200): string | null {
  if (value === null || value === undefined) return null;
  const v = String(value).replace(/\s+/g, ' ').trim();
  if (!v) return null;
  return v.length > max ? v.slice(0, max) : v;
}

function num(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const v = String(value).replace(/[^0-9.-]/g, '');
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function int(value: string | null | undefined, fallback = 0): number {
  const n = num(value);
  return n === null ? fallback : Math.trunc(n);
}

/** ISO strings, and 3Dsellers' "2026-08-15 11:13:56" (UTC). */
export function parseDate(value: string | null | undefined): Date | null {
  const v = clean(value, 40);
  if (!v) return null;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(v)
    ? `${v.replace(' ', 'T')}Z`
    : v;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** eBay site id (Trading `SiteID`) → short marketplace code. */
const SITE_ID_MARKETPLACE: Record<string, string> = {
  '0': 'US',
  '2': 'CA',
  '3': 'UK',
  '15': 'AU',
  '16': 'AT',
  '71': 'FR',
  '77': 'DE',
  '100': 'US',
  '101': 'IT',
  '186': 'ES',
  '193': 'CH',
  '201': 'HK',
  '203': 'IN',
  '205': 'IE',
  '207': 'MY',
  '210': 'CA',
  '211': 'PH',
  '212': 'PL',
  '216': 'SG',
};

/** Trading `Item.Site` names → marketplace code. */
const SITE_NAME_MARKETPLACE: Record<string, string> = {
  us: 'US',
  ebaymotors: 'US',
  uk: 'UK',
  germany: 'DE',
  australia: 'AU',
  canada: 'CA',
  canadafrench: 'CA',
  france: 'FR',
  italy: 'IT',
  spain: 'ES',
  austria: 'AT',
  ireland: 'IE',
  switzerland: 'CH',
  poland: 'PL',
};

export const MARKETPLACE_CURRENCY: Record<string, string> = {
  US: 'USD',
  UK: 'GBP',
  DE: 'EUR',
  FR: 'EUR',
  IT: 'EUR',
  ES: 'EUR',
  AT: 'EUR',
  IE: 'EUR',
  AU: 'AUD',
  CA: 'CAD',
  CH: 'CHF',
  PL: 'PLN',
};

export const MARKETPLACE_LABELS: Record<string, string> = {
  US: 'eBay US',
  UK: 'eBay UK',
  DE: 'eBay Germany',
  AU: 'eBay Australia',
  CA: 'eBay Canada',
  FR: 'eBay France',
  IT: 'eBay Italy',
  ES: 'eBay Spain',
};

export function marketplaceFromSiteId(
  siteId: string | null | undefined,
): string {
  return SITE_ID_MARKETPLACE[String(siteId ?? '').trim()] ?? 'US';
}

export function marketplaceFromSiteName(
  site: string | null | undefined,
): string {
  const key = String(site ?? '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  return SITE_NAME_MARKETPLACE[key] ?? 'US';
}

/** 3Dsellers order files name the marketplace "US", "UK", "DE"… */
export function marketplaceFromName(name: string | null | undefined): string {
  const v = String(name ?? '')
    .trim()
    .toUpperCase();
  if (v === 'GB') return 'UK';
  return v && v.length <= 4 ? v : 'US';
}

/** One spelling per department, so "Men's", "Mens" and "Men" group together. */
export function normalizeDepartment(
  value: string | null | undefined,
): string | null {
  const v = clean(value, 60);
  if (!v) return null;
  const k = v
    .toLowerCase()
    .replace(/[^a-z ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (/^(men|mens|man)$/.test(k)) return 'Men';
  if (/^(women|womens|woman|ladies)$/.test(k)) return 'Women';
  if (/^unisex( adults?)?$/.test(k) || k === 'adult unisex')
    return 'Unisex adults';
  if (/^(boys?|boy)$/.test(k)) return 'Boys';
  if (/^(girls?)$/.test(k)) return 'Girls';
  if (/^(unisex kids?|kids?|children|baby|toddler)$/.test(k)) return 'Kids';
  if (/^(teens?|youth|juniors?)$/.test(k)) return 'Teens';
  return v;
}

export function categoryLeaf(path: string | null | undefined): string | null {
  const v = clean(path, 2000);
  if (!v) return null;
  const parts = v
    .split(':')
    .map((p) => p.trim())
    .filter(Boolean);
  return clean(parts[parts.length - 1] ?? null, 200);
}

/** Hash of the buyer's eBay login, scoped to the seller. Not reversible to a person. */
export function buyerKey(
  sellerId: string,
  username: string | null | undefined,
): string | null {
  const u = clean(username, 200);
  if (!u) return null;
  return createHash('sha256')
    .update(`${sellerId.toLowerCase()}|${u.toLowerCase()}`)
    .digest('hex')
    .slice(0, 16);
}

export function normalizeSellerId(
  value: string | null | undefined,
): string | null {
  const v = clean(value, 80);
  return v ? v.toLowerCase() : null;
}

/* ── 3Dsellers export ── */

export type ExportKind = 'listings' | 'orders';

export function detectExportKind(header: string[]): ExportKind | null {
  const h = new Set(header.map((c) => c.trim()));
  if (h.has('order_external_id') && h.has('item_id')) return 'orders';
  if (h.has('item_id') && h.has('listing_status') && h.has('title'))
    return 'listings';
  return null;
}

/** Read a row as name → value, ignoring columns beyond the header. */
export function rowObject(
  header: string[],
  row: string[],
): Record<string, string> {
  const o: Record<string, string> = {};
  for (let i = 0; i < header.length; i++) o[header[i]] = row[i] ?? '';
  return o;
}

function specific(
  r: Record<string, string>,
  ...names: string[]
): string | null {
  for (const n of names) {
    const v = clean(r[`C:${n}`], 120);
    if (v) return v;
  }
  return null;
}

export function mapExportListing(
  r: Record<string, string>,
): InsightsListing | null {
  const itemId = clean(r.item_id, 32);
  const sellerId = normalizeSellerId(r.seller_ebay_seller_id);
  if (!itemId || !/^\d+$/.test(itemId) || !sellerId) return null;
  const marketplace = marketplaceFromSiteId(r.site_id);
  const statusRaw = (r.listing_status || '').trim().toLowerCase();
  let imageCount = 0;
  let specificsCount = 0;
  for (const [k, v] of Object.entries(r)) {
    if (!v || !v.trim()) continue;
    if (k.startsWith('image_url')) imageCount++;
    else if (k.startsWith('C:')) specificsCount++;
  }
  const path = clean(r.category_path || r.category_name, 2000);
  return {
    itemId,
    sellerId,
    marketplace,
    status: statusRaw === 'active' ? 'active' : 'ended',
    sku: clean(r.sku, 120),
    title: clean(r.title, TITLE_MAX) ?? '(untitled)',
    url: clean(r.url, 500),
    price: num(r.price),
    currency: MARKETPLACE_CURRENCY[marketplace] ?? 'USD',
    quantity: Math.max(0, int(r.quantity)),
    quantitySold: Math.max(0, int(r.quantity_sold)),
    startTime: parseDate(r.start_time),
    endTime: parseDate(r.end_time),
    lastSaleAt: parseDate(r.last_sale_date),
    categoryId: clean(r.category_id, 20),
    categoryPath: path,
    categoryLeaf: categoryLeaf(path),
    department: normalizeDepartment(specific(r, 'Department')),
    productType: specific(r, 'Type', 'Style'),
    brand: specific(r, 'Brand'),
    size: specific(r, 'Size'),
    color: specific(r, 'Color', 'Colour'),
    condition: specific(r, 'Condition'),
    itemLocation: clean(r.country, 4)?.toUpperCase() ?? null,
    tags: clean(r.tags, 500),
    imageCount,
    specificsCount,
    watchCount: null,
  };
}

export function exportOrderStatus(
  r: Record<string, string>,
): InsightsOrderStatus {
  const orderStatus = (r.order_status || '').toLowerCase();
  const cancel = (r.order_cancel_status || '').toLowerCase();
  const total = num(r.order_total) ?? 0;
  const refund = num(r.order_refund_total) ?? 0;
  if (orderStatus.includes('cancel')) return 'cancelled';
  if (cancel.includes('request') || cancel.includes('pending'))
    return 'cancel_requested';
  if (total > 0 && refund >= total) return 'refunded';
  const shipping = (r.transaction_shipping_status || '').toLowerCase();
  if (shipping.startsWith('shipped') || r.transaction_shipping_date)
    return 'shipped';
  if (shipping.includes('pending')) return 'awaiting_shipment';
  if (!r.order_paid_date) return 'awaiting_payment';
  return 'awaiting_shipment';
}

export function mapExportOrderLine(
  r: Record<string, string>,
): InsightsOrderLine | null {
  const orderId = clean(r.order_external_id, 40);
  const sellerId = normalizeSellerId(r.seller_ebay_seller_id);
  const orderedAt =
    parseDate(r.order_date) ?? parseDate(r.transaction_created_at);
  if (!orderId || !sellerId || !orderedAt) return null;
  const itemId = clean(r.item_id, 32);
  const quantity = Math.max(1, int(r.transaction_quantity, 1));
  const unit = num(r.transaction_price) ?? 0;
  const returnStatus = clean(r.transaction_return_status, 40);
  return {
    lineId: `${orderId}:${itemId ?? clean(r.transaction_order_line_item_id, 60) ?? '0'}`,
    orderId,
    sellerId,
    marketplace: marketplaceFromName(r.seller_marketplace_name),
    orderedAt,
    paidAt: parseDate(r.order_paid_date),
    shippedAt:
      parseDate(r.transaction_shipping_date) ??
      parseDate(r.order_shipping_date),
    status: exportOrderStatus(r),
    returnStatus: returnStatus ? returnStatus.toLowerCase() : null,
    currency: (clean(r.order_currency, 3) ?? 'USD').toUpperCase(),
    itemId,
    sku: clean(r.item_sku || r.variation_sku, 120),
    title: clean(r.item_title, TITLE_MAX),
    quantity,
    lineTotal: Math.round(unit * quantity * 100) / 100,
    orderTotal: num(r.order_total),
    fee: num(r.transaction_final_value_fee),
    profit: num(r.order_profit),
    refund: num(r.order_refund_total) ?? 0,
    shipCountry: clean(r.address_country_code, 2)?.toUpperCase() ?? null,
    shipState: clean(r.address_state, 40),
    buyerKey: buyerKey(sellerId, r.buyer_username),
    shippingService: clean(r.transaction_shipping_service, 60),
  };
}

/* ── eBay Trading XML (live sync) ── */

function decodeXml(value: string | null): string | null {
  if (value === null) return null;
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&');
}

/** First `<tag>…</tag>` value (any attributes), or null. */
export function xmlTag(xml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(
    xml,
  );
  return m ? decodeXml(m[1].trim()) : null;
}

function xmlAttr(xml: string, tag: string, attr: string): string | null {
  const m = new RegExp(`<${tag}\\s[^>]*${attr}="([^"]*)"`, 'i').exec(xml);
  return m ? m[1] : null;
}

/** Top-level `<Item>` blocks of a GetSellerList / GetSellerEvents response. */
export function xmlItemBlocks(xml: string): string[] {
  return xml.match(/<Item>[\s\S]*?<\/Item>/g) ?? [];
}

export function itemSpecificsFromXml(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  const specifics = /<ItemSpecifics>([\s\S]*?)<\/ItemSpecifics>/i.exec(
    block,
  )?.[1];
  if (!specifics) return out;
  for (const nv of specifics.match(
    /<NameValueList>[\s\S]*?<\/NameValueList>/gi,
  ) ?? []) {
    const name = xmlTag(nv, 'Name');
    const value = xmlTag(nv, 'Value');
    if (name && value) out[name] = value;
  }
  return out;
}

export type TradingListingPatch = Omit<
  InsightsListing,
  | 'department'
  | 'productType'
  | 'brand'
  | 'size'
  | 'color'
  | 'tags'
  | 'categoryPath'
  | 'categoryLeaf'
  | 'specificsCount'
  | 'imageCount'
> & {
  /** Null when the response carried no ItemSpecifics (keep what is stored). */
  specifics: Record<string, string> | null;
  categoryPath: string | null;
  imageCount: number | null;
  /** False when the response had no `<Site>` (keep the stored marketplace). */
  siteKnown: boolean;
};

/**
 * One Trading `<Item>` → listing fields. Works for GetSellerList (full detail)
 * and GetSellerEvents (no specifics, no category name).
 */
export function mapTradingItem(
  block: string,
  sellerId: string,
): TradingListingPatch | null {
  const itemId = xmlTag(block, 'ItemID');
  if (!itemId || !/^\d+$/.test(itemId)) return null;
  const selling =
    /<SellingStatus>([\s\S]*?)<\/SellingStatus>/i.exec(block)?.[1] ?? '';
  const details =
    /<ListingDetails>([\s\S]*?)<\/ListingDetails>/i.exec(block)?.[1] ?? '';
  const site = xmlTag(block, 'Site');
  const marketplace = marketplaceFromSiteName(site);
  const priceText =
    xmlTag(selling, 'CurrentPrice') ?? xmlTag(block, 'StartPrice');
  const currency =
    xmlAttr(selling, 'CurrentPrice', 'currencyID') ??
    xmlTag(block, 'Currency') ??
    MARKETPLACE_CURRENCY[marketplace] ??
    'USD';
  const listingStatus = (
    xmlTag(selling, 'ListingStatus') ?? 'Active'
  ).toLowerCase();
  const quantityTotal = int(xmlTag(block, 'Quantity'), 0);
  const sold = int(xmlTag(selling, 'QuantitySold'), 0);
  const hasSpecifics = /<ItemSpecifics>/i.test(block);
  const pictures = /<PictureDetails>([\s\S]*?)<\/PictureDetails>/i.exec(
    block,
  )?.[1];
  const category =
    /<PrimaryCategory>([\s\S]*?)<\/PrimaryCategory>/i.exec(block)?.[1] ?? '';
  const endTime = parseDate(
    xmlTag(block, 'EndTime') ?? xmlTag(details, 'EndTime'),
  );
  const active =
    listingStatus === 'active' &&
    (!endTime || endTime.getTime() > Date.now() - 60_000);
  const watch = xmlTag(block, 'WatchCount');
  return {
    itemId,
    sellerId,
    marketplace,
    status: active ? 'active' : 'ended',
    sku: clean(xmlTag(block, 'SKU'), 120),
    title: clean(xmlTag(block, 'Title'), TITLE_MAX) ?? '(untitled)',
    url: clean(xmlTag(details, 'ViewItemURL'), 500),
    price: num(priceText),
    currency: currency.toUpperCase(),
    quantity: Math.max(0, quantityTotal - sold),
    quantitySold: Math.max(0, sold),
    startTime: parseDate(
      xmlTag(details, 'StartTime') ?? xmlTag(block, 'StartTime'),
    ),
    endTime,
    lastSaleAt: null,
    categoryId: clean(xmlTag(category, 'CategoryID'), 20),
    categoryPath: clean(xmlTag(category, 'CategoryName'), 2000),
    condition: clean(xmlTag(block, 'ConditionDisplayName'), 60),
    itemLocation: clean(xmlTag(block, 'Country'), 4)?.toUpperCase() ?? null,
    watchCount: watch === null ? null : int(watch, 0),
    specifics: hasSpecifics ? itemSpecificsFromXml(block) : null,
    imageCount: pictures
      ? (pictures.match(/<PictureURL>/gi) ?? []).length
      : null,
    siteKnown: site !== null,
  };
}

/**
 * Apply a live eBay item to what is stored. Fields the response did not carry
 * (specifics in GetSellerEvents, 3Dsellers tags) keep their stored values; a
 * rise in quantity sold stamps the sale time.
 */
export function mergeLiveListing(
  existing: (InsightsListing & { source?: string }) | undefined,
  patch: TradingListingPatch,
  now: Date,
): InsightsListing {
  const attrs = patch.specifics
    ? attributesFromSpecifics(patch.specifics)
    : null;
  const categoryPath = patch.categoryPath ?? existing?.categoryPath ?? null;
  let lastSaleAt = existing?.lastSaleAt ?? null;
  if (
    existing
      ? patch.quantitySold > existing.quantitySold
      : patch.quantitySold > 0
  ) {
    lastSaleAt =
      patch.status === 'ended' && patch.endTime && patch.endTime < now
        ? patch.endTime
        : now;
  }
  return {
    itemId: patch.itemId,
    sellerId: patch.sellerId,
    marketplace:
      patch.siteKnown || !existing ? patch.marketplace : existing.marketplace,
    status: patch.status,
    sku: patch.sku ?? existing?.sku ?? null,
    title:
      patch.title !== '(untitled)'
        ? patch.title
        : (existing?.title ?? patch.title),
    url: patch.url ?? existing?.url ?? null,
    price: patch.price ?? existing?.price ?? null,
    currency: patch.currency,
    quantity: patch.quantity,
    quantitySold: Math.max(patch.quantitySold, existing?.quantitySold ?? 0),
    startTime: patch.startTime ?? existing?.startTime ?? null,
    endTime: patch.endTime ?? existing?.endTime ?? null,
    lastSaleAt,
    categoryId: patch.categoryId ?? existing?.categoryId ?? null,
    categoryPath,
    categoryLeaf: categoryLeaf(categoryPath),
    department: attrs?.department ?? existing?.department ?? null,
    productType: attrs?.productType ?? existing?.productType ?? null,
    brand: attrs?.brand ?? existing?.brand ?? null,
    size: attrs?.size ?? existing?.size ?? null,
    color: attrs?.color ?? existing?.color ?? null,
    condition:
      patch.condition ?? attrs?.condition ?? existing?.condition ?? null,
    itemLocation: patch.itemLocation ?? existing?.itemLocation ?? null,
    tags: existing?.tags ?? null,
    imageCount: patch.imageCount ?? existing?.imageCount ?? 0,
    specificsCount: attrs?.specificsCount ?? existing?.specificsCount ?? 0,
    watchCount: patch.watchCount ?? existing?.watchCount ?? null,
  };
}

/** Omni order currency → marketplace code (orders carry no site). */
export function marketplaceFromCurrency(
  currency: string | null | undefined,
): string {
  switch ((currency ?? '').toUpperCase()) {
    case 'GBP':
      return 'UK';
    case 'EUR':
      return 'DE';
    case 'AUD':
      return 'AU';
    case 'CAD':
      return 'CA';
    default:
      return 'US';
  }
}

/** Item specifics (eBay names) → the grouped attributes the dashboard uses. */
export function attributesFromSpecifics(specifics: Record<string, string>): {
  department: string | null;
  productType: string | null;
  brand: string | null;
  size: string | null;
  color: string | null;
  condition: string | null;
  specificsCount: number;
} {
  const get = (...names: string[]) => {
    for (const n of names) {
      const v = clean(specifics[n], 120);
      if (v) return v;
    }
    return null;
  };
  return {
    department: normalizeDepartment(get('Department')),
    productType: get('Type', 'Style'),
    brand: get('Brand'),
    size: get('Size', "Size (Men's)", "Size (Women's)"),
    color: get('Color', 'Colour'),
    condition: get('Condition'),
    specificsCount: Object.keys(specifics).length,
  };
}

/* ── Omni orders (live 1-minute poll) ── */

export type OmniOrderRow = {
  external_order_id: string | null;
  channel_status: string | null;
  status: string | null;
  ordered_at: Date | string;
  paid_at: Date | string | null;
  shipped_at: Date | string | null;
  currency: string | null;
  total_amount: string | number | null;
  marketplace_fee: string | number | null;
  refund_amount: string | number | null;
  shipping_country: string | null;
  shipping_state: string | null;
  buyer_username: string | null;
  shipping_method: string | null;
  item_id: string | null;
  sku: string | null;
  title: string | null;
  quantity: number | string | null;
  total_price: string | number | null;
};

const OMNI_STATUS: Record<string, InsightsOrderStatus> = {
  awaiting_payment: 'awaiting_payment',
  payment_failed: 'awaiting_payment',
  awaiting_shipment: 'awaiting_shipment',
  partly_shipped: 'awaiting_shipment',
  shipped: 'shipped',
  cancel_requested: 'cancel_requested',
  cancelled: 'cancelled',
  partly_refunded: 'shipped',
  refunded: 'refunded',
};

export function omniOrderStatus(
  row: Pick<OmniOrderRow, 'channel_status' | 'status' | 'shipped_at'>,
): InsightsOrderStatus {
  const ch = (row.channel_status ?? '').toLowerCase();
  if (OMNI_STATUS[ch]) return OMNI_STATUS[ch];
  const s = (row.status ?? '').toLowerCase();
  if (s === 'cancelled') return 'cancelled';
  if (s === 'refunded') return 'refunded';
  if (row.shipped_at || s === 'shipped' || s === 'delivered') return 'shipped';
  return 'not_tracked';
}

function toDate(v: Date | string | null): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function mapOmniOrderLine(
  row: OmniOrderRow,
  sellerId: string,
  marketplace: string,
): InsightsOrderLine | null {
  const orderId = clean(row.external_order_id, 40);
  const orderedAt = toDate(row.ordered_at);
  if (!orderId || !orderedAt) return null;
  const itemId = clean(row.item_id, 32);
  const fee = num(
    row.marketplace_fee === null ? null : String(row.marketplace_fee),
  );
  return {
    lineId: `${orderId}:${itemId ?? clean(row.sku, 60) ?? '0'}`,
    orderId,
    sellerId,
    marketplace,
    orderedAt,
    paidAt: toDate(row.paid_at),
    shippedAt: toDate(row.shipped_at),
    status: omniOrderStatus(row),
    returnStatus: null,
    currency: (clean(row.currency, 3) ?? 'USD').toUpperCase(),
    itemId,
    sku: clean(row.sku, 120),
    title: clean(row.title, TITLE_MAX),
    quantity: Math.max(
      1,
      int(row.quantity === null ? null : String(row.quantity), 1),
    ),
    lineTotal:
      num(row.total_price === null ? null : String(row.total_price)) ?? 0,
    orderTotal: num(
      row.total_amount === null ? null : String(row.total_amount),
    ),
    // Omni records no eBay fee for most orders (0): treat 0 as unknown.
    fee: fee ? fee : null,
    profit: null,
    refund:
      num(row.refund_amount === null ? null : String(row.refund_amount)) ?? 0,
    shipCountry: clean(row.shipping_country, 2)?.toUpperCase() ?? null,
    shipState: clean(row.shipping_state, 40),
    buyerKey: buyerKey(sellerId, row.buyer_username),
    shippingService: clean(row.shipping_method, 60),
  };
}
