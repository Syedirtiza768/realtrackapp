import { BadRequestException } from '@nestjs/common';
import type { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import type { PipelineImage } from './entities/fashion-publish.entities.js';
import { EBAY_TITLE_MAX } from './fashion-compliance.rules.js';
import { attributeKeyForAspect } from './fashion-enrichment.service.js';
import { measurementUnit } from './fashion-studio.rules.js';

/** Fields whose change needs a new AI check (the photos or what the item is). */
export const RECHECK_FIELDS = /^(title|brand|categoryId|leadPhoto|dropPhoto)$/;

/** Fields a Studio fix (a person's or the AI fixer's) may write. */
export const STUDIO_FIX_FIELDS =
  /^(title|description|brand|categoryId|price|quantity|measurementsUnit|leadPhoto|dropPhoto|aspect:.+)$/;

export const studioFieldLabel = (field: string) =>
  field.startsWith('aspect:')
    ? field.slice('aspect:'.length)
    : field === 'categoryId'
      ? 'category'
      : field === 'leadPhoto' || field === 'dropPhoto'
        ? 'photos'
        : field === 'measurementsUnit'
          ? 'measurement unit'
          : field;

/**
 * Write one Studio fix to the catalogue product (in memory; the caller saves).
 * Returns the previous value. Throws BadRequestException on a bad value.
 */
export function writeStudioField(
  product: CatalogProduct,
  images: Pick<PipelineImage, 'hash' | 'index' | 'sourceUrl'>[],
  field: string,
  value: string,
): unknown {
  const v = value.trim();
  const attrs = {
    ...((product.verticalAttributes ?? {}) as Record<string, unknown>),
  };
  const photoUrl = () => {
    const img = images.find((i) => i.hash === v || String(i.index) === v);
    if (!img || !(product.imageUrls ?? []).includes(img.sourceUrl))
      throw new BadRequestException('Photo not found on this listing');
    return img.sourceUrl;
  };
  switch (true) {
    case field === 'title': {
      if (!v || v.length > EBAY_TITLE_MAX)
        throw new BadRequestException(
          `Title must be 1–${EBAY_TITLE_MAX} characters`,
        );
      const b = product.title;
      product.title = v;
      return b;
    }
    case field === 'description': {
      const b = product.description;
      product.description = v || null;
      return b;
    }
    case field === 'brand': {
      const b = product.brand;
      product.brand = v || null;
      attrs.brand = v;
      product.verticalAttributes = attrs as CatalogProduct['verticalAttributes'];
      return b;
    }
    case field === 'categoryId': {
      if (!/^\d{1,20}$/.test(v))
        throw new BadRequestException('Category must be an eBay category ID');
      const b = product.categoryId;
      product.categoryId = v;
      product.categoryName = null;
      return b;
    }
    case field === 'price': {
      const n = Number(v);
      if (!/^\d{1,7}(\.\d{1,2})?$/.test(v) || !(n > 0))
        throw new BadRequestException(
          'Price must be a positive amount, e.g. 24.99',
        );
      const b = product.price;
      product.price = Math.round(n * 100) / 100;
      return b;
    }
    case field === 'measurementsUnit': {
      // Confirms the unit of the imported measurements (the listing editor's
      // "Confirm inches / centimetres"); clears the build's unit check.
      const unit = measurementUnit(v);
      if (!unit)
        throw new BadRequestException('Measurement unit must be in or cm');
      const b = {
        measurementsUnit: attrs.measurementsUnit ?? null,
        _measurementUnitReviewRequired:
          attrs._measurementUnitReviewRequired ?? null,
      };
      attrs.measurementsUnit = unit;
      attrs._measurementUnitReviewRequired = false;
      attrs._confirmedKeys = [
        ...new Set([
          ...((attrs._confirmedKeys as string[]) ?? []),
          'measurementsUnit',
        ]),
      ];
      product.verticalAttributes = attrs as CatalogProduct['verticalAttributes'];
      return b;
    }
    case field === 'quantity': {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0 || n > 9999)
        throw new BadRequestException('Quantity must be a whole number');
      const b = product.quantity;
      product.quantity = n;
      return b;
    }
    case field === 'leadPhoto': {
      const url = photoUrl();
      const b = [...(product.imageUrls ?? [])];
      product.imageUrls = [url, ...b.filter((u) => u !== url)];
      return b;
    }
    case field === 'dropPhoto': {
      const url = photoUrl();
      const b = [...(product.imageUrls ?? [])];
      if (b.length <= 1)
        throw new BadRequestException('Cannot remove the only photo');
      product.imageUrls = b.filter((u) => u !== url);
      attrs._studioRemovedImageUrls = [
        ...new Set([
          ...((attrs._studioRemovedImageUrls as string[]) ?? []),
          url,
        ]),
      ];
      product.verticalAttributes = attrs as CatalogProduct['verticalAttributes'];
      return b;
    }
    case field.startsWith('aspect:'): {
      const name = field.slice('aspect:'.length).trim();
      if (!name) throw new BadRequestException('Aspect name is missing');
      const key = attributeKeyForAspect(product, name);
      if (key) {
        const b = attrs[key] ?? null;
        attrs[key] = v;
        product.verticalAttributes =
          attrs as CatalogProduct['verticalAttributes'];
        return b;
      }
      const names = [...((attrs.customAspectNames as string[]) ?? [])];
      const values = [...((attrs.customAspectValues as string[]) ?? [])];
      const at = names.findIndex((n) => n.toLowerCase() === name.toLowerCase());
      const b = at >= 0 ? values[at] : null;
      if (at >= 0) values[at] = v;
      else {
        names.push(name);
        values.push(v);
      }
      attrs.customAspectNames = names;
      attrs.customAspectValues = values;
      product.verticalAttributes = attrs as CatalogProduct['verticalAttributes'];
      return b;
    }
    default:
      throw new BadRequestException(
        `Field ${field} cannot be fixed from the report`,
      );
  }
}

/** Record fields as fixed, so the stored AI result never overwrites them. */
export function markStudioFixedFields(product: CatalogProduct, fields: string[]) {
  const attrs = {
    ...((product.verticalAttributes ?? {}) as Record<string, unknown>),
  };
  attrs._studioFixedFields = [
    ...new Set([
      ...((attrs._studioFixedFields as string[]) ?? []),
      ...fields.map((f) => (f === 'dropPhoto' ? 'leadPhoto' : f)),
    ]),
  ];
  product.verticalAttributes = attrs as CatalogProduct['verticalAttributes'];
}
