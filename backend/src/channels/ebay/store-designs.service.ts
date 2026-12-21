import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { groupVehicles } from '../../store-lists/store-list-enrich.util.js';
import type { EbayCompatibilityPayload } from './ebay-api.types.js';
import { localizeAspectsForMarketplace } from './ebay-listing-aspects.util.js';
import {
  EBAY_LISTING_HTML_MAX,
  renderDesign,
  type DesignBlock,
  type DesignLook,
  type DesignVehicle,
  type ReturnTerms,
  type StoreDesign,
} from './store-design.util.js';

export type StoredDesign = StoreDesign & {
  id: string;
  name: string;
  isDefault: boolean;
  /** eBay categories this design is used for instead of the default one. */
  categoryIds: string[];
  version: number;
  updatedAt: string;
};

type Policies = {
  returnPolicyId?: string;
  fulfillmentPolicyId?: string;
  requestedReturnPolicyName?: string;
  requestedFulfillmentPolicyName?: string;
};
export type PublishForDesign = Policies & {
  sku: string;
  title: string;
  description: string;
  conditionDescription?: string;
  categoryId: string;
  aspects: Record<string, string[]>;
  imageUrls: string[];
  compatibility?: EbayCompatibilityPayload;
};

const COLUMNS = `id, name, look, blocks, is_default AS "isDefault", category_ids AS "categoryIds", version, updated_at AS "updatedAt"`;

/** Compatibility rows as table rows, with years as ranges. */
export function vehiclesOf(
  compatibility: EbayCompatibilityPayload | undefined,
): DesignVehicle[] {
  const rows = (compatibility?.compatibleProducts ?? []).flatMap((p) => {
    const get = (name: string) =>
      p.compatibilityProperties
        ?.find((x) => x.name.toLowerCase() === name)
        ?.value?.trim() || undefined;
    const [year, make, model] = [get('year'), get('make'), get('model')];
    return year && make && model
      ? [{ year, make, model, trim: get('trim'), engine: get('engine') }]
      : [];
  });
  return groupVehicles(rows);
}

/**
 * The listing design of a store (docs/product/store-designs.md). Every publish
 * to the store passes `forPublish`; a store without a design publishes exactly
 * as before.
 */
@Injectable()
export class StoreDesignsService {
  private readonly logger = new Logger(StoreDesignsService.name);

  constructor(private readonly db: DataSource) {}

  list(storeId: string): Promise<StoredDesign[]> {
    return this.db.query<StoredDesign[]>(
      `SELECT ${COLUMNS} FROM store_designs WHERE store_id = $1 ORDER BY is_default DESC, created_at, id`,
      [storeId],
    );
  }

  async get(storeId: string, id: string): Promise<StoredDesign | null> {
    const [row] = await this.db.query<StoredDesign[]>(
      `SELECT ${COLUMNS} FROM store_designs WHERE store_id = $1 AND id = $2`,
      [storeId, id],
    );
    return row ?? null;
  }

  /** The design made for the category, else the store's default, else none. */
  async forCategory(
    storeId: string,
    categoryId: string,
  ): Promise<StoredDesign | null> {
    const [row] = await this.db.query<StoredDesign[]>(
      `SELECT ${COLUMNS} FROM store_designs
        WHERE store_id = $1 AND ($2 = ANY(category_ids) OR is_default)
        ORDER BY ($2 = ANY(category_ids)) DESC, created_at LIMIT 1`,
      [storeId, categoryId],
    );
    return row ?? null;
  }

  /**
   * Return terms and handling time from the policies a listing is published
   * with, so the text never contradicts them. Falls back to the store's
   * default policies.
   */
  async terms(
    storeId: string,
    marketplaceId: string,
    policies: Policies = {},
  ): Promise<{ returns: ReturnTerms | null; handlingDays: number | null }> {
    const rows = await this.db.query<
      Array<{ type: string; raw: Record<string, unknown> | null }>
    >(
      `SELECT DISTINCT ON (p.policy_type) p.policy_type AS type, p.raw_payload AS raw
         FROM connected_ebay_accounts a
         JOIN ebay_business_policies p ON p.ebay_account_id = a.id AND p.marketplace_id = $2
         LEFT JOIN ebay_account_marketplaces m ON m.ebay_account_id = a.id AND m.marketplace_id = $2
        CROSS JOIN LATERAL (SELECT CASE p.policy_type WHEN 'return' THEN $3::text ELSE $4::text END AS id,
                                   CASE p.policy_type WHEN 'return' THEN $5::text ELSE $6::text END AS name,
                                   CASE p.policy_type WHEN 'return' THEN m.default_return_policy_id ELSE m.default_fulfillment_policy_id END AS fallback) w
        WHERE a.primary_store_id = $1 AND p.policy_type IN ('return', 'fulfillment')
          AND CASE WHEN w.id IS NOT NULL THEN p.ebay_policy_id = w.id
                   WHEN w.name IS NOT NULL THEN lower(trim(p.name)) = lower(trim(w.name))
                   ELSE p.ebay_policy_id = w.fallback END
        ORDER BY p.policy_type, (a.connection_status = 'active') DESC, p.updated_at DESC`,
      [
        storeId,
        marketplaceId,
        policies.returnPolicyId || null,
        policies.fulfillmentPolicyId || null,
        policies.requestedReturnPolicyName || null,
        policies.requestedFulfillmentPolicyName || null,
      ],
    );
    const raw = (type: string) => rows.find((r) => r.type === type)?.raw;
    const days = (v: unknown) => {
      const t = v as { unit?: string; value?: number } | undefined;
      return typeof t?.value === 'number' && /DAY/i.test(t.unit ?? 'DAY')
        ? t.value
        : null;
    };
    const back = raw('return');
    return {
      returns:
        typeof back?.returnsAccepted === 'boolean'
          ? {
              accepted: back.returnsAccepted,
              days: days(back.returnPeriod),
              buyerPays:
                back.returnShippingCostPayer === 'BUYER'
                  ? true
                  : back.returnShippingCostPayer === 'SELLER'
                    ? false
                    : null,
            }
          : null,
      handlingDays: days(raw('fulfillment')?.handlingTime),
    };
  }

  /**
   * The designed description for one publish, or null to send the text as it
   * is. A design that fails never stops a publish.
   */
  async forPublish(
    store: { id: string; storeName: string },
    marketplaceId: string,
    req: PublishForDesign,
  ): Promise<string | null> {
    try {
      const design = await this.forCategory(store.id, req.categoryId ?? '');
      if (!design) return null;
      const html = renderDesign(design, {
        storeName: store.storeName,
        marketplaceId,
        title: req.title,
        sku: req.sku,
        description: req.description,
        condition: req.conditionDescription ?? '',
        specifics: localizeAspectsForMarketplace(req.aspects, marketplaceId),
        vehicles: vehiclesOf(req.compatibility),
        photos: req.imageUrls,
        ...(await this.terms(store.id, marketplaceId, req)),
      });
      if (html.length > EBAY_LISTING_HTML_MAX)
        throw new Error(
          `${html.length} characters; eBay allows ${EBAY_LISTING_HTML_MAX}`,
        );
      return html;
    } catch (err) {
      this.logger.error(
        `Design for ${req.sku} in store ${store.storeName} not used: ${(err as Error).message}`,
      );
      return null;
    }
  }
}

export type { DesignBlock, DesignLook };
