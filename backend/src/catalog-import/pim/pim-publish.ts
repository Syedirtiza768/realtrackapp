import type { CatalogProduct } from '../entities/catalog-product.entity.js';

export function pimPublishBlock(
  product: CatalogProduct | null | undefined,
  outgoingCondition?: string,
): string | undefined {
  if (!product || (product.vertical && product.vertical !== 'automotive'))
    return;
  if (
    product.pimStockSource === 'donor_600' ||
    product.pimStockSource === 'used_vendor'
  )
    return 'This PIM stock source is reserved for offline sales';
  if (product.pimEngineCondition === 'ENG WD')
    return 'Water-damaged engines are held until the selling group is agreed';
  if (
    (product.pimProductionType === 'catalog' ||
      product.pimPartClass === 'engine') &&
    product.pimReviewState !== 'approved'
  )
    return 'Complete the PIM inspection and owner approval before publishing this part';
  if (
    product.pimProductionType === 'catalog' &&
    !(Number(product.quantity) > 0)
  )
    return 'Catalog Listing has no available catalog quantity';
  if (
    product.pimEngineCondition === 'ENG PO' &&
    (product.conditionId !== '7000' ||
      (outgoingCondition && outgoingCondition !== 'FOR_PARTS_OR_NOT_WORKING'))
  )
    return 'Set the eBay condition to For parts or not working (7000) for an ENG PO engine';
}
