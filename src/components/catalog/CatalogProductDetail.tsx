import { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Send, Save, Loader2, Store as StoreIcon, Globe, AlertTriangle, Pencil, GripVertical, X, Image as ImageIcon, History, RefreshCw } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { arrayMove, SortableContext, useSortable, horizontalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { fetchWithAuth } from '../../lib/authApi';
import { buildEbayPreview } from '../../lib/listingPreviewMapper';
import { getStoresByChannel, getStoreProfiles } from '../../lib/multiStoreApi';
import { getAllImageUrls } from '../../lib/listingsApi';
import type { UploadedImage } from '../../lib/storageApi';
import OptimizedImage from '../ui/OptimizedImage';
import ImageUploadZone from '../listings/ImageUploadZone';
import ImageZoom from '../ui/ImageZoom';
import type { EbayListing } from '../../lib/ebayFileExchangeParser';
import { CONDITION_MAP, conditionLabel, type ListingDetail, type SearchItem } from '../../types/search';
import { usePermissions } from '../../hooks/usePermissions';
import type { Store } from '../../types/multiStore';
import { EbayListingPreview } from '../preview/EbayPreviewPage';
import PublishModal, { type PublishStartParams } from '../channels/PublishModal';
import PublishProgressPanel, { type PublishJob } from './PublishProgressPanel';
import UnsentChangesNotice from './UnsentChangesNotice';
import { useAuth } from '../auth/AuthContext';

/* ── Category suggestion helper ──────────────────────────── */

interface CategorySuggestion {
  id: string;
  name: string;
}

async function fetchCategorySuggestions(q: string): Promise<CategorySuggestion[]> {
  if (!q?.trim()) return [];
  const res = await fetch(`/api/ebay/category/suggest?q=${encodeURIComponent(q.trim())}`);
  if (!res.ok) return [];
  const data = await res.json();
  return data.suggestions ?? [];
}

/* ── Helpers ──────────────────────────────────────────────── */

function marketplaceIdToTab(mkt: string | null | undefined): string {
  if (!mkt) return 'US';
  if (mkt.includes('_AU') || mkt === 'AU') return 'AU';
  if (mkt.includes('_DE') || mkt === 'DE') return 'DE';
  if (mkt.includes('_GB') || mkt === 'UK' || mkt === 'GB') return 'UK';
  return 'US';
}

function marketplaceBadge(mkt: string | null | undefined): string {
  return marketplaceIdToTab(mkt);
}

/** eBay condition ids offered when editing (CONDITION_MAP minus legacy aliases). */
const CONDITION_OPTIONS = Object.entries(CONDITION_MAP).filter(([id]) => /^\d+$/.test(id));

/**
 * Fields shared by every marketplace version of the SKU (slice 3c). Saving
 * them needs catalogue edit rights; the server refuses them otherwise.
 */
const SHARED_IDENTITY_FIELDS = ['brand', 'mpn', 'oemPartNumber', 'partType', 'placement', 'material', 'features', 'countryOfOrigin'] as const;

const IDENTITY_FIELD_LABELS: Record<string, string> = {
  brand: 'brand', mpn: 'part number', oemPartNumber: 'OE/OEM number', partType: 'type',
  placement: 'placement', material: 'material', features: 'features', countryOfOrigin: 'country',
};

/* ── Hooks ────────────────────────────────────────────────── */

type ListingDetailResult = {
  listing?: ListingDetail;
  catalogProduct?: any;
  /** The route id was a catalog product id; this is its listing (US version first). */
  resolvedListingId?: string;
  /** The route id was a catalog product that has no listing yet. */
  productWithoutListing?: { id: string; sku?: string | null; title?: string | null };
};

/**
 * Loads the listing this page edits. PIM, Part lookup and My Store link here
 * with a catalog product id rather than a listing id, so when the id is not a
 * listing it is looked up as a catalog product and resolved to that SKU's
 * listing (the same representative row the Catalog list shows). Both lookups
 * are scoped to the user's organizations and stores by the API.
 */
async function loadListingDetail(id: string): Promise<ListingDetailResult> {
  try {
    return await fetchWithAuth<ListingDetailResult>(`/api/listings/${id}`);
  } catch (err) {
    if ((err as { status?: number }).status !== 404) throw err;
  }
  let product: { id: string; sku?: string | null; title?: string | null };
  try {
    product = await fetchWithAuth(`/api/catalog-products/${id}`);
  } catch (err) {
    if ((err as { status?: number }).status === 404) return {};
    throw err;
  }
  const sku = product?.sku?.trim();
  if (sku) {
    const params = new URLSearchParams({ exactSku: sku, groupBySku: '1', limit: '1' });
    const found = await fetchWithAuth<{ items: Array<{ id: string }> }>(`/api/listings/search?${params}`);
    const listingId = found.items?.[0]?.id;
    if (listingId) return { resolvedListingId: listingId };
  }
  return { productWithoutListing: product };
}

function useListingDetail(id: string) {
  return useQuery({
    queryKey: ['listing', id],
    queryFn: () => loadListingDetail(id),
    enabled: !!id,
  });
}

function useMarketplaceListings(sku: string | null) {
  return useQuery({
    queryKey: ['marketplace-listings', sku],
    queryFn: async () => {
      if (!sku) return { listingIds: {} as Record<string, string | null>, listings: {} as Record<string, ListingDetail | null>, catalogProduct: null };
      const params = new URLSearchParams({ q: sku, exactSku: sku, limit: '10' });
      const data = await fetchWithAuth<{ items: Array<{ id: string; marketplace?: string }> }>(`/api/listings/search?${params}`);
      const listingIds: Record<string, string | null> = {};
      const listings: Record<string, ListingDetail | null> = {};
      let catalogProduct: any = null;
      for (const item of data.items) {
        // One tab per site: GB, UK and EBAY_GB rows are the same version.
        const mkt = marketplaceIdToTab((item as any).marketplace);
        listingIds[mkt] = (item as any).id || null;
        if ((item as any).id) {
          const detailData = await fetchWithAuth<{ listing: ListingDetail; catalogProduct?: any }>(`/api/listings/${(item as any).id}`);
          listings[mkt] = detailData.listing;
          if (detailData.catalogProduct) catalogProduct = detailData.catalogProduct;
        }
      }
      return { listingIds, listings, catalogProduct };
    },
    enabled: !!sku,
  });
}

function useEligibleStores() {
  return useQuery({
    queryKey: ['ebay-stores-eligible'],
    queryFn: () => getStoresByChannel('ebay'),
    staleTime: 60_000,
  });
}

/* ── Sortable Image Thumbnail ─────────────────────────────── */

interface SortableImageProps {
  id: string;
  url: string;
  index: number;
  onRemove: (index: number) => void;
  onZoom: (index: number) => void;
}

function SortableImage({ id, url, index, onRemove, onZoom }: SortableImageProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 10 : undefined,
  };

  return (
    <div ref={setNodeRef} style={style} className="relative shrink-0 group">
      <button
        type="button"
        onClick={() => onZoom(index)}
        className="block w-16 h-16 overflow-hidden rounded border border-slate-200 dark:border-slate-700"
        aria-label="Zoom image"
      >
        <OptimizedImage src={url} alt="" variant="thumb" aspectRatio="1/1" className="w-full h-full" />
      </button>
      <button
        type="button"
        className="absolute -top-1 -left-1 p-0.5 rounded bg-slate-700 text-white opacity-0 group-hover:opacity-100 cursor-grab active:cursor-grabbing"
        {...attributes}
        {...listeners}
      >
        <GripVertical size={10} />
      </button>
      <button
        type="button"
        onClick={() => onRemove(index)}
        className="absolute -top-1 -right-1 p-0.5 rounded-full bg-red-600 text-white opacity-0 group-hover:opacity-100 hover:bg-red-500"
      >
        <X size={10} />
      </button>
      {index === 0 && (
        <span className="absolute bottom-0 left-0 right-0 text-[8px] text-center bg-blue-600 text-white rounded-b px-0.5">
          Primary
        </span>
      )}
    </div>
  );
}

/* ── Main Component ────────────────────────────────────────── */

export default function CatalogProductDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { has: hasPermission } = usePermissions();
  const canEditListing = hasPermission('listings.update');
  const canEditCatalog = hasPermission('catalog.update');
  const canPublish = hasPermission('ebay.publish');
  const { activeOrganizationId } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  /** Store whose policy lists the edit form offers (not a publish target). */
  const [selectedStoreId, setSelectedStoreId] = useState<string>('');
  const [editMode, setEditMode] = useState(false);
  const [editedFields, setEditedFields] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveConflict, setSaveConflict] = useState(false);
  // Publishing (Phase 3 slice 4): the one Publish dialog, then one durable job.
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishStoreIds, setPublishStoreIds] = useState<string[]>([]);
  const [publishJob, setPublishJob] = useState<PublishJob | null>(null);
  const [categoryDraft, setCategoryDraft] = useState('');
  const [categorySaving, setCategorySaving] = useState(false);
  const [categoryError, setCategoryError] = useState<string | null>(null);

  const { data, isLoading } = useListingDetail(id!);
  const listing = data?.listing;
  const catalogProduct = data?.catalogProduct;
  const sku = listing?.customLabelSku;

  // A catalog product id resolved to its listing: show that listing's page.
  const resolvedListingId = data?.resolvedListingId;
  useEffect(() => {
    if (resolvedListingId && resolvedListingId !== id) {
      navigate(`/auto-parts/catalog/products/${resolvedListingId}`, { replace: true });
    }
  }, [resolvedListingId, id, navigate]);

  /* ── Image management state ─────────────────────────────── */
  const catalogImages = useMemo(() => {
    const productImages = (catalogProduct?.imageUrls ?? []) as string[];
    const listingImages = listing?.itemPhotoUrl
      ? getAllImageUrls(listing.itemPhotoUrl)
      : [];
    return [...new Set([...productImages, ...listingImages].filter(Boolean))];
  }, [catalogProduct?.imageUrls, listing?.itemPhotoUrl]);

  const [localImages, setLocalImages] = useState<string[]>([]);
  const [orderDirty, setOrderDirty] = useState(false);
  const [savingImages, setSavingImages] = useState(false);
  const [uploadZoneKey, setUploadZoneKey] = useState(0);
  const [zoomIndex, setZoomIndex] = useState<number | null>(null);

  useEffect(() => {
    setLocalImages(catalogImages);
    setOrderDirty(false);
  }, [catalogImages]);

  const dndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setLocalImages((prev) => {
      const oldIndex = prev.findIndex((u) => u === active.id);
      const newIndex = prev.findIndex((u) => u === over.id);
      if (oldIndex === -1 || newIndex === -1) return prev;
      setOrderDirty(true);
      return arrayMove(prev, oldIndex, newIndex);
    });
  }, []);

  const handleRemoveImage = useCallback((index: number) => {
    setLocalImages((prev) => {
      const next = [...prev];
      next.splice(index, 1);
      setOrderDirty(true);
      return next;
    });
  }, []);

  const handleSaveImages = useCallback(async () => {
    if (!catalogProduct?.id || !orderDirty) return;
    setSavingImages(true);
    try {
      await fetchWithAuth(`/api/catalog-products/${catalogProduct.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ imageUrls: localImages }),
      });
      setOrderDirty(false);
      qc.invalidateQueries({ queryKey: ['listing', id] });
      qc.invalidateQueries({ queryKey: ['marketplace-listings', sku] });
    } finally {
      setSavingImages(false);
    }
  }, [catalogProduct?.id, orderDirty, localImages, qc, id, sku]);

  const handleUploadComplete = useCallback(async (uploaded: UploadedImage[]) => {
    if (!catalogProduct?.id || uploaded.length === 0) return;
    const newUrls = uploaded.map((img) => img.cdnUrl).filter(Boolean);
    const merged = [...localImages, ...newUrls];
    setLocalImages(merged);
    setSavingImages(true);
    try {
      await fetchWithAuth(`/api/catalog-products/${catalogProduct.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ imageUrls: merged }),
      });
      setOrderDirty(false);
      setUploadZoneKey((k) => k + 1);
      qc.invalidateQueries({ queryKey: ['listing', id] });
      qc.invalidateQueries({ queryKey: ['marketplace-listings', sku] });
    } finally {
      setSavingImages(false);
    }
  }, [catalogProduct?.id, localImages, qc, id, sku]);

  const { data: mktData, isLoading: mktLoading } = useMarketplaceListings(sku ?? null);
  const { data: stores = [] } = useEligibleStores();

  // Policy lists for the edit form, from the chosen store
  const { data: storeProfiles } = useQuery({
    queryKey: ['store-profiles', selectedStoreId],
    queryFn: () => getStoreProfiles(selectedStoreId),
    enabled: !!selectedStoreId,
    staleTime: 60_000,
  });

  // Marketplace tab state: allows switching US/AU/DE preview independently of store selection
  const [selectedMktTab, setSelectedMktTab] = useState<string>('US');
  // Available marketplaces from enriched sibling listings + the base listing
  const availableMkts = useMemo<string[]>(() => {
    const mktSet = new Set<string>();
    // Marketplace sibling keys from enriched listings
    if (mktData?.listings) {
      Object.keys(mktData.listings).forEach((mkt) => mktSet.add(mkt));
    }
    // Always include US as default
    mktSet.add('US');
    return Array.from(mktSet).sort();
  }, [mktData?.listings]);

  // Write the AU, UK or German version from the product record.
  const [localising, setLocalising] = useState<string | null>(null);
  const [localiseNote, setLocaliseNote] = useState<{ ok: boolean; text: string } | null>(null);
  const writeForSite = async (site: 'AU' | 'UK' | 'DE') => {
    if (!sku) return;
    if (availableMkts.includes(site) && !window.confirm(`Replace the ${site} title and description with new text written from the product?`)) return;
    setLocalising(site);
    setLocaliseNote(null);
    try {
      const results = await fetchWithAuth<Array<{ status: string; problems?: string[] }>>(
        `/api/listing-localisation/${encodeURIComponent(sku)}`,
        { method: 'POST', body: JSON.stringify({ marketplaces: [site] }) },
      );
      const result = results[0];
      if (!result || result.status === 'failed') {
        setLocaliseNote({ ok: false, text: `Nothing was saved for ${site}. ${result?.problems?.join(' ') ?? ''}` });
        return;
      }
      await qc.invalidateQueries({ queryKey: ['marketplace-listings', sku] });
      setSelectedMktTab(site);
      setLocaliseNote({ ok: true, text: `The ${site} version is written. Read it before publishing; a listing already live does not change until you publish again.` });
    } catch (err) {
      setLocaliseNote({ ok: false, text: err instanceof Error ? err.message : `Could not write the ${site} version` });
    } finally {
      setLocalising(null);
    }
  };

  // Current listing for the selected marketplace tab (preview/edit)
  const currentListing: ListingDetail | null = useMemo(() => {
    return mktData?.listings?.[selectedMktTab] ?? listing ?? null;
  }, [mktData, selectedMktTab, listing]);


  // Auto-fetch category suggestions when category is missing
  // Suggestions for the open version when it has no category of its own. They
  // come from eBay's US (Motors) category tree, so only the US version gets them.
  const searchTerm = currentListing?.categoryName || listing?.categoryName || catalogProduct?.categoryName || currentListing?.title || listing?.title || '';
  const { data: categorySuggestions = [] } = useQuery({
    queryKey: ['category-suggestions', searchTerm],
    queryFn: () => fetchCategorySuggestions(searchTerm),
    enabled: selectedMktTab === 'US' && !currentListing?.categoryId && searchTerm.length > 0,
    staleTime: 300_000,
  });

  // The edit form's policy lists come from a store on the open tab's
  // marketplace; the user can pick another in the edit banner.
  useEffect(() => {
    if (!stores.length) return;
    setSelectedStoreId((prev) => {
      const current = stores.find((s) => s.id === prev);
      const tabOf = (store: Store) => marketplaceIdToTab(store.marketplaceLabel ?? store.ebayMarketplaceId);
      if (current && tabOf(current) === selectedMktTab) return prev;
      return (stores.find((s) => tabOf(s) === selectedMktTab) ?? current ?? stores[0]).id;
    });
  }, [stores, selectedMktTab]);

  // The version's eBay category (per marketplace: category ids differ by site).
  useEffect(() => {
    setCategoryDraft(currentListing?.categoryId ?? '');
    setCategoryError(null);
  }, [currentListing?.id, currentListing?.categoryId]);

  // ?publish=1 (old eBay wizard URL, PIM "Validate for eBay") opens the dialog.
  useEffect(() => {
    if (searchParams.get('publish') !== '1' || !currentListing) return;
    const storeId = searchParams.get('storeId');
    setPublishStoreIds(storeId ? [storeId] : []);
    if (canPublish) setPublishOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete('publish');
    next.delete('storeId');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, currentListing, canPublish]);



  // The marketplace context shown in the preview header (derived from the tab)
  const previewMarketplace = selectedMktTab;

  // Build eBay preview
  const preview: EbayListing | null = useMemo(() => {
    if (!currentListing) return null;
    return buildEbayPreview(currentListing, mktData?.catalogProduct ?? catalogProduct ?? null);
  }, [currentListing, mktData, catalogProduct]);

  // Gaps that will stop a publish; the dialog's check reports the rest.
  const publishGaps = useMemo<string[]>(() => {
    const gaps: string[] = [];
    if (!currentListing?.title) gaps.push('Missing title');
    if (!currentListing?.startPrice) gaps.push('Missing price');
    if (!currentListing?.quantity) gaps.push('Missing quantity');
    if (!currentListing?.categoryId) gaps.push('No eBay category');
    if (!getAllImageUrls(currentListing?.itemPhotoUrl).length) gaps.push('No images');
    return gaps;
  }, [currentListing]);

  const publishListing = useMemo<SearchItem | null>(
    () => (currentListing ? ({ ...currentListing } as unknown as SearchItem) : null),
    [currentListing],
  );

  const handlePublishStart = useCallback((params: PublishStartParams) => {
    setPublishOpen(false);
    setPublishJob({
      id: `pub-${Date.now()}`,
      organizationId: params.organizationId,
      storeOrganizationIds: params.storeOrganizationIds,
      listingIds: params.listingIds,
      listingNames: params.listingNames,
      stores: params.stores,
      skipLive: params.skipLive,
      profiles: params.profiles,
    });
  }, []);

  const versionListingId = mktData?.listingIds?.[selectedMktTab] ?? id;

  const handleSaveCategory = async () => {
    if (!currentListing) return;
    const value = categoryDraft.trim();
    if (!/^\d{1,10}$/.test(value)) {
      setCategoryError('Enter an eBay category number, e.g. 33637.');
      return;
    }
    setCategorySaving(true);
    setCategoryError(null);
    try {
      await fetchWithAuth(`/api/listings/${currentListing.id}/product`, {
        method: 'PATCH',
        body: JSON.stringify({ version: currentListing.version, listing: { categoryId: value } }),
      });
      qc.invalidateQueries({ queryKey: ['listing', id] });
      qc.invalidateQueries({ queryKey: ['marketplace-listings', sku] });
    } catch (err) {
      setCategoryError(
        (err as { status?: number }).status === 409
          ? 'This version changed since the page loaded. Reload it, then set the category again.'
          : err instanceof Error ? err.message : 'Could not save the category',
      );
    } finally {
      setCategorySaving(false);
    }
  };

  // Track inline edit field changes
  const handleFieldChange = (field: string, value: string) => {
    setEditedFields((prev) => ({ ...prev, [field]: value }));
  };

  // Save all inline edits (shared + marketplace fields)
  const handleSaveInlineEdits = async () => {
    if (Object.keys(editedFields).length === 0) {
      setEditMode(false);
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaveConflict(false);
    try {
      // One save (PATCH /api/listings/:id/product, Phase 3 slice 3c) on the
      // marketplace tab being edited. The server puts each field where it
      // belongs: title, description and policies on this version only (the US
      // version also updates the product master); brand, part numbers and other
      // specifics, price and quantity on every version of the SKU (price
      // converted per currency). Before, the title went to the product master
      // and from there overwrote every version's title.
      const listingPart: Record<string, string> = {};
      for (const k of ['title', 'description', 'shippingProfileName', 'returnProfileName', 'paymentProfileName'] as const) {
        if (editedFields[k] !== undefined) listingPart[k] = editedFields[k];
      }
      if (editedFields.conditionId !== undefined) listingPart.conditionId = editedFields.conditionId;
      const productPart: Record<string, string> = {};
      for (const k of SHARED_IDENTITY_FIELDS) {
        if (editedFields[k] !== undefined) productPart[k] = editedFields[k];
      }
      const blockedIdentity = canEditCatalog ? [] : SHARED_IDENTITY_FIELDS.filter((k) => productPart[k] !== undefined);
      if (blockedIdentity.length > 0) {
        setSaveError(
          `The ${blockedIdentity.map((k) => IDENTITY_FIELD_LABELS[k]).join(', ')} ${blockedIdentity.length > 1 ? 'are' : 'is'} shared by every marketplace version and need${blockedIdentity.length > 1 ? '' : 's'} catalogue edit rights. Undo ${blockedIdentity.length > 1 ? 'those edits' : 'that edit'} to save the rest.`,
        );
        return;
      }
      const price = editedFields.startPrice ?? editedFields.price;
      if (price !== undefined) productPart.startPrice = price.trim().replace(',', '.');
      if (editedFields.quantity !== undefined) {
        productPart.quantity = editedFields.quantity.replace(/[^\d]/g, '') || '0';
      }

      const targetId = mktData?.listingIds?.[selectedMktTab] ?? id;
      if (targetId && (Object.keys(listingPart).length > 0 || Object.keys(productPart).length > 0)) {
        await fetchWithAuth(`/api/listings/${targetId}/product`, {
          method: 'PATCH',
          body: JSON.stringify({
            version: currentListing?.version ?? 1,
            ...(Object.keys(listingPart).length > 0 ? { listing: listingPart } : {}),
            ...(Object.keys(productPart).length > 0 ? { product: productPart } : {}),
          }),
        });
      }

      qc.invalidateQueries({ queryKey: ['listing', id] });
      qc.invalidateQueries({ queryKey: ['marketplace-listings', sku] });
      qc.invalidateQueries({ queryKey: ['unsent-changes'] });
      setEditedFields({});
      setEditMode(false);
    } catch (err) {
      const status = (err as { status?: number } | null)?.status;
      setSaveConflict(status === 409);
      setSaveError(
        status === 409
          ? `Someone else saved the ${selectedMktTab} version while you were editing. Reload the latest version (your edits stay in the form), check them, then save again.`
          : err instanceof Error
            ? err.message
            : 'Failed to save changes',
      );
    } finally {
      setSaving(false);
    }
  };

  const cancelEditing = () => {
    setSaveError(null);
    setSaveConflict(false);
    setEditedFields({});
    setEditMode(false);
  };

  // After a 409: fetch the latest versions but keep the edits in the form, so
  // the next save goes against the new version number.
  const reloadLatest = () => {
    setSaveError(null);
    setSaveConflict(false);
    qc.invalidateQueries({ queryKey: ['listing', id] });
    qc.invalidateQueries({ queryKey: ['marketplace-listings', sku] });
  };

  const hasUnsavedEdits = editMode && Object.keys(editedFields).length > 0;
  const editedConditionId = editedFields.conditionId ?? currentListing?.conditionId ?? '';


  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500" />
      </div>
    );
  }

  if (!listing) {
    const product = data?.productWithoutListing;
    if (resolvedListingId) {
      return <div className="p-10 text-center text-slate-500 dark:text-slate-400">Opening the listing…</div>;
    }
    if (product) {
      return (
        <div className="p-10 text-center text-slate-600 dark:text-slate-300 space-y-2">
          <p className="font-medium">{product.title || product.sku || 'This product'} has no catalogue listing yet.</p>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            It exists in the product master (SKU {product.sku || 'not set'}), but no listing was found for that SKU in the catalogue you can see.
          </p>
        </div>
      );
    }
    return <div className="p-10 text-center text-slate-500 dark:text-slate-400">Listing not found</div>;
  }

  return (
    <div className="max-w-7xl mx-auto p-4 space-y-4">
      <div className="flex items-center justify-between">
        <button
          onClick={() => navigate('/auto-parts/catalog')}
          className="flex items-center gap-1.5 text-sm text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
        >
          <ArrowLeft size={16} />
          Back to Catalog
        </button>
        {currentListing?.id && hasPermission('listings.view') && (
          <button
            onClick={() => navigate(`/auto-parts/listings/${currentListing.id}/history`)}
            className="flex items-center gap-1.5 text-sm text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
            title={`Revision history of the ${selectedMktTab} version`}
          >
            <History size={16} />
            History ({selectedMktTab})
          </button>
        )}
      </div>

      {publishJob && (
        <PublishProgressPanel
          key={publishJob.id}
          job={publishJob}
          onDismiss={() => setPublishJob(null)}
        />
      )}

      {!hasUnsavedEdits && versionListingId && (
        <UnsentChangesNotice
          listingId={versionListingId}
          canPublish={canPublish}
          onPublish={(storeIds) => { setPublishStoreIds(storeIds); setPublishOpen(true); }}
        />
      )}

      <div className="flex gap-4">
        <div className="flex-1 min-w-0">
          {/* Marketplace tab switcher + Edit toggle */}
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-1">
              {!mktLoading && availableMkts.map((mkt) => (
                <button
                  key={mkt}
                  disabled={hasUnsavedEdits && mkt !== selectedMktTab}
                  title={hasUnsavedEdits && mkt !== selectedMktTab ? `Save or cancel your ${selectedMktTab} edits first` : `${mkt} version`}
                  onClick={() => setSelectedMktTab(mkt)}
                  className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                    selectedMktTab === mkt
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  <Globe size={12} />
                  {mkt}
                </button>
              ))}
            </div>
            {preview && canEditListing && (
              <button
                onClick={() => {
                  if (editMode) {
                    cancelEditing();
                  } else {
                    setEditMode(true);
                  }
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  editMode
                    ? 'bg-slate-600 text-white hover:bg-slate-500'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                <Pencil size={12} />
                {editMode ? 'Done Editing' : `Edit ${selectedMktTab} version`}
              </button>
            )}
          </div>

          {canEditCatalog && sku && !mktLoading && !editMode && (
            <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
              <span>Write from the product for:</span>
              {(['AU', 'UK', 'DE'] as const).map((site) => (
                <button
                  key={site}
                  type="button"
                  disabled={localising !== null}
                  onClick={() => void writeForSite(site)}
                  title={`Write the ${site} title and description in that site's language`}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50"
                >
                  {localising === site && <Loader2 size={12} className="animate-spin" />}
                  {site}
                </button>
              ))}
              {localiseNote && (
                <span role="status" className={`basis-full ${localiseNote.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                  {localiseNote.text}
                </span>
              )}
            </div>
          )}

          {/* eBay Preview — WYSIWYG inline editing when editMode is on */}
          {mktLoading ? (
            <div className="flex items-center justify-center h-64">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500" />
            </div>
          ) : preview ? (
            <>
              {editMode && (
                <div className="mb-3 rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/20 px-3 py-2.5 space-y-2">
                  <p className="text-xs text-slate-700 dark:text-slate-300">
                    <span className="font-medium">Editing the {selectedMktTab} version.</span>{' '}
                    Title, description, condition and policies save to this version only
                    {selectedMktTab === 'US' ? ' (and to the product master)' : ''}.
                    Price, quantity, brand and part numbers are shared by every version of the SKU; a price typed here is in this
                    version&apos;s currency and is converted for the others.
                    {!canEditCatalog && ' Changing the shared brand and part numbers needs catalogue edit rights.'}
                  </p>
                  <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                    Condition
                    <select
                      value={editedConditionId}
                      onChange={(e) => handleFieldChange('conditionId', e.target.value)}
                      className="bg-white dark:bg-slate-800/60 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-xs text-slate-900 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-500/50"
                    >
                      {!editedConditionId && <option value="">— Not set —</option>}
                      {editedConditionId && !CONDITION_OPTIONS.some(([cid]) => cid === editedConditionId) && (
                        <option value={editedConditionId}>{editedConditionId}</option>
                      )}
                      {CONDITION_OPTIONS.map(([cid, label]) => (
                        <option key={cid} value={cid}>{label} ({cid})</option>
                      ))}
                    </select>
                  </label>
                  {stores.length > 0 && (
                    <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                      Policy lists from
                      <select
                        value={selectedStoreId}
                        onChange={(e) => setSelectedStoreId(e.target.value)}
                        className="bg-white dark:bg-slate-800/60 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-xs text-slate-900 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-500/50"
                        title="Which store's shipping, return and payment policies the policy fields offer"
                      >
                        {stores.map((store) => (
                          <option key={store.id} value={store.id}>
                            {store.storeName} ({marketplaceBadge(store.marketplaceLabel ?? store.ebayMarketplaceId)})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}
              <EbayListingPreview
                listing={editedFields.conditionId !== undefined
                  ? { ...preview, conditionId: editedFields.conditionId, conditionLabel: conditionLabel(editedFields.conditionId) }
                  : preview}
                editable={editMode}
                onFieldChange={handleFieldChange}
                editedFields={editedFields}
                profiles={storeProfiles}
                marketplace={selectedMktTab}
              />
              {/* Floating save/cancel bar when editing */}
              {editMode && (
                <div className="sticky bottom-0 z-10 mt-4 -mx-4 px-4 py-3 bg-slate-900/95 backdrop-blur border-t border-slate-700 flex flex-wrap items-center justify-end gap-3 rounded-b-lg">
                  {saveError && (
                    <div role="alert" className="basis-full flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-red-300">
                      <span className="min-w-0 flex-1">{saveError}</span>
                      {saveConflict && (
                        <button
                          onClick={reloadLatest}
                          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-400/60 text-red-200 hover:bg-red-900/30"
                          title="Loads the latest version; your edits stay in the form"
                        >
                          <RefreshCw size={12} />
                          Reload latest
                        </button>
                      )}
                    </div>
                  )}
                  <button
                    onClick={cancelEditing}
                    disabled={saving}
                    className="px-4 py-2 rounded-lg text-sm font-medium text-slate-400 hover:text-slate-200 border border-slate-600 hover:border-slate-500 transition-colors disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSaveInlineEdits}
                    disabled={saving || Object.keys(editedFields).length === 0}
                    className="px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white transition-colors disabled:opacity-50 flex items-center gap-1.5"
                  >
                    {saving ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Save size={14} />
                    )}
                    Save Changes
                  </button>
                </div>
              )}
            </>
          ) : !mktLoading && currentListing ? (
            <div className="border border-slate-200 dark:border-slate-700 rounded-lg p-8 text-center text-slate-500 dark:text-slate-400">
              No listing data available for {selectedMktTab} marketplace
            </div>
          ) : (
            <div className="border border-slate-200 dark:border-slate-700 rounded-lg p-8 text-center text-slate-500 dark:text-slate-400">
              <StoreIcon size={32} className="mx-auto mb-3 text-slate-400 dark:text-slate-600" />
              <p className="text-sm">No listing data to preview</p>
            </div>
          )}

        </div>

        {/* Right sidebar */}
        <div className="w-80 shrink-0 space-y-3">
          {/* Image Manager */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-700/50 bg-white dark:bg-transparent p-4 space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs text-slate-600 dark:text-slate-400 font-medium uppercase tracking-wider">
                Images ({localImages.length})
              </p>
              {orderDirty && (
                <button
                  onClick={handleSaveImages}
                  disabled={savingImages}
                  className="flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium bg-emerald-600 hover:bg-emerald-700 text-white transition-colors disabled:opacity-50"
                >
                  {savingImages ? <Loader2 size={10} className="animate-spin" /> : <Save size={10} />}
                  Save
                </button>
              )}
            </div>

            {localImages.length > 0 ? (
              <DndContext
                sensors={dndSensors}
                collisionDetection={closestCenter}
                onDragEnd={handleDragEnd}
              >
                <SortableContext items={localImages} strategy={horizontalListSortingStrategy}>
                  <div className="flex flex-wrap gap-2">
                    {localImages.map((url, i) => (
                      <SortableImage
                        key={url}
                        id={url}
                        url={url}
                        index={i}
                        onRemove={handleRemoveImage}
                        onZoom={(idx) => setZoomIndex(idx)}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            ) : (
              <div className="flex items-center justify-center h-16 rounded border border-dashed border-slate-300 dark:border-slate-700 text-slate-400 dark:text-slate-600">
                <ImageIcon size={20} />
              </div>
            )}

            <div className="border-t border-slate-200/30 dark:border-slate-700/30 pt-3">
              <p className="text-[10px] text-slate-500 dark:text-slate-400 mb-2">Upload new images</p>
              <ImageUploadZone
                key={uploadZoneKey}
                onImagesChange={handleUploadComplete}
                maxImages={Math.max(0, 24 - localImages.length)}
              />
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-700/50 bg-white dark:bg-transparent p-4 space-y-3">
            {/* Publish (Phase 3 slice 4): the one Publish dialog, for the version on the open tab */}
            <div className="space-y-2">
              <p className="text-xs text-slate-600 dark:text-slate-400 font-medium uppercase tracking-wider">
                Publish to eBay
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Publishes the {selectedMktTab} version. A store on another marketplace gets that marketplace&apos;s
                version of this SKU when there is one; otherwise the price is converted to the store&apos;s currency.
              </p>
              {publishGaps.length > 0 && (
                <div className="border border-amber-300 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/30 rounded-lg p-2.5 flex items-start gap-2">
                  <AlertTriangle size={14} className="text-amber-500 shrink-0 mt-0.5" />
                  <ul className="text-[11px] text-amber-700 dark:text-amber-300 list-disc pl-3">
                    {publishGaps.map((g) => <li key={g}>{g}</li>)}
                  </ul>
                </div>
              )}
              <button
                onClick={() => { setPublishStoreIds([]); setPublishOpen(true); }}
                disabled={!canPublish || !currentListing || hasUnsavedEdits}
                title={
                  !canPublish
                    ? 'Publishing needs the eBay publish permission'
                    : hasUnsavedEdits
                      ? `Save or cancel your ${selectedMktTab} edits first`
                      : `Choose stores, check and publish the ${selectedMktTab} version`
                }
                className="w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-slate-400 dark:disabled:bg-slate-700 disabled:cursor-not-allowed text-white text-sm font-medium transition-colors"
              >
                <Send size={14} />
                Publish {selectedMktTab} version…
              </button>
              {hasUnsavedEdits && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">Save or cancel your edits before publishing.</p>
              )}
            </div>

            {/* Listing info */}
            <div className="border-t border-slate-200/30 dark:border-slate-700/30 pt-3 space-y-2">
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">SKU</p>
                <p className="text-sm text-slate-700 dark:text-slate-200 font-mono">{sku || '\u2014'}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Marketplace</p>
                <p className="text-sm text-slate-700 dark:text-slate-200">{selectedMktTab}</p>
              </div>
              {listing.sourceFileName && (
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Source File</p>
                  <p className="text-xs text-slate-600 dark:text-slate-300">{listing.sourceFileName}</p>
                </div>
              )}
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Imported</p>
                <p className="text-xs text-slate-600 dark:text-slate-300">{new Date(listing.importedAt).toLocaleDateString()}</p>
              </div>
              {listing.weight != null && (
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Weight</p>
                  <p className="text-sm text-slate-700 dark:text-slate-200">{listing.weight} kg</p>
                </div>
              )}
            </div>

            {/* eBay category of this version (category ids differ per eBay site) */}
            <div className="border-t border-slate-200/30 dark:border-slate-700/30 pt-3 space-y-1.5">
              <label htmlFor="version-category" className="text-xs text-slate-600 dark:text-slate-400 font-medium uppercase tracking-wider block">
                eBay category ({selectedMktTab})
              </label>
              {canEditListing ? (
                <div className="flex gap-1.5">
                  <input
                    id="version-category"
                    type="text"
                    inputMode="numeric"
                    value={categoryDraft}
                    onChange={(e) => setCategoryDraft(e.target.value)}
                    placeholder={categorySuggestions[0]?.id || 'e.g. 33637'}
                    className="min-w-0 flex-1 bg-white dark:bg-slate-800/60 border border-slate-300 dark:border-slate-700 rounded px-2 py-1.5 text-sm text-slate-900 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-500/50"
                  />
                  <button
                    onClick={() => { void handleSaveCategory(); }}
                    disabled={categorySaving || categoryDraft.trim() === (currentListing?.categoryId ?? '')}
                    className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
                  >
                    {categorySaving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
                    Save
                  </button>
                </div>
              ) : (
                <p className="text-sm text-slate-700 dark:text-slate-200">{currentListing?.categoryId || 'Not set'}</p>
              )}
              {canEditListing && !currentListing?.categoryId && categorySuggestions.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {categorySuggestions.slice(0, 4).map((sug) => (
                    <button
                      key={sug.id}
                      onClick={() => setCategoryDraft(sug.id)}
                      className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-700/50 hover:bg-blue-100 dark:hover:bg-blue-600/30 text-slate-600 dark:text-slate-300"
                    >
                      {sug.name} ({sug.id})
                    </button>
                  ))}
                </div>
              )}
              {categoryError && <p role="alert" className="text-[11px] text-red-600 dark:text-red-400">{categoryError}</p>}
            </div>
          </div>
        </div>
      </div>

      <PublishModal
        mode="single"
        organizationId={activeOrganizationId}
        listing={publishListing ?? ({ id: id ?? '', title: null, customLabelSku: null } as SearchItem)}
        open={publishOpen && !!publishListing}
        initialStoreIds={publishStoreIds}
        onClose={() => setPublishOpen(false)}
        onPublishStart={handlePublishStart}
      />

      {zoomIndex !== null && (
        <ImageZoom
          images={localImages}
          index={zoomIndex}
          onClose={() => setZoomIndex(null)}
        />
      )}
    </div>
  );
}

export { EbayListingPreview };
