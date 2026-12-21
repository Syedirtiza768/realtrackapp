import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Images } from 'lucide-react';
import {
  getFailedFolders,
  getPhotoListings,
  getPhotoListingsSummary,
  queueExistingFolders,
  resolvePhotoListing,
  retryFailedFolders,
  type PhotoListingItem,
  type PhotoOutcome,
  type ResolveInput,
} from '../../lib/photoListingsApi';
import { toProxyUrl } from '../../lib/imageUrl';
import OptimizedImage from '../ui/OptimizedImage';

type Tab = PhotoOutcome | 'failed';

const TABS: Array<{ key: Tab; label: string; empty: string }> = [
  { key: 'review', label: 'Needs review', empty: 'Nothing is waiting for you.' },
  { key: 'created', label: 'Listings made', empty: 'No listings made from photos yet.' },
  { key: 'existing', label: 'Already listed', empty: 'No folder matched an existing listing yet.' },
  { key: 'dismissed', label: 'Dismissed', empty: 'Nothing dismissed.' },
  { key: 'failed', label: 'Failed folders', empty: 'No folder failed.' },
];

const INPUT =
  'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-700 dark:text-white';
const BUTTON =
  'rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200 dark:hover:bg-slate-600';
const PRIMARY =
  'rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60';

const when = (iso: string) =>
  new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/** The PC checks in every few minutes; longer silence means it is off. */
const WORKER_SILENT_MS = 60 * 60_000;

function Photos({ item }: { item: PhotoListingItem }) {
  return (
    <div className="grid w-32 shrink-0 grid-cols-2 gap-1 self-start">
      {item.thumbnails.map((url) => (
        <OptimizedImage
          key={url}
          src={toProxyUrl(url)}
          alt={`Photo of ${item.folderName}`}
          className="aspect-square w-full rounded object-cover"
        />
      ))}
    </div>
  );
}

function ReviewForm({ item, onDone }: { item: PhotoListingItem; onDone: () => void }) {
  const [sku, setSku] = useState(item.sku ?? '');
  const [partNumber, setPartNumber] = useState(item.partNumber ?? '');
  const [brand, setBrand] = useState(item.brand ?? '');
  const [partName, setPartName] = useState(item.partName ?? '');
  const resolve = useMutation({
    mutationFn: (input: ResolveInput) => resolvePhotoListing(item.id, input),
    onSuccess: onDone,
  });
  const fields: Array<[string, string, (v: string) => void]> = [
    ['SKU', sku, setSku],
    ['Part number', partNumber, setPartNumber],
    ['Brand', brand, setBrand],
    ['Part', partName, setPartName],
  ];
  return (
    <form
      className="mt-3 space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        resolve.mutate({ action: 'create', sku, partNumber, brand, partName });
      }}
    >
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {fields.map(([label, value, set]) => (
          <label key={label} className="text-xs text-slate-500 dark:text-slate-400">
            {label}
            <input value={value} onChange={(e) => set(e.target.value)} className={INPUT} />
          </label>
        ))}
      </div>
      {resolve.isError && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {(resolve.error as Error).message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={resolve.isPending || !sku.trim()} className={PRIMARY}>
          Create listing
        </button>
        <button
          type="button"
          disabled={resolve.isPending}
          className={BUTTON}
          onClick={() => resolve.mutate({ action: 'retry' })}
        >
          Read photos again
        </button>
        <button
          type="button"
          disabled={resolve.isPending}
          className={BUTTON}
          onClick={() => resolve.mutate({ action: 'dismiss' })}
        >
          Dismiss
        </button>
      </div>
    </form>
  );
}

function ItemRow({ item, onDone }: { item: PhotoListingItem; onDone: () => void }) {
  return (
    <li className="flex gap-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
      <Photos item={item} />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-slate-900 dark:text-white">
          {item.title || item.partName || 'Not identified'}
        </p>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {item.sku ?? 'No SKU'} · folder {item.folderName} · {when(item.updatedAt)}
        </p>
        {item.reasons.length > 0 && (
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-amber-700 dark:text-amber-400">
            {item.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        )}
        {item.outcome === 'review' ? (
          <ReviewForm item={item} onDone={onDone} />
        ) : (
          item.catalogProductId && (
            <Link
              to={`/auto-parts/catalog/products/${item.catalogProductId}`}
              className="mt-2 inline-block text-sm font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              Open in catalog
            </Link>
          )
        )}
      </div>
    </li>
  );
}

/** Image Drive part folders turned into listings (docs/architecture/PHOTO_LISTINGS.md). */
export default function PhotoListingsPage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('review');
  const [page, setPage] = useState(1);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['photo-listings'] });
  };

  const { data: summary } = useQuery({
    queryKey: ['photo-listings', 'summary'],
    queryFn: getPhotoListingsSummary,
    refetchInterval: 30_000,
  });
  const list = useQuery({
    queryKey: ['photo-listings', 'items', tab, page],
    queryFn: () => getPhotoListings(tab as PhotoOutcome, page),
    enabled: tab !== 'failed',
  });
  const failed = useQuery({
    queryKey: ['photo-listings', 'failed'],
    queryFn: getFailedFolders,
    enabled: tab === 'failed',
  });
  const queueAll = useMutation({ mutationFn: queueExistingFolders, onSuccess: refresh });
  const retryAll = useMutation({ mutationFn: retryFailedFolders, onSuccess: refresh });

  const waiting = (summary?.jobs.queued ?? 0) + (summary?.jobs.claimed ?? 0);
  const worker = summary?.worker ?? null;
  const silent = worker ? Date.now() - Date.parse(worker.at) > WORKER_SILENT_MS : true;
  const problem = !summary
    ? null
    : worker?.problem ||
      (silent && waiting > 0
        ? worker
          ? `The PC that reads the photos (${worker.host}) last checked in ${when(worker.at)}. Folders wait until it is on.`
          : 'No PC is set up to read the photos yet. Folders wait in the queue.'
        : null);
  const count = (key: Tab) =>
    key === 'failed' ? (summary?.jobs.failed ?? 0) : (summary?.items[key] ?? 0);
  const active = TABS.find((t) => t.key === tab)!;
  const items = list.data?.items ?? [];
  const pages = list.data ? Math.ceil(list.data.total / list.data.pageSize) : 1;
  const loading = tab === 'failed' ? failed.isLoading : list.isLoading;
  const error = (tab === 'failed' ? failed.error : list.error) as Error | null;

  return (
    <div className="space-y-4 p-6">
      <div className="flex flex-wrap items-center gap-3">
        <Images className="h-6 w-6 text-blue-500" aria-hidden="true" />
        <h1 className="text-xl font-semibold text-slate-900 dark:text-white">Listings from photos</h1>
        <span className="text-sm text-slate-500 dark:text-slate-400">
          {waiting.toLocaleString()} {waiting === 1 ? 'folder' : 'folders'} waiting
        </span>
        <div className="ml-auto flex items-center gap-3">
          <Link
            to="/auto-parts/image-drive"
            className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Image Drive
          </Link>
          {(summary?.unqueued ?? 0) > 0 && (
            <button
              className={BUTTON}
              disabled={queueAll.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    `Read ${summary!.unqueued.toLocaleString()} older folders as well? New uploads always go first.`,
                  )
                ) {
                  queueAll.mutate();
                }
              }}
            >
              Add {summary!.unqueued.toLocaleString()} older folders
            </button>
          )}
        </div>
      </div>

      {problem && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {problem}
        </p>
      )}

      <div role="tablist" className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-700">
        {TABS.map(({ key, label }) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => {
              setTab(key);
              setPage(1);
            }}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
              tab === key
                ? 'border-blue-600 text-blue-700 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            {label} ({count(key).toLocaleString()})
          </button>
        ))}
      </div>

      {loading && <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>}
      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error.message}
        </p>
      )}

      {tab === 'failed' ? (
        <>
          {(failed.data?.length ?? 0) > 0 && (
            <button className={BUTTON} disabled={retryAll.isPending} onClick={() => retryAll.mutate()}>
              Try all again
            </button>
          )}
          <ul className="space-y-2">
            {failed.data?.map((folder) => (
              <li
                key={folder.id}
                className="rounded-lg border border-slate-200 bg-white p-3 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <b>{folder.folderName}</b> · {folder.error ?? 'Unknown error'}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => (
            <ItemRow key={item.id} item={item} onDone={refresh} />
          ))}
        </ul>
      )}

      {!loading && !error && (tab === 'failed' ? !failed.data?.length : !items.length) && (
        <p className="text-sm text-slate-500 dark:text-slate-400">{active.empty}</p>
      )}

      {tab !== 'failed' && pages > 1 && (
        <div className="flex items-center gap-3 text-sm text-slate-500 dark:text-slate-400">
          <button className={BUTTON} disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          Page {page} of {pages}
          <button className={BUTTON} disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next
          </button>
        </div>
      )}
    </div>
  );
}
