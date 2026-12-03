import { fetchWithAuth } from '../../../lib/authApi';
import { withOrg } from '../batch/batchApi';

/** Client for /api/fashion/publish-studio (Fashion Publish Studio). */
export const STUDIO_API = '/api/fashion/publish-studio';

export type StudioCapabilities = {
  aiConfigured: boolean;
  canAutoPublish: boolean;
  /** May start a live run without the AI check (confirms authenticity). */
  canSkipAiLive?: boolean;
  maxSkus: number;
  maxPerRun: number;
  maxTargets?: number;
  model: string;
  promptVersion: string;
  approxUsdPerCheck: number;
};

/** One store + marketplace of a run; empty policy = store default. */
export type StudioTarget = {
  ebayAccountId: string;
  marketplaceId?: string;
  fulfillmentPolicyId?: string;
  paymentPolicyId?: string;
  returnPolicyId?: string;
  merchantLocationKey?: string;
};

export type PolicyChoice = { fulfillmentPolicyId?: string; paymentPolicyId?: string; returnPolicyId?: string; merchantLocationKey?: string };

/** Where items can be: an enabled eBay location of one of the Fashion stores (read live). */
export type StudioLocation = { key: string; name: string; city: string | null; country: string | null; enabled: boolean; accountIds: string[] };

export type StudioFlag =
  | 'duplicate_input' | 'not_found' | 'several_rows' | 'quarantined' | 'deleted' | 'rejected'
  | 'manual_hold' | 'no_photos' | 'in_active_run' | 'live_on_store';

export type ResolvedRow = {
  input: string;
  productId: string | null;
  sku: string | null;
  title: string | null;
  brand: string | null;
  price: string | null;
  quantity: number | null;
  status: string | null;
  photoCount: number;
  thumbnail: string | null;
  live: { listingId: string | null; offerId: string | null } | null;
  liveOn?: Array<{ ebayAccountId: string; marketplaceId: string; listingId: string | null; offerId: string | null }>;
  enrichedAt: string | null;
  enrichedModel: string | null;
  runnable: boolean;
  flags: StudioFlag[];
};

export type ResolveResult = {
  rows: ResolvedRow[];
  counts: Record<string, number> & { total: number; runnable: number };
  estimate: { newChecks: number; approxUsd: number; note: string };
};

export type SearchHit = {
  id: string;
  sku: string | null;
  title: string;
  brand: string | null;
  price: string | null;
  quantity: number | null;
  status: string;
  imageUrl: string | null;
  thumbUrl: string | null;
};

export type RecommendedFix = { field: string; from: string | null; to: string; label: string };

export type StudioIssue = {
  code: string;
  severity: 'info' | 'warn' | 'review' | 'block';
  message: string;
  field?: string;
  imageIndex?: number;
  autoFixed?: boolean;
  fix?: RecommendedFix | null;
};

export type StudioState =
  | 'UNPUBLISHED' | 'IMAGES_PROCESSING' | 'IMAGES_READY' | 'ENRICHING' | 'COMPLIANCE_CHECK'
  | 'NEEDS_REVIEW' | 'BLOCKED' | 'READY' | 'PUBLISHING' | 'PUBLISHED' | 'FAILED' | 'SKIPPED' | 'PAUSED';

/** What an update may send to a live listing; the rest keeps its live value. */
export const UPDATE_FIELDS = [
  { key: 'title', label: 'Title' },
  { key: 'description', label: 'Description' },
  { key: 'specifics', label: 'Item specifics and category' },
  { key: 'photos', label: 'Photos' },
  { key: 'price', label: 'Price' },
  { key: 'quantity', label: 'Quantity' },
] as const;
/** `policies` has no checkbox: what is picked for a store is sent. */
export type UpdateField = (typeof UPDATE_FIELDS)[number]['key'] | 'policies';
export const DEFAULT_UPDATE_FIELDS: UpdateField[] = ['title', 'description', 'specifics', 'photos'];

export type LiveChange = { field: UpdateField; label: string; from: string | null; to: string | null };

export type ReportRow = {
  productId: string;
  sku: string | null;
  title: string;
  brand: string | null;
  price: string | null;
  quantity: number | null;
  state: StudioState;
  ebayItemId: string | null;
  /** What the run did (check-only: would do) on the store. */
  action?: 'create' | 'update' | null;
  /** Update: before and after of every part that changes. */
  changes?: LiveChange[] | null;
  error: string | null;
  thumbnail: string | null;
  photos: Array<{ index: number; hash: string | null; thumb: string | null; excluded: { code: string; reason: string } | null }>;
  issues: StudioIssue[];
  enrichment: {
    id: string;
    title: string | null;
    confidence: string | null;
    verdict: string | null;
    citations: Array<{ url: string; title: string | null }>;
    appliedFields: string[];
    createdAt: string;
  } | null;
  hasLiveSnapshot: boolean;
  /** On manual hold (Studio and batch runs leave it out until released). */
  held?: boolean;
  /** Imported source measurements in one line (no unit), and the confirmed unit. */
  measurements?: string | null;
  measurementsUnit?: string | null;
  /** Issue codes a person fixed or accepted, waiting for the re-check. */
  resolvedCodes?: string[];
  /** A later Studio run checked this listing again; its issues belong there. */
  laterRun?: { batchId: string; state: StudioState; dryRun: boolean } | null;
  checkedLater?: boolean;
};

export type IssueGroupRow = IssueGroup['rows'][number];

export type IssueGroup = {
  code: string;
  severity: string;
  count: number;
  fixable: number;
  /** Rows a person already fixed or accepted (waiting for the re-check). */
  done?: number;
  rows: Array<{
    productId: string;
    sku: string | null;
    title: string;
    thumbnail: string | null;
    state: string;
    message: string;
    severity: string;
    fix: RecommendedFix | null;
    /** Every suggested fix of this code on the row (one per field). */
    fixes?: RecommendedFix[];
    field?: string | null;
    done?: boolean;
    held?: boolean;
    otherCodes?: string[];
    /** What the AI fixer said about this issue (since 2026-12-01). */
    ai?: AiFixNote | null;
  }>;
};

export type AiFixNote = {
  action: 'set' | 'accept' | 'none';
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  /** Written to the listing by the AI (live runs, high confidence). */
  applied: boolean;
};

export type RunStatus = 'queued' | 'running' | 'completed' | 'cancelled' | 'waiting';

export type RunGroupMember = {
  id: string;
  status: RunStatus;
  dryRun: boolean;
  ebayAccountId: string | null;
  storeName: string | null;
  marketplaceId: string | null;
  policyOverrides: PolicyChoice;
  requestedCount: number;
  counts: Partial<Record<StudioState, number>>;
};

export type RunReport = {
  group: RunGroupMember[];
  batch: {
    id: string;
    dryRun: boolean;
    status: RunStatus;
    ebayAccountId: string | null;
    storeName: string | null;
    marketplaceId: string | null;
    policyOverrides: PolicyChoice;
    runGroupId: string | null;
    nextBatchId: string | null;
    requestedCount: number;
    createdAt: string;
    completedAt: string | null;
    parentBatchId: string | null;
    updateLiveProductIds: string[];
    onExisting?: 'update' | 'skip';
    updateFields?: UpdateField[];
    skipAi?: boolean;
    aiFix?: boolean;
    aiFixRound?: number;
  };
  totals: Partial<Record<StudioState, number>>;
  rows: ReportRow[];
  groups: IssueGroup[];
};

export type RunSummary = {
  id: string;
  dryRun: boolean;
  status: string;
  ebayAccountId: string | null;
  storeName?: string | null;
  marketplaceId: string | null;
  createdAt: string;
  parentBatchId: string | null;
  skipAi?: boolean;
  runGroupId?: string | null;
  requestedProductIds?: string[];
  counts: Partial<Record<StudioState, number>>;
};

/** Where one listing stands on one store target across every batch (tracking). */
export type TrackStatus =
  | 'published' | 'in_progress' | 'needs_fix' | 'blocked' | 'failed'
  | 'paused' | 'skipped' | 'checked' | 'not_started';

export type TrackingReport = {
  root: { id: string; createdAt: string; dryRun: boolean; requestedCount: number };
  /** True while any run of the batch is still going. */
  live: boolean;
  totals: Array<{ ebayAccountId: string; storeName: string | null; marketplaceId: string | null; counts: Partial<Record<TrackStatus, number>> }>;
  rows: Array<{
    productId: string;
    sku: string | null;
    title: string;
    brand: string | null;
    price: string | null;
    held: boolean;
    thumbnail: string | null;
    openCodes: string[];
    quantity?: number | null;
    resolvedCodes?: string[];
    measurements?: string | null;
    measurementsUnit?: string | null;
    /** The listing's issues grouped like the run report (empty once published everywhere). */
    groups?: IssueGroup[];
    targets: Array<{
      ebayAccountId: string;
      marketplaceId: string | null;
      status: TrackStatus;
      updatePending: boolean;
      state: StudioState | null;
      ebayItemId: string | null;
      lastRunId: string | null;
      publishedRunId: string | null;
      at: string | null;
      error: string | null;
    }>;
    otherStores: Array<{ ebayAccountId: string; storeName: string | null; marketplaceId: string | null; ebayItemId: string }>;
  }>;
  runs: Array<{
    id: string;
    mode: string;
    createdAt: string;
    dryRun: boolean;
    status: string;
    ebayAccountId: string | null;
    marketplaceId: string | null;
    storeName: string | null;
    parentBatchId: string | null;
    skipAi?: boolean;
    counts: Partial<Record<StudioState, number>>;
  }>;
};

export const TRACK_LABEL: Record<TrackStatus, string> = {
  published: 'Published',
  in_progress: 'In progress',
  needs_fix: 'Needs fix',
  blocked: 'Blocked',
  failed: 'Failed',
  paused: 'Paused',
  skipped: 'Skipped (already live)',
  checked: 'Passed check, not published',
  not_started: 'Not started',
};

export const TRACK_TONE: Record<TrackStatus, string> = {
  published: 'bg-emerald-600 text-white',
  in_progress: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200',
  needs_fix: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  blocked: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
  failed: 'bg-red-600 text-white',
  paused: 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200',
  skipped: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  checked: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  not_started: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};

export type FixAction = 'apply' | 'accept' | 'hold' | 'release' | 'remove';

export const studioApi = {
  capabilities: (org?: string | null) => fetchWithAuth<StudioCapabilities>(withOrg(`${STUDIO_API}/capabilities`, org)),
  locations: (org?: string | null) =>
    fetchWithAuth<{ locations: StudioLocation[]; errors: Array<{ storeName: string; message: string }> }>(
      withOrg(`${STUDIO_API}/locations`, org),
    ),
  search: (q: string, org?: string | null) =>
    fetchWithAuth<SearchHit[]>(withOrg(`${STUDIO_API}/search?q=${encodeURIComponent(q)}`, org)),
  resolve: (body: { skus: string[]; targets: StudioTarget[]; organizationId?: string }) =>
    fetchWithAuth<ResolveResult>(`${STUDIO_API}/resolve`, { method: 'POST', body: JSON.stringify(body) }),
  start: (body: { catalogProductIds: string[]; targets: StudioTarget[]; dryRun: boolean; onExisting?: 'update' | 'skip'; updateFields?: UpdateField[]; aiFix?: boolean; skipAi?: boolean; confirmAuthenticity?: boolean; organizationId?: string }) =>
    fetchWithAuth<{ runGroupId: string; runs: Array<{ batchId: string; picked: number; notPicked: string[]; waiting: boolean; ebayAccountId: string; marketplaceId: string | null }>; picked: number; notPicked: string[] }>(
      `${STUDIO_API}/runs`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  runs: (org?: string | null) => fetchWithAuth<RunSummary[]>(withOrg(`${STUDIO_API}/runs`, org)),
  report: (id: string, org?: string | null) => fetchWithAuth<RunReport>(withOrg(`${STUDIO_API}/runs/${id}`, org)),
  fix: (id: string, body: { code: string; action: FixAction; items: Array<{ productId: string; field?: string; value?: string }>; organizationId?: string }) =>
    fetchWithAuth<{ applied: number; failed: number; results: Array<{ productId: string; ok: boolean; message: string }> }>(
      `${STUDIO_API}/runs/${id}/fixes`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  tracking: (id: string, org?: string | null) => fetchWithAuth<TrackingReport>(withOrg(`${STUDIO_API}/runs/${id}/tracking`, org)),
  recheck: (id: string, body: { productIds: string[]; dryRun?: boolean; aiFix?: boolean; skipAi?: boolean; confirmAuthenticity?: boolean; organizationId?: string }) =>
    fetchWithAuth<{ runs: Array<{ batchId: string; picked: number }>; picked: number; notPicked: string[] }>(
      `${STUDIO_API}/runs/${id}/recheck`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
};

/** Asked before every live run without the AI check; OK = authenticity confirmed. */
export const confirmSkipAi = (n: number, where: string) =>
  window.confirm(`Create or update ${n} listing(s) on ${where} without the AI check?

Nobody, and no AI, will check the photos, brand or authenticity in this run. Listings that pass the basic checks go live with no further approval.

Choose OK only if you confirm that these items are authentic and the listings are correct. Your name is saved with this confirmation.`);

export const STUDIO_STATE_LABEL: Record<StudioState, string> = {
  UNPUBLISHED: 'Queued',
  IMAGES_PROCESSING: 'Processing photos',
  IMAGES_READY: 'Photos ready',
  ENRICHING: 'AI check',
  COMPLIANCE_CHECK: 'Checking',
  NEEDS_REVIEW: 'Needs fix',
  BLOCKED: 'Blocked',
  READY: 'Ready',
  PUBLISHING: 'Publishing',
  PUBLISHED: 'Published',
  FAILED: 'Failed',
  SKIPPED: 'Skipped (live)',
  PAUSED: 'Paused',
};

export const STUDIO_STATE_TONE: Record<StudioState, string> = {
  UNPUBLISHED: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  IMAGES_PROCESSING: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  IMAGES_READY: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  ENRICHING: 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200',
  COMPLIANCE_CHECK: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  NEEDS_REVIEW: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  BLOCKED: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
  READY: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  PUBLISHING: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200',
  PUBLISHED: 'bg-emerald-600 text-white',
  FAILED: 'bg-red-600 text-white',
  SKIPPED: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  PAUSED: 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200',
};

export const FLAG_LABEL: Record<StudioFlag, string> = {
  duplicate_input: 'Duplicate in list',
  not_found: 'Not in catalogue',
  several_rows: 'Several catalogue rows',
  quarantined: 'Quarantined',
  deleted: 'Deleted',
  rejected: 'Rejected',
  manual_hold: 'On manual hold',
  no_photos: 'No photos',
  in_active_run: 'In another run',
  live_on_store: 'Live on this store',
};

/** Plain-language names for issue codes in the grouped report. */
export const ISSUE_LABEL: Record<string, string> = {
  SIZE_NOT_ALLOWED: 'Size not on eBay’s list',
  SIZE_TYPE_MISMATCH: 'Size Type does not pair with Size',
  MISSING_REQUIRED_ASPECT: 'Required item specific missing',
  ASPECT_VALUE_NOT_ALLOWED: 'Item specific value not allowed',
  ASPECT_DIFFERS: 'Item specific differs from AI reading',
  BRAND_LABEL_MISMATCH: 'Brand differs from the label',
  BRAND_MISSING: 'Brand missing',
  BRAND_TITLE_MISMATCH: 'Title names another brand',
  BRAND_COLLAB_CHECK: 'Collaboration to confirm',
  KEYWORD_SPAM: 'Several brands in the title',
  DEPARTMENT_MISMATCH: 'Department mismatch',
  CATEGORY_MISMATCH: 'Category mismatch',
  CONDITION_WORDING: 'Condition wording',
  STOCK_OR_MODEL_LEAD_PHOTO: 'Stock or model photos only',
  BRANDED_CARD_PHOTO: 'Store graphics in photos',
  PLACEHOLDER_ONLY: 'Placeholder photos only',
  TOO_FEW_PHOTOS: 'Too few photos',
  MEASUREMENT_UNIT_UNCLEAR: 'Measurement unit unclear',
  MEASUREMENT_UNITS: 'Measurement units to confirm',
  COUNTERFEIT_SIGNAL: 'Counterfeit signs',
  AUTHENTICITY_RISK: 'Authenticity risk',
  LOGO_BRAND_MISMATCH: 'Logo does not match brand',
  WRONG_ITEM_IN_PHOTOS: 'Wrong item in photos',
  CONTENT_RISK: 'Content risk',
  LOW_CONFIDENCE: 'Low AI confidence',
  AI_BLOCKED: 'AI says do not list',
  AI_FIXABLE: 'AI reported issues',
  AI_CHECK_FAILED: 'AI check failed',
  AI_BILLING: 'AI billing / credit',
  AI_SKIPPED: 'AI check skipped',
  PRICE_MISSING: 'No price',
  QUANTITY_ZERO: 'Quantity 0',
  LIVE_NOT_LINKED: 'Live, but not safe to update',
  LIVE_VARIATION: 'Live listing has several sizes or colours',
  LIVE_CURRENCY: 'Live price is in another currency',
  LIVE_CHECK_FAILED: 'eBay live check failed',
  LIVE_SNAPSHOT_FAILED: 'Could not back up live listing',
  LIVE_PRICE_DIFFERS: 'Update would change the live price',
  STORE_OVERRIDE_TEXT: 'Store has its own title/description',
  NO_USABLE_IMAGES: 'No usable photos',
  POLICY_MISSING: 'Store policy missing',
  RETURN_POLICY: 'Return policy',
  MERCHANT_LOCATION: 'Item location',
  CONDITION_MISSING: 'Condition missing',
  LISTING_BUILD: 'Listing build error',
  OTHER: 'Other',
};

export const issueLabel = (code: string) => ISSUE_LABEL[code] ?? code.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
