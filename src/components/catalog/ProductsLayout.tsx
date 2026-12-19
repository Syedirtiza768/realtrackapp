import type { ReactNode } from 'react';
import { Car, Database } from 'lucide-react';
import PageTabsLayout, { type PageTab } from '../layout/PageTabsLayout';

/**
 * Catalog and VIN lookup under one menu entry (Phase 3 slice 2,
 * docs/audits/2026-12-19-phase3-plan.md). The Inventory workbench tab became
 * Catalog's Intake view in slice 3f; /auto-parts/inventory redirects there.
 * Warehouse stock is Stock.
 */
export const PRODUCT_TABS: readonly PageTab[] = [
  {
    to: '/auto-parts/catalog',
    label: 'Catalog',
    hint: 'Search every product, edit in bulk, set shipping policies and publish to eBay. The Intake view prepares parts entered with Add part: photos, storage location, identification and enrichment.',
    permission: 'catalog.view',
    icon: Database,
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
