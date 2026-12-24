import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Store,
  Search,
  RefreshCw,
  Loader2,
  AlertTriangle,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  Filter,
  Package,
  CheckSquare,
  Square,
  XCircle,
  Download,
  History,
  Pencil,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Badge } from '../ui/badge';
import {
  usePublishedListings,
  usePublishedListingSummary,
  useSyncPublishedListings,
  useBulkPublishedListings,
  downloadPublishedListingsCsv,
  type PublishedListing,
} from '../../lib/publishedListingsApi';
import { listEbayAccounts, getEbayWorkspace } from '../../lib/ebayIntegrationsApi';
import { getStores } from '../../lib/multiStoreApi';
import { usePermissions } from '../../hooks/usePermissions';
import { useUrlFilters } from '../../hooks/useUrlFilters';
import OptimizedImage from '../ui/OptimizedImage';
import { useQuery } from '@tanstack/react-query';
import { AdjustBar, EditCell, HistoryPanel, ReviewPanel, RowState, SaveBar } from './TableEditPanels';
import { useTableEdits } from './useTableEdits';
import {
  adjustRows,
  editable,
  formatPrice,
  parseGrid,
  pasteGrid,
  setValue,
  shownText,
  toShown,
  type Adjust,
  type Field,
  type Shown,
} from './tableEdits';

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { variant: 'success' | 'destructive' | 'warning' | 'secondary'; label: string }> = {
    active: { variant: 'success', label: 'Active' },
    ended: { variant: 'secondary', label: 'Ended' },
    out_of_stock: { variant: 'destructive', label: 'Out of stock' },
    unknown: { variant: 'warning', label: 'Unknown' },
  };
  const cfg = map[status] ?? { variant: 'secondary' as const, label: status };
  return <Badge variant={cfg.variant}>{cfg.label}</Badge>;
}

function HealthIndicators({ flags }: { flags: PublishedListing['healthFlags'] }) {
  if (!flags?.length) return null;
  const critical = flags.filter((f) => f.severity === 'critical').length;
  const warning = flags.filter((f) => f.severity === 'warning').length;
  return (
    <span className="inline-flex items-center gap-1 text-amber-500" title={flags.map((f) => f.message).join('; ')}>
      <AlertTriangle size={14} />
      {critical > 0 && <span className="text-xs">{critical}</span>}
      {warning > 0 && !critical && <span className="text-xs text-amber-400">{warning}</span>}
    </span>
  );
}

/** The listing's own eBay site, not the store's: one store sells on several. */
const SITE_TABS = [
  { value: '', label: 'All marketplaces' },
  { value: 'us', label: 'US' },
  { value: 'other', label: 'Other marketplaces' },
] as const;

const OTHER_SITES = [
  { value: 'GB', label: 'United Kingdom' },
  { value: 'AU', label: 'Australia' },
  { value: 'DE', label: 'Germany' },
  { value: 'IT', label: 'Italy' },
  { value: 'FR', label: 'France' },
  { value: 'ES', label: 'Spain' },
  { value: 'CA', label: 'Canada' },
];

export default function PublishedListingsPage() {
  const { has } = usePermissions();
  const canSync = has('published_listings.sync');
  const canManage = has('published_listings.manage');
  const canBulk = has('published_listings.bulk');
  const canExport = has('published_listings.export');

  const [organizationId, setOrganizationId] = useState<string | undefined>();
  const [urlState, setUrlState] = useUrlFilters({
    page: 1,
    q: '',
    account: '',
    store: '',
    status: '',
    site: '',
    sort: 'updated',
  }, 'published-listings-filters');
  const page = urlState.page;
  const search = urlState.q;
  const ebayAccountId = urlState.account;
  const storeId = urlState.store;
  const statusFilter = urlState.status;
  const site = urlState.site;
  const sortBy = urlState.sort;
  const setPage = (v: number | ((prev: number) => number)) =>
    setUrlState(typeof v === 'function' ? (prev) => ({ page: v(prev.page) }) : { page: v });
  const setSearch = (v: string) => setUrlState({ q: v, page: 1 });
  const setEbayAccountId = (v: string) => setUrlState({ account: v, page: 1 });
  const setStoreId = (v: string) => setUrlState({ store: v, page: 1 });
  const setStatusFilter = (v: string) => setUrlState({ status: v, page: 1 });
  const setSite = (v: string) => setUrlState({ site: v, page: 1 });
  const setSortBy = (v: string) => setUrlState({ sort: v });
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkAction, setBulkAction] = useState('sync');
  const [syncMessage, setSyncMessage] = useState('');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  const { data: workspace, isFetched: workspaceFetched } = useQuery({
    queryKey: ['ebay-workspace'],
    queryFn: getEbayWorkspace,
  });

  useEffect(() => {
    if (workspace?.organizationId && !organizationId) {
      setOrganizationId(workspace.organizationId);
    }
  }, [workspace, organizationId]);

  const { data: accounts = [] } = useQuery({
    queryKey: ['ebay-accounts', organizationId],
    queryFn: () => listEbayAccounts(organizationId),
    enabled: Boolean(organizationId),
  });

  const { data: stores = [] } = useQuery({
    queryKey: ['stores'],
    queryFn: () => getStores(),
  });

  const query = useMemo(
    () => ({
      organizationId,
      page,
      limit: 50,
      search: debouncedSearch || undefined,
      ebayAccountId: ebayAccountId || undefined,
      storeId: storeId || undefined,
      // App UI browses every connected store; API readers omit this and get
      // the default Blackline + Salvage scope.
      storeSlug: storeId ? undefined : 'all',
      status: statusFilter || undefined,
      site: site || undefined,
      sortBy,
      sortDir: 'desc' as const,
    }),
    [organizationId, page, debouncedSearch, ebayAccountId, storeId, statusFilter, site, sortBy],
  );

  // Wait for the workspace lookup so the first request already carries its organisation.
  const { data, isLoading, isFetching, refetch } = usePublishedListings(query, workspaceFetched);
  const { data: summary } = usePublishedListingSummary(organizationId, ebayAccountId || undefined, workspaceFetched);
  const syncMutation = useSyncPublishedListings();
  const bulkMutation = useBulkPublishedListings();

  const table = useTableEdits(organizationId, data?.items ?? []);
  const { rows: items, drafts } = table;
  // Changes kept from before open the table for editing again.
  const [editing, setEditing] = useState(() => canManage && (Object.keys(drafts).length > 0 || table.running));
  const [panel, setPanel] = useState<'review' | 'history' | null>(null);
  const [editNote, setEditNote] = useState('');
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / 50));

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // While editing, ticks add up over pages; the bulk actions act on one page.
  const allTicked = editing ? items.length > 0 && items.every((i) => selected.has(i.id)) : selected.size === items.length;
  const toggleAll = () => {
    const ids = items.map((i) => i.id);
    if (!editing) setSelected(new Set(allTicked ? [] : ids));
    else setSelected((prev) => (allTicked ? new Set([...prev].filter((id) => !ids.includes(id))) : new Set([...prev, ...ids])));
  };

  const handleSync = async () => {
    if (!organizationId) return;
    setSyncMessage('');
    try {
      const result = await syncMutation.mutateAsync({
        organizationId,
        ebayAccountId: ebayAccountId || undefined,
      });
      setSyncMessage(`Sync queued (${result.jobIds.length} job(s)). Refresh in a moment.`);
      setTimeout(() => refetch(), 5000);
    } catch (e) {
      setSyncMessage(e instanceof Error ? e.message : 'Sync failed');
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await downloadPublishedListingsCsv({
        organizationId,
        search: debouncedSearch || undefined,
        ebayAccountId: ebayAccountId || undefined,
        storeId: storeId || undefined,
        storeSlug: storeId ? undefined : 'all',
        status: statusFilter || undefined,
        site: site || undefined,
        sortBy,
        sortDir: 'desc',
      });
    } catch (e) {
      setSyncMessage(e instanceof Error ? e.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  const closePanel = useCallback(() => setPanel(null), []);
  const cells = items.map((l) => (editable(l) && table.results[l.id]?.state !== 'sending' ? toShown(l) : null));
  const chosen = [...selected].flatMap((id) => {
    const row = table.seen.get(id);
    return row && table.results[id]?.state !== 'sending' ? [row] : [];
  });

  const typeInto = (row: Shown, field: Field, text: string) => {
    setEditNote('');
    table.edit(setValue(drafts, row, field, text));
  };
  const pasteInto = (index: number, field: Field, text: string) => {
    const out = pasteGrid(drafts, cells, index, field, parseGrid(text));
    table.edit(out.drafts);
    setEditNote(`${out.cells} cell${out.cells === 1 ? '' : 's'} filled in.${out.leftOver ? ` ${out.leftOver} copied row${out.leftOver === 1 ? '' : 's'} did not fit on this page.` : ''}`);
  };
  const copyDown = (index: number, field: Field) => {
    const above = items[index - 1];
    const row = cells[index];
    if (above && row) typeInto(row, field, drafts[above.id]?.values[field] ?? shownText(toShown(above), field));
  };
  const adjust = (change: Adjust) => {
    setEditNote('');
    table.edit(adjustRows(drafts, chosen, change));
  };
  const stopEditing = () => {
    const n = Object.keys(drafts).length;
    if (n && !confirm(`Discard the changes on ${n} listing${n === 1 ? '' : 's'}?`)) return;
    setEditNote('');
    setEditing(false);
    setSelected(new Set());
    table.reset();
    refetch();
  };

  const handleBulk = async () => {
    if (!organizationId || selected.size === 0) return;
    await bulkMutation.mutateAsync({
      organizationId,
      listingIds: [...selected],
      action: bulkAction,
    });
    setShowBulkModal(false);
    setSelected(new Set());
    refetch();
  };

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Store className="text-emerald-500" />
            Published Listings
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Live eBay listings across all connected stores
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canExport && (
            <button
              type="button"
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 flex items-center"
              onClick={handleExport}
              disabled={exporting}
            >
              {exporting ? (
                <Loader2 className="animate-spin mr-2" size={16} />
              ) : (
                <Download className="mr-2" size={16} />
              )}
              Export CSV
            </button>
          )}
          {organizationId && (
            <button
              type="button"
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center"
              onClick={() => setPanel('history')}
            >
              <History className="mr-2" size={16} /> Edit history
            </button>
          )}
          {canManage && (
            <button
              type="button"
              aria-pressed={editing}
              disabled={editing && table.running}
              className={`px-4 py-2 rounded-lg border text-sm flex items-center disabled:opacity-50 ${
                editing
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300'
                  : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
              onClick={() => (editing ? stopEditing() : setEditing(true))}
            >
              <Pencil className="mr-2" size={16} /> {editing ? 'Stop editing' : 'Edit in table'}
            </button>
          )}
          {canBulk && !editing && selected.size > 0 && (
            <button
              type="button"
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm hover:bg-slate-50 dark:hover:bg-slate-800"
              onClick={() => setShowBulkModal(true)}
            >
              Bulk ({selected.size})
            </button>
          )}
          {canSync && (
            <button
              type="button"
              className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm hover:bg-emerald-700 disabled:opacity-50 flex items-center"
              onClick={handleSync}
              disabled={syncMutation.isPending}
            >
              {syncMutation.isPending ? (
                <Loader2 className="animate-spin mr-2" size={16} />
              ) : (
                <RefreshCw className="mr-2" size={16} />
              )}
              Sync from eBay
            </button>
          )}
        </div>
      </div>

      {syncMessage && (
        <div className="text-sm text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-4 py-2 rounded-lg">
          {syncMessage}
        </div>
      )}

      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
          {[
            { label: 'Total', value: summary.total },
            { label: 'Active', value: summary.active },
            { label: 'Active on US', value: summary.activeUs ?? 0 },
            { label: 'Active on other marketplaces', value: summary.activeOther ?? 0 },
            { label: 'Ended', value: summary.ended },
            { label: 'Out of stock', value: summary.outOfStock },
            { label: 'With warnings', value: summary.withWarnings },
          ].map((s) => (
            <Card key={s.label}>
              <CardContent className="pt-4 pb-3">
                <p className="text-xs text-slate-500">{s.label}</p>
                <p className="text-xl font-semibold">{s.value}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center gap-2 pb-3" role="group" aria-label="Marketplace">
            {SITE_TABS.map((tab) => {
              const on = tab.value === 'other' ? site !== '' && site !== 'us' : site === tab.value;
              return (
                <button
                  key={tab.value}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setSite(tab.value)}
                  className={`px-3 py-1.5 rounded-lg text-sm border ${
                    on
                      ? 'bg-emerald-600 border-emerald-600 text-white'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
            {site !== '' && site !== 'us' && (
              <select
                aria-label="Which other marketplace"
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                value={site}
                onChange={(e) => setSite(e.target.value)}
              >
                <option value="other">All other marketplaces</option>
                {OTHER_SITES.map((s) => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </select>
            )}
          </div>
          <div className="flex flex-col lg:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
              <input
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                placeholder="Search title, SKU, item ID, store..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              value={ebayAccountId}
              onChange={(e) => setEbayAccountId(e.target.value)}
            >
              <option value="">All eBay accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.accountDisplayName}</option>
              ))}
            </select>
            <select
              className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              value={storeId}
              onChange={(e) => setStoreId(e.target.value)}
            >
              <option value="">All stores</option>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>{s.storeName}</option>
              ))}
            </select>
            <select
              className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="ended">Ended</option>
              <option value="out_of_stock">Out of stock</option>
            </select>
            <select
              className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
            >
              <option value="updated">Last updated</option>
              <option value="price">Price</option>
              <option value="quantity">Quantity</option>
              <option value="sales">Sales</option>
              <option value="title">Title</option>
            </select>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {editing && <AdjustBar count={chosen.length} onApply={adjust} onClear={() => setSelected(new Set())} />}
          {editing && (editNote || (table.error && panel !== 'review')) && (
            <p role={table.error ? 'alert' : 'status'} className={`px-4 py-2 text-sm ${table.error ? 'text-red-600 dark:text-red-400' : 'text-slate-600 dark:text-slate-300'}`}>
              {table.error || editNote}
            </p>
          )}
          {isLoading || !workspaceFetched ? (
            <div className="flex justify-center py-16">
              <Loader2 className="animate-spin text-slate-400" size={32} />
            </div>
          ) : items.length === 0 ? (
            <div className="text-center py-16 text-slate-500">
              <Package className="mx-auto mb-3 opacity-40" size={40} />
              <p>No published listings yet.</p>
              {canSync && (
                <p className="text-sm mt-2">Connect eBay stores and run Sync from eBay.</p>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700 text-left text-slate-500">
                    {(canBulk || editing) && (
                      <th className="p-3 w-10">
                        <button type="button" aria-label="Select every row on this page" onClick={toggleAll} className="text-slate-400 hover:text-slate-600">
                          {allTicked ? <CheckSquare size={16} /> : <Square size={16} />}
                        </button>
                      </th>
                    )}
                    <th className="p-3 w-14" />
                    <th className="p-3">Listing</th>
                    <th className="p-3">Store</th>
                    <th className="p-3">SKU</th>
                    <th className="p-3">Price</th>
                    <th className="p-3">Qty</th>
                    <th className="p-3">Status</th>
                    <th className="p-3">Market</th>
                    <th className="p-3 w-10" />
                  </tr>
                </thead>
                <tbody>
                  {items.map((item, index) => {
                    const cell = cells[index];
                    const open = editing && editable(item);
                    const state = editing ? table.results[item.id] : undefined;
                    const editCell = (field: Field) => (
                      <EditCell
                        row={cell ?? toShown(item)}
                        index={index}
                        field={field}
                        draft={drafts[item.id]}
                        locked={!cell || table.saving}
                        onChange={(text) => typeInto(cell ?? toShown(item), field, text)}
                        onPaste={(text) => pasteInto(index, field, text)}
                        onCopyDown={() => copyDown(index, field)}
                      />
                    );
                    return (
                    <tr
                      key={item.id}
                      className="border-b border-slate-100 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50"
                    >
                      {(canBulk || editing) && (
                        <td className="p-3">
                          <button type="button" aria-pressed={selected.has(item.id)} aria-label={`Select ${item.sku ?? item.title}`} onClick={() => toggleSelect(item.id)}>
                            {selected.has(item.id) ? (
                              <CheckSquare size={16} className="text-emerald-500" />
                            ) : (
                              <Square size={16} className="text-slate-400" />
                            )}
                          </button>
                        </td>
                      )}
                      <td className="p-3">
                        {item.imageUrls?.[0] ? (
                          <OptimizedImage
                            src={item.imageUrls[0]}
                            alt=""
                            variant="thumb"
                            aspectRatio="1/1"
                            className="w-10 h-10 rounded border border-slate-200 dark:border-slate-700"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded bg-slate-100 dark:bg-slate-800 flex items-center justify-center">
                            <Package size={16} className="text-slate-400" />
                          </div>
                        )}
                      </td>
                      <td className={open ? 'p-3' : 'p-3 max-w-xs'}>
                        {open ? editCell('title') : (
                          <Link
                            to={`/auto-parts/published-listings/${item.id}`}
                            className="font-medium text-slate-900 dark:text-white hover:text-emerald-500 line-clamp-2"
                          >
                            {item.title}
                          </Link>
                        )}
                        <div className="flex items-center gap-2 mt-0.5">
                          {item.ebayItemId && (
                            <span className="text-xs text-slate-400">#{item.ebayItemId}</span>
                          )}
                          <HealthIndicators flags={item.healthFlags} />
                        </div>
                        {editing && <RowState result={state} onUndo={drafts[item.id] && cell ? () => table.discard(item.id) : null} />}
                      </td>
                      <td className="p-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {item.accountDisplayName ?? '—'}
                      </td>
                      <td className="p-3 font-mono text-xs">{item.sku ?? '—'}</td>
                      <td className="p-3 whitespace-nowrap">
                        {open ? editCell('price') : item.price != null ? (
                          <span className="text-emerald-600 dark:text-emerald-400">
                            {formatPrice(item.price, item.currency)}
                          </span>
                        ) : '—'}
                      </td>
                      <td className="p-3">{open ? editCell('quantity') : item.quantityAvailable}</td>
                      <td className="p-3"><StatusBadge status={item.listingStatus} /></td>
                      <td className="p-3 text-xs">{item.listingSite ?? '—'}</td>
                      <td className="p-3">
                        {item.listingUrl && (
                          <a href={item.listingUrl} target="_blank" rel="noreferrer" className="text-slate-400 hover:text-emerald-500">
                            <ExternalLink size={14} />
                          </a>
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {totalPages > 1 && (
            <div className="flex items-center justify-between p-4 border-t border-slate-200 dark:border-slate-700">
              <span className="text-sm text-slate-500">
                {total} listing{total !== 1 ? 's' : ''}
                {isFetching && <Loader2 className="inline ml-2 animate-spin" size={14} />}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-sm disabled:opacity-50"
                  disabled={page <= 1}
                  aria-label="Previous page"
                  onClick={() => setPage((p) => p - 1)}
                >
                  <ChevronLeft size={16} />
                </button>
                <span className="text-sm py-1 px-2">{page} / {totalPages}</span>
                <button
                  type="button"
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-sm disabled:opacity-50"
                  disabled={page >= totalPages}
                  aria-label="Next page"
                  onClick={() => setPage((p) => p + 1)}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          )}
          {editing && (
            <SaveBar
              drafts={drafts}
              running={table.running}
              left={table.left}
              saving={table.saving}
              onReview={() => setPanel('review')}
              onDiscard={() => {
                const n = Object.keys(drafts).length;
                if (confirm(`Discard the changes on ${n} listing${n === 1 ? '' : 's'}?`)) table.discard();
              }}
            />
          )}
        </CardContent>
      </Card>

      {panel === 'review' && (
        <ReviewPanel
          drafts={drafts}
          saving={table.saving}
          error={table.error}
          onClose={closePanel}
          onSave={async (confirmLow) => {
            if (await table.save(confirmLow)) setPanel(null);
          }}
        />
      )}
      {panel === 'history' && organizationId && <HistoryPanel organizationId={organizationId} onClose={closePanel} />}

      {showBulkModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <Card className="w-full max-w-md">
            <CardHeader>
              <CardTitle className="flex items-center justify-between">
                Bulk action ({selected.size} listings)
                <button type="button" onClick={() => setShowBulkModal(false)}>
                  <XCircle size={20} className="text-slate-400" />
                </button>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <select
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                value={bulkAction}
                onChange={(e) => setBulkAction(e.target.value)}
              >
                <option value="sync">Re-sync from eBay</option>
                <option value="health_check">Re-check health</option>
                {canManage && <option value="end_listing">End listings</option>}
              </select>
              {canManage && <p className="text-xs text-slate-500">To change titles, prices or quantities, close this and choose Edit in table.</p>}
              {bulkAction === 'end_listing' && (
                <p className="text-sm text-red-500">This will end selected listings on eBay. This cannot be undone easily.</p>
              )}
              <div className="flex gap-2 justify-end">
                <button
                  type="button"
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm"
                  onClick={() => setShowBulkModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={`px-4 py-2 rounded-lg text-sm text-white disabled:opacity-50 ${
                    bulkAction === 'end_listing' ? 'bg-red-600 hover:bg-red-700' : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                  onClick={handleBulk}
                  disabled={bulkMutation.isPending}
                >
                  {bulkMutation.isPending ? <Loader2 className="animate-spin" size={16} /> : 'Confirm'}
                </button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
