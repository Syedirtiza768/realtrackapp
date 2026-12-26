/**
 * publishApi — Typed frontend client for eBay multi-store publishing.
 */

import { authPost, authDelete, fetchWithAuth } from './authApi';

const BASE = '/api/channels/ebay';

/* ── Types ── */

export interface PublishResult {
  storeId: string;
  storeName: string;
  success: boolean;
  offerId?: string;
  listingId?: string;
  error?: string;
}

export interface DurableBulkPublishJob {
  jobId: string;
  status: string;
  targetCount: number;
  dailyLimit: number;
  dailyUsed: number;
  dailyRemaining: number;
  /** Listings that couldn't be resolved to a catalog product and were excluded from the job. */
  skipped: Array<{ listingId: string; reason: string }>;
}

export interface DurableBulkPublishTarget {
  id: string;
  catalogProductId: string;
  ebayAccountId: string;
  marketplaceId: string;
  storeId: string | null;
  storeName: string | null;
  status: 'pending' | 'processing' | 'success' | 'failed' | 'skipped';
  resultPayload: {
    sourceListingId?: string;
    offerId?: string;
    listingId?: string;
    /** Set on `skipped` targets: the item was already live on this store. */
    duplicateExistingListingId?: string;
    warnings?: string[];
  } | null;
  errorPayload: {
    message?: string;
    errors?: string[];
    /** `ebay_selling_limit`: the store's eBay account hit its monthly selling
     *  limit; the server stops sending that store's other listings. */
    reason?: 'ebay_selling_limit';
  } | null;
}

/* ── Endpoints ── */

/** Shipping / return / payment profile names picked in the Publish dialog. */
export interface PublishPolicyNames {
  requestedFulfillmentPolicyName?: string;
  requestedReturnPolicyName?: string;
  requestedPaymentPolicyName?: string;
}

/**
 * Every publish — one listing or many — goes through this durable job
 * (Phase 3 slice 4, 2026-12-20). The server publishes each store's own
 * marketplace version of the SKU (US / AU / DE) when it has one, and converts
 * the price to the store's currency otherwise.
 */
export function createDurableBulkPublishJob(
  listingIds: string[],
  storeIds: string[],
  idempotencyKey: string,
  organizationId: string,
  policies?: PublishPolicyNames,
  skipLive?: boolean,
): Promise<DurableBulkPublishJob> {
  return authPost('/api/ebay/listings/publish-bulk', {
    listingIds,
    storeIds,
    idempotencyKey,
    organizationId,
    ...policies,
    ...(skipLive ? { skipLive } : {}),
  });
}

/** One store's result of the pre-publish check. */
export interface ListingStoreCheck {
  storeId: string;
  marketplaceId: string | null;
  status: 'ready' | 'warnings' | 'blocked';
  errors: string[];
  warnings: string[];
  /** What the publish job would send to this store. */
  listing: {
    listingRecordId: string | null;
    title: string | null;
    price: number | null;
    currency: string | null;
    quantity: number | null;
    categoryId: string | null;
  } | null;
  /** Policies the listing would carry on this store (null = not known). */
  policies?: {
    shipping: string | null;
    return: string | null;
    payment: string | null;
  } | null;
}

/**
 * Check one listing for the chosen stores without publishing: the same
 * validation and listing build the publish job runs, nothing sent to eBay.
 */
export function checkListingForStores(
  listingId: string,
  storeIds: string[],
  organizationId: string,
  policies?: PublishPolicyNames,
): Promise<{ results: ListingStoreCheck[] }> {
  return authPost('/api/ebay/listings/check', {
    listingId,
    storeIds,
    organizationId,
    ...policies,
  });
}

export function fetchDurableBulkPublishTargets(
  jobId: string,
  organizationId: string,
): Promise<DurableBulkPublishTarget[]> {
  const query = `?organizationId=${encodeURIComponent(organizationId)}`;
  return fetchWithAuth(
    `/api/ebay/listing-jobs/${encodeURIComponent(jobId)}/targets${query}`,
  );
}

/**
 * Update price and quantity for existing eBay offers.
 */
export function updateOfferPriceQuantity(
  storeId: string,
  offers: Array<{ offerId: string; price: number; quantity: number; currency?: string }>,
): Promise<unknown> {
  return fetchWithAuth(`${BASE}/offers/price-quantity`, {
    method: 'PATCH',
    body: JSON.stringify({ storeId, offers }),
  });
}

/**
 * End/withdraw an eBay listing.
 */
export function endEbayListing(offerId: string, storeId: string): Promise<void> {
  return authDelete(`${BASE}/offers/${offerId}?storeId=${encodeURIComponent(storeId)}`);
}

/* ── Listing Generation ── */

const LISTING_BASE = '/api/listings';

export interface GenerateListingRequest {
  masterProductId: string;
  templateId?: string;
  storeId?: string;
  categoryName?: string;
}

export interface ListingGenerationResult {
  title: string;
  subtitle: string | null;
  description: string;
  itemSpecifics: Record<string, string>;
  bulletPoints: string[];
  searchTerms: string[];
  pricePositioning: {
    suggestedPrice: number | null;
    rationale: string | null;
  };
}

export interface GeneratedListingResponse {
  generation: ListingGenerationResult;
  product: { id: string; sku: string; title: string };
  appliedOverrides: {
    price: number;
    title: string;
    storeId?: string;
  } | null;
}

export interface GenerateAndPublishRequest extends GenerateListingRequest {
  storeIds: string[];
  publishImmediately?: boolean;
}

/**
 * Generate AI-optimized listing content for a master product.
 */
export function generateListing(req: GenerateListingRequest): Promise<GeneratedListingResponse> {
  return authPost(`${LISTING_BASE}/generate`, req);
}

/**
 * Batch generate listings for multiple products.
 */
export function generateListingBatch(
  items: GenerateListingRequest[],
): Promise<GeneratedListingResponse[]> {
  return authPost(`${LISTING_BASE}/generate-batch`, { items });
}

/**
 * Generate listing, create draft offers, and optionally publish.
 */
export function generateAndPublish(
  req: GenerateAndPublishRequest,
): Promise<{ generation: ListingGenerationResult; offers: unknown[]; publishResults?: PublishResult[] }> {
  return authPost(`${LISTING_BASE}/generate-publish`, req);
}
