/**
 * Shared eBay API type definitions.
 *
 * These types map to eBay REST API payloads for the
 * Inventory, Taxonomy, Fulfillment, Browse, and Commerce APIs.
 * Only used internally — never exposed to frontend.
 */

// ════════════════════════════════════════════
//  Inventory API types
// ════════════════════════════════════════════

export interface EbayInventoryItem {
  /** SKU is set in URL path for PUT; present in response from GET */
  sku?: string;
  locale?: string;
  product: {
    title: string;
    description?: string;
    imageUrls?: string[];
    aspects?: Record<string, string[]>; // e.g. { "Brand": ["TRW"], "Type": ["Brake Pad"] }
    brand?: string;
    mpn?: string;
    upc?: string[];
    ean?: string[];
    epid?: string;
  };
  condition: EbayConditionEnum;
  conditionDescription?: string;
  availability: {
    shipToLocationAvailability: {
      quantity: number;
    };
  };
  packageWeightAndSize?: {
    weight?: { value: number; unit: 'POUND' | 'KILOGRAM' | 'OUNCE' | 'GRAM' };
    dimensions?: {
      length: { value: number; unit: 'INCH' | 'CENTIMETER' };
      width: { value: number; unit: 'INCH' | 'CENTIMETER' };
      height: { value: number; unit: 'INCH' | 'CENTIMETER' };
    };
  };
}

export interface EbayInventoryItemGroup {
  inventoryItemGroupKey?: string;
  variantSKUs: string[];
  title: string;
  description: string;
  imageUrls?: string[];
  variesBy: {
    specifications: Array<{ name: string; values: string[] }>;
    aspectsImageVariesBy?: string;
  };
}
export type EbayConditionEnum =
  | 'NEW'
  | 'LIKE_NEW'
  | 'NEW_OTHER'
  | 'NEW_WITH_DEFECTS'
  | 'MANUFACTURER_REFURBISHED'
  | 'CERTIFIED_REFURBISHED'
  | 'EXCELLENT_REFURBISHED'
  | 'VERY_GOOD_REFURBISHED'
  | 'GOOD_REFURBISHED'
  | 'SELLER_REFURBISHED'
  | 'USED_EXCELLENT'
  | 'USED_VERY_GOOD'
  | 'USED_GOOD'
  | 'USED_ACCEPTABLE'
  | 'FOR_PARTS_OR_NOT_WORKING';

export interface EbayInventoryItemPage {
  href?: string;
  limit: number;
  next?: string;
  offset: number;
  prev?: string;
  size: number;
  total: number;
  inventoryItems: EbayInventoryItem[];
}

export interface EbayOffer {
  offerId?: string;
  sku: string;
  /** Inventory API MarketplaceEnum (e.g. EBAY_MOTORS, not EBAY_MOTORS_US). */
  marketplaceId: string;
  /** Present on published offers returned from Inventory API */
  listingId?: string;
  /** eBay's GetOffer response nests listing metadata under `listing`. */
  listing?: {
    listingId?: string;
    listingStatus?: string;
  };
  status?: string;
  format: 'FIXED_PRICE' | 'AUCTION';
  listingDescription?: string;
  availableQuantity?: number;
  categoryId: string;
  merchantLocationKey?: string;
  pricingSummary: {
    price: { value: string; currency: string };
    minimumAdvertisedPrice?: { value: string; currency: string };
  };
  listingPolicies?: {
    fulfillmentPolicyId?: string;
    paymentPolicyId?: string;
    returnPolicyId?: string;
  };
  tax?: {
    applyTax: boolean;
  };
  /** Listing duration (e.g. 'GTC' for Good 'Til Cancelled) */
  listingDuration?: string;
  /** Whether eBay catalog product details should be copied into the listing. */
  includeCatalogProductDetails?: boolean;
  /** eBay-format vehicle compatibility */
  compatibility?: EbayCompatibilityPayload;
}

export interface EbayCompatibilityPayload {
  compatibleProducts: EbayCompatibleProduct[];
}

export interface EbayCompatibleProduct {
  compatibilityProperties: Array<{
    name: string; // 'Make' | 'Model' | 'Year' | 'Trim' | 'Engine'
    value: string;
  }>;
  notes?: string;
}

export interface EbayOfferResponse {
  offerId: string;
  sku: string;
  marketplaceId: string;
  format: string;
  listingId?: string;
}

export interface EbayPublishResponse {
  listingId: string;
  warnings?: EbayError[];
}

export interface EbayPriceQuantityUpdate {
  offers: Array<{
    offerId: string;
    availableQuantity?: number;
    price?: { value: string; currency: string };
  }>;
}

export interface EbayBulkResponse {
  responses: Array<{
    statusCode: number;
    offerId?: string;
    sku?: string;
    listingId?: string;
    errors?: EbayError[];
    warnings?: EbayError[];
  }>;
}

export interface EbayLocation {
  merchantLocationKey: string;
  location: {
    address: {
      addressLine1?: string;
      city?: string;
      stateOrProvince?: string;
      postalCode?: string;
      country: string;
    };
  };
  locationTypes: string[];
  name?: string;
  merchantLocationStatus: 'ENABLED' | 'DISABLED';
}

// ════════════════════════════════════════════
//  Taxonomy API types
// ════════════════════════════════════════════

export interface EbayCategoryTree {
  categoryTreeId: string;
  categoryTreeVersion: string;
  rootCategoryNode: EbayCategoryNode;
}

export interface EbayCategoryNode {
  category: {
    categoryId: string;
    categoryName: string;
  };
  categoryTreeNodeLevel: number;
  leafCategoryTreeNode: boolean;
  childCategoryTreeNodes?: EbayCategoryNode[];
}

export interface EbayCategorySubtree {
  categoryId: string;
  categoryName: string;
  categorySubtreeNode: EbayCategoryNode;
}

export interface EbayCategorySuggestion {
  category: {
    categoryId: string;
    categoryName: string;
  };
  categoryTreeNodeAncestors: Array<{
    categoryId: string;
    categoryName: string;
  }>;
  categoryTreeNodeLevel: number;
  relevancy: string;
}

export interface EbayAspect {
  localizedAspectName: string;
  aspectConstraint: {
    aspectDataType: string;
    aspectMode: 'FREE_TEXT' | 'SELECTION_ONLY';
    aspectRequired: boolean;
    aspectUsage: 'RECOMMENDED' | 'OPTIONAL';
    /** SINGLE aspects take exactly one value on a listing. */
    itemToAspectCardinality?: 'SINGLE' | 'MULTI';
  };
  aspectValues?: Array<{
    localizedValue: string;
    valueConstraints?: Array<{
      applicableForLocalizedAspectName: string;
      applicableForLocalizedAspectValues: string[];
    }>;
  }>;
}

export interface EbayCompatibilityProperty {
  propertyName: string; // 'Make' | 'Model' | 'Year' | 'Trim' | 'Engine'
  localizedPropertyName: string;
}

export interface EbayCompatibilityValue {
  value: string;
  displayName?: string;
}

// ════════════════════════════════════════════
//  Fulfillment API types
// ════════════════════════════════════════════

export interface EbayOrderPage {
  href?: string;
  limit: number;
  next?: string;
  offset: number;
  prev?: string;
  total: number;
  orders: EbayOrder[];
}

export interface EbayOrder {
  orderId: string;
  legacyOrderId?: string;
  creationDate: string;
  lastModifiedDate: string;
  orderFulfillmentStatus: string;
  orderPaymentStatus: string;
  /** Present when a cancellation was requested or completed. */
  cancelStatus?: {
    cancelState?: string;
    /** Filled by getOrder only, not by getOrders. */
    cancelRequests?: Array<{
      cancelRequestId?: string;
      cancelInitiator?: string;
      cancelReason?: string;
      cancelRequestedDate?: string;
      cancelRequestState?: string;
    }>;
  };
  buyer: {
    username: string;
  };
  buyerCheckoutNotes?: string;
  paymentSummary?: {
    totalDueSeller?: { value: string; currency: string };
    refunds?: EbayOrderRefund[];
    payments?: Array<{ paymentDate?: string; paymentStatus?: string }>;
  };
  totalMarketplaceFee?: { value: string; currency: string };
  pricingSummary: {
    total: { value: string; currency: string };
    subtotal?: { value: string; currency: string };
    deliveryCost?: { value: string; currency: string };
  };
  lineItems: EbayLineItem[];
  fulfillmentStartInstructions?: Array<{
    shippingStep?: {
      shipTo?: Record<string, unknown>;
      /** Orders through eBay's shipping centre: has to be on the label. */
      shipToReferenceId?: string;
      shippingCarrierCode?: string;
      shippingServiceCode?: string;
    };
  }>;
}

export interface EbayOrderRefund {
  refundId?: string;
  refundDate?: string;
  refundStatus?: string;
  amount?: { value: string; currency: string };
}

export interface EbayLineItem {
  lineItemId: string;
  legacyItemId?: string;
  sku?: string;
  title: string;
  quantity: number;
  lineItemCost: { value: string; currency: string };
  deliveryCost?: { value: string; currency: string };
  lineItemFulfillmentStatus?: string;
  lineItemFulfillmentInstructions?: { shipByDate?: string };
  refunds?: EbayOrderRefund[];
}

export interface EbayFulfillment {
  fulfillmentId: string;
  shipmentTrackingNumber: string;
  shippingCarrierCode: string;
  shippedDate: string;
  lineItems: Array<{
    lineItemId: string;
    quantity: number;
  }>;
}

export interface EbayShippingFulfillmentRequest {
  lineItems: Array<{ lineItemId: string; quantity: number }>;
  /** Carrier and tracking number go together: both or neither. */
  shippingCarrierCode?: string;
  trackingNumber?: string;
  /** Now, when left out. */
  shippedDate?: string;
}

// ════════════════════════════════════════════
//  Browse API types
// ════════════════════════════════════════════

export interface EbaySearchResult {
  href?: string;
  total: number;
  next?: string;
  offset: number;
  limit: number;
  itemSummaries?: EbayItemSummary[];
  /** With the ASPECT_REFINEMENTS field group. */
  refinement?: EbayRefinement;
}

export interface EbayRefinement {
  aspectDistributions?: Array<{
    localizedAspectName: string;
    aspectValueDistributions?: Array<{ localizedAspectValue: string; matchCount: number }>;
  }>;
}

export interface EbayItemSummary {
  itemId: string;
  title: string;
  price: { value: string; currency: string };
  condition: string;
  conditionId: string;
  itemWebUrl: string;
  seller: {
    username: string;
    feedbackPercentage: string;
    feedbackScore: number;
  };
  shippingOptions?: Array<{
    shippingCost?: { value: string; currency: string };
    type: string;
  }>;
  image?: { imageUrl: string };
  categories?: Array<{ categoryId: string; categoryName: string }>;
  /** With the EXTENDED field group. */
  shortDescription?: string;
}

export interface EbayItem extends EbayItemSummary {
  description: string;
  shortDescription?: string;
  brand?: string;
  mpn?: string;
  gtin?: string;
  epid?: string;
  localizedAspects?: Array<{
    name: string;
    value: string;
  }>;
  additionalImages?: Array<{ imageUrl: string }>;
  compatibleProducts?: EbayCompatibleProduct[];
  quantityLimitPerBuyer?: number;
  estimatedAvailabilities?: Array<{
    estimatedAvailableQuantity: number;
    estimatedSoldQuantity: number;
  }>;
}

/** Result of searching eBay for listings by brand + MPN. */
export interface EbayCatalogLookupResult {
  found: boolean;
  items: Array<{
    itemId: string;
    title: string;
    itemWebUrl?: string | null;
    brand: string | null;
    mpn: string | null;
    epid: string | null;
    categoryId: string | null;
    categoryName: string | null;
    aspects: Record<string, string[]>;
    /** Year/Make/Model extracted from item aspects if present */
    fitmentHints: Array<{
      year?: string;
      make?: string;
      model?: string;
    }>;
  }>;
}

// ════════════════════════════════════════════
//  Common types
// ════════════════════════════════════════════

export interface EbayError {
  errorId: number;
  domain: string;
  subdomain?: string;
  category: string;
  message: string;
  longMessage?: string;
  parameters?: Array<{ name: string; value: string }>;
}

export interface EbayApiConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  sandbox: boolean;
  baseUrl: string;
  authUrl: string;
}
