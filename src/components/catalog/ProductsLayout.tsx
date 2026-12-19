import type { ReactNode } from 'react';
import { Car, Database, Wrench } from 'lucide-react';
import PageTabsLayout, { type PageTab } from '../layout/PageTabsLayout';

/**
 * Catalog and the Inventory workbench under one menu entry (Phase 3 slice 2,
 * docs/audits/2026-12-19-phase3-plan.md). Both list the same listing_records
 * rows; they keep their own URLs (/catalog, /inventory) and screens until the
 * shared detail panel of slice 3 lets them become one list.
 * "Workbench" is the page formerly titled Inventory; warehouse stock is Stock.
 */
export const PRODUCT_TABS: readonly PageTab[] = [
  {
    to: '/auto-parts/catalog',
    label: 'Catalog',
    hint: 'Search every product, edit in bulk, set shipping policies and publish to eBay.',
    permission: 'catalog.view',
    icon: Database,
  },
  {
    to: '/auto-parts/inventory',
    label: 'Workbench',
    hint: 'Prepare parts before they are listed: photos, storage location, part lookup and enrichment, then send them to the catalog. Warehouse quantities live under Stock.',
    permission: 'inventory.view',
    icon: Wrench,
  },
  {
    to: '/auto-parts/fitment/vin',
    label: 'VIN lookup',
    hint: 'Decode a VIN and list the products that fit that vehicle; export the matches.',
    permission: 'fitment.view',
    icon: Car,
  },
];

export default function ProductsLayout({ children }: { children: ReactNode }) {
  return (
    <PageTabsLayout title="Products" tabs={PRODUCT_TABS}>
      {children}
    </PageTabsLayout>
  );
}
