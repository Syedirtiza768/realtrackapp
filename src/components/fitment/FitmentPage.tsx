import { Link, useSearchParams } from 'react-router-dom';
import { ScanLine } from 'lucide-react';
import FitmentManager from './FitmentManager';

/**
 * /auto-parts/fitment?listing=<listing_records id>
 *
 * FitmentManager edits the fitment rows of ONE listing. The route used to mount
 * it with no listing, so its list never loaded and "Add" posted to
 * /api/fitment/listing/ (empty id). Without `?listing=` this page now explains
 * where fitment is edited instead (2026-12-19, audit §6).
 */
export default function FitmentPage() {
  const [params] = useSearchParams();
  const listingId = params.get('listing')?.trim() ?? '';
  if (listingId) return <FitmentManager listingId={listingId} />;

  return (
    <div className="mx-auto max-w-xl space-y-4 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center gap-2 text-lg font-semibold text-slate-900 dark:text-slate-100">
        <ScanLine size={20} aria-hidden="true" /> Fitment
      </div>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        This page edits the fitment of one listing and needs a listing link
        (<code className="text-xs">?listing=&lt;id&gt;</code>). A part&apos;s vehicle fitment usually comes from
        its donor vehicle, set in the part&apos;s details in Inventory or Catalog. Fitment findings and
        suggestions are reviewed in Product Info (PIM), and fitment an AI assistant proposes waits in AI approvals.
      </p>
      <div className="flex flex-wrap gap-2 text-sm">
        <Link to="/auto-parts/catalog?view=intake" className="rounded-lg bg-blue-600 px-3 py-2 font-medium text-white hover:bg-blue-700">Open Intake</Link>
        <Link to="/auto-parts/pim" className="rounded-lg border border-slate-300 px-3 py-2 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">Product Info (PIM)</Link>
        <Link to="/auto-parts/fitment/vin" className="rounded-lg border border-slate-300 px-3 py-2 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">VIN Lookup</Link>
      </div>
    </div>
  );
}
