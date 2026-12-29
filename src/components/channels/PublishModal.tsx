/* ─── PublishModal ──────────────────────────────────────────
 *  The one Publish dialog (Phase 3 slice 4, 2026-12-20). Catalog's row
 *  and bulk Publish, the product editor and the old eBay wizard URL all
 *  open it, and every eBay publish runs as one durable job
 *  (/api/ebay/listings/publish-bulk). For one listing it can first run
 *  "Check before publishing" (/api/ebay/listings/check): what each store
 *  would get — its own marketplace version and price — and any blockers.
 *  Destinations: eBay stores (handed to CatalogManager, which
 *  shows an inline progress panel) from every workspace the user
 *  belongs to — each store is published under the workspace that
 *  owns its eBay account — and linked PartsBazar360
 *  sellers (queued directly from here via /channels/bulk-publish;
 *  partsbazar360.com is a push channel, not an eBay store).
 * ────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import {
  X,
  Send,
  AlertTriangle,
  Loader2,
  Store as StoreIcon,
  CheckCircle2,
  XCircle,
  SearchCheck,
} from 'lucide-react';
import { getEbayPublishStores, getStoreProfiles } from '../../lib/multiStoreApi';
import { listEbayAccounts } from '../../lib/ebayIntegrationsApi';
import { bulkPublish, getPartsBazarStatus } from '../../lib/channelsApi';
import type { SearchItem } from '../../types/search';
import type { Store } from '../../types/multiStore';
import { getAllImageUrls } from '../../lib/listingsApi';
import ProfileSelectors from '../catalog/ProfileSelectors';
import {
  EMPTY_PROFILE_SELECTION,
  type ProfileSelection,
} from '../catalog/profileUtils';
import { checkListingForStores, type ListingStoreCheck } from '../../lib/publishApi';
import { useAuth } from '../auth/AuthContext';

/* ── Types ────────────────────────────────────────────────── */

export interface PublishStartParams {
  /** Workspace the user had selected when publishing (fallback owner). */
  organizationId: string;
  /** storeId → workspace that owns the store's eBay account. Jobs are
   *  created once per workspace because the API checks stores against it. */
  storeOrganizationIds: Record<string, string>;
  /** One id for a single listing; every publish runs as the same job. */
  listingIds: string[];
  /** listingId → title, for the progress rows. */
  listingNames?: Record<string, string>;
  stores: Store[];
  profiles: ProfileSelection;
  skipLive: boolean;
}

interface SingleProps {
  mode: 'single';
  listing: SearchItem;
  listingIds?: undefined;
}

interface BulkProps {
  mode: 'bulk';
  listing?: undefined;
  listingIds: string[];
}

type Props = (SingleProps | BulkProps) & {
  open: boolean;
  organizationId: string | null;
  onClose: () => void;
  onPublishStart: (params: PublishStartParams) => void;
  /** Stores ticked when the dialog opens (e.g. ?storeId= on the old wizard URL). */
  initialStoreIds?: string[];
};

/* ── Validation ───────────────────────────────────────────── */

function validateListing(listing: SearchItem): { valid: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!listing.title) missing.push('Title');
  if (!listing.startPrice) missing.push('Price');
  if (!listing.quantity) missing.push('Quantity');
  if (!listing.categoryId) missing.push('eBay Category');
  if (!getAllImageUrls(listing.itemPhotoUrl).length) missing.push('Images');
  return { valid: missing.length === 0, missing };
}

/** Mirrors the hard requirements in backend partsbazar360-listing.mapper.ts
 *  (title, price > 0, at least one image). PartsBazar360 needs no eBay category. */
function validateForPartsBazar(listing: SearchItem): string[] {
  const missing: string[] = [];
  if (!listing.title) missing.push('Title');
  if (!(parseFloat(listing.startPrice ?? '') > 0)) missing.push('Price');
  if (!getAllImageUrls(listing.itemPhotoUrl).length) missing.push('Images');
  return missing;
}

/** Currency a marketplace version's price is stored in (US / AU / DE rows). */
function versionCurrency(marketplace: string | null | undefined): string {
  const key = (marketplace ?? '').toUpperCase().replace(/^EBAY_(MOTORS_)?/, '');
  return key === 'AU' ? 'AUD' : key === 'DE' ? 'EUR' : key === 'GB' || key === 'UK' ? 'GBP' : 'USD';
}

/** This dialog publishes auto parts; fashion and B&I stores have their own. */
function sellsAutoParts(store: Store): boolean {
  const owner = store.verticalConfig?.ownerVertical ?? store.verticalConfig?.defaultVertical;
  return !owner || owner === 'automotive';
}

const COUNTRY: Record<string, string> = {
  US: 'United States · USD',
  GB: 'United Kingdom · GBP',
  DE: 'Germany · EUR',
  AU: 'Australia · AUD',
  CA: 'Canada · CAD',
  FR: 'France · EUR',
  IT: 'Italy · EUR',
  ES: 'Spain · EUR',
};

/** Where a store's listings go, shown so a wrong setting is seen first. */
function storeCountry(store: Store): string {
  const id = store.marketplaceLabel || store.ebayMarketplaceId || '';
  return COUNTRY[id.replace(/^EBAY_(MOTORS_)?/, '')] ?? (id || 'No marketplace set');
}

/** bulk-publish errors are "<listingId>@<channel>: <message>"; keep the message. */
function cleanBulkError(error: string): string {
  return error.replace(/^[^@\s]+@partsbazar360:\s*/, '');
}

/* ── Component ────────────────────────────────────────────── */

export default function PublishModal(props: Props) {
  const { open, organizationId, onClose, onPublishStart, mode, initialStoreIds } = props;
  const listing = mode === 'single' ? props.listing : undefined;
  const listingIds = mode === 'bulk' ? props.listingIds : undefined;

  /* ── eBay stores ─────────────────────────────────────────── */
  // The store list is user-scoped on the server (store access + active,
  // policy-ready accounts). Each store's owning workspace comes from the
  // eBay accounts of every workspace the user belongs to, so stores in
  // other workspaces are offered too instead of only the active one.
  // Stores that cannot be published to right now (account needs reconnect,
  // default policies missing…) come back with publishable=false and are
  // listed greyed out with the reason, so every store is visible.
  const { organizations } = useAuth();
  const { data: stores = [], isLoading: storesLoading } = useQuery({
    queryKey: ['ebay-publish-stores', organizationId],
    queryFn: getEbayPublishStores,
    enabled: open,
    staleTime: 60_000,
  });

  const accountQueries = useQueries({
    queries: organizations.map((org) => ({
      queryKey: ['ebay-accounts', org.organizationId],
      queryFn: () => listEbayAccounts(org.organizationId),
      enabled: open,
      staleTime: 60_000,
    })),
  });
  const accountsLoading = accountQueries.some((query) => query.isLoading);
  const accountsError =
    accountQueries.length > 0 && accountQueries.every((query) => query.isError);
  const someAccountsFailed =
    !accountsError && accountQueries.some((query) => query.isError);

  const accountsKey = accountQueries.map((query) => query.dataUpdatedAt).join(',');
  const storeOrganizationIds = useMemo(() => {
    const map: Record<string, string> = {};
    accountQueries.forEach((query, index) => {
      const orgId = organizations[index]?.organizationId;
      if (!orgId) return;
      for (const account of query.data ?? []) {
        if (account.connectionStatus !== 'active') continue;
        if (!map[account.primaryStoreId]) map[account.primaryStoreId] = orgId;
      }
    });
    return map;
    // accountQueries is a new array each render; accountsKey tracks its data.
  }, [accountsKey, organizations]);

  const orgNames = useMemo(
    () => new Map(organizations.map((org) => [org.organizationId, org.name])),
    [organizations],
  );
  const activeStores = useMemo(() => {
    const eligible = stores.filter(
      (store) =>
        store.status === 'active' &&
        sellsAutoParts(store) &&
        store.publishable !== false &&
        !!storeOrganizationIds[store.id],
    );
    // Current workspace first, then the others grouped by workspace name.
    const rank = (store: Store) => {
      const orgId = storeOrganizationIds[store.id];
      return orgId === organizationId ? '' : orgNames.get(orgId) ?? orgId;
    };
    return eligible
      .map((store, index) => ({ store, index }))
      .sort((a, b) => rank(a.store).localeCompare(rank(b.store)) || a.index - b.index)
      .map(({ store }) => store);
  }, [stores, storeOrganizationIds, organizationId, orgNames]);
  const unavailableStores = useMemo(
    () =>
      stores
        .filter(
          (store) => store.status === 'active' && sellsAutoParts(store) && store.publishable === false,
        )
        .sort((a, b) => a.storeName.localeCompare(b.storeName)),
    [stores],
  );
  const showWorkspaceLabels = useMemo(
    () =>
      new Set([
        ...activeStores.map((store) => storeOrganizationIds[store.id]),
        ...unavailableStores.map((store) => store.ownerOrganizationId ?? ''),
      ]).size > 1,
    [activeStores, unavailableStores, storeOrganizationIds],
  );
  const storeScopeLoading = storesLoading || accountsLoading;

  /* ── PartsBazar360 sellers (push channel) ────────────────── */
  const { data: partsBazar } = useQuery({
    queryKey: ['partsbazar360-status'],
    queryFn: getPartsBazarStatus,
    enabled: open,
    staleTime: 60_000,
    retry: false,
  });
  const partsBazarStores = useMemo(
    () => (partsBazar?.configured ? partsBazar.stores.filter((s) => s.status === 'active') : []),
    [partsBazar],
  );

  /* ── Local state ─────────────────────────────────────────── */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pbSelected, setPbSelected] = useState<Set<string>>(new Set());
  const [pbBusy, setPbBusy] = useState(false);
  const [pbResult, setPbResult] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const [profiles, setProfiles] = useState<ProfileSelection>(EMPTY_PROFILE_SELECTION);
  const [profileStoreId, setProfileStoreId] = useState<string>('');
  const [checking, setChecking] = useState(false);
  // Publishing again sends the changes to live listings; skipping is opt-in.
  const [skipLive, setSkipLive] = useState(false);
  const [checkResults, setCheckResults] = useState<ListingStoreCheck[] | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  // Reset when modal opens
  const initialStoresKey = (initialStoreIds ?? []).join(',');
  useEffect(() => {
    if (open) {
      setSelected(new Set(initialStoresKey ? initialStoresKey.split(',') : []));
      setPbSelected(new Set());
      setPbBusy(false);
      setPbResult(null);
      setProfiles(EMPTY_PROFILE_SELECTION);
      setProfileStoreId('');
      setCheckResults(null);
      setCheckError(null);
      setSkipLive(false);
    }
  }, [open, organizationId, initialStoresKey]);

  // A check describes one selection and one set of policies; drop it when
  // either changes so stale results are never shown.
  const selectedKey = Array.from(selected).sort().join(',');
  useEffect(() => {
    setCheckResults(null);
    setCheckError(null);
  }, [selectedKey, profiles.shippingProfileName, profiles.returnProfileName, profiles.paymentProfileName]);

  const profileSourceStoreId = useMemo(() => {
    if (profileStoreId) return profileStoreId;
    const selectedStores = activeStores.filter((s) => selected.has(s.id));
    return selectedStores[0]?.id ?? '';
  }, [profileStoreId, activeStores, selected]);

  const profileSourceStore = useMemo(
    () => activeStores.find((s) => s.id === profileSourceStoreId) ?? null,
    [activeStores, profileSourceStoreId],
  );

  const { data: storeProfiles, isLoading: profilesLoading } = useQuery({
    queryKey: ['store-profiles-publish', profileSourceStoreId],
    queryFn: () => getStoreProfiles(profileSourceStoreId),
    enabled: open && !!profileSourceStoreId,
    staleTime: 60_000,
  });

  const hasNoPolicies = useMemo(() => {
    if (!storeProfiles) return false;
    return (
      (storeProfiles.shippingProfiles?.length ?? 0) +
      (storeProfiles.returnProfiles?.length ?? 0) +
      (storeProfiles.paymentProfiles?.length ?? 0)
    ) === 0;
  }, [storeProfiles]);

  // Policies start on Automatic (no names sent): each store's publish then
  // uses the part's own profile, its nearest weight band, or the store's
  // default. Until 2026-12-20 the dialog pre-filled names here, often an
  // arbitrary policy, and that choice overrode all three. A name picked
  // below is sent to every selected store; it is reset when the profile
  // source store changes, since names differ between stores.
  useEffect(() => {
    setProfiles(EMPTY_PROFILE_SELECTION);
  }, [profileSourceStoreId]);

  /* ── Validation (single mode only) ─────────────────────── */
  const validation = useMemo(() => {
    if (!listing) return { valid: true, missing: [] as string[] };
    return validateListing(listing);
  }, [listing]);
  const pbMissing = useMemo(
    () => (listing ? validateForPartsBazar(listing) : []),
    [listing],
  );
  // eBay-only gaps (e.g. category) are irrelevant when only PartsBazar360 is picked.
  const showEbayWarning =
    !validation.valid && (selected.size > 0 || (pbSelected.size === 0 && !pbResult?.ok));
  const totalSelected = selected.size + pbSelected.size;

  const togglePartsBazar = useCallback((storeId: string) => {
    setPbResult(null);
    setPbSelected((prev) => {
      const next = new Set(prev);
      if (next.has(storeId)) next.delete(storeId);
      else next.add(storeId);
      return next;
    });
  }, []);

  /* ── Toggle store selection ─────────────────────────────── */
  const toggleStore = useCallback((storeId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(storeId)) next.delete(storeId);
      else next.add(storeId);
      return next;
    });
  }, []);

  const selectAll = useCallback(() => {
    setSelected(new Set(activeStores.map((s) => s.id)));
  }, [activeStores]);

  const deselectAll = useCallback(() => {
    setSelected(new Set());
  }, []);

  const policyNames = useMemo(
    () => ({
      requestedFulfillmentPolicyName: profiles.shippingProfileName || undefined,
      requestedReturnPolicyName: profiles.returnProfileName || undefined,
      requestedPaymentPolicyName: profiles.paymentProfileName || undefined,
    }),
    [profiles.shippingProfileName, profiles.returnProfileName, profiles.paymentProfileName],
  );

  /* ── Check before publishing (one listing) ───────────────── */
  const handleCheck = useCallback(async () => {
    if (!listing || !organizationId || selected.size === 0) return;
    setChecking(true);
    setCheckError(null);
    setCheckResults(null);
    try {
      const byOrg = new Map<string, string[]>();
      for (const store of activeStores.filter((s) => selected.has(s.id))) {
        const orgId = storeOrganizationIds[store.id] ?? organizationId;
        byOrg.set(orgId, [...(byOrg.get(orgId) ?? []), store.id]);
      }
      const results: ListingStoreCheck[] = [];
      for (const [orgId, storeIds] of byOrg) {
        const res = await checkListingForStores(listing.id, storeIds, orgId, policyNames);
        results.push(...res.results);
      }
      setCheckResults(results);
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : 'The check could not run');
    } finally {
      setChecking(false);
    }
  }, [listing, organizationId, selected, activeStores, storeOrganizationIds, policyNames]);

  /* ── Handler: hand off to parent ────────────────────────── */
  const handlePublish = useCallback(async () => {
    if (!organizationId || totalSelected === 0 || pbBusy) return;

    // PartsBazar360 first: it only queues jobs, so it returns quickly and its
    // outcome can be shown here before the eBay progress panel takes over.
    if (pbSelected.size > 0) {
      const ids = mode === 'single' ? (listing ? [listing.id] : []) : listingIds ?? [];
      const queued: string[] = [];
      const failures: string[] = [];
      setPbBusy(true);
      setPbResult(null);
      for (const store of partsBazarStores.filter((s) => pbSelected.has(s.storeId))) {
        try {
          const res = await bulkPublish(ids, ['partsbazar360'], store.storeId);
          if (res.enqueued > 0) {
            queued.push(
              mode === 'single'
                ? `Queued on ${store.storeName}.`
                : `Queued ${res.enqueued} of ${ids.length} on ${store.storeName}.`,
            );
          }
          for (const e of res.errors.slice(0, 5)) failures.push(`${store.storeName}: ${cleanBulkError(e)}`);
          if (res.errors.length > 5) failures.push(`${store.storeName}: …and ${res.errors.length - 5} more`);
        } catch (err) {
          failures.push(`${store.storeName}: ${err instanceof Error ? err.message : 'Could not queue the publish'}`);
        }
      }
      setPbBusy(false);
      const ok = failures.length === 0;
      setPbResult({
        ok,
        lines: [
          ...queued,
          ...(queued.length ? ['The import finishes in the background — check the listing’s Channels panel for the result.'] : []),
          ...failures,
        ],
      });
      if (ok) setPbSelected(new Set());
      // Stop before eBay if PartsBazar360 had problems so the user sees them.
      if (!ok || selected.size === 0) return;
    }

    if (selected.size === 0) return;
    const selectedStores = activeStores.filter((s) => selected.has(s.id));
    const selectedOrganizations: Record<string, string> = {};
    for (const store of selectedStores) {
      selectedOrganizations[store.id] = storeOrganizationIds[store.id] ?? organizationId;
    }
    onPublishStart({
      organizationId,
      storeOrganizationIds: selectedOrganizations,
      listingIds: mode === 'single' ? (listing ? [listing.id] : []) : listingIds ?? [],
      listingNames: listing?.title ? { [listing.id]: listing.title } : undefined,
      stores: selectedStores,
      // Bulk keeps each listing's own policies (the dialog says so); only a
      // single listing sends the profiles chosen here.
      profiles: mode === 'single' ? profiles : EMPTY_PROFILE_SELECTION,
      // With one store, publishing a live part updates it, as before.
      skipLive: skipLive && selectedStores.length > 1,
    });
  }, [selected, pbSelected, pbBusy, totalSelected, partsBazarStores, activeStores, mode, listing, listingIds, profiles, organizationId, storeOrganizationIds, onPublishStart, skipLive]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-100/80 dark:bg-slate-950/80 backdrop-blur-sm p-4 flex items-center justify-center"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden flex flex-col shadow-2xl shadow-black/50 max-h-[85vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Send size={16} className="text-blue-400" />
            <h3 className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
              {mode === 'bulk'
                ? `Publish ${listingIds?.length ?? 0} Listings${partsBazarStores.length ? '' : ' to eBay'}`
                : partsBazarStores.length ? 'Publish to Stores' : 'Publish to eBay Stores'}
            </h3>
          </div>
          <button
            onClick={onClose}
            className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:text-slate-100 p-1 rounded-lg hover:bg-slate-100 dark:bg-slate-800"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1 p-5 space-y-4">
          {/* Listing info (single mode) */}
          {listing && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <p className="text-sm text-slate-600 dark:text-slate-200 font-medium truncate">
                  {listing.title ?? 'Untitled'}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                  {listing.customLabelSku ?? listing.id}
                </p>
              </div>
              {listing.startPrice && (
                <span className="text-sm font-bold text-slate-600 dark:text-slate-200">
                  {versionCurrency((listing as SearchItem & { marketplace?: string | null }).marketplace)}{' '}
                  {parseFloat(listing.startPrice).toFixed(2)}
                </span>
              )}
            </div>
          )}

          {/* Validation warnings */}
          {showEbayWarning && (
            <div className="border border-amber-800/60 bg-amber-950/30 rounded-lg p-3 flex items-start gap-2">
              <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs text-amber-300 font-medium">
                  Missing recommended fields{partsBazarStores.length ? ' for eBay' : ''}
                </p>
                <p className="text-xs text-amber-400/70 mt-0.5">
                  {validation.missing.join(', ')}
                </p>
              </div>
            </div>
          )}
          {pbSelected.size > 0 && pbMissing.length > 0 && (
            <div role="alert" className="border border-red-800/60 bg-red-950/30 rounded-lg p-3 flex items-start gap-2">
              <AlertTriangle size={16} className="text-red-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs text-red-300 font-medium">PartsBazar360 will reject this listing</p>
                <p className="text-xs text-red-400/70 mt-0.5">Missing: {pbMissing.join(', ')}</p>
              </div>
            </div>
          )}

          {/* PartsBazar360 sellers */}
          {partsBazarStores.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium uppercase tracking-wider">
                PartsBazar360.com
              </p>
              {partsBazarStores.map((store) => {
                const isChecked = pbSelected.has(store.storeId);
                return (
                  <button
                    key={store.storeId}
                    type="button"
                    role="checkbox"
                    aria-checked={isChecked}
                    onClick={() => togglePartsBazar(store.storeId)}
                    disabled={pbBusy}
                    className={`w-full flex items-center gap-3 p-3 rounded-lg border transition-colors ${
                      isChecked
                        ? 'border-teal-600/60 bg-teal-50 dark:bg-teal-950/30'
                        : 'border-slate-200 dark:border-slate-800 bg-white/40 dark:bg-slate-900/40 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                        isChecked ? 'bg-teal-600 border-teal-600' : 'border-slate-300 dark:border-slate-600'
                      }`}
                    >
                      {isChecked && (
                        <svg viewBox="0 0 12 12" className="w-3 h-3 text-white">
                          <path d="M3.5 6.5L5 8l3.5-4" stroke="currentColor" strokeWidth="1.5" fill="none" />
                        </svg>
                      )}
                    </div>
                    <StoreIcon size={14} className="text-teal-500 shrink-0" />
                    <span className="flex-1 text-left text-sm text-slate-600 dark:text-slate-200 font-medium truncate">
                      {store.storeName}
                    </span>
                    <span className="text-xs text-emerald-500 shrink-0">Linked</span>
                  </button>
                );
              })}
            </div>
          )}

          {pbBusy && (
            <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
              <Loader2 size={14} className="animate-spin" /> Queuing on PartsBazar360…
            </div>
          )}
          {pbResult && (
            <div
              role={pbResult.ok ? 'status' : 'alert'}
              className={`rounded-lg border p-3 text-xs flex items-start gap-2 ${
                pbResult.ok
                  ? 'border-emerald-700/50 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300'
                  : 'border-red-800/60 bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300'
              }`}
            >
              {pbResult.ok ? <CheckCircle2 size={14} className="shrink-0 mt-0.5" /> : <AlertTriangle size={14} className="shrink-0 mt-0.5" />}
              <div className="space-y-0.5">
                {pbResult.lines.map((line, i) => <p key={i}>{line}</p>)}
                {!pbResult.ok && selected.size > 0 && (
                  <p className="font-medium">eBay publishing was not started. Fix or deselect PartsBazar360, then publish again.</p>
                )}
              </div>
            </div>
          )}

          {/* Loading */}
          {storeScopeLoading && (
            <div className="flex items-center justify-center py-8 gap-2 text-slate-500 dark:text-slate-400">
              <Loader2 size={16} className="animate-spin" />
              <span className="text-sm">Loading eBay stores…</span>
            </div>
          )}

          {!organizationId && (
            <div role="alert" className="rounded-lg border border-amber-800/60 bg-amber-950/30 p-3 text-sm text-amber-300">
              The active workspace is still loading. Reopen this dialog before publishing.
            </div>
          )}

          {accountsError && (
            <div role="alert" className="rounded-lg border border-red-800/60 bg-red-950/30 p-3 text-sm text-red-300">
              Unable to load eBay accounts. Refresh and try again.
            </div>
          )}

          {someAccountsFailed && !storeScopeLoading && (
            <div role="alert" className="rounded-lg border border-amber-800/60 bg-amber-950/30 p-3 text-xs text-amber-300">
              Stores from some workspaces could not be loaded and are not listed.
            </div>
          )}

          {/* Store checkboxes */}
          {!storeScopeLoading && organizationId && !accountsError && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs text-slate-500 dark:text-slate-400 font-medium uppercase tracking-wider">
                  Select eBay Stores
                </p>
                {activeStores.length > 1 && (
                  <div className="flex gap-2">
                    <button
                      onClick={selectAll}
                      className="text-[10px] text-blue-400 hover:text-blue-300"
                    >
                      Select all ({activeStores.length})
                    </button>
                    <span className="text-slate-600 dark:text-slate-700">|</span>
                    <button
                      onClick={deselectAll}
                      className="text-[10px] text-slate-500 dark:text-slate-400 hover:text-slate-500 dark:text-slate-400"
                    >
                      Deselect all
                    </button>
                  </div>
                )}
              </div>

              {activeStores.map((store) => {
                const isChecked = selected.has(store.id);

                return (
                  <div key={store.id} className="space-y-0">
                    <button
                      onClick={() => toggleStore(store.id)}
                      className={`w-full flex items-center gap-3 p-3 rounded-lg border transition-colors ${
                        isChecked
                          ? 'border-blue-600/60 bg-blue-950/30'
                          : 'border-slate-200 dark:border-slate-800 bg-white/40 dark:bg-slate-900/40 hover:border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                          isChecked
                            ? 'bg-blue-600 border-blue-600'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {isChecked && (
                          <svg viewBox="0 0 12 12" className="w-3 h-3 text-white">
                            <path
                              d="M3.5 6.5L5 8l3.5-4"
                              stroke="currentColor"
                              strokeWidth="1.5"
                              fill="none"
                            />
                          </svg>
                        )}
                      </div>
                      <StoreIcon size={14} className="text-blue-400 shrink-0" />
                      <div className="flex-1 text-left min-w-0">
                        <span className="text-sm text-slate-600 dark:text-slate-200 font-medium block truncate">
                          {store.storeName}
                        </span>
                        {showWorkspaceLabels && (
                          <span className="text-[10px] text-slate-500 dark:text-slate-400 block truncate">
                            {orgNames.get(storeOrganizationIds[store.id]) ?? 'Other workspace'}
                          </span>
                        )}
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 block">
                          {storeCountry(store)}
                        </span>
                        {store.externalStoreId && (
                          <span className="text-[10px] text-slate-500 dark:text-slate-400 block">
                            {store.externalStoreId}
                          </span>
                        )}
                      </div>
                      {store.isPrimary && (
                        <span className="text-[10px] bg-blue-900/50 text-blue-300 px-1.5 py-0.5 rounded">
                          Primary
                        </span>
                      )}
                      <span className="text-xs text-emerald-400 shrink-0">Active</span>
                    </button>
                  </div>
                );
              })}

              {selected.size > 1 && (
                <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={skipLive}
                    onChange={(e) => setSkipLive(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    Leave listings that are already live unchanged
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      Unticked, live listings are updated with your changes.
                    </span>
                  </span>
                </label>
              )}

              {/* Stores that exist but cannot be published to right now */}
              {unavailableStores.length > 0 && (
                <div className="space-y-2 pt-1">
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 font-medium uppercase tracking-wider">
                    Not available right now ({unavailableStores.length})
                  </p>
                  {unavailableStores.map((store) => (
                    <div
                      key={store.id}
                      aria-disabled="true"
                      className="w-full flex items-start gap-3 p-3 rounded-lg border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/30 opacity-80"
                    >
                      <div className="w-4 h-4 mt-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 shrink-0" />
                      <StoreIcon size={14} className="text-slate-400 shrink-0 mt-0.5" />
                      <div className="flex-1 text-left min-w-0">
                        <span className="text-sm text-slate-500 dark:text-slate-400 font-medium block truncate">
                          {store.storeName}
                        </span>
                        {showWorkspaceLabels && (
                          <span className="text-[10px] text-slate-500 dark:text-slate-500 block truncate">
                            {orgNames.get(store.ownerOrganizationId ?? '') ?? 'Other workspace'}
                          </span>
                        )}
                        <span className="text-[11px] text-amber-600 dark:text-amber-400 block">
                          {store.unavailableReason ?? 'Cannot be published to right now.'}
                        </span>
                      </div>
                      <a
                        href="/auto-parts/settings/integrations/ebay"
                        target="_blank"
                        rel="noreferrer"
                        className="text-[10px] text-blue-500 hover:text-blue-400 shrink-0 mt-0.5"
                      >
                        Fix
                      </a>
                    </div>
                  ))}
                </div>
              )}

              {/* No stores */}
              {!storeScopeLoading && organizationId && !accountsError && activeStores.length === 0 && unavailableStores.length === 0 && partsBazarStores.length === 0 && (
                <div className="text-center py-6 text-sm text-slate-500 dark:text-slate-400">
                  <StoreIcon size={24} className="mx-auto mb-2 text-slate-500 dark:text-slate-600" />
                  <p>No active eBay stores found in your workspaces.</p>
                  <p className="text-xs mt-1">
                    Go to Settings → Channels to connect your eBay account.
                  </p>
                </div>
              )}

              {/* Shipping / return / payment profiles (single mode only) */}
              {mode === 'single' && selected.size > 0 && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3 space-y-3">
                  <p className="text-xs text-slate-500 dark:text-slate-400 font-medium uppercase tracking-wider">
                    Shipping / Return / Payment
                  </p>
                  {selected.size > 1 && (
                    <div>
                      <label className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1">
                        Profile source store
                      </label>
                      <select
                        value={profileStoreId || profileSourceStoreId}
                        onChange={(e) => setProfileStoreId(e.target.value)}
                        className="w-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-600 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-500/50"
                      >
                        {activeStores
                          .filter((s) => selected.has(s.id))
                          .map((store) => (
                            <option key={store.id} value={store.id}>
                              {store.storeName}
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
                  <ProfileSelectors
                    profiles={storeProfiles}
                    loading={profilesLoading && !!profileSourceStoreId}
                    storeLabel={profileSourceStore?.storeName}
                    value={profiles}
                    onChange={setProfiles}
                    disabled={!profileSourceStoreId}
                    emptyOptionLabel="Automatic"
                  />
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Automatic uses the part&apos;s own profile on each store, else its nearest weight band
                    (shipping), else the store&apos;s default. Run Check before publishing to see what each store gets.
                    {profileSourceStore?.fulfillmentPolicyName && (
                      <span className="block mt-0.5">
                        Store default shipping: {profileSourceStore.fulfillmentPolicyName}
                      </span>
                    )}
                  </p>
                  {hasNoPolicies && (
                    <div className="border border-red-800/60 bg-red-950/30 rounded-lg p-3 flex items-start gap-2">
                      <AlertTriangle size={16} className="text-red-400 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs text-red-300 font-medium">No eBay policies found</p>
                        <p className="text-xs text-red-400/70 mt-0.5">
                          This store has no shipping, return, or payment policies synced from eBay.
                          Publishing will fail until you sync policies.
                          Go to Settings → eBay Integrations and click &quot;Sync Policies&quot;.
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Bulk mode: use existing policies */}
              {mode === 'bulk' && selected.size > 0 && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-3 py-2 text-xs text-slate-600 dark:text-slate-400">
                  Policies (shipping, return, payment) will use each listing&apos;s existing assignments.
                  To change policies, use the <strong>Shipping</strong> button in the bulk action bar.
                </div>
              )}
            </div>
          )}

          {/* Check before publishing: what each store would get */}
          {checkError && (
            <div role="alert" className="rounded-lg border border-red-800/60 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300">
              {checkError}
            </div>
          )}
          {checkResults && (
            <div className="space-y-2" aria-label="Check results">
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium uppercase tracking-wider">
                Check results — nothing was sent to eBay
              </p>
              {checkResults.map((r) => {
                const store = activeStores.find((s) => s.id === r.storeId);
                const mkt = (r.marketplaceId ?? '').replace(/^EBAY_(MOTORS_)?/, '') || '—';
                const otherVersion =
                  !!listing && !!r.listing?.listingRecordId && r.listing.listingRecordId !== listing.id;
                return (
                  <div
                    key={r.storeId}
                    className={`rounded-lg border p-3 text-xs space-y-1 ${
                      r.status === 'blocked'
                        ? 'border-red-300 dark:border-red-800/60 bg-red-50 dark:bg-red-950/20'
                        : r.status === 'warnings'
                          ? 'border-amber-300 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/20'
                          : 'border-emerald-300 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/20'
                    }`}
                  >
                    <p className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-100">
                      {r.status === 'blocked' ? (
                        <XCircle size={13} className="text-red-500 shrink-0" />
                      ) : r.status === 'warnings' ? (
                        <AlertTriangle size={13} className="text-amber-500 shrink-0" />
                      ) : (
                        <CheckCircle2 size={13} className="text-emerald-500 shrink-0" />
                      )}
                      <span className="truncate">{store?.storeName ?? r.storeId}</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 shrink-0">{mkt}</span>
                      <span className="ml-auto shrink-0">
                        {r.status === 'blocked' ? 'Will fail' : r.status === 'warnings' ? 'Ready, with notes' : 'Ready'}
                      </span>
                    </p>
                    {r.listing && (
                      <p className="text-slate-600 dark:text-slate-300">
                        {r.listing.price != null && (
                          <span className="font-mono">
                            {r.listing.currency ?? ''} {r.listing.price.toFixed(2)}
                          </span>
                        )}
                        {r.listing.title ? <> · {r.listing.title}</> : null}
                        {otherVersion && (
                          <span className="block text-[11px] text-blue-600 dark:text-blue-300">
                            Uses this SKU&apos;s {mkt} version, not the one you opened.
                          </span>
                        )}
                      </p>
                    )}
                    {r.policies && (
                      <dl className="grid grid-cols-[auto,1fr] gap-x-2 text-[11px] text-slate-600 dark:text-slate-300">
                        <dt className="text-slate-500 dark:text-slate-400">Shipping</dt>
                        <dd className="truncate" title={r.policies.shipping ?? undefined}>{r.policies.shipping ?? 'Checked on eBay at publish'}</dd>
                        <dt className="text-slate-500 dark:text-slate-400">Return</dt>
                        <dd className="truncate" title={r.policies.return ?? undefined}>{r.policies.return ?? 'Checked on eBay at publish'}</dd>
                        <dt className="text-slate-500 dark:text-slate-400">Payment</dt>
                        <dd className="truncate" title={r.policies.payment ?? undefined}>{r.policies.payment ?? 'Checked on eBay at publish'}</dd>
                      </dl>
                    )}
                    {r.errors.length > 0 && (
                      <ul className="list-disc pl-4 text-red-700 dark:text-red-300">
                        {r.errors.map((e) => <li key={e}>{e}</li>)}
                      </ul>
                    )}
                    {r.warnings.length > 0 && (
                      <ul className="list-disc pl-4 text-amber-700 dark:text-amber-300">
                        {r.warnings.map((w) => <li key={w}>{w}</li>)}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2 shrink-0">
          {mode === 'single' && selected.size > 0 && (
            <button
              onClick={() => { void handleCheck(); }}
              disabled={checking || storeScopeLoading || !organizationId}
              className="mr-auto px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-40 flex items-center gap-1.5"
              title="Runs the same checks and listing build as the publish job, per store, without sending anything to eBay"
            >
              {checking ? <Loader2 size={13} className="animate-spin" /> : <SearchCheck size={13} />}
              Check before publishing
            </button>
          )}
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:bg-slate-800 transition-colors"
          >
            {pbResult?.ok && totalSelected === 0 ? 'Close' : 'Cancel'}
          </button>
          <button
            onClick={() => { void handlePublish(); }}
            disabled={
              totalSelected === 0 ||
              pbBusy ||
              !organizationId ||
              (pbSelected.size > 0 && pbMissing.length > 0) ||
              (selected.size > 0 && (storeScopeLoading || accountsError || (mode === 'single' && hasNoPolicies)))
            }
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5"
          >
            {pbBusy ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
            Publish to {totalSelected || '…'} Store{totalSelected !== 1 ? 's' : ''}
          </button>
        </div>
      </div>
    </div>
  );
}
