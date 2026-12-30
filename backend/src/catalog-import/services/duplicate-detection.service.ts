import type { ProductVertical } from '../../verticals/vertical.types.js';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Raw, Repository } from 'typeorm';
import { skuKey, skuKeySql } from '../../common/sku.util.js';
import { CatalogProduct } from '../entities/catalog-product.entity.js';
import { normalizeCatalogUpc } from '../utils/catalog-identifiers.js';

/**
 * matchStrategy used when a UPC is already stored on a product outside the
 * importing organization/vertical. The UPC unique index is global, so such a
 * row can be neither inserted nor used to update a product in this scope.
 */
export const UPC_OUTSIDE_SCOPE_STRATEGY = 'upc_outside_scope';

export interface DuplicateCheckResult {
  isDuplicate: boolean;
  isPartialMatch: boolean;
  matchStrategy: string | null;
  matchedProductId: string | null;
  confidence: number;
}

/**
 * Multi-layer duplicate detection for catalog products.
 *
 * Strategy priority:
 * 1. SKU (exact)
 * 2. Manufacturer Part Number (exact, normalized)
 * 3. eBay Item ID (exact)
 * 4. UPC / EAN (exact)
 * 5. Brand + MPN combination (normalized)
 * 6. Normalized title (fuzzy / exact)
 */
@Injectable()
export class DuplicateDetectionService {
  private readonly logger = new Logger(DuplicateDetectionService.name);

  constructor(
    @InjectRepository(CatalogProduct)
    private readonly productRepo: Repository<CatalogProduct>,
  ) {}

  /**
   * Check if a product already exists in the catalog using multi-layer matching.
   */
  async checkDuplicate(product: {
    sku?: string | null;
    mpn?: string | null;
    upc?: string | null;
    ean?: string | null;
    ebayItemId?: string | null;
    title?: string | null;
    brand?: string | null;
  }): Promise<DuplicateCheckResult> {
    // Layer 1: SKU (exact match)
    if (product.sku) {
      const match = await this.productRepo.findOne({
        where: { sku: Raw((column) => `${skuKeySql(column)} = :key`, { key: skuKey(product.sku) }) },
        select: ['id'],
      });
      if (match) {
        return {
          isDuplicate: true,
          isPartialMatch: false,
          matchStrategy: 'sku',
          matchedProductId: match.id,
          confidence: 1.0,
        };
      }
    }

    // Layer 2: MPN (normalized exact match)
    if (product.mpn) {
      const normalized = this.normalizeMpn(product.mpn);
      const match = await this.productRepo.findOne({
        where: { mpnNormalized: normalized },
        select: ['id'],
      });
      if (match) {
        return {
          isDuplicate: true,
          isPartialMatch: false,
          matchStrategy: 'mpn',
          matchedProductId: match.id,
          confidence: 0.95,
        };
      }
    }

    // Layer 3: eBay Item ID (exact match)
    if (product.ebayItemId) {
      const match = await this.productRepo.findOne({
        where: { ebayItemId: product.ebayItemId },
        select: ['id'],
      });
      if (match) {
        return {
          isDuplicate: true,
          isPartialMatch: false,
          matchStrategy: 'ebay_item_id',
          matchedProductId: match.id,
          confidence: 1.0,
        };
      }
    }

    // Layer 4: UPC (exact match)
    const upc = normalizeCatalogUpc(product.upc);
    if (upc) {
      const match = await this.productRepo.findOne({
        where: { upc },
        select: ['id'],
      });
      if (match) {
        return {
          isDuplicate: true,
          isPartialMatch: false,
          matchStrategy: 'upc',
          matchedProductId: match.id,
          confidence: 1.0,
        };
      }
    }

    // Layer 5: Brand + MPN combination (normalized)
    if (product.brand && product.mpn) {
      const brandNorm = this.normalizeBrand(product.brand);
      const mpnNorm = this.normalizeMpn(product.mpn);
      const match = await this.productRepo.findOne({
        where: { brandNormalized: brandNorm, mpnNormalized: mpnNorm },
        select: ['id'],
      });
      if (match) {
        return {
          isDuplicate: true,
          isPartialMatch: false,
          matchStrategy: 'brand_mpn',
          matchedProductId: match.id,
          confidence: 0.9,
        };
      }
    }

    // Layer 6: Normalized title match (partial — flag for review)
    if (product.title) {
      const titleNorm = this.normalizeTitle(product.title);
      const match = await this.productRepo.findOne({
        where: { titleNormalized: titleNorm },
        select: ['id'],
      });
      if (match) {
        return {
          isDuplicate: false,
          isPartialMatch: true,
          matchStrategy: 'title_normalized',
          matchedProductId: match.id,
          confidence: 0.7,
        };
      }
    }

    // No match
    return {
      isDuplicate: false,
      isPartialMatch: false,
      matchStrategy: null,
      matchedProductId: null,
      confidence: 0,
    };
  }

  /**
   * Batch-optimized duplicate check using IN queries.
   * Returns a Map from an internal key to the check result.
   */
  async checkDuplicateBatch(
    products: Array<{
      index: number;
      sku?: string | null;
      mpn?: string | null;
      upc?: string | null;
      title?: string | null;
      brand?: string | null;
    }>,
    scope?: { organizationId?: string | null; vertical?: ProductVertical },
  ): Promise<Map<number, DuplicateCheckResult>> {
    const results = new Map<number, DuplicateCheckResult>();

    // UPC first. idx_catalog_upc is a GLOBAL unique index, not scoped by
    // organization/vertical, so a UPC held anywhere must be matched here.
    // Otherwise the insert (or an update that sets upc) fails the whole batch
    // transaction with a unique-key violation.
    const upcEntries = products.filter((p) => normalizeCatalogUpc(p.upc));
    if (upcEntries.length > 0) {
      const upcs = [
        ...new Set(upcEntries.map((p) => normalizeCatalogUpc(p.upc)!)),
      ];
      const existingByUpc = await this.productRepo
        .createQueryBuilder('p')
        .select(['p.id', 'p.upc', 'p.organizationId', 'p.vertical'])
        .where('p.upc IN (:...upcs)', { upcs })
        .getMany();
      const upcMap = new Map(existingByUpc.map((p) => [p.upc, p]));

      for (const entry of upcEntries) {
        const match = upcMap.get(normalizeCatalogUpc(entry.upc)!);
        if (!match) continue;
        results.set(
          entry.index,
          this.isInScope(match, scope)
            ? {
                isDuplicate: true,
                isPartialMatch: false,
                matchStrategy: 'upc',
                matchedProductId: match.id,
                confidence: 1.0,
              }
            : {
                isDuplicate: false,
                isPartialMatch: false,
                matchStrategy: UPC_OUTSIDE_SCOPE_STRATEGY,
                matchedProductId: match.id,
                confidence: 1.0,
              },
        );
      }
    }

    // Collect all SKUs for a batch lookup
    const skuEntries = products.filter((p) => p.sku && !results.has(p.index));
    if (skuEntries.length > 0) {
      const skus = skuEntries.map((p) => skuKey(p.sku));
      const existingBySkuQuery = this.productRepo
        .createQueryBuilder('p')
        .select(['p.id', 'p.sku'])
        .where(`${skuKeySql('p.sku')} IN (:...skus)`, { skus });
      if (scope?.organizationId)
        existingBySkuQuery.andWhere(
          'p.organization_id = :scopeOrganizationId',
          { scopeOrganizationId: scope.organizationId },
        );
      if (scope?.vertical)
        existingBySkuQuery.andWhere(
          scope.vertical === 'automotive'
            ? '(p.vertical = :scopeVertical OR p.vertical IS NULL)'
            : 'p.vertical = :scopeVertical',
          { scopeVertical: scope.vertical },
        );
      const existingBySku = await existingBySkuQuery.getMany();

      const skuMap = new Map(existingBySku.map((p) => [skuKey(p.sku), p.id]));

      for (const entry of skuEntries) {
        if (skuMap.has(skuKey(entry.sku))) {
          results.set(entry.index, {
            isDuplicate: true,
            isPartialMatch: false,
            matchStrategy: 'sku',
            matchedProductId: skuMap.get(skuKey(entry.sku))!,
            confidence: 1.0,
          });
        }
      }
    }

    // Collect remaining items for MPN batch lookup
    const mpnEntries = products.filter((p) => p.mpn && !results.has(p.index));
    if (mpnEntries.length > 0) {
      const mpns = mpnEntries.map((p) => this.normalizeMpn(p.mpn!));
      const existingByMpnQuery = this.productRepo
        .createQueryBuilder('p')
        .select(['p.id', 'p.mpnNormalized'])
        .where('p.mpn_normalized IN (:...mpns)', { mpns });
      if (scope?.organizationId)
        existingByMpnQuery.andWhere(
          'p.organization_id = :scopeOrganizationId',
          { scopeOrganizationId: scope.organizationId },
        );
      if (scope?.vertical)
        existingByMpnQuery.andWhere(
          scope.vertical === 'automotive'
            ? '(p.vertical = :scopeVertical OR p.vertical IS NULL)'
            : 'p.vertical = :scopeVertical',
          { scopeVertical: scope.vertical },
        );
      const existingByMpn = await existingByMpnQuery.getMany();

      const mpnMap = new Map(existingByMpn.map((p) => [p.mpnNormalized, p.id]));

      for (const entry of mpnEntries) {
        const norm = this.normalizeMpn(entry.mpn!);
        if (mpnMap.has(norm)) {
          results.set(entry.index, {
            isDuplicate: true,
            isPartialMatch: false,
            matchStrategy: 'mpn',
            matchedProductId: mpnMap.get(norm)!,
            confidence: 0.95,
          });
        }
      }
    }

    // Remaining items: title check (partial match → flag for review)
    const titleEntries = products.filter(
      (p) => p.title && !results.has(p.index),
    );
    if (titleEntries.length > 0) {
      const titles = titleEntries.map((p) => this.normalizeTitle(p.title!));
      const existingByTitleQuery = this.productRepo
        .createQueryBuilder('p')
        .select(['p.id', 'p.titleNormalized'])
        .where('p.title_normalized IN (:...titles)', { titles });
      if (scope?.organizationId)
        existingByTitleQuery.andWhere(
          'p.organization_id = :scopeOrganizationId',
          { scopeOrganizationId: scope.organizationId },
        );
      if (scope?.vertical)
        existingByTitleQuery.andWhere(
          scope.vertical === 'automotive'
            ? '(p.vertical = :scopeVertical OR p.vertical IS NULL)'
            : 'p.vertical = :scopeVertical',
          { scopeVertical: scope.vertical },
        );
      const existingByTitle = await existingByTitleQuery.getMany();

      const titleMap = new Map(
        existingByTitle.map((p) => [p.titleNormalized, p.id]),
      );

      for (const entry of titleEntries) {
        const norm = this.normalizeTitle(entry.title!);
        if (titleMap.has(norm)) {
          results.set(entry.index, {
            isDuplicate: false,
            isPartialMatch: true,
            matchStrategy: 'title_normalized',
            matchedProductId: titleMap.get(norm)!,
            confidence: 0.7,
          });
        }
      }
    }

    return results;
  }

  /* ── Normalization helpers ─────────────────────────────── */

  /** Same scope rules as the SKU/MPN/title batch queries above. */
  private isInScope(
    product: {
      organizationId: string | null;
      vertical: ProductVertical | null;
    },
    scope?: { organizationId?: string | null; vertical?: ProductVertical },
  ): boolean {
    if (scope?.organizationId && product.organizationId !== scope.organizationId)
      return false;
    if (scope?.vertical) {
      if (scope.vertical === 'automotive')
        return product.vertical === 'automotive' || product.vertical == null;
      return product.vertical === scope.vertical;
    }
    return true;
  }

  normalizeMpn(mpn: string): string {
    return mpn
      .toUpperCase()
      .replace(/[\s\-_.\/\\]+/g, '')
      .trim();
  }

  normalizeBrand(brand: string): string {
    return brand
      .toUpperCase()
      .replace(/[\s\-_.]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  normalizeTitle(title: string): string {
    return title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
