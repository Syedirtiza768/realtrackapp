import type { CatalogProduct } from '../entities/catalog-product.entity.js';
import {
  isPimDate,
  PIM_PRODUCTION_TYPES,
  PIM_STOCK_SOURCES,
} from './pim-fields.js';

export const PIM_IMPORT_FIELDS = {
  'stock source': 'pimStockSource',
  'production type': 'pimProductionType',
  'produced on': 'pimProducedOn',
  'stocked on': 'pimStockedOn',
  'sellerpundit bin reference': 'pimBinReference',
  'vendor discount percent': 'pimVendorDiscount',
} as const;

export function readPimImport(
  data: Record<string, string>,
):
  | { fields: Partial<CatalogProduct>; error?: never }
  | { fields?: never; error: string } {
  const source = data.pimStockSource?.trim().toLowerCase();
  const production = data.pimProductionType
    ?.trim()
    .toLowerCase()
    .replace(/ listing$/, '');
  const produced = data.pimProducedOn?.trim();
  const stocked = data.pimStockedOn?.trim();
  const bin = data.pimBinReference?.trim();
  const discount = data.pimVendorDiscount?.trim();
  const fields: Partial<CatalogProduct> = {};
  if (!(source || production || produced || stocked || bin || discount))
    return { fields };
  const stockSource = PIM_STOCK_SOURCES.find((value) => value === source);
  const productionType = PIM_PRODUCTION_TYPES.find(
    (value) => value === production,
  );
  if (!stockSource || stockSource === 'used_vendor' || !data.sku?.trim())
    return {
      error: 'PIM intake requires an active stock-source code and a stable SKU',
    };
  if (production && !productionType)
    return {
      error: 'Production type must be Studio Listing or Catalog Listing',
    };
  if (productionType && stockSource !== 'blackline')
    return {
      error: 'Studio and Catalog intake belongs to Blackline owned used stock',
    };
  if ((produced && !isPimDate(produced)) || (stocked && !isPimDate(stocked)))
    return {
      error: 'PIM dates must be real calendar dates in YYYY-MM-DD format',
    };
  if (bin && bin.length > 120) return { error: 'Bin reference is too long' };
  if (discount) {
    const price = Number(data.price);
    const percent = Number(discount);
    if (
      stockSource !== 'new_vendor' ||
      !/^\d+(\.\d{1,2})?$/.test(discount) ||
      percent > 100 ||
      !/^\d+(\.\d{1,2})?$/.test(data.price?.trim() ?? '') ||
      !(price > 0) ||
      price >= 1e10
    )
      return {
        error:
          'Discount requires new-vendor stock, a positive sheet price and a percentage from 0 to 100',
      };
    fields.price = Math.round(price * (100 - percent)) / 100;
  }
  fields.pimStockSource = stockSource;
  if (productionType) fields.pimProductionType = productionType;
  if (produced) fields.pimProducedOn = produced;
  if (stocked) fields.pimStockedOn = stocked;
  if (bin) fields.pimBinReference = bin;
  return { fields };
}
