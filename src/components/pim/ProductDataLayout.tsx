import type { ReactNode } from 'react';
import { ClipboardCheck, Gauge, Truck } from 'lucide-react';
import PageTabsLayout, { type PageTab } from '../layout/PageTabsLayout';

/**
 * "Product data": the two PIM pages under one menu entry (Phase 3 slice 6,
 * docs/audits/2026-12-19-phase3-plan.md). They keep their URLs and data:
 * /pim reads the pim_products master; /catalog/pim works on the pim_* columns of
 * catalog_products (review, production, reconciliation, store drafts).
 */
export const PRODUCT_DATA_TABS: readonly PageTab[] = [
  {
    to: '/auto-parts/pim',
    label: 'Quality & readiness',
    hint: 'eBay readiness, findings and enrichment suggestions for every product in the PIM master; exports for Seller Hub.',
    permission: 'pim.view',
    icon: Gauge,
  },
  {
    to: '/auto-parts/catalog/pim',
    label: 'Review & stock',
    hint: 'Review and approve catalogue stock, follow daily production and store reconciliation, send store drafts or add parts to My Store.',
    permission: 'catalog.view',
    icon: ClipboardCheck,
  },
  {
    to: '/auto-parts/catalog/motors-filters',
    label: 'Motors readiness',
    hint: 'Filter imported catalogue products by eBay Motors readiness, routing, price band and localisation.',
    permission: 'catalog.view',
    icon: Truck,
  },
];

export default function ProductDataLayout({ children }: { children: ReactNode }) {
  return (
    <PageTabsLayout title="Product data" tabs={PRODUCT_DATA_TABS}>
      {children}
    </PageTabsLayout>
  );
}
