/**
 * The Workbench part of the one detail panel (Phase 3 slice 3d, 2026-12-19).
 *
 * The Catalog detail panel (CatalogInventoryDetailModal) is the single panel
 * for a part, opened from both Catalog and Workbench. This section adds what
 * only the old Workbench panel (InventoryDetailModal, removed) showed:
 * part numbers and description, readiness (missing fields and AI enrichment
 * with run / retry), the marketplace versions, the live eBay store listings,
 * the pipeline job, and part fitments when the catalogue has none.
 *
 * Data: GET /api/inventory/listings/:id/detail and
 * /enrichment-status, both organization/store scoped since 3a. Hidden for
 * users without `inventory.view`.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Car,
  CheckCircle2,
  ExternalLink,
  Globe,
  Hash,
  ListChecks,
  Loader2,
  Sparkles,
  Workflow,
} from 'lucide-react';
import {
  useEnrichmentStatus,
  useInventoryDetail,
  useRetryInventoryEnrichment,
} from '../../lib/inventoryApi';
import { usePermissions } from '../../hooks/usePermissions';

interface Props {
  listingId: string;
  /** Show the part_fitments rows (only when the catalogue has no fitment of its own). */
  showPartFitments: boolean;
}

const sectionClass = 'border-b border-slate-100 py-4 dark:border-slate-800';
const headingClass =
  'mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400';

const MARKETPLACE_CURRENCY: Record<string, string> = {
  EBAY_US: 'USD',
  EBAY_MOTORS_US: 'USD',
  EBAY_AU: 'AUD',
  EBAY_DE: 'EUR',
  EBAY_GB: 'GBP',
};

const STAGE_LABELS: Record<string, string> = {
  vision_lookup: 'Detecting the part from photos…',
  enrichment: 'Enriching the listing…',
  generating_us: 'Writing the US eBay listing…',
  generating_au: 'Writing the AU eBay listing…',
  generating_de: 'Writing the DE eBay listing…',
};

function formatMoney(value: number | null, marketplaceId: string): string {
  if (value == null) return '—';
  const currency = MARKETPLACE_CURRENCY[marketplaceId] ?? 'USD';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value);
  } catch {
    return value.toFixed(2);
  }
}

function stripHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return doc.body.textContent ?? '';
}

function text(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s : null;
}

export default function ListingInsightsSection({ listingId, showPartFitments }: Props) {
  const { has } = usePermissions();
  const canView = has('inventory.view');
  const canEnrich = has('inventory.enrich');
  const qc = useQueryClient();
  const detail = useInventoryDetail(canView ? listingId : null);
  const status = useEnrichmentStatus(canView ? listingId : null);
  const retry = useRetryInventoryEnrichment();
  const [enrichError, setEnrichError] = useState<string | null>(null);
  const [showDescription, setShowDescription] = useState(false);

  if (!canView) return null;
  if (detail.isLoading) {
    return (
      <div className={`${sectionClass} flex items-center gap-2 text-xs text-slate-500`}>
        <Loader2 size={14} className="animate-spin" /> Loading part details…
      </div>
    );
  }
  const data = detail.data;
  if (!data) return null;

  const listing = data.listing;
  const numbers: Array<[string, string | null]> = [
    ['MPN', text(listing.cManufacturerPartNumber)],
    ['OEM part #', text(listing.cOeOemPartNumber)],
    ['UPC', text(listing.pUpc)],
    ['ePID', text(listing.pEpid)],
    ['Category ID', text(listing.categoryId)],
    ['Features', text(listing.cFeatures)],
  ];
  const shownNumbers = numbers.filter(([, v]) => v);
  const description = text(listing.description);

  const enrichStatus = status.data?.status ?? data.enrichmentStatus;
  const stage = status.data?.stage ?? null;
  const enriching = enrichStatus === 'enriching' || enrichStatus === 'ready';

  const runEnrichment = () => {
    setEnrichError(null);
    retry.mutate(listingId, {
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: ['enrichment-status', listingId] });
      },
      onError: (err) =>
        setEnrichError(err instanceof Error ? err.message : 'Could not start enrichment'),
    });
  };

  return (
    <>
      {(shownNumbers.length > 0 || description) && (
        <div className={sectionClass}>
          <p className={headingClass}>
            <Hash size={14} />
            Part numbers &amp; details
          </p>
          {shownNumbers.length > 0 && (
            <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
              {shownNumbers.map(([label, value]) => (
                <div key={label} className="flex gap-2">
                  <dt className="shrink-0 text-slate-500 dark:text-slate-400">{label}</dt>
                  <dd className="min-w-0 break-words font-mono text-slate-800 dark:text-slate-200">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {description && (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setShowDescription((v) => !v)}
                className="text-xs text-blue-600 hover:underline dark:text-blue-400"
              >
                {showDescription ? 'Hide description' : 'Show description'}
              </button>
              {showDescription && (
                <p className="mt-1 max-h-40 overflow-y-auto text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  {stripHtml(description)}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <div className={sectionClass}>
        <p className={headingClass}>
          <ListChecks size={14} />
          Readiness
        </p>
        {data.missingFields.length > 0 ? (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {data.missingFields.map((field) => (
              <span
                key={field}
                className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-300"
              >
                Missing {field}
              </span>
            ))}
          </div>
        ) : (
          <p className="mb-2 text-xs text-emerald-600 dark:text-emerald-400">No required fields missing.</p>
        )}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {enriching && (
            <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <Loader2 size={14} className="animate-spin text-violet-500" />
              {(stage && STAGE_LABELS[stage]) || 'AI enrichment running…'}
            </span>
          )}
          {enrichStatus === 'completed' && (
            <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 size={14} /> AI enrichment done
            </span>
          )}
          {enrichStatus === 'needs_review' && (
            <span className="inline-flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
              <AlertTriangle size={14} /> Enrichment needs review (category or fitment)
            </span>
          )}
          {enrichStatus === 'failed' && (
            <span className="inline-flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
              <AlertTriangle size={14} /> Enrichment failed
            </span>
          )}
          {enrichStatus === 'idle' && (
            <span className="text-slate-500 dark:text-slate-400">Not enriched by AI.</span>
          )}
          {canEnrich && !enriching && (
            <button
              type="button"
              onClick={runEnrichment}
              disabled={retry.isPending}
              className="inline-flex items-center gap-1 rounded-lg border border-violet-200 px-2.5 py-1 text-xs font-medium text-violet-700 hover:bg-violet-50 disabled:opacity-50 dark:border-violet-800 dark:text-violet-300 dark:hover:bg-violet-950/30"
            >
              {retry.isPending ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
              {enrichStatus === 'idle' ? 'Run AI enrichment' : 'Run enrichment again'}
            </button>
          )}
        </div>
        {enrichError && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{enrichError}</p>}
        {data.pipelineJob && (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
            <Workflow size={14} />
            Pipeline job <span className="font-mono">{data.pipelineJob.id.slice(0, 8)}</span>
            <span className="capitalize">({data.pipelineJob.status.replace(/_/g, ' ')})</span>
            <Link
              to={`/auto-parts/pipeline?job=${data.pipelineJob.id}`}
              className="text-blue-600 hover:underline dark:text-blue-400"
            >
              View
            </Link>
          </p>
        )}
      </div>

      {(data.marketplaceVariants.length > 0 || data.storeListings.length > 0) && (
        <div className={sectionClass}>
          <p className={headingClass}>
            <Globe size={14} />
            Where it is listed
          </p>
          {data.marketplaceVariants.length > 0 && (
            <ul className="mb-3 space-y-1.5">
              {data.marketplaceVariants.map((v) => (
                <li
                  key={v.listingId}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800/50"
                >
                  <span className="min-w-0">
                    <span className="font-medium text-slate-700 dark:text-slate-200">{v.marketplace ?? 'US'}</span>
                    <span className="ml-2 capitalize text-slate-500 dark:text-slate-400">{v.status}</span>
                    {v.title && (
                      <span className="ml-2 block truncate text-slate-500 dark:text-slate-400 sm:inline">{v.title}</span>
                    )}
                  </span>
                  {v.ebayListingId && (
                    <a
                      href={`https://www.ebay.com/itm/${v.ebayListingId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 text-blue-600 hover:text-blue-500 dark:text-blue-400"
                      aria-label={`Open the ${v.marketplace ?? 'US'} eBay listing`}
                    >
                      <ExternalLink size={14} />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
          {data.storeListings.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    <th className="pb-1.5 pr-2 font-medium">eBay store</th>
                    <th className="pb-1.5 pr-2 font-medium">Site</th>
                    <th className="pb-1.5 pr-2 font-medium">Price</th>
                    <th className="pb-1.5 pr-2 font-medium">Qty</th>
                    <th className="pb-1.5 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.storeListings.map((s) => (
                    <tr
                      key={`${s.storeId}-${s.marketplaceId}`}
                      className="border-b border-slate-100 dark:border-slate-800"
                    >
                      <td className="py-1.5 pr-2 text-slate-700 dark:text-slate-200">
                        {s.listingUrl ? (
                          <a
                            href={s.listingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-blue-600 hover:underline dark:text-blue-400"
                          >
                            {s.storeName}
                            <ExternalLink size={11} />
                          </a>
                        ) : (
                          s.storeName
                        )}
                      </td>
                      <td className="py-1.5 pr-2 font-mono text-slate-500">{s.marketplaceId.replace('EBAY_', '')}</td>
                      <td className="py-1.5 pr-2">{formatMoney(s.price, s.marketplaceId)}</td>
                      <td className="py-1.5 pr-2">{s.quantity ?? '—'}</td>
                      <td className="py-1.5 capitalize">{s.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {showPartFitments && data.fitments.length > 0 && (
        <div className={sectionClass}>
          <p className={headingClass}>
            <Car size={14} />
            Fitments found for this part ({data.fitments.length})
          </p>
          <ul className="max-h-40 space-y-0.5 overflow-y-auto font-mono text-xs text-slate-600 dark:text-slate-400">
            {data.fitments.slice(0, 30).map((f) => (
              <li key={f.id}>
                {f.yearStart === f.yearEnd ? f.yearStart : `${f.yearStart}–${f.yearEnd}`} {f.make} {f.model}
                {f.submodel ? ` ${f.submodel}` : ''}
              </li>
            ))}
          </ul>
          {data.fitments.length > 30 && (
            <p className="mt-1 text-xs text-slate-500">+{data.fitments.length - 30} more</p>
          )}
        </div>
      )}
    </>
  );
}
