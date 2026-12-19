import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { HardDrive, PlusCircle, Upload, Workflow } from 'lucide-react';
import { usePermissions } from '../../hooks/usePermissions';

/**
 * "Add products": the three Auto Parts intake paths under one heading
 * (Phase 3 slice 5, docs/audits/2026-12-19-phase3-plan.md).
 *
 * The pages keep their own URLs (/listings/new, /pipeline incl. ?job=,
 * /catalog/import) because other screens deep-link to them; this layout only
 * adds a shared tab bar that says which path to use for what.
 */
export const ADD_PRODUCT_TABS = [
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
] as const;

export default function AddProductsLayout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { has } = usePermissions();
  const tabs = ADD_PRODUCT_TABS.filter((tab) => has(tab.permission));
  const active = tabs.find((tab) => pathname === tab.to || pathname.startsWith(`${tab.to}/`));

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">Add products</p>
            <nav aria-label="Add products" className="mt-1 flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
              {tabs.map((tab) => {
                const isActive = tab === active;
                return (
                  <Link
                    key={tab.to}
                    to={tab.to}
                    aria-current={isActive ? 'page' : undefined}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm ${
                      isActive
                        ? 'bg-white font-medium text-slate-900 shadow-sm dark:bg-slate-700 dark:text-slate-100'
                        : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100'
                    }`}
                  >
                    <tab.icon size={14} aria-hidden="true" />
                    {tab.label}
                  </Link>
                );
              })}
            </nav>
          </div>
          {has('image_drive.view') && (
            <Link
              to="/auto-parts/image-drive"
              className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100"
            >
              <HardDrive size={13} aria-hidden="true" /> Upload photos to Image Drive
            </Link>
          )}
        </div>
        {active && <p className="text-xs text-slate-500 dark:text-slate-400">{active.hint}</p>}
      </div>
      {children}
    </div>
  );
}
