import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Loader2, Upload } from 'lucide-react';
import { fetchPublishedListings, type PublishedListing } from '../../lib/publishedListingsApi';
import { getEbayPublishStores } from '../../lib/multiStoreApi';

/**
 * Where a part is live: every active eBay listing of its SKU across the stores
 * the user can see (published-listings mirror, `sku` exact match), with a
 * "Publish to more stores" action. Opened from the Catalog row's "Published"
 * badge (2026-12-20): a part live on one store can still go to others.
 */
interface Props {
  sku: string;
  /** The badge it opens from; the popover is drawn in a portal next to it, so the table's scroll box cannot clip it. */
  anchor: HTMLElement;
  onClose: () => void;
  onPublish?: () => void;
}

const SITE_HOST: Record<string, string> = {
  EBAY_US: 'www.ebay.com',
  EBAY_MOTORS_US: 'www.ebay.com',
  EBAY_GB: 'www.ebay.co.uk',
  EBAY_DE: 'www.ebay.de',
  EBAY_AU: 'www.ebay.com.au',
  EBAY_CA: 'www.ebay.ca',
};

function itemUrl(l: PublishedListing): string | null {
  if (l.listingUrl) return l.listingUrl;
  if (!l.ebayItemId) return null;
  return `https://${SITE_HOST[l.marketplaceId] ?? 'www.ebay.com'}/itm/${l.ebayItemId}`;
}

function formatPrice(l: PublishedListing): string {
  const n = Number(l.price);
  if (!Number.isFinite(n)) return '—';
  return `${l.currency || ''} ${n.toFixed(2)}`.trim();
}

export default function LiveStoresPopover({ sku, anchor, onClose, onPublish }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const width = 320;
      const height = ref.current?.offsetHeight ?? 240;
      const below = r.bottom + 4;
      const top = below + height > window.innerHeight - 8 ? Math.max(8, r.top - 4 - height) : below;
      const left = Math.min(Math.max(8, r.right - width), window.innerWidth - width - 8);
      setPos({ top, left });
    };
    place();
    const onScroll = () => onClose();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [anchor, onClose]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current && !ref.current.contains(t) && !anchor.contains(t)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [anchor, onClose]);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['live-stores', sku],
    queryFn: () =>
      fetchPublishedListings({
        sku,
        storeSlug: 'all',
        status: 'active',
        limit: 100,
      }),
    staleTime: 60_000,
  });
  const { data: stores = [] } = useQuery({
    queryKey: ['ebay-publish-stores-names'],
    queryFn: getEbayPublishStores,
    staleTime: 5 * 60_000,
  });
  const storeName = (l: PublishedListing) =>
    stores.find((s) => s.id === l.storeId)?.storeName ?? l.accountDisplayName ?? 'Unknown store';

  const listings = [...(data?.items ?? [])].sort((a, b) => storeName(a).localeCompare(storeName(b)));

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={`Where ${sku} is live`}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        top: pos?.top ?? -9999,
        left: pos?.left ?? -9999,
      }}
      className="z-50 w-80 rounded-xl border border-slate-200 bg-white p-3 text-left shadow-lg dark:border-slate-700 dark:bg-slate-900"
    >
      <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
        {isLoading
          ? 'Checking where it is live…'
          : isError
            ? 'Could not load where it is live'
            : `Live on ${listings.length} listing${listings.length === 1 ? '' : 's'}`}
      </p>
      {isLoading ? (
        <div className="flex justify-center py-4 text-slate-400">
          <Loader2 size={16} className="animate-spin" />
        </div>
      ) : (
        <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto">
          {listings.map((l) => {
            const url = itemUrl(l);
            return (
              <li
                key={l.id}
                className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <span className="min-w-0 truncate text-slate-700 dark:text-slate-200" title={storeName(l)}>
                  {storeName(l)}
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="tabular-nums text-slate-500 dark:text-slate-400">{formatPrice(l)}</span>
                  {url ? (
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`Open eBay item ${l.ebayItemId ?? ''}`}
                      className="text-blue-600 hover:text-blue-800 dark:text-blue-400"
                    >
                      <ExternalLink size={13} />
                    </a>
                  ) : null}
                </span>
              </li>
            );
          })}
          {!isError && listings.length === 0 ? (
            <li className="px-1.5 py-1 text-xs text-slate-500 dark:text-slate-400">
              No active listing found in the eBay mirror (it syncs weekly).
            </li>
          ) : null}
        </ul>
      )}
      {onPublish ? (
        <button
          type="button"
          onClick={() => {
            onClose();
            onPublish();
          }}
          className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
        >
          <Upload size={13} /> Publish to more stores
        </button>
      ) : null}
    </div>,
    document.body,
  );
}
