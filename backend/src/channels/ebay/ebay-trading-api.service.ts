import { Injectable, Logger } from '@nestjs/common';
import axios, { type AxiosInstance } from 'axios';
import { EbayAuthService } from './ebay-auth.service.js';
import {
  parsePictureUrls,
  parseTradingGetItemResponse,
  type TradingItemDetails,
} from './ebay-trading-get-item.util.js';
import type { EbayCompatibilityPayload } from './ebay-api.types.js';
import { toCoreCompatibilityPayload } from '../../fitment/fitment-mvl.util.js';

export interface TradingSellerListItem {
  itemId: string;
  title: string;
  sku: string | null;
  quantityAvailable: number;
  quantitySold: number;
  price: number | null;
  currency: string;
  listingStatus: string;
  listingFormat: string;
  condition: string | null;
  categoryId: string | null;
  /** First gallery/thumbnail URL (legacy). Prefer imageUrls. */
  imageUrl: string | null;
  /** Full gallery when PictureURL[] is present in the Trading XML. */
  imageUrls: string[];
  viewCount: number | null;
  watchCount: number | null;
  startTime: string | null;
  endTime: string | null;
  listingUrl: string | null;
  /** The eBay site the listing is on, as eBay names it (eBayMotors, UK, …). */
  site: string | null;
}

export interface TradingFixedPriceItemInput {
  title: string;
  description: string;
  categoryId: string;
  conditionId: number;
  quantity: number;
  price: number;
  currency: string;
  sku: string;
  imageUrls: string[];
  itemSpecifics?: Record<string, string[]>;
  compatibility?: EbayCompatibilityPayload | null;
  listingDuration?: string;
  location?: string | null;
  country?: string | null;
  postalCode?: string | null;
  conditionDescription?: string | null;
  paymentProfileId?: string | null;
  shippingProfileId?: string | null;
  returnProfileId?: string | null;
  immediatePayRequired?: boolean | null;
  bestOfferEnabled?: boolean | null;
}

export interface TradingBatchAddResult {
  messageId: string;
  success: boolean;
  itemId?: string;
  errorCode?: string;
  error?: string;
}

export interface TradingFixedPriceRevisionInput {
  /** Business policies (SellerProfiles); eBay takes the three together. */
  shippingProfileId?: string;
  paymentProfileId?: string;
  returnProfileId?: string;
  title?: string;
  description?: string;
  categoryId?: string;
  quantity?: number;
  price?: number;
  currency?: string;
  imageUrls?: string[];
  itemSpecifics?: Record<string, string[]>;
  compatibility?: EbayCompatibilityPayload | null;
}

const MARKETPLACE_SITE_ID: Record<string, number> = {
  EBAY_US: 0,
  EBAY_MOTORS_US: 100,
  EBAY_GB: 3,
  EBAY_DE: 77,
  EBAY_AU: 15,
  EBAY_CA: 2,
  EBAY_FR: 71,
  EBAY_IT: 101,
  EBAY_ES: 186,
};

function tagValue(block: string, tag: string): string | null {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  const raw = m?.[1]?.trim() ?? null;
  if (!raw) return null;
  return raw.replace(/^<!\[CDATA\[|\]\]>$/g, '');
}

/**
 * eBay reports policy blocks (e.g. "Overseas Warehouse Block", "account is
 * limited") as a generic error 240 and puts the real reason in the first
 * ErrorParameters value, as HTML. Surface it so operators don't see only
 * "title and/or description may contain improper words".
 */
function decodeXmlEntities(value: string | null): string | null {
  if (value == null) return null;
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function tradingPolicyReason(xml: string): string | null {
  const parameters = xml.match(
    /<ErrorParameters\b[^>]*>([\s\S]*?)<\/ErrorParameters>/i,
  )?.[1];
  const raw = parameters ? tagValue(parameters, 'Value') : null;
  if (!raw) return null;
  const text = raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&apos;/g, "'")
    .replace(/<[^>]*>/g, ' ')
    .replace(/\{e\d+-\d+x\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text || null;
}

function tradingFailureMessage(xml: string, fallback: string): string {
  const details = [
    tagValue(xml, 'LongMessage'),
    tagValue(xml, 'Message'),
    tagValue(xml, 'ShortMessage'),
  ].filter((value): value is string => Boolean(value));
  if (tagValue(xml, 'ErrorCode') === '240') {
    const reason = tradingPolicyReason(xml);
    if (reason) details.unshift(`eBay policy block: ${reason}`);
  }
  return [...new Set(details)].join(' — ') || fallback;
}

function fixedPriceRevisionFields(
  input: TradingFixedPriceRevisionInput,
): string[] {
  const fields: string[] = [];
  if (input.title != null) {
    fields.push(`    <Title>${xmlText(input.title)}</Title>`);
  }
  if (input.description != null) {
    fields.push(`    <Description>${xmlText(input.description)}</Description>`);
  }
  if (input.categoryId != null) {
    fields.push(
      `    <PrimaryCategory><CategoryID>${xmlText(input.categoryId)}</CategoryID></PrimaryCategory>`,
    );
  }
  if (input.quantity != null) {
    fields.push(
      `    <Quantity>${Math.max(0, Math.trunc(input.quantity))}</Quantity>`,
    );
  }
  if (input.price != null) {
    fields.push(
      `    <StartPrice currencyID="${xmlText(input.currency ?? 'USD')}">${input.price.toFixed(2)}</StartPrice>`,
    );
  }
  if (input.imageUrls != null) {
    const pictures = input.imageUrls
      .map((url) => `      <PictureURL>${xmlText(url)}</PictureURL>`)
      .join('\n');
    fields.push(`    <PictureDetails>\n${pictures}\n    </PictureDetails>`);
  }
  if (input.itemSpecifics != null) {
    const specifics = itemSpecificsXml(input.itemSpecifics).replace(
      /^ {2}/gm,
      '    ',
    );
    fields.push(specifics);
  }
  return fields;
}

function buildFixedPriceListingRequest(
  callName: 'ReviseFixedPriceItem' | 'RelistFixedPriceItem',
  itemId: string,
  input: TradingFixedPriceRevisionInput,
): string {
  const fields = fixedPriceRevisionFields(input);
  return `<?xml version="1.0" encoding="utf-8"?>
<${callName}Request xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <Item>
    <ItemID>${xmlText(itemId)}</ItemID>
${fields.join('\n')}
  </Item>
</${callName}Request>`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function xmlText(value: string): string {
  return escapeXml(value);
}

function sellerProfilesXml(
  input: Pick<
    TradingFixedPriceItemInput,
    'paymentProfileId' | 'shippingProfileId' | 'returnProfileId'
  >,
): string {
  const profiles = [
    input.paymentProfileId
      ? `    <SellerPaymentProfile><PaymentProfileID>${xmlText(input.paymentProfileId)}</PaymentProfileID></SellerPaymentProfile>`
      : '',
    input.shippingProfileId
      ? `    <SellerShippingProfile><ShippingProfileID>${xmlText(input.shippingProfileId)}</ShippingProfileID></SellerShippingProfile>`
      : '',
    input.returnProfileId
      ? `    <SellerReturnProfile><ReturnProfileID>${xmlText(input.returnProfileId)}</ReturnProfileID></SellerReturnProfile>`
      : '',
  ].filter(Boolean);
  return profiles.length ? `  <SellerProfiles>\n${profiles.join('\n')}\n  </SellerProfiles>` : '';
}

function itemSpecificsXml(aspects: Record<string, string[]> | undefined): string {
  const rows = Object.entries(aspects ?? {}).flatMap(([name, values]) =>
    (values ?? []).map(
      (value) =>
        `    <NameValueList><Name>${xmlText(name)}</Name><Value>${xmlText(String(value))}</Value></NameValueList>`,
    ),
  );
  return rows.length ? `  <ItemSpecifics>\n${rows.join('\n')}\n  </ItemSpecifics>` : '';
}

function compatibilityXml(payload: EbayCompatibilityPayload | null | undefined): string {
  const rows = (payload?.compatibleProducts ?? []).map((row) => {
    const properties = row.compatibilityProperties
      .map(
        (property) =>
          `      <NameValueList><Name>${xmlText(property.name)}</Name><Value>${xmlText(property.value)}</Value></NameValueList>`,
      )
      .join('\n');
    const notes = row.notes
      ? `\n      <CompatibilityNotes>${xmlText(row.notes)}</CompatibilityNotes>`
      : '';
    return `    <Compatibility>\n${properties}${notes}\n    </Compatibility>`;
  });
  return rows.length
    ? `  <ItemCompatibilityList>\n${rows.join('\n')}\n  </ItemCompatibilityList>`
    : '';
}

function isInvalidCompatibilityResponse(xml: string): boolean {
  return (
    /<ErrorCode>\s*21917122\s*<\/ErrorCode>/i.test(xml) ||
    /all compatibilities are invalid/i.test(xml)
  );
}

function validateFixedPriceItemInput(input: TradingFixedPriceItemInput): void {
  const categoryId = String(input.categoryId ?? '').trim();
  if (!/^\d{1,10}$/.test(categoryId)) {
    throw new Error(
      'eBay primary category ID is missing or invalid. Select a valid eBay category before publishing.',
    );
  }
  if (!input.imageUrls.length) {
    throw new Error('Trading API listing requires at least one image URL');
  }
  if (!input.sku?.trim()) throw new Error('Trading API listing requires a SKU');
  if (!input.title?.trim()) throw new Error('Trading API listing requires a title');
  if (!input.description?.trim()) {
    throw new Error('Trading API listing requires a description');
  }
  if (!Number.isFinite(input.price) || input.price <= 0) {
    throw new Error('Trading API listing requires a positive price');
  }
  if (!Number.isFinite(input.quantity) || input.quantity < 1) {
    throw new Error('Trading API listing requires an available quantity');
  }
}

function fixedPriceItemXml(
  input: TradingFixedPriceItemInput,
  includeCompatibility: boolean,
  includeInventoryTrackingMethod = true,
): string {
  validateFixedPriceItemInput(input);
  if (
    !input.paymentProfileId ||
    !input.shippingProfileId ||
    !input.returnProfileId
  ) {
    throw new Error(
      'Trading API listing requires payment, shipping, and return business policy IDs',
    );
  }
  const coreCompatibility = toCoreCompatibilityPayload(input.compatibility);
  const pictures = input.imageUrls
    .map((url) => `      <PictureURL>${xmlText(url)}</PictureURL>`)
    .join('\n');
  const profiles = sellerProfilesXml(input);
  const specifics = itemSpecificsXml(input.itemSpecifics);
  const immediatePay =
    input.immediatePayRequired == null
      ? ''
      : `    <AutoPay>${input.immediatePayRequired ? 'true' : 'false'}</AutoPay>`;
  const bestOffer =
    input.bestOfferEnabled == null
      ? ''
      : `    <BestOfferDetails><BestOfferEnabled>${input.bestOfferEnabled ? 'true' : 'false'}</BestOfferEnabled></BestOfferDetails>`;
  const inventoryTrackingMethod = includeInventoryTrackingMethod
    ? '    <InventoryTrackingMethod>ItemID</InventoryTrackingMethod>'
    : '';

  return `<Item>
    <Title>${xmlText(input.title)}</Title>
    <Description>${xmlText(input.description)}</Description>
    <PrimaryCategory><CategoryID>${xmlText(input.categoryId.trim())}</CategoryID></PrimaryCategory>
    <ConditionID>${input.conditionId}</ConditionID>
    ${input.conditionDescription ? `<ConditionDescription>${xmlText(input.conditionDescription)}</ConditionDescription>` : ''}
    <Quantity>${Math.max(1, Math.trunc(input.quantity))}</Quantity>
    <Currency>${xmlText(input.currency)}</Currency>
    <StartPrice currencyID="${xmlText(input.currency)}">${input.price.toFixed(2)}</StartPrice>
    <ListingDuration>${xmlText(input.listingDuration ?? 'GTC')}</ListingDuration>
    <ListingType>FixedPriceItem</ListingType>
    <SKU>${xmlText(input.sku)}</SKU>
    <!-- Keep the seller SKU as an editable custom label; ItemID tracking is the default. -->
${inventoryTrackingMethod ? `${inventoryTrackingMethod}\n` : ''}${immediatePay ? `${immediatePay}\n` : ''}${bestOffer ? `${bestOffer}\n` : ''}    ${input.location ? `<Location>${xmlText(input.location)}</Location>` : ''}
    ${input.country ? `<Country>${xmlText(input.country)}</Country>` : ''}
    ${input.postalCode ? `<PostalCode>${xmlText(input.postalCode)}</PostalCode>` : ''}
    <PictureDetails>
${pictures}
    </PictureDetails>
${specifics}
${includeCompatibility ? compatibilityXml(coreCompatibility) : ''}
${profiles}
  </Item>`;
}

function parseActiveListItems(xml: string): TradingSellerListItem[] {
  const section = xml.match(/<ActiveList>[\s\S]*?<\/ActiveList>/i)?.[0];
  if (!section) return [];
  return parseItems(section);
}

function parseItems(xml: string): TradingSellerListItem[] {
  const items: TradingSellerListItem[] = [];
  const blocks = xml.match(/<Item>[\s\S]*?<\/Item>/gi) ?? [];
  for (const block of blocks) {
    const itemId = tagValue(block, 'ItemID');
    const title = decodeXmlEntities(tagValue(block, 'Title'));
    if (!itemId || !title) continue;

    const sku = decodeXmlEntities(tagValue(block, 'SKU'));
    const qty = Number(tagValue(block, 'Quantity') ?? '0');
    const sold = Number(tagValue(block, 'QuantitySold') ?? '0');
    const priceStr =
      tagValue(block, 'CurrentPrice') ??
      tagValue(block, 'BuyItNowPrice') ??
      tagValue(block, 'StartPrice');
    const currency =
      block.match(/currencyID="([^"]+)"/i)?.[1] ??
      block.match(/<CurrentPrice currencyID="([^"]+)"/i)?.[1] ??
      'USD';
    const listingType = tagValue(block, 'ListingType') ?? 'FixedPriceItem';
    const listingStatus = tagValue(block, 'ListingStatus') ?? 'Active';
    const condition = tagValue(block, 'ConditionDisplayName');
    const categoryId = tagValue(block, 'PrimaryCategoryID');
    const imageUrls = parsePictureUrls(block);
    const galleryUrl = imageUrls[0] ?? tagValue(block, 'GalleryURL');
    const viewCount = Number(tagValue(block, 'HitCount') ?? '');
    const watchCount = Number(tagValue(block, 'WatchCount') ?? '');
    const startTime = tagValue(block, 'StartTime');
    const endTime = tagValue(block, 'EndTime');
    const viewItemUrl = tagValue(block, 'ViewItemURL');

    items.push({
      itemId,
      title,
      sku,
      quantityAvailable: Math.max(0, qty - sold),
      quantitySold: sold,
      price: priceStr ? Number(priceStr) : null,
      currency,
      listingStatus,
      listingFormat: listingType.toLowerCase().includes('auction')
        ? 'auction'
        : 'fixed_price',
      condition,
      categoryId,
      imageUrl: galleryUrl,
      imageUrls,
      viewCount: Number.isFinite(viewCount) ? viewCount : null,
      watchCount: Number.isFinite(watchCount) ? watchCount : null,
      startTime,
      endTime,
      listingUrl: viewItemUrl,
      site: tagValue(block, 'Site'),
    });
  }
  return detachStrings(items);
}

/**
 * Copy parsed values into fresh strings. Regex captures are V8 "sliced"
 * strings that keep the whole response XML alive; GetSellerList pages with
 * DetailLevel=ReturnAll carry descriptions (several MB each). A full sync of
 * a ~120k-listing store kept ~600 pages reachable and ran the backend out of
 * its 1.25 GB heap (Blackline, 2026-12-10).
 */
export function detachStrings<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * eBay Trading API client (XML) — GetSellerList fallback for legacy/active listings
 * not surfaced via Inventory API offers.
 */
@Injectable()
export class EbayTradingApiService {
  /** GetMyeBaySelling ActiveList never returns more than about this many items. */
  static readonly ACTIVE_LIST_CAP = 25_000;
  private readonly logger = new Logger(EbayTradingApiService.name);
  private readonly http: AxiosInstance;

  constructor(private readonly auth: EbayAuthService) {
    const config = this.auth.getApiConfig();
    this.http = axios.create({
      baseURL: config.baseUrl.replace('/buy', '').replace(/\/$/, ''),
      timeout: 60_000,
    });
  }

  private tradingUrl(): string {
    const config = this.auth.getApiConfig();
    return `${config.baseUrl}/ws/api.dll`;
  }

  private resolveSiteId(marketplaceId?: string | null): number {
    if (!marketplaceId) return 0;
    return MARKETPLACE_SITE_ID[marketplaceId] ?? 0;
  }

  private formatTradingDate(date: Date): string {
    return date.toISOString().replace(/\.\d{3}Z$/, '.000Z');
  }

  private async postTradingRequest(
    storeId: string,
    callName: string,
    body: string,
    marketplaceId?: string | null,
  ): Promise<string> {
    const token = await this.auth.getAccessToken(storeId);
    const siteId = this.resolveSiteId(marketplaceId);

    const { data } = await this.http.post<string>(this.tradingUrl(), body, {
      headers: {
        'Content-Type': 'text/xml',
        'X-EBAY-API-COMPATIBILITY-LEVEL': '967',
        'X-EBAY-API-DEV-NAME': '',
        'X-EBAY-API-APP-NAME': '',
        'X-EBAY-API-CERT-NAME': '',
        'X-EBAY-API-CALL-NAME': callName,
        'X-EBAY-API-SITEID': String(siteId),
        'X-EBAY-API-IAF-TOKEN': token,
      },
      responseType: 'text',
      transformResponse: [(r) => r],
    });

    return String(data);
  }

  /**
   * Any other Trading call (buyer messages, best offers, feedback). The caller
   * builds the inside of the request and reads the answer; see
   * ebay-trading-desk.util.ts.
   */
  async call(
    storeId: string,
    callName: string,
    innerXml: string,
    marketplaceId?: string | null,
  ): Promise<string> {
    if (!/^[A-Za-z]{3,60}$/.test(callName))
      throw new Error('Unknown Trading call');
    const body = `<?xml version="1.0" encoding="utf-8"?>
<${callName}Request xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
${innerXml}
</${callName}Request>`;
    return this.postTradingRequest(storeId, callName, body, marketplaceId);
  }

  /**
   * GetMyeBaySelling ActiveList — canonical source for all live seller listings.
   * GetSellerList requires date windows and misses GTC inventory; ActiveList does not.
   */
  async getMyeBaySellingActiveList(
    storeId: string,
    options: {
      page?: number;
      entriesPerPage?: number;
      marketplaceId?: string | null;
    } = {},
  ): Promise<{
    items: TradingSellerListItem[];
    totalPages: number;
    page: number;
    hasMore: boolean;
  }> {
    const page = options.page ?? 1;
    const entriesPerPage = Math.min(options.entriesPerPage ?? 200, 200);

    const body = `<?xml version="1.0" encoding="utf-8"?>
<GetMyeBaySellingRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <DetailLevel>ReturnAll</DetailLevel>
  <IncludeWatchCount>true</IncludeWatchCount>
  <ActiveList>
    <Include>true</Include>
    <Pagination>
      <EntriesPerPage>${entriesPerPage}</EntriesPerPage>
      <PageNumber>${page}</PageNumber>
    </Pagination>
  </ActiveList>
</GetMyeBaySellingRequest>`;

    const xml = await this.postTradingRequest(
      storeId,
      'GetMyeBaySelling',
      body,
      options.marketplaceId,
    );

    if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
      const err = tagValue(xml, 'LongMessage') ?? 'GetMyeBaySelling failed';
      this.logger.warn(
        `Trading API GetMyeBaySelling failed for store ${storeId}: ${err}`,
      );
      throw new Error(err);
    }

    const items = parseActiveListItems(xml);
    const activeSection =
      xml.match(/<ActiveList>[\s\S]*?<\/ActiveList>/i)?.[0] ?? xml;
    const totalPages = Number(
      tagValue(activeSection, 'TotalNumberOfPages') ?? '1',
    );
    return {
      items,
      totalPages: Number.isFinite(totalPages) ? totalPages : 1,
      page,
      hasMore: page < totalPages,
    };
  }

  async getSellerList(
    storeId: string,
    options: {
      page?: number;
      entriesPerPage?: number;
      marketplaceId?: string | null;
      /** EndTime window; pass the same one for every page of one run. */
      window?: { from: Date; to: Date };
    } = {},
  ): Promise<{
    items: TradingSellerListItem[];
    totalPages: number;
    page: number;
    hasMore: boolean;
  }> {
    const page = options.page ?? 1;
    const entriesPerPage = Math.min(options.entriesPerPage ?? 200, 200);
    // GetSellerList has no modification-time filter: every request must carry
    // an EndTime or StartTime window (< 120 days). A ModTimeFrom-only request
    // fails, which is why "delta" syncs fell back to the 25k-capped ActiveList.
    const window = options.window ?? EbayTradingApiService.liveEndTimeWindow();
    const endFrom = this.formatTradingDate(window.from);
    const endTo = this.formatTradingDate(window.to);

    const body = `<?xml version="1.0" encoding="utf-8"?>
<GetSellerListRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <GranularityLevel>Coarse</GranularityLevel>
  <IncludeWatchCount>true</IncludeWatchCount>
  <EndTimeFrom>${endFrom}</EndTimeFrom>
  <EndTimeTo>${endTo}</EndTimeTo>
  <Pagination>
    <EntriesPerPage>${entriesPerPage}</EntriesPerPage>
    <PageNumber>${page}</PageNumber>
  </Pagination>
  <DetailLevel>ReturnAll</DetailLevel>
</GetSellerListRequest>`;

    const xml = await this.postTradingRequest(
      storeId,
      'GetSellerList',
      body,
      options.marketplaceId,
    );
    if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
      const err = tagValue(xml, 'LongMessage') ?? 'GetSellerList failed';
      this.logger.warn(
        `Trading API GetSellerList failed for store ${storeId}: ${err}`,
      );
      throw new Error(err);
    }

    const items = parseItems(xml);
    const totalPages = Number(tagValue(xml, 'TotalNumberOfPages') ?? '1');
    return {
      items,
      totalPages: Number.isFinite(totalPages) ? totalPages : 1,
      page,
      hasMore: page < totalPages,
    };
  }

  /** The eBay login (UserID) of the seller who owns this store's token. */
  async getSellerLogin(storeId: string): Promise<string | null> {
    const xml = await this.postTradingRequest(
      storeId,
      'GetUser',
      `<?xml version="1.0" encoding="utf-8"?>
<GetUserRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <DetailLevel>ReturnSummary</DetailLevel>
</GetUserRequest>`,
    );
    if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
      throw new Error(tagValue(xml, 'LongMessage') ?? 'GetUser failed');
    }
    const user = /<User>([\s\S]*?)<\/User>/i.exec(xml)?.[1] ?? '';
    return tagValue(user, 'UserID');
  }

  /**
   * GetSellerEvents: every listing of the seller (all eBay sites) that was
   * listed, revised, sold or ended between `from` and `to`. One call, no
   * paging (eBay caps the answer at 3,000 items; callers keep windows short).
   * Returns the raw XML for the caller to parse.
   */
  async getSellerEventsXml(
    storeId: string,
    from: Date,
    to: Date,
  ): Promise<string> {
    const xml = await this.postTradingRequest(
      storeId,
      'GetSellerEvents',
      `<?xml version="1.0" encoding="utf-8"?>
<GetSellerEventsRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <ModTimeFrom>${this.formatTradingDate(from)}</ModTimeFrom>
  <ModTimeTo>${this.formatTradingDate(to)}</ModTimeTo>
  <NewItemFilter>false</NewItemFilter>
  <IncludeWatchCount>true</IncludeWatchCount>
  <DetailLevel>ReturnAll</DetailLevel>
</GetSellerEventsRequest>`,
    );
    if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
      throw new Error(tagValue(xml, 'LongMessage') ?? 'GetSellerEvents failed');
    }
    return xml;
  }

  /**
   * GetSellerList, full detail (item specifics, category, pictures), one page
   * of 200. With `startFrom`/`startTo`: listings started in that window (at
   * most 120 days). Without: every listing still live (ending in the next
   * 119 days, which covers GTC listings). Returns the raw XML and page count.
   */
  async getSellerListDetailXml(
    storeId: string,
    options: { startFrom?: Date; startTo?: Date; page?: number },
  ): Promise<{ xml: string; totalPages: number }> {
    const page = options.page ?? 1;
    const now = new Date();
    const window =
      options.startFrom && options.startTo
        ? `<StartTimeFrom>${this.formatTradingDate(options.startFrom)}</StartTimeFrom>
  <StartTimeTo>${this.formatTradingDate(options.startTo)}</StartTimeTo>`
        : `<EndTimeFrom>${this.formatTradingDate(now)}</EndTimeFrom>
  <EndTimeTo>${this.formatTradingDate(new Date(now.getTime() + 119 * 24 * 60 * 60 * 1000))}</EndTimeTo>`;
    const xml = await this.postTradingRequest(
      storeId,
      'GetSellerList',
      `<?xml version="1.0" encoding="utf-8"?>
<GetSellerListRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  ${window}
  <IncludeWatchCount>true</IncludeWatchCount>
  <Pagination>
    <EntriesPerPage>200</EntriesPerPage>
    <PageNumber>${page}</PageNumber>
  </Pagination>
  <DetailLevel>ReturnAll</DetailLevel>
</GetSellerListRequest>`,
    );
    if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
      throw new Error(tagValue(xml, 'LongMessage') ?? 'GetSellerList failed');
    }
    const totalPages = Number(tagValue(xml, 'TotalNumberOfPages') ?? '1');
    return {
      xml,
      totalPages:
        Number.isFinite(totalPages) && totalPages > 0 ? totalPages : 1,
    };
  }

  /**
   * Items of up to 50 SKUs whose end time falls in `window` (GetSellerList +
   * SKUArray). With a window from now on the items are the live ones; with a
   * window in the past they are the ended ones, with their ListingStatus.
   * Returns how many Trading calls it made (all from the shared pool).
   */
  async findItemsBySkuInWindow(
    storeId: string,
    skus: string[],
    window: { from: Date; to: Date },
    marketplaceId?: string | null,
    maxPages = 5,
  ): Promise<{ items: Array<{ itemId: string; sku: string | null; listingStatus: string }>; calls: number }> {
    const skuXml = skus
      .slice(0, 50)
      .map((value) => `<SKU>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</SKU>`)
      .join('');
    const items: Array<{ itemId: string; sku: string | null; listingStatus: string }> = [];
    let calls = 0;
    for (let page = 1; page <= maxPages; page++) {
      const body = `<?xml version="1.0" encoding="utf-8"?>
<GetSellerListRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <EndTimeFrom>${this.formatTradingDate(window.from)}</EndTimeFrom>
  <EndTimeTo>${this.formatTradingDate(window.to)}</EndTimeTo>
  <SKUArray>${skuXml}</SKUArray>
  <GranularityLevel>Coarse</GranularityLevel>
  <Pagination>
    <EntriesPerPage>200</EntriesPerPage>
    <PageNumber>${page}</PageNumber>
  </Pagination>
</GetSellerListRequest>`;
      calls += 1;
      const xml = await this.postTradingRequest(storeId, 'GetSellerList', body, marketplaceId);
      if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
        throw new Error(tagValue(xml, 'LongMessage') ?? 'GetSellerList by SKU failed');
      }
      for (const block of xml.match(/<Item>[\s\S]*?<\/Item>/gi) ?? []) {
        const itemId = tagValue(block, 'ItemID');
        if (!itemId) continue;
        items.push({
          itemId,
          sku: decodeXmlEntities(tagValue(block, 'SKU')),
          listingStatus: tagValue(block, 'ListingStatus') ?? 'Active',
        });
      }
      if (!/<HasMoreItems>\s*true\s*<\/HasMoreItems>/i.test(xml)) break;
    }
    return { items, calls };
  }

  /**
   * The seller's live listings that carry `sku` (or any of up to 50 SKUs), read from eBay itself
   * (GetSellerList + SKUArray), so it finds listings Omni's mirror has not
   * synced yet. eBay returns listings from every site of the seller. The
   * EndTime window (now .. +119 days) covers GTC listings, whose EndTime is
   * at most 30 days ahead.
   */
  async findLiveItemsBySku(
    storeId: string,
    sku: string | string[],
    marketplaceId?: string | null,
  ): Promise<
    Array<{
      itemId: string;
      title: string | null;
      sku: string | null;
      listingStatus: string;
      site: string | null;
    }>
  > {
    const now = new Date();
    const endFrom = this.formatTradingDate(now);
    const endTo = this.formatTradingDate(
      new Date(now.getTime() + 119 * 24 * 60 * 60 * 1000),
    );
    // eBay takes at most 50 SKUs per call.
    const skuXml = (Array.isArray(sku) ? sku.slice(0, 50) : [sku])
      .map(
        (value) =>
          `<SKU>${value
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')}</SKU>`,
      )
      .join('');
    const found: Array<{
      itemId: string;
      title: string | null;
      sku: string | null;
      listingStatus: string;
      site: string | null;
    }> = [];
    for (let page = 1; page <= 3; page++) {
      const body = `<?xml version="1.0" encoding="utf-8"?>
<GetSellerListRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <EndTimeFrom>${endFrom}</EndTimeFrom>
  <EndTimeTo>${endTo}</EndTimeTo>
  <SKUArray>${skuXml}</SKUArray>
  <GranularityLevel>Coarse</GranularityLevel>
  <Pagination>
    <EntriesPerPage>200</EntriesPerPage>
    <PageNumber>${page}</PageNumber>
  </Pagination>
</GetSellerListRequest>`;
      const xml = await this.postTradingRequest(
        storeId,
        'GetSellerList',
        body,
        marketplaceId,
      );
      if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
        throw new Error(
          tagValue(xml, 'LongMessage') ?? 'GetSellerList by SKU failed',
        );
      }
      for (const block of xml.match(/<Item>[\s\S]*?<\/Item>/gi) ?? []) {
        const itemId = tagValue(block, 'ItemID');
        if (!itemId) continue;
        found.push({
          itemId,
          title: decodeXmlEntities(tagValue(block, 'Title')),
          sku: decodeXmlEntities(tagValue(block, 'SKU')),
          listingStatus: tagValue(block, 'ListingStatus') ?? 'Active',
          site: tagValue(block, 'Site'),
        });
      }
      const totalPages = Number(tagValue(xml, 'TotalNumberOfPages') ?? '1');
      if (!Number.isFinite(totalPages) || page >= totalPages) break;
    }
    return found;
  }

  /**
   * Trading API GetItem — full gallery images and ItemCompatibilityList for a
   * seller-owned listing (requires store OAuth token).
   */
  async getItemDetails(
    storeId: string,
    itemId: string,
    marketplaceId?: string | null,
  ): Promise<TradingItemDetails> {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <ItemID>${itemId}</ItemID>
  <DetailLevel>ReturnAll</DetailLevel>
  <IncludeItemCompatibilityList>true</IncludeItemCompatibilityList>
  <IncludeItemSpecifics>true</IncludeItemSpecifics>
</GetItemRequest>`;

    const xml = await this.postTradingRequest(
      storeId,
      'GetItem',
      body,
      marketplaceId,
    );

    if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
      const err = tagValue(xml, 'LongMessage') ?? 'GetItem failed';
      throw new Error(err);
    }

    return parseTradingGetItemResponse(xml);
  }

  /**
   * Create a new Seller Hub-editable fixed-price listing.
   *
   * Uses Trading AddItem, not AddFixedPriceItem. eBay meters AddItem in its
   * own daily pool (100,000), while AddFixedPriceItem shares the 5,000/day
   * Trading pool with GetItem, ReviseItem, GetSellerList and the cross-store
   * sale sync. Proven on prod 2026-12-16: one AddItem call moved only the
   * AddItem count. AddItem builds the same single-SKU FixedPriceItem listing
   * (SKU, fitment, business policies); it cannot carry variations, which this
   * path never sends, and it rejects InventoryTrackingMethod, whose default
   * (ItemID) is what we set anyway. Method name kept for its callers.
   */
  async addFixedPriceItem(
    storeId: string,
    input: TradingFixedPriceItemInput,
    marketplaceId?: string | null,
  ): Promise<{ itemId: string }> {
    // Trading API validates the whole ItemCompatibilityList against the live
    // Motors vocabulary. Local fitment may contain useful but non-eBay
    // optional values such as Trim, Engine, and notes; sending those values
    // can make every row invalid and prevent the listing itself from being
    // created. Start with the validated core vehicle identity only.
    const coreCompatibility = toCoreCompatibilityPayload(input.compatibility);
    const buildBody = (
      includeCompatibility: boolean,
    ) => `<?xml version="1.0" encoding="utf-8"?>
<AddItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
${fixedPriceItemXml(input, includeCompatibility, false)}
</AddItemRequest>`;
    let xml = await this.postTradingRequest(
      storeId,
      'AddItem',
      buildBody(Boolean(coreCompatibility?.compatibleProducts?.length)),
      marketplaceId,
    );
    if (
      /<Ack>\s*Failure\s*<\/Ack>/i.test(xml) &&
      isInvalidCompatibilityResponse(xml) &&
      coreCompatibility?.compatibleProducts?.length
    ) {
      this.logger.warn(
        `Trading AddItem rejected compatibility for SKU ${input.sku}; retrying without the compatibility block`,
      );
      // AddItem is atomic: eBay reports Item not listed, so a
      // second request without ItemCompatibilityList is safe and avoids
      // leaving FEBEST products unpublished because one MVL row is stale.
      xml = await this.postTradingRequest(
        storeId,
        'AddItem',
        buildBody(false),
        marketplaceId,
      );
    }
    if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
      const message = tradingFailureMessage(xml, 'AddItem failed');
      const code = tagValue(xml, 'ErrorCode');
      throw new Error(
        code ? `AddItem failed (${code}): ${message}` : message,
      );
    }
    const itemId = tagValue(xml, 'ItemID');
    if (!itemId) {
      throw new Error('AddItem succeeded without an ItemID');
    }
    return { itemId };
  }

  /** Add up to five standard fixed-price items in one Trading API call. */
  async addFixedPriceItems(
    storeId: string,
    inputs: TradingFixedPriceItemInput[],
    marketplaceId?: string | null,
  ): Promise<TradingBatchAddResult[]> {
    if (inputs.length === 0 || inputs.length > 5) {
      throw new Error('Trading AddItems requires between one and five items');
    }

    const coreCompatibility = inputs.map((input) =>
      toCoreCompatibilityPayload(input.compatibility),
    );
    const messageIds = inputs.map((_input, index) => `batch-${index + 1}`);
    const containers = inputs
      .map(
        (input, index) => `  <AddItemRequestContainer>
    <MessageID>${messageIds[index]}</MessageID>
${fixedPriceItemXml(
  input,
  Boolean(coreCompatibility[index]?.compatibleProducts?.length),
  false,
)}
  </AddItemRequestContainer>`,
      )
      .join('\n');
    const xml = await this.postTradingRequest(
      storeId,
      'AddItems',
      `<?xml version="1.0" encoding="utf-8"?>
<AddItemsRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
${containers}
</AddItemsRequest>`,
      marketplaceId,
    );
    const responseContainers =
      xml.match(
        /<AddItemResponseContainer(?:\s[^>]*)?>[\s\S]*?<\/AddItemResponseContainer>/gi,
      ) ?? [];
    const byMessageId = new Map<string, TradingBatchAddResult>();
    for (const block of responseContainers) {
      const messageId =
        tagValue(block, 'CorrelationID') ?? tagValue(block, 'MessageID');
      if (!messageId) continue;
      const ack = tagValue(block, 'Ack')?.toLowerCase();
      const itemId = tagValue(block, 'ItemID') ?? undefined;
      const errorCode = tagValue(block, 'ErrorCode') ?? undefined;
      const error = tradingFailureMessage(block, 'AddItems item failed');
      byMessageId.set(messageId, {
        messageId,
        success: Boolean(itemId) && ack !== 'failure',
        ...(itemId ? { itemId } : {}),
        ...(errorCode ? { errorCode } : {}),
        ...(ack === 'failure' || !itemId ? { error } : {}),
      });
    }

    const overallFailure = /<Ack>\s*Failure\s*<\/Ack>/i.test(xml);
    const overallErrorCode = tagValue(xml, 'ErrorCode') ?? undefined;
    return messageIds.map((messageId) => {
      const result = byMessageId.get(messageId);
      if (result) return result;
      return {
        messageId,
        success: false,
        ...(overallErrorCode ? { errorCode: overallErrorCode } : {}),
        error: overallFailure
          ? tradingFailureMessage(xml, 'AddItems failed')
          : 'AddItems returned no result for this item',
      };
    });
  }

  /** Revise fields on a legacy fixed-price listing. */
  async reviseFixedPriceItem(
    storeId: string,
    itemId: string,
    input: TradingFixedPriceRevisionInput,
    marketplaceId?: string | null,
  ): Promise<void> {
    const fields: string[] = [];
    if (input.title != null) fields.push(`    <Title>${xmlText(input.title)}</Title>`);
    if (input.description != null) fields.push(`    <Description>${xmlText(input.description)}</Description>`);
    if (input.categoryId != null) {
      fields.push(`    <PrimaryCategory><CategoryID>${xmlText(input.categoryId)}</CategoryID></PrimaryCategory>`);
    }
    if (input.quantity != null) fields.push(`    <Quantity>${Math.max(0, Math.trunc(input.quantity))}</Quantity>`);
    if (input.price != null) {
      fields.push(`    <StartPrice currencyID="${xmlText(input.currency ?? 'USD')}">${input.price.toFixed(2)}</StartPrice>`);
    }
    if (input.imageUrls != null) {
      const pictures = input.imageUrls.map((url) => `      <PictureURL>${xmlText(url)}</PictureURL>`).join('\n');
      fields.push(`    <PictureDetails>\n${pictures}\n    </PictureDetails>`);
    }
    if (input.itemSpecifics != null) {
      const specifics = itemSpecificsXml(input.itemSpecifics).replace(/^  /gm, '    ');
      fields.push(specifics);
    }
    const profiles = sellerProfilesXml(input);
    if (profiles) fields.push(profiles);
    if (fields.length === 0) return;
    const body = `<?xml version="1.0" encoding="utf-8"?>
<ReviseFixedPriceItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <Item>
    <ItemID>${xmlText(itemId)}</ItemID>
${fields.join('\n')}
  </Item>
</ReviseFixedPriceItemRequest>`;
    const xml = await this.postTradingRequest(
      storeId,
      'ReviseFixedPriceItem',
      body,
      marketplaceId,
    );
    if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
      const message = tradingFailureMessage(xml, 'ReviseFixedPriceItem failed');
      const code = tagValue(xml, 'ErrorCode');
      throw new Error(code ? `ReviseFixedPriceItem failed (${code}): ${message}` : message);
    }
  }

  /** Relist a previously Trading-managed fixed-price item, retaining ItemID tracking. */
  async relistFixedPriceItem(
    storeId: string,
    itemId: string,
    marketplaceId?: string | null,
  ): Promise<{ itemId: string }> {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<RelistFixedPriceItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <ItemID>${xmlText(itemId)}</ItemID>
</RelistFixedPriceItemRequest>`;
    const xml = await this.postTradingRequest(
      storeId,
      'RelistFixedPriceItem',
      body,
      marketplaceId,
    );
    if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
      const code = tagValue(xml, 'ErrorCode');
      const message = tradingFailureMessage(xml, 'RelistFixedPriceItem failed');
      throw new Error(
        code ? `RelistFixedPriceItem failed (${code}): ${message}` : message,
      );
    }
    const newItemId = tagValue(xml, 'ItemID');
    if (!newItemId) {
      throw new Error('RelistFixedPriceItem succeeded without an ItemID');
    }
    return { itemId: newItemId };
  }

  /** End a legacy fixed-price listing. */
  async endFixedPriceItem(
    storeId: string,
    itemId: string,
    marketplaceId?: string | null,
  ): Promise<void> {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<EndFixedPriceItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <ItemID>${xmlText(itemId)}</ItemID>
  <EndingReason>NotAvailable</EndingReason>
</EndFixedPriceItemRequest>`;
    const xml = await this.postTradingRequest(
      storeId,
      'EndFixedPriceItem',
      body,
      marketplaceId,
    );
    if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
      const message = tagValue(xml, 'LongMessage') ?? 'EndFixedPriceItem failed';
      const code = tagValue(xml, 'ErrorCode');
      throw new Error(code ? `EndFixedPriceItem failed (${code}): ${message}` : message);
    }
  }

  /**
   * Change only the price of a live fixed-price listing. Listings made with
   * the Inventory API refuse this with error 21919474; use their offer.
   */
  async reviseListingPrice(
    storeId: string,
    itemId: string,
    price: { value: string; currency: string },
    marketplaceId?: string | null,
  ): Promise<void> {
    const xml = await this.postTradingRequest(
      storeId,
      'ReviseFixedPriceItem',
      `<?xml version="1.0" encoding="utf-8"?>
<ReviseFixedPriceItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <Item>
    <ItemID>${escapeXml(itemId)}</ItemID>
    <StartPrice currencyID="${escapeXml(price.currency)}">${escapeXml(price.value)}</StartPrice>
  </Item>
</ReviseFixedPriceItemRequest>`,
      marketplaceId,
    );
    if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
      const message = tradingFailureMessage(xml, 'ReviseFixedPriceItem failed');
      const code = tagValue(xml, 'ErrorCode');
      throw new Error(
        code ? `ReviseFixedPriceItem failed (${code}): ${message}` : message,
      );
    }
  }

  /**
   * Replace the complete item-level gallery with one externally hosted image.
   * ReviseItem replaces the existing PictureURL set when PictureDetails is
   * supplied, so sending exactly one URL removes the other item-level images
   * while preserving the rest of the listing fields.
   */
  async replaceListingImages(
    storeId: string,
    itemId: string,
    imageUrl: string,
    marketplaceId?: string | null,
  ): Promise<void> {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<ReviseItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <Item>
    <ItemID>${escapeXml(itemId)}</ItemID>
    <PictureDetails>
      <PictureURL>${escapeXml(imageUrl)}</PictureURL>
    </PictureDetails>
  </Item>
</ReviseItemRequest>`;

    const xml = await this.postTradingRequest(
      storeId,
      'ReviseItem',
      body,
      marketplaceId,
    );
    if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
      const err =
        tagValue(xml, 'LongMessage') ?? 'ReviseItem image update failed';
      const code = tagValue(xml, 'ErrorCode');
      throw new Error(
        code ? `ReviseItem image update failed (${code}): ${err}` : err,
      );
    }
  }

  /**
   * Replace the legacy listing compatibility list.
   *
   * ReviseItem with ItemCompatibilityList.ReplaceAll=true is intentional:
   * an empty list removes all old compatibility rows, while a non-empty list
   * replaces the old list instead of appending to it.
   */
  async replaceItemCompatibility(
    storeId: string,
    itemId: string,
    payload: EbayCompatibilityPayload,
    marketplaceId?: string | null,
    listingDetails?: {
      bestOfferEnabled?: boolean | null;
      immediatePayRequired?: boolean | null;
    },
  ): Promise<void> {
    const rows = payload.compatibleProducts ?? [];
    const compatibilityXml = rows
      .map((row) => {
        const properties = row.compatibilityProperties
          .map(
            (property) =>
              `      <NameValueList><Name>${escapeXml(property.name)}</Name><Value>${escapeXml(property.value)}</Value></NameValueList>`,
          )
          .join('\n');
        const notes = row.notes
          ? `\n      <CompatibilityNotes>${escapeXml(row.notes)}</CompatibilityNotes>`
          : '';
        return `    <Compatibility>\n${properties}${notes}\n    </Compatibility>`;
      })
      .join('\n');
    const legacyBestOfferConflict =
      listingDetails?.bestOfferEnabled === true &&
      listingDetails.immediatePayRequired === true;
    if (legacyBestOfferConflict) {
      this.logger.warn(
        `ReviseItem ${itemId}: legacy Best Offer/AutoPay conflict; will use fixed-price revise fallback if needed`,
      );
    }

    const buildBody = (
      requestName: 'ReviseItemRequest' | 'ReviseFixedPriceItemRequest',
    ) => `<?xml version="1.0" encoding="utf-8"?>
<${requestName} xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <Item>
    <ItemID>${escapeXml(itemId)}</ItemID>
    <ItemCompatibilityList>
      <ReplaceAll>true</ReplaceAll>
${compatibilityXml}
    </ItemCompatibilityList>
  </Item>
  </${requestName}>`;

    const submit = async (
      callName: 'ReviseItem' | 'ReviseFixedPriceItem',
      requestName: 'ReviseItemRequest' | 'ReviseFixedPriceItemRequest',
    ) => {
      const xml = await this.postTradingRequest(
        storeId,
        callName,
        buildBody(requestName),
        marketplaceId,
      );
      if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
        const err = tagValue(xml, 'LongMessage') ?? `${callName} failed`;
        const code = tagValue(xml, 'ErrorCode');
        throw new Error(code ? `${callName} failed (${code}): ${err}` : err);
      }
    };

    const submitItemFields = async (fieldsXml: string, description: string) => {
      const body = `<?xml version="1.0" encoding="utf-8"?>
<ReviseItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <Item>
    <ItemID>${escapeXml(itemId)}</ItemID>
${fieldsXml}
  </Item>
</ReviseItemRequest>`;
      const xml = await this.postTradingRequest(
        storeId,
        'ReviseItem',
        body,
        marketplaceId,
      );
      if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
        const err = tagValue(xml, 'LongMessage') ?? `${description} failed`;
        const code = tagValue(xml, 'ErrorCode');
        throw new Error(code ? `${description} failed (${code}): ${err}` : err);
      }
    };

    if (legacyBestOfferConflict) {
      // eBay validates the existing payment flags before it processes a
      // compatibility-only revise. Temporarily remove Best Offer, clear the
      // contradictory AutoPay flag, then restore Best Offer after the list is
      // replaced. This preserves the seller's original listing behavior.
      await submitItemFields(
        '    <BestOfferDetails><BestOfferEnabled>false</BestOfferEnabled></BestOfferDetails>',
        'ReviseItem Best Offer disable',
      );
      await submitItemFields(
        '    <AutoPay>false</AutoPay>',
        'ReviseItem AutoPay clear',
      );
      this.logger.log(`Cleared legacy AutoPay for item ${itemId}`);
    }

    try {
      await submit('ReviseItem', 'ReviseItemRequest');
    } catch (error) {
      if (!legacyBestOfferConflict || !String(error).includes('(23015)')) {
        throw error;
      }
      // Some old fixed-price listings retain an invalid AutoPay=true flag
      // alongside Best Offer. ReviseFixedPriceItem accepts the compatibility
      // replacement without revalidating that legacy payment combination.
      this.logger.warn(
        `ReviseItem ${itemId}: retrying compatibility replacement with ReviseFixedPriceItem`,
      );
      await submit('ReviseFixedPriceItem', 'ReviseFixedPriceItemRequest');
    }
    if (legacyBestOfferConflict) {
      await submitItemFields(
        '    <BestOfferDetails><BestOfferEnabled>true</BestOfferEnabled></BestOfferDetails>',
        'ReviseItem Best Offer restore',
      );
      this.logger.log(`Restored Best Offer for item ${itemId}`);
    }
    this.logger.log(
      `Replaced ${rows.length} legacy compatibility row(s) for item ${itemId}`,
    );
  }

  /** Paginate all active seller listings via Trading API (GetMyeBaySelling ActiveList). */
  async getAllActiveListings(
    storeId: string,
    marketplaceId?: string | null,
  ): Promise<TradingSellerListItem[]> {
    const all: TradingSellerListItem[] = [];
    let page = 1;
    for (;;) {
      const result = await this.getMyeBaySellingActiveList(storeId, {
        page,
        entriesPerPage: 200,
        marketplaceId,
      });
      all.push(
        ...result.items.filter(
          (i) => i.listingStatus.toLowerCase() === 'active',
        ),
      );
      if (!result.hasMore) break;
      page += 1;
      if (page > 500) {
        this.logger.warn(
          `Trading API ActiveList pagination capped at page 500 for store ${storeId}`,
        );
        break;
      }
    }
    return all;
  }

  /** EndTime window that holds every live listing: now .. +119 days. */
  static liveEndTimeWindow(now: Date = new Date()): { from: Date; to: Date } {
    return {
      from: now,
      to: new Date(now.getTime() + 119 * 24 * 60 * 60 * 1000),
    };
  }

  /**
   * Which of `itemIds` are still live on eBay, looked up by their SKUs
   * (GetSellerList + SKUArray, 50 SKUs per call). Used to double-check
   * listings a full sync did not see before they are marked ended.
   * `checked` holds the item ids whose answer is trustworthy: an item whose
   * SKU batch failed or overflowed the page cap is left out of it.
   */
  async findLiveItemIdsBySku(
    storeId: string,
    items: Array<{ itemId: string; sku: string }>,
    marketplaceId?: string | null,
  ): Promise<{ live: Set<string>; checked: Set<string>; calls: number }> {
    const live = new Set<string>();
    const checked = new Set<string>();
    let calls = 0;
    const bySku = new Map<string, string[]>();
    for (const { itemId, sku } of items) {
      if (!sku) continue;
      const ids = bySku.get(sku) ?? [];
      ids.push(itemId);
      bySku.set(sku, ids);
    }
    const skus = [...bySku.keys()];
    const window = EbayTradingApiService.liveEndTimeWindow();
    const MAX_PAGES = 10;
    for (let i = 0; i < skus.length; i += 50) {
      const batch = skus.slice(i, i + 50);
      const skuXml = batch
        .map(
          (value) =>
            `<SKU>${value
              .replaceAll('&', '&amp;')
              .replaceAll('<', '&lt;')
              .replaceAll('>', '&gt;')}</SKU>`,
        )
        .join('');
      const found = new Set<string>();
      let ok = false;
      try {
        for (let page = 1; page <= MAX_PAGES; page++) {
          const body = `<?xml version="1.0" encoding="utf-8"?>
<GetSellerListRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>en_US</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
  <EndTimeFrom>${this.formatTradingDate(window.from)}</EndTimeFrom>
  <EndTimeTo>${this.formatTradingDate(window.to)}</EndTimeTo>
  <SKUArray>${skuXml}</SKUArray>
  <GranularityLevel>Coarse</GranularityLevel>
  <Pagination>
    <EntriesPerPage>200</EntriesPerPage>
    <PageNumber>${page}</PageNumber>
  </Pagination>
</GetSellerListRequest>`;
          calls += 1;
          const xml = await this.postTradingRequest(
            storeId,
            'GetSellerList',
            body,
            marketplaceId,
          );
          if (/<Ack>\s*Failure\s*<\/Ack>/i.test(xml)) {
            throw new Error(
              tagValue(xml, 'LongMessage') ?? 'GetSellerList by SKU failed',
            );
          }
          for (const block of xml.match(/<Item>[\s\S]*?<\/Item>/gi) ?? []) {
            const itemId = tagValue(block, 'ItemID');
            const status = tagValue(block, 'ListingStatus') ?? 'Active';
            // EndTimeFrom is now, so a returned listing has not ended yet.
            if (itemId && status.toLowerCase() === 'active') found.add(itemId);
          }
          const totalPages = Number(
            tagValue(xml, 'TotalNumberOfPages') ?? '1',
          );
          if (!Number.isFinite(totalPages) || page >= totalPages) {
            ok = true;
            break;
          }
        }
      } catch (e) {
        this.logger.warn(
          `GetSellerList by SKU failed for store ${storeId}: ${
            e instanceof Error ? e.message : String(e)
          }`,
        );
      }
      for (const sku of batch) {
        for (const itemId of bySku.get(sku) ?? []) {
          if (found.has(itemId)) {
            live.add(itemId);
            checked.add(itemId);
          } else if (ok) {
            checked.add(itemId);
          }
        }
      }
    }
    return { live, checked, calls };
  }

  /**
   * Full live seller inventory via GetSellerList (EndTime window).
   * Prefer this over ActiveList for large stores — ActiveList is hard-capped
   * around 25,000 items and under-counts storefronts like salvagea / blackline.
   */
  async getAllSellerListListings(
    storeId: string,
    marketplaceId?: string | null,
  ): Promise<{ items: TradingSellerListItem[]; complete: boolean }> {
    const byId = new Map<string, TradingSellerListItem>();
    let complete = true;
    let page = 1;
    // One window for the whole run. A large store takes hours to page; a
    // window that starts at "now" on every page drops listings that ended
    // meanwhile, shifting later pages so live listings fall between pages.
    const window = EbayTradingApiService.liveEndTimeWindow();
    for (;;) {
      const result = await this.getSellerList(storeId, {
        page,
        entriesPerPage: 200,
        marketplaceId,
        window,
      });
      for (const item of result.items) {
        if (item.listingStatus.toLowerCase() !== 'active') continue;
        byId.set(item.itemId, item);
      }
      if (!result.hasMore) break;
      page += 1;
      if (page > 1000) {
        this.logger.warn(
          `Trading API GetSellerList pagination capped at page 1000 for store ${storeId}`,
        );
        complete = false;
        break;
      }
    }
    return { items: [...byId.values()], complete };
  }

  /**
   * Canonical live listing set for published-listings sync.
   *
   * GetSellerList (EndTime window) is the only complete source. ActiveList is
   * hard-capped around 25,000 items, so it is merged only for race coverage on
   * small stores, and used alone only as a fallback when GetSellerList fails.
   * `complete` is true only when GetSellerList paged to the end: callers must
   * not prune "unseen" listings as ended unless it is true.
   */
  async getAllLiveListings(
    storeId: string,
    marketplaceId?: string | null,
  ): Promise<{ items: TradingSellerListItem[]; complete: boolean }> {
    const byId = new Map<string, TradingSellerListItem>();
    let complete = false;
    let sellerListCount: number | null = null;

    try {
      const sellerList = await this.getAllSellerListListings(
        storeId,
        marketplaceId,
      );
      for (const item of sellerList.items) byId.set(item.itemId, item);
      sellerListCount = sellerList.items.length;
      complete = sellerList.complete;
      this.logger.log(
        `GetSellerList returned ${sellerList.items.length} active listing(s) for store ${storeId}${
          sellerList.complete ? '' : ' (incomplete: page cap reached)'
        }`,
      );
    } catch (e) {
      this.logger.warn(
        `GetSellerList failed for store ${storeId}: ${
          e instanceof Error ? e.message : String(e)
        } — falling back to ActiveList only (incomplete; no prune)`,
      );
    }

    // ActiveList stops near 25,000 items: on a large store it cannot add
    // anything GetSellerList missed, and paging it costs ~125 calls.
    const mergeActiveList =
      sellerListCount === null ||
      sellerListCount < EbayTradingApiService.ACTIVE_LIST_CAP;
    if (mergeActiveList) {
      try {
        const activeList = await this.getAllActiveListings(
          storeId,
          marketplaceId,
        );
        let added = 0;
        for (const item of activeList) {
          if (!byId.has(item.itemId)) {
            byId.set(item.itemId, item);
            added += 1;
          }
        }
        this.logger.log(
          `ActiveList returned ${activeList.length} active listing(s) for store ${storeId} (${added} new after merge)`,
        );
      } catch (e) {
        if (byId.size === 0) throw e;
        this.logger.warn(
          `ActiveList merge skipped for store ${storeId}: ${
            e instanceof Error ? e.message : String(e)
          }`,
        );
      }
    }

    return { items: [...byId.values()], complete };
  }
}
