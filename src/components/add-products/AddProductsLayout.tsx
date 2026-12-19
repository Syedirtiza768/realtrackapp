import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { HardDrive, PlusCircle, Upload, Workflow } from 'lucide-react';
import { usePermissions } from '../../hooks/usePermissions';
import PageTabsLayout, { type PageTab } from '../layout/PageTabsLayout';

/**
 * "Add products": the three Auto Parts intake paths under one heading
 * (Phase 3 slice 5). The pages keep their own URLs (/listings/new, /pipeline
 * incl. ?job=, /catalog/import) because other screens deep-link to them.
 */
export const ADD_PRODUCT_TABS: readonly PageTab[] = [
  {
    to: '/auto-parts/listings/new',
    label: 'One part',
    hint: 'Enter a single part by hand, with photos and a part-number lookup.',
    permission: 'listings.create',
    icon: PlusCircle,
  },
  {
    to: '/auto-parts/pipeline',
    label: 'Spreadsheet pipeline',
    hint: 'Upload an Excel or CSV sheet for a team; titles, categories and fitment are optimised before the rows join the catalogue.',
    permission: 'pipeline.view',
    icon: Workflow,
  },
  {
    to: '/auto-parts/catalog/import',
    label: 'Catalogue file import',
    hint: 'Map a catalogue or eBay File Exchange file (CSV, .xlsx, .xls) straight into the product master, with a compliance check.',
    permission: 'catalog.import',
    icon: Upload,
  },
];

export default function AddProductsLayout({ children }: { children: ReactNode }) {
  const { has } = usePermissions();
  return (
    <PageTabsLayout
      title="Add products"
      tabs={ADD_PRODUCT_TABS}
      aside={
        has('image_drive.view') ? (
          <Link
            to="/auto-parts/image-drive"
            className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100"
          >
            <HardDrive size={13} aria-hidden="true" /> Upload photos to Image Drive
          </Link>
        ) : undefined
      }
    >
      {children}
    </PageTabsLayout>
  );
}
