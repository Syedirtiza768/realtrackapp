/* ─── CatalogManager ──────────────────────────────────────
 *  State-of-the-art catalogue search system.
 *  Orchestrates: SearchBar, FilterSidebar, CatalogTable,
 *  CatalogInventoryDetailModal, ActiveFilterTags, breadcrumbs, sorting.
 * ────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  PlusCircle,
  Shield,
  RefreshCw,
  ChevronDown,
  Trash2,
  Send,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import SearchBar from './SearchBar';
import FilterSidebar, { MobileFilterDrawer } from './FilterSidebar';
import ActiveFilterTags from './ActiveFilterTags';
import CatalogInventoryDetailModal from './CatalogInventoryDetailModal';
import PublishModal, { type PublishStartParams } from '../channels/PublishModal';
import PublishProgressPanel, { type PublishJob } from './PublishProgressPanel';
import PartsBazar360BulkPublish from '../channels/PartsBazar360BulkPublish';
import ExportTemplatesModal from './ExportTemplatesModal';
import BulkPolicyEditModal from './BulkPolicyEditModal';
import AddToStoreListDrawer from '../store-lists/AddToStoreListDrawer';
import { useAutoPartsWorkspace } from '../store-lists/storeListApi';
import CatalogFilterBar from './CatalogFilterBar';
import CatalogBulkBar from './CatalogBulkBar';
import CatalogBulkEditPanel, { type BulkEditKind, type BulkEditRequest } from './CatalogBulkEditPanel';
import ReviewDesk from './review/ReviewDesk';
import CatalogTable from './CatalogTable';
import { useSearch, useSummary, useDynamicFacets } from '../../lib/searchApi';
import { bulkUpdateListings, deleteListing } from '../../lib/listingsApi';
import { useListingDetailQuery } from '../../lib/listingsQueryHooks';
import type { SearchItem } from '../../types/search';
import { authHeaders, fetchWithAuth } from '../../lib/authApi';
import { useSendToCatalog } from '../../lib/inventoryApi';
import { isIntakeSort } from './catalogSort';
import { usePermissions } from '../../hooks/usePermissions';
import { useAuth } from '../auth/AuthContext';
import type { SearchQuery, SortMode, ActiveFilters, DateAddedPreset, EnrichmentStatus } from '../../types/search';
import { EMPTY_FILTERS, filtersToQuery, countActiveFilters } from '../../types/search';
import { useUrlFilters } from '../../hooks/useUrlFilters';
import { useSessionState } from '../../hooks/useSessionState';

const DEFAULT_PAGE_SIZE = 25;
const RECENT_KEY = 'lp_recent_searches';
/** This page is the Auto Parts catalog; other verticals have their own catalogs. */
const AUTO_PARTS_VERTICAL = 'automotive';

/**
 * Catalog views (Phase 3 slice 3f). "Intake" is what the Inventory workbench
 * was: parts entered with Add part (origin add_part), with storage location,
 * validation, enrichment and fitment columns and the workbench's filters.
 */
type CatalogView = 'all' | 'intake' | 'review';

const ENRICHMENT_FILTERS: { value: EnrichmentStatus; label: string }[] = [
  { value: 'idle', label: 'Needs photos' },
  { value: 'ready', label: 'Ready to enrich' },
  { value: 'enriching', label: 'Enriching' },
  { value: 'needs_review', label: 'Needs review' },
  { value: 'failed', label: 'Failed' },
  { value: 'completed', label: 'Enriched' },
];

function countAdvancedFilters(f: ActiveFilters): number {
  let count = 0;
  count += f.categories.length;
  count += f.makes.length;
  count += f.models.length;
  count += f.types.length;
  count += f.sourceFiles.length;
  count += f.formats.length;
  count += f.locations.length;
  count += f.mpns.length;
  count += f.pipelineJobIds.length;
  count += f.marketplaces.length;
  count += f.catalogStatuses.length;
  if (f.minPrice != null) count++;
  if (f.maxPrice != null) count++;
  if (f.hasImage) count++;
  if (f.hasPrice) count++;
  return count;
}

/* ── Recent searches persistence ──────────────────────────── */
function loadRecent(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
  } catch {
    return [];
  }
}
function saveRecent(terms: string[]) {
  localStorage.setItem(RECENT_KEY, JSON.stringify(terms.slice(0, 10)));
}

export default function CatalogManager() {
  const navigate = useNavigate();
  const { activeOrganizationId } = useAuth();
  const { has } = usePermissions();
  const canDeleteListings = has('listings.delete');
  const canUpdateListings = has('listings.update');
  const canViewIntake = has('inventory.view');
  const canSendToCatalog = has('inventory.enrich');
  /* ── State (synced to URL) ─────────────────────────────── */
  const [urlState, setUrlState] = useUrlFilters({
    page: 0,
    pageSize: DEFAULT_PAGE_SIZE,
    sort: 'newest' as string,
    q: '',
    // Empty: Review for a studio-day link, otherwise All products.
    view: '' as string,
    // Intake view filters (Phase 3 slice 3f)
    missingPhotos: false as boolean,
    enrichment: '' as string,
    minWeight: '' as string,
    maxWeight: '' as string,
  }, 'catalog-url');
  const enrichmentFilter = urlState.enrichment ? urlState.enrichment.split(',').filter(Boolean) : [];
  const setView = (next: CatalogView) =>
    setUrlState((prev) => ({
      view: next,
      page: 0,
      // Intake-only sorts mean nothing outside Intake.
      sort: next !== 'intake' && isIntakeSort(prev.sort as SortMode) ? 'newest' : prev.sort,
    }));
  const page = urlState.page;
  const pageSize = urlState.pageSize;
  const sortMode = urlState.sort as SortMode;
  const searchQuery = urlState.q;
  const setPage = (v: number | ((prev: number) => number)) =>
    setUrlState(typeof v === 'function' ? (prev) => ({ page: v(prev.page) }) : { page: v });
  const setPageSize = (size: number) => setUrlState({ pageSize: size, page: 0 });
  const setSortMode = (m: SortMode) => setUrlState({ sort: m, page: 0 });
  const setSearchQuery = (q: string) => setUrlState({ q, page: 0 });

  const [searchInput, setSearchInput] = useState(searchQuery);

  // Parse URL filter overrides for bookmarked/shared links
  const urlFilterOverrides = useMemo(() => {
    const sp = new URLSearchParams(window.location.search);
    const result: Partial<ActiveFilters> = {};
    const arrayFields: (keyof ActiveFilters)[] = [
      'brands', 'categories', 'conditions', 'types', 'sourceFiles',
      'formats', 'locations', 'mpns', 'makes', 'models',
      'pipelineJobIds', 'teamIds', 'marketplaces', 'stockLevels',
      'shippingProfiles', 'catalogStatuses',
    ];
    let hasAny = false;
    for (const field of arrayFields) {
      const val = sp.get(field);
      if (val) {
        (result as Record<string, unknown>)[field] = val.split(',').filter(Boolean);
        hasAny = true;
      }
    }
    const minPrice = sp.get('minPrice');
    const maxPrice = sp.get('maxPrice');
    const hasImage = sp.get('hasImage');
    const hasPrice = sp.get('hasPrice');
    const dateAddedPreset = sp.get('dateAddedPreset');
    const dateAddedFrom = sp.get('dateAddedFrom');
    const dateAddedTo = sp.get('dateAddedTo');
    if (minPrice) { result.minPrice = Number(minPrice); hasAny = true; }
    if (maxPrice) { result.maxPrice = Number(maxPrice); hasAny = true; }
    if (hasImage === '1') { result.hasImage = true; hasAny = true; }
    if (hasPrice === '1') { result.hasPrice = true; hasAny = true; }
    if (dateAddedPreset) { result.dateAddedPreset = dateAddedPreset as DateAddedPreset; hasAny = true; }
    if (dateAddedFrom) { result.dateAddedFrom = dateAddedFrom; hasAny = true; }
    if (dateAddedTo) { result.dateAddedTo = dateAddedTo; hasAny = true; }
    const datePublishedPreset = sp.get('datePublishedPreset');
    const datePublishedFrom = sp.get('datePublishedFrom');
    const datePublishedTo = sp.get('datePublishedTo');
    if (datePublishedPreset) { result.datePublishedPreset = datePublishedPreset as DateAddedPreset; hasAny = true; }
    if (datePublishedFrom) { result.datePublishedFrom = datePublishedFrom; hasAny = true; }
    if (datePublishedTo) { result.datePublishedTo = datePublishedTo; hasAny = true; }
    const studioDayPreset = sp.get('studioDayPreset');
    const studioDayFrom = sp.get('studioDayFrom');
    const studioDayTo = sp.get('studioDayTo');
    if (studioDayPreset) { result.studioDayPreset = studioDayPreset as DateAddedPreset; hasAny = true; }
    if (studioDayFrom) { result.studioDayFrom = studioDayFrom; hasAny = true; }
    if (studioDayTo) { result.studioDayTo = studioDayTo; hasAny = true; }
    return hasAny ? result : null;
  }, []);

  const [filters, setFilters] = useSessionState<ActiveFilters>(
    'catalog-filters',
    EMPTY_FILTERS,
    urlFilterOverrides,
  );
  const [detailSelection, setDetailSelection] = useState<{
    id: string;
    item: SearchItem;
  } | null>(null);
  const [advancedFilterOpen, setAdvancedFilterOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const [recentSearches, setRecentSearches] = useState<string[]>(loadRecent());
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [publishModalOpen, setPublishModalOpen] = useState(false);
  const [publishTargetId, setPublishTargetId] = useState<string | null>(null);
  const [publishJob, setPublishJob] = useState<PublishJob | null>(null);

  const view: CatalogView =
    urlState.view === 'intake' && canViewIntake
      ? 'intake'
      : urlState.view === 'review' || (urlState.view === '' && filters.studioDayPreset !== 'all')
        ? 'review'
        : 'all';
  const isIntake = view === 'intake';
  const isReview = view === 'review';
  const [reviewReload, setReviewReload] = useState(0);

  // Sync filters → URL (on filter change)
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  useEffect(() => {
    const url = new URL(window.location.href);
    const sp = url.searchParams;
    const f = filters;
    const arrayFields: { key: keyof ActiveFilters; param: string }[] = [
      { key: 'brands', param: 'brands' },
      { key: 'categories', param: 'categories' },
      { key: 'conditions', param: 'conditions' },
      { key: 'types', param: 'types' },
      { key: 'sourceFiles', param: 'sourceFiles' },
      { key: 'formats', param: 'formats' },
      { key: 'locations', param: 'locations' },
      { key: 'mpns', param: 'mpns' },
      { key: 'makes', param: 'makes' },
      { key: 'models', param: 'models' },
      { key: 'pipelineJobIds', param: 'pipelineJobIds' },
      { key: 'teamIds', param: 'teamIds' },
      { key: 'marketplaces', param: 'marketplaces' },
      { key: 'stockLevels', param: 'stockLevels' },
      { key: 'shippingProfiles', param: 'shippingProfiles' },
      { key: 'catalogStatuses', param: 'catalogStatuses' },
    ];
    for (const { key, param } of arrayFields) {
      const arr = f[key] as string[];
      if (arr.length > 0) sp.set(param, arr.join(','));
      else sp.delete(param);
    }
    // Scalar filter fields
    const setOrDel = (k: string, v: unknown, def?: unknown) => {
      if (v != null && v !== false && v !== '' && v !== def) sp.set(k, String(v));
      else sp.delete(k);
    };
    setOrDel('minPrice', f.minPrice);
    setOrDel('maxPrice', f.maxPrice);
    setOrDel('hasImage', f.hasImage);
    setOrDel('hasPrice', f.hasPrice);
    setOrDel('dateAddedPreset', f.dateAddedPreset, 'all');
    setOrDel('dateAddedFrom', f.dateAddedFrom);
    setOrDel('dateAddedTo', f.dateAddedTo);
    setOrDel('datePublishedPreset', f.datePublishedPreset, 'all');
    setOrDel('datePublishedFrom', f.datePublishedFrom);
    setOrDel('datePublishedTo', f.datePublishedTo);
    setOrDel('studioDayPreset', f.studioDayPreset, 'all');
    setOrDel('studioDayFrom', f.studioDayFrom);
    setOrDel('studioDayTo', f.studioDayTo);
    window.history.replaceState(null, '', url.toString());
  }, [filters]);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedPublishBlockedIds, setSelectedPublishBlockedIds] = useState<Set<string>>(new Set());
  const [publishBlockedMessage, setPublishBlockedMessage] = useState<string | null>(null);
  const [bulkPublishOpen, setBulkPublishOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [policyModalOpen, setPolicyModalOpen] = useState(false);
  const [storeListOpen, setStoreListOpen] = useState(false);
  const storeListOrg = useAutoPartsWorkspace();

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [exportMenuOpen]);

  /* ── Build search query object ──────────────────────────── */
  const apiQuery: SearchQuery = useMemo(
    () => ({
      limit: pageSize,
      offset: page * pageSize,
      q: searchQuery || undefined,
      sort: sortMode,
      // Collapse marketplace/SKU siblings server-side so total + pagination
      // reflect unique SKUs (backend aggregates sibling marketplaces).
      groupBySku: '1',
      // Auto Parts catalog: only automotive listings (legacy NULL vertical counts as automotive).
      vertical: AUTO_PARTS_VERTICAL,
      ...filtersToQuery(filters),
      ...(isIntake
        ? {
            origin: 'add_part' as const,
            include: 'intake' as const,
            missingPhotos: urlState.missingPhotos ? ('1' as const) : undefined,
            enrichment: urlState.enrichment || undefined,
            minWeight: urlState.minWeight !== '' && !Number.isNaN(Number(urlState.minWeight)) ? Number(urlState.minWeight) : undefined,
            maxWeight: urlState.maxWeight !== '' && !Number.isNaN(Number(urlState.maxWeight)) ? Number(urlState.maxWeight) : undefined,
          }
        : {}),
    }),
    [searchQuery, page, pageSize, sortMode, filters, isIntake, urlState.missingPhotos, urlState.enrichment, urlState.minWeight, urlState.maxWeight],
  );

  const { data, loading, error, refetch } = useSearch(apiQuery);
  const { data: facets, loading: facetsLoading } = useDynamicFacets(apiQuery);
  const summary = useSummary(AUTO_PARTS_VERTICAL);

  const displayItems = data?.items ?? [];

  // The backend collapses marketplace/SKU siblings into one row per SKU (see
  // groupBySku in apiQuery) and returns aggregated `marketplaces`, so the grid
  // renders the server rows directly — no client-side dedup needed.
  const dedupedItems = displayItems;

  const { data: publishListingDetail, isLoading: publishListingLoading } =
    useListingDetailQuery(publishModalOpen ? publishTargetId : null);

  const publishListing: SearchItem | null = useMemo(() => {
    if (!publishTargetId) return null;
    const fromGrid = dedupedItems.find((i) => i.id === publishTargetId);
    if (fromGrid) return fromGrid;
    if (!publishListingDetail) return null;
    return {
      ...publishListingDetail,
      relevanceScore: null,
      titleHighlight: null,
      fitmentCount: null,
      cFeatures: null,
    };
  }, [publishTargetId, displayItems, publishListingDetail]);

  const total = data?.total ?? 0;
  const advancedFilterCount = countAdvancedFilters(filters);
  const hasActiveFilters = !!searchQuery?.trim() || countActiveFilters(filters) > 0;

  /* ── Reset page on filter change ──────────────────────── */
  useEffect(() => { setPage(0); }, [filters]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── Handlers ───────────────────────────────────────────── */
  const handleSearch = useCallback((val: string) => {
    setSearchQuery(val);
    if (val.trim()) {
      setRecentSearches((prev) => {
        const next = [val, ...prev.filter((s) => s !== val)].slice(0, 10);
        saveRecent(next);
        return next;
      });
    }
    // Auto-switch to relevance sort when searching
    if (val.trim()) setSortMode('relevance');
  }, []);

  const handleClearSearch = useCallback(() => {
    setSearchInput('');
    setSearchQuery('');
  }, []);

  const handleToggleSelect = useCallback((id: string) => {
    const publishBlocked = dedupedItems.find((item) => item.id === id)?.publishBlocked === true;
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    setSelectedPublishBlockedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (publishBlocked) next.add(id);
      return next;
    });
    setPublishBlockedMessage(null);
  }, [dedupedItems]);

  const handleSelectAll = useCallback((ids: string[]) => {
    setSelectedIds(ids.length === 0 ? new Set() : new Set(ids));
    const itemsById = new Map(dedupedItems.map((item) => [item.id, item]));
    setSelectedPublishBlockedIds(
      new Set(ids.filter((id) => itemsById.get(id)?.publishBlocked === true)),
    );
    setPublishBlockedMessage(null);
  }, [dedupedItems]);

  const handleFilterChange = useCallback((f: ActiveFilters | ((prev: ActiveFilters) => ActiveFilters)) => {
    setFilters(f);
  }, []);

  const handlePageSizeChange = useCallback((size: number) => {
    setPageSize(size);
  }, []);

  const handleDelete = useCallback(async (id: string) => {
    setDeleteConfirmId(id);
  }, []);

  const handlePublish = useCallback((id: string) => {
    if (dedupedItems.find((item) => item.id === id)?.publishBlocked) {
      setPublishBlockedMessage('This listing is on manual review or a catalog hold and cannot be published until it is cleared.');
      return;
    }
    setPublishBlockedMessage(null);
    setPublishTargetId(id);
    setPublishModalOpen(true);
  }, [dedupedItems]);

  const handleBulkPublish = useCallback(() => {
    if (selectedIds.size === 0) return;
    if (selectedPublishBlockedIds.size > 0) {
      setPublishBlockedMessage(
        `${selectedPublishBlockedIds.size} selected listing${selectedPublishBlockedIds.size === 1 ? ' is' : 's are'} on manual review or a catalog hold. Remove them from the selection before publishing.`,
      );
      return;
    }
    setPublishBlockedMessage(null);
    setBulkPublishOpen(true);
  }, [selectedIds, selectedPublishBlockedIds]);

  const [exporting, setExporting] = useState(false);
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState(false);

  /* Bulk price / category / status (was the separate Bulk Actions page). */
  const [bulkEditKind, setBulkEditKind] = useState<BulkEditKind | null>(null);
  const [bulkEditBusy, setBulkEditBusy] = useState(false);
  const [bulkEditResult, setBulkEditResult] = useState<{ ok: boolean; message: string } | null>(null);
  const handleBulkEdit = useCallback(async (request: BulkEditRequest) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBulkEditBusy(true);
    setBulkEditResult(null);
    try {
      const res = await bulkUpdateListings(ids, request.changes, undefined, request.priceAdjust);
      const failed = res.failed ?? [];
      const firstError = failed[0]?.error;
      setBulkEditResult({
        ok: failed.length === 0,
        message:
          failed.length === 0
            ? `${request.summary} for ${res.updated} item${res.updated === 1 ? '' : 's'}.`
            : `${request.summary} for ${res.updated}; ${failed.length} not changed${firstError ? ` (e.g. ${firstError})` : ''}.`,
      });
      if (failed.length === 0) setBulkEditKind(null);
      refetch();
    } catch (e) {
      setBulkEditResult({ ok: false, message: e instanceof Error ? e.message : 'Bulk edit failed' });
    } finally {
      setBulkEditBusy(false);
    }
  }, [selectedIds, refetch]);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  const handleExportTemplates = useCallback(() => {
    if (selectedIds.size === 0) return;
    setExportModalOpen(true);
  }, [selectedIds]);

  const handleBulkPolicyEdit = useCallback(() => {
    if (selectedIds.size === 0) return;
    setPolicyModalOpen(true);
  }, [selectedIds]);

  const handleHeaderPolicyEdit = useCallback(() => {
    if (selectedIds.size === 0) return;
    setPolicyModalOpen(true);
  }, [selectedIds]);

  const teamFilterLabels = useMemo(() => {
    if (!filters.teamIds.length || !facets?.teams) return [];
    return filters.teamIds.map(
      (id) => facets.teams.find((t) => t.value === id)?.label ?? id.slice(0, 8),
    );
  }, [filters.teamIds, facets?.teams]);

  const handleExportCsv = useCallback(async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams();
      if (searchQuery) params.set('q', searchQuery);
      const fq = filtersToQuery(filters);
      for (const [k, v] of Object.entries(fq)) {
        if (v !== undefined && v !== '') params.set(k, String(v));
      }
      const res = await fetch(`/api/listings/export?${params.toString()}`, {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const disp = res.headers.get('Content-Disposition');
      a.download = disp?.match(/filename="(.+)"/)?.[1] || 'listings-export.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('CSV export failed:', err);
    } finally {
      setExporting(false);
    }
  }, [searchQuery, filters]);

  const handleBulkDelete = useCallback(async () => {
    if (selectedIds.size === 0) return;
    setBulkDeleting(true);
    try {
      const res = await fetch('/api/listings/bulk-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ ids: Array.from(selectedIds) }),
      });
      if (!res.ok) throw new Error('Bulk delete failed');
      setBulkDeleteConfirm(false);
      setSelectedIds(new Set());
      setSelectedPublishBlockedIds(new Set());
      setPublishBlockedMessage(null);
      refetch();
    } catch (err) {
      console.error('Bulk delete failed:', err);
    } finally {
      setBulkDeleting(false);
    }
  }, [selectedIds, refetch]);

  const handlePublishComplete = useCallback(() => {
    setPublishModalOpen(false);
    setPublishTargetId(null);
    setBulkPublishOpen(false);
    setExportModalOpen(false);
    setSelectedIds(new Set());
    setSelectedPublishBlockedIds(new Set());
    setPublishBlockedMessage(null);
    refetch();
  }, [refetch]);

  const handlePublishStart = useCallback((params: PublishStartParams) => {
    setPublishModalOpen(false);
    setBulkPublishOpen(false);

    // Build a listingId → title map from the loaded catalog rows so the
    // bulk progress panel can show each listing's name as it publishes.
    const listingNames: Record<string, string> = { ...params.listingNames };
    const idSet = new Set(params.listingIds);
    for (const item of displayItems) {
      if (idSet.has(item.id) && item.title) listingNames[item.id] = item.title;
    }

    // One listing or many: the same durable publish job (slice 4).
    setPublishJob({
      id: `pub-${Date.now()}`,
      organizationId: params.organizationId,
      storeOrganizationIds: params.storeOrganizationIds,
      listingIds: params.listingIds,
      listingNames,
      stores: params.stores,
      skipLive: params.skipLive,
      profiles: params.profiles,
    });
  }, [displayItems]);

  const handlePublishDismiss = useCallback(() => {
    setPublishJob(null);
    refetch();
  }, [refetch]);

  const confirmDelete = useCallback(async () => {
    if (!deleteConfirmId) return;
    setDeleting(true);
    try {
      await deleteListing(deleteConfirmId);
      setDeleteConfirmId(null);
      refetch();
    } catch {
      // keep modal open on error
    } finally {
      setDeleting(false);
    }
  }, [deleteConfirmId, refetch]);

  /* ── Intake view actions (were the Inventory workbench's) ── */
  const handleSaveLocation = useCallback(async (item: SearchItem, location: string) => {
    const version = item.intake?.version;
    if (version == null) throw new Error('Refresh the list and try again.');
    try {
      await fetchWithAuth(`/api/listings/${item.id}/product`, {
        method: 'PATCH',
        body: JSON.stringify({ version, listing: { location } }),
      });
    } catch (err) {
      if ((err as { status?: number }).status === 409) {
        throw new Error('This part changed since the list loaded. Refresh and try again.');
      }
      throw err;
    }
    refetch();
  }, [refetch]);

  const sendToCatalogMutation = useSendToCatalog();
  const [sendToCatalogResult, setSendToCatalogResult] = useState<{ ok: boolean; message: string } | null>(null);
  const handleSendToCatalog = useCallback(async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setSendToCatalogResult(null);
    try {
      const res = await sendToCatalogMutation.mutateAsync(ids);
      const failed = res.results.filter((r) => !r.success);
      setSendToCatalogResult({
        ok: failed.length === 0,
        message:
          failed.length === 0
            ? `Sent ${res.results.length} part${res.results.length === 1 ? '' : 's'} to the product master.`
            : `Sent ${res.results.length - failed.length}; ${failed.length} not sent${failed[0]?.error ? ` (e.g. ${failed[0].sku || 'no SKU'}: ${failed[0].error})` : ''}.`,
      });
      refetch();
    } catch (e) {
      setSendToCatalogResult({ ok: false, message: e instanceof Error ? e.message : 'Send to catalog failed' });
    }
  }, [selectedIds, sendToCatalogMutation, refetch]);

  const toggleEnrichmentFilter = (value: EnrichmentStatus) => {
    const next = enrichmentFilter.includes(value)
      ? enrichmentFilter.filter((v) => v !== value)
      : [...enrichmentFilter, value];
    setUrlState({ enrichment: next.join(','), page: 0 });
  };

  const teamLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of facets?.teams ?? []) {
      if (t.label) map.set(t.value, t.label);
    }
    return map;
  }, [facets?.teams]);

  /* ── Render ────────────────────────────────────────────── */
  return (
    <div className="mx-auto max-w-[1920px] space-y-4 px-2 pb-12 sm:px-4 lg:px-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
            Catalog
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {isIntake
              ? 'Parts entered with Add part: photos, storage location, identification and enrichment before they are listed.'
              : 'Search, review, assign teams, and manage parts.'}
          </p>
          <div role="tablist" aria-label="Catalog view" className="mt-3 inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs dark:border-slate-700 dark:bg-slate-900">
              {([
                ['all', 'All products', 'Every product: search, edit in bulk, set policies and publish.'],
                ['review', 'Review', 'Every matching part in one list, edited in place.'],
                ['intake', 'Intake', 'Parts entered with Add part, with storage location, validation, enrichment and fitments (was the Workbench tab).'],
              ] as const).filter(([key]) => key !== 'intake' || canViewIntake).map(([key, label, hint]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={view === key}
                  title={hint}
                  onClick={() => setView(key)}
                  className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                    view === key
                      ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-slate-100'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          {summary && (
            <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
              {summary.totalRecords.toLocaleString()} listings ·{' '}
              {summary.uniqueSkus.toLocaleString()} SKUs
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => (isReview ? setReviewReload((n) => n + 1) : void refetch())}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            title="Refresh"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>

          <div className="relative" ref={exportMenuRef}>
            <button
              type="button"
              onClick={() => setExportMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Download size={14} /> Export
              <ChevronDown size={12} />
            </button>
            {exportMenuOpen && (
              <div className="absolute right-0 top-full z-30 mt-1 min-w-[10rem] rounded-xl border border-slate-200 bg-white py-1 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    void handleExportCsv();
                  }}
                  disabled={exporting}
                  className="block w-full px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {exporting ? 'Exporting…' : 'Export CSV'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    if (selectedIds.size > 0) setExportModalOpen(true);
                  }}
                  disabled={selectedIds.size === 0}
                  className="block w-full px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Export templates…
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleHeaderPolicyEdit}
            disabled={selectedIds.size === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Shield size={14} /> Edit Policies
          </button>

          <button
            type="button"
            onClick={() => navigate('/auto-parts/listings/new')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
          >
            <PlusCircle size={14} /> Add Part
          </button>
        </div>
      </div>

      <SearchBar
        value={searchInput}
        onChange={setSearchInput}
        onSearch={handleSearch}
        recentSearches={recentSearches}
        onClearRecent={() => {
          setRecentSearches([]);
          saveRecent([]);
        }}
        placeholder="Search by SKU, title, part number, or notes…"
      />

      <CatalogFilterBar
        facets={facets}
        filters={filters}
        onChange={handleFilterChange}
        onAdvancedClick={() => setAdvancedFilterOpen(true)}
        advancedFilterCount={advancedFilterCount}
        loading={facetsLoading}
      />

      {isIntake && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/40">
          <span className="font-medium text-slate-600 dark:text-slate-300">Intake</span>
          <label className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2 py-1 dark:border-slate-700">
            <input
              type="checkbox"
              checked={urlState.missingPhotos}
              onChange={(e) => setUrlState({ missingPhotos: e.target.checked, page: 0 })}
              className="h-3.5 w-3.5 accent-blue-600"
            />
            Fewer than 2 photos
          </label>
          <span className="ml-1 text-slate-400">Enrichment:</span>
          {ENRICHMENT_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={enrichmentFilter.includes(f.value)}
              onClick={() => toggleEnrichmentFilter(f.value)}
              className={`rounded-full border px-2 py-0.5 ${
                enrichmentFilter.includes(f.value)
                  ? 'border-blue-600 bg-blue-600 text-white'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              {f.label}
            </button>
          ))}
          <span className="ml-1 text-slate-400">Weight (kg):</span>
          <input
            type="number"
            min={0}
            step="0.1"
            value={urlState.minWeight}
            onChange={(e) => setUrlState({ minWeight: e.target.value, page: 0 })}
            placeholder="min"
            aria-label="Minimum weight in kg"
            className="w-16 rounded border border-slate-200 bg-white px-1.5 py-1 dark:border-slate-700 dark:bg-slate-800"
          />
          <input
            type="number"
            min={0}
            step="0.1"
            value={urlState.maxWeight}
            onChange={(e) => setUrlState({ maxWeight: e.target.value, page: 0 })}
            placeholder="max"
            aria-label="Maximum weight in kg"
            className="w-16 rounded border border-slate-200 bg-white px-1.5 py-1 dark:border-slate-700 dark:bg-slate-800"
          />
          {(urlState.missingPhotos || enrichmentFilter.length > 0 || urlState.minWeight !== '' || urlState.maxWeight !== '') && (
            <button
              type="button"
              onClick={() => setUrlState({ missingPhotos: false, enrichment: '', minWeight: '', maxWeight: '', page: 0 })}
              className="ml-auto text-blue-600 hover:underline dark:text-blue-400"
            >
              Clear Intake filters
            </button>
          )}
        </div>
      )}

      <ActiveFilterTags
        filters={filters}
        searchQuery={searchQuery}
        onChange={handleFilterChange}
        onClearSearch={handleClearSearch}
        teamLabels={teamLabelById}
      />

      {/* Filter summary bar */}
      {hasActiveFilters && summary && (
        <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-xs dark:border-blue-800 dark:bg-blue-950/30">
          <span className="font-medium text-blue-700 dark:text-blue-300">
            {total.toLocaleString()}
          </span>
          <span className="text-blue-600 dark:text-blue-400">
            of {summary.totalRecords.toLocaleString()} listings match your filters
          </span>
          <span className="ml-auto text-[10px] text-blue-500 dark:text-blue-500">
            {data?.queryTimeMs != null && `${data.queryTimeMs}ms`}
          </span>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          Failed to load results: {error}
        </div>
      )}

      <div className="relative">
        {/* Inline publish progress panel */}
        {publishJob && (
          <div className="mb-3">
            <PublishProgressPanel
              key={publishJob.id}
              job={publishJob}
              onDismiss={handlePublishDismiss}
            />
          </div>
        )}

        <CatalogBulkBar
          count={selectedIds.size}
          onPublish={handleBulkPublish}
          onEditPolicies={handleBulkPolicyEdit}
          onExport={handleExportTemplates}
          onBulkEdit={canUpdateListings ? () => { setBulkEditResult(null); setBulkEditKind((k) => k ?? 'price'); } : undefined}
          onAddToStoreList={has('pim.claim') && storeListOrg ? () => setStoreListOpen(true) : undefined}
          onMore={() => setMoreMenuOpen((v) => !v)}
          onClear={() => {
            setSelectedIds(new Set());
            setSelectedPublishBlockedIds(new Set());
            setPublishBlockedMessage(null);
          }}
        />

        {bulkEditKind && selectedIds.size > 0 && (
          <CatalogBulkEditPanel
            kind={bulkEditKind}
            count={selectedIds.size}
            processing={bulkEditBusy}
            onKindChange={setBulkEditKind}
            onApply={(request) => void handleBulkEdit(request)}
            onClose={() => setBulkEditKind(null)}
          />
        )}

        {bulkEditResult && (
          <p
            role={bulkEditResult.ok ? 'status' : 'alert'}
            className={`mb-3 rounded-lg border px-3 py-2 text-sm ${bulkEditResult.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200' : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200'}`}
          >
            {bulkEditResult.message}
          </p>
        )}

        {sendToCatalogResult && (
          <p
            role={sendToCatalogResult.ok ? 'status' : 'alert'}
            className={`mb-3 rounded-lg border px-3 py-2 text-sm ${sendToCatalogResult.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200' : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200'}`}
          >
            {sendToCatalogResult.message}
          </p>
        )}

        {publishBlockedMessage && (
          <p role="alert" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            {publishBlockedMessage}
          </p>
        )}

        {moreMenuOpen && selectedIds.size > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {isIntake && canSendToCatalog && (
              <button
                type="button"
                onClick={() => void handleSendToCatalog()}
                disabled={sendToCatalogMutation.isPending}
                title="Create or update the product master (catalog_products) from the selected parts"
                className="inline-flex items-center gap-1 rounded-lg border border-blue-200 px-3 py-1.5 text-xs text-blue-700 hover:bg-blue-50 disabled:opacity-50 dark:border-blue-900 dark:text-blue-300"
              >
                <Send size={12} /> {sendToCatalogMutation.isPending ? 'Sending…' : 'Send to catalog'}
              </button>
            )}
            <PartsBazar360BulkPublish listingIds={Array.from(selectedIds)} />
            {canDeleteListings && (
              <button
                type="button"
                onClick={() => setBulkDeleteConfirm(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-1.5 text-xs text-red-600 hover:bg-red-50 dark:border-red-900 dark:text-red-400"
              >
                <Trash2 size={12} /> Delete selected
              </button>
            )}
          </div>
        )}

        {isReview ? (
          <ReviewDesk
            query={apiQuery}
            reloadKey={reviewReload}
            canEdit={canUpdateListings}
            canEditShared={has('catalog.update')}
          />
        ) : (
        <CatalogTable
          items={dedupedItems}
          total={total}
          loading={loading}
          page={page}
          pageSize={pageSize}
          sortMode={sortMode}
          onSortChange={setSortMode}
          onPageChange={setPage}
          onPageSizeChange={handlePageSizeChange}
          onQuickView={(id, item) => setDetailSelection({ id, item })}
          onPublish={handlePublish}
          onDelete={canDeleteListings ? handleDelete : undefined}
          selectedIds={selectedIds}
          onToggleSelect={handleToggleSelect}
          onSelectAll={handleSelectAll}
          intake={isIntake}
          onSaveLocation={canUpdateListings ? handleSaveLocation : undefined}
        />
        )}
      </div>

      {/* Advanced filter drawer (all breakpoints) */}
      <MobileFilterDrawer
        open={advancedFilterOpen}
        onClose={() => setAdvancedFilterOpen(false)}
        filterCount={advancedFilterCount}
        variant="all"
      >
        <FilterSidebar
          facets={facets}
          filters={filters}
          onChange={handleFilterChange}
          loading={facetsLoading}
        />
      </MobileFilterDrawer>

      {/* Inventory summary modal */}
      <CatalogInventoryDetailModal
        id={detailSelection?.id ?? null}
        searchItem={detailSelection?.item ?? null}
        onClose={() => setDetailSelection(null)}
        onSaved={() => refetch()}
        // Intake keeps the workbench behaviour: new photos start enrichment.
        autoEnrichUploads={isIntake}
      />

      {/* Delete confirmation modal */}
      {canDeleteListings && deleteConfirmId && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setDeleteConfirmId(null)}>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-6 max-w-sm w-full shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-full bg-red-500/10">
                <Trash2 size={20} className="text-red-400" />
              </div>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Delete Listing</h3>
            </div>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">
              Are you sure you want to delete this listing? It will be soft-deleted and can be restored later.
            </p>
            <div className="flex items-center gap-3 justify-end">
              <button
                onClick={() => setDeleteConfirmId(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:bg-slate-800 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={confirmDelete}
                disabled={deleting}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium transition-colors disabled:opacity-50"
              >
                {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk delete confirmation modal */}
      {canDeleteListings && bulkDeleteConfirm && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setBulkDeleteConfirm(false)}>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-6 max-w-sm w-full shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-full bg-red-500/10">
                <Trash2 size={20} className="text-red-400" />
              </div>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Delete {selectedIds.size} Listings</h3>
            </div>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">
              Are you sure you want to delete <span className="font-semibold text-slate-600 dark:text-slate-200">{selectedIds.size}</span> selected listings? They will be soft-deleted and can be restored later.
            </p>
            <div className="flex items-center gap-3 justify-end">
              <button
                onClick={() => setBulkDeleteConfirm(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:bg-slate-800 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleBulkDelete}
                disabled={bulkDeleting}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium transition-colors disabled:opacity-50"
              >
                {bulkDeleting ? 'Deleting…' : `Delete ${selectedIds.size}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Single-item publish modal */}
      {publishTargetId && publishModalOpen && (publishListing || publishListingLoading) && (
        <PublishModal
          mode="single"
          organizationId={activeOrganizationId}
          listing={
            publishListing ??
            ({ id: publishTargetId, title: null, customLabelSku: null } as SearchItem)
          }
          open={publishModalOpen && (!publishListingLoading || !!publishListing)}
          onClose={() => { setPublishModalOpen(false); setPublishTargetId(null); }}
          onPublishStart={handlePublishStart}
        />
      )}

      {/* Bulk publish modal */}
      <PublishModal
        mode="bulk"
        organizationId={activeOrganizationId}
        listingIds={Array.from(selectedIds)}
        open={bulkPublishOpen}
        onClose={() => setBulkPublishOpen(false)}
        onPublishStart={handlePublishStart}
      />

      {/* Export templates modal */}
      {storeListOpen && storeListOrg && (
        <AddToStoreListDrawer
          org={storeListOrg}
          pick={{ kind: 'listings', ids: Array.from(selectedIds) }}
          onClose={() => setStoreListOpen(false)}
          onDone={() => undefined}
        />
      )}

      <ExportTemplatesModal
        open={exportModalOpen}
        listingIds={Array.from(selectedIds)}
        teamIds={filters.teamIds}
        teamLabels={teamFilterLabels}
        onClose={() => setExportModalOpen(false)}
        onComplete={handlePublishComplete}
      />

      <BulkPolicyEditModal
        open={policyModalOpen}
        listingIds={Array.from(selectedIds)}
        teamIds={filters.teamIds}
        teamLabels={teamFilterLabels}
        onClose={() => setPolicyModalOpen(false)}
        onComplete={handlePublishComplete}
      />
    </div>
  );
}
