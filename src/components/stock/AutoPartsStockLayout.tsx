import type { ReactNode } from 'react';
import { SearchCode, Warehouse } from 'lucide-react';
import PageTabsLayout, { type PageTab } from '../layout/PageTabsLayout';

/**
 * Auto Parts "Stock": warehouse stock and the part-number lookup under one menu
 * entry (Phase 3 slice 6). Only the Auto Parts routes use it; StockWorkspace is
 * also mounted for Fashion and B&I without this tab bar.
 */
export const AUTO_PARTS_STOCK_TABS: readonly PageTab[] = [
  {
    to: '/auto-parts/stock',
    label: 'Warehouse stock',
    hint: 'Stock levels, item locations, picking, transfers and counts, warehouses and the stock ledger.',
    permission: 'stock.view',
    icon: Warehouse,
  },
  {
    to: '/auto-parts/pim-stock',
    label: 'Part lookup',
    hint: 'Check whether a part number (MPN or OE) is in stock and where it sits, optionally for a VIN.',
    permission: 'pim.stock.lookup',
    icon: SearchCode,
  },
];

export default function AutoPartsStockLayout({ children }: { children: ReactNode }) {
  return (
    <PageTabsLayout title="Stock" tabs={AUTO_PARTS_STOCK_TABS}>
      {children}
    </PageTabsLayout>
  );
}
