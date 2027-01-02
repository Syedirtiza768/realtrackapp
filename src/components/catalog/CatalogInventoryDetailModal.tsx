/* ─── CatalogInventoryDetailModal ──────────────────────────
 *  Inventory summary + inline editing on the catalog page.
 *  eBay policies load after store selection (ProfileSelectors).
 * ────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  useSortable,
  horizontalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  X,
  Pencil,
  Copy,
  Check,
  Tag,
  Layers,
  Globe,
  Users,
  MapPin,
  CircleDollarSign,
  Hash,
  Package,
  Calendar,
  Car,
  Scale,
  Image as ImageIcon,
  Loader2,
  Save,
  Store as StoreIcon,
  GripVertical,
  type LucideIcon,
} from 'lucide-react';
import { fetchWithAuth } from '../../lib/authApi';
import { getAllImageUrls } from '../../lib/searchApi';
import { getStoresByChannel, getStoreProfiles } from '../../lib/multiStoreApi';
import { useUpdateDonorVehicle } from '../../lib/inventoryApi';
import {
  CONDITION_MAP,
  conditionLabel,
  type CatalogListingStatus,
  type ListingDetail,
  type SearchItem,
} from '../../types/search';
import type { Store } from '../../types/multiStore';
import TeamBadge from './TeamBadge';
import ProfileSelectors from './ProfileSelectors';
import {
  EMPTY_PROFILE_SELECTION,
  defaultProfileSelection,
  type ProfileSelection,
} from './profileUtils';
import ImageUploadZone from '../listings/ImageUploadZone';
import ImageZoom from '../ui/ImageZoom';
import type { UploadedImage } from '../../lib/storageApi';
import { usePermissions } from '../../hooks/usePermissions';
import OptimizedImage from '../ui/OptimizedImage';
import ListingInsightsSection from './ListingInsightsSection';

interface CatalogProductSummary {
  id: string;
  imageUrls?: string[];
  brand?: string | null;
  partType?: string | null;
  countryOfOrigin?: string | null;
  fitmentData?: Record<string, unknown>[] | null;
  categoryName?: string | null;
  donorVin?: string | null;
  donorYear?: string | null;
  donorMake?: string | null;
  donorModel?: string | null;
}

interface ListingDetailResponse {
  listing: ListingDetail;
  catalogProduct?: CatalogProductSummary | null;
}

interface EditDraft {
  customLabelSku: string;
  title: string;
  brand: string;
  partType: string;
  countryOfOrigin: string;
  startPrice: string;
  quantity: string;
  location: string;
  conditionId: string;
}

interface Props {
  id: string | null;
  searchItem?: SearchItem | null;
  onClose: () => void;
  onSaved?: () => void;
  /**
   * Start AI enrichment when photos are uploaded (2+ photos). True only when
   * opened from Workbench (intake); from Catalog, enrichment runs on request
   * (owner decision D3, 2026-12-19).
   */
  autoEnrichUploads?: boolean;
  /** Previous / next part, when opened from a list that has an order. */
  step?: { label: string; onPrevious?: () => void; onNext?: () => void };
}

const inputClass =
  'mt-0.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500/50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100';

function parseQuantity(raw: string | null | undefined): number | null {
  if (raw == null || raw === '') return null;
  const n = parseFloat(String(raw).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function deriveStockStatus(qty: number | null): { label: string; dotClass: string } {
  if (qty == null) return { label: 'Unknown', dotClass: 'bg-slate-400' };
  if (qty <= 0) return { label: 'Out of Stock', dotClass: 'bg-red-500' };
  if (qty <= 2) return { label: 'Low Stock', dotClass: 'bg-amber-500' };
  return { label: 'In Stock', dotClass: 'bg-emerald-500' };
}

const EBAY_STATUS: Record<CatalogListingStatus, { label: string; dotClass: string }> = {
  published: { label: 'Published', dotClass: 'bg-emerald-500' },
  ready_to_publish: { label: 'Ready to Publish', dotClass: 'bg-emerald-500' },
  need_images: { label: 'Need Images', dotClass: 'bg-amber-500' },
  needs_review: { label: 'Needs Review', dotClass: 'bg-amber-500' },
};

function formatCategoryBreadcrumb(name: string | null | undefined): string[] {
  if (!name?.trim()) return [];
  return name.split(/[/>›]+/).map((p) => p.trim()).filter(Boolean);
}

function formatFitmentLabel(row: Record<string, unknown>): string | null {
  const make = String(row.Make ?? row.make ?? '').trim();
  const model = String(row.Model ?? row.model ?? '').trim();
  const year = String(row.Year ?? row.year ?? '').trim();
  const yearStart = row.yearStart ?? row.YearStart;
  const yearEnd = row.yearEnd ?? row.YearEnd;

  let yearPart = year;
  if (!yearPart && yearStart != null) {
    const start = String(yearStart);
    const end = yearEnd != null ? String(yearEnd) : start;
    yearPart = start === end ? start : `${start}-${end}`;
  }

  if (!make && !model) return null;
  return [make, model, yearPart].filter(Boolean).join(' ');
}

function dedupeFitments(rows: Record<string, unknown>[]): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const row of rows) {
    const label = formatFitmentLabel(row);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

function buildDraft(
  listing: ListingDetail,
  catalogProduct?: CatalogProductSummary | null,
  searchItem?: SearchItem | null,
): EditDraft {
  return {
    customLabelSku: listing.customLabelSku ?? searchItem?.customLabelSku ?? '',
    title: listing.title ?? '',
    brand: catalogProduct?.brand ?? listing.cBrand ?? searchItem?.cBrand ?? '',
    partType: catalogProduct?.partType ?? listing.cType ?? searchItem?.cType ?? '',
    countryOfOrigin: catalogProduct?.countryOfOrigin ?? '',
    startPrice: listing.startPrice ?? searchItem?.startPrice ?? '',
    quantity: listing.quantity ?? searchItem?.quantity ?? '',
    location: listing.location ?? searchItem?.location ?? '',
    conditionId: listing.conditionId ?? '3000',
  };
}

function useCatalogListingDetail(id: string | null) {
  return useQuery({
    queryKey: ['catalog-listing-detail', id],
    queryFn: () => fetchWithAuth<ListingDetailResponse>(`/api/listings/${id}`),
    enabled: !!id,
  });
}

function useEligibleStores() {
  return useQuery({
    queryKey: ['ebay-stores-eligible'],
    queryFn: () => getStoresByChannel('ebay'),
    staleTime: 60_000,
  });
}

interface DetailFieldProps {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  dotClass?: string;
  alwaysShow?: boolean;
}

function DetailField({ icon: Icon, label, value, dotClass, alwaysShow }: DetailFieldProps) {
  if (!alwaysShow && (value == null || value === '' || value === '—')) return null;
  return (
    <div className="flex items-start gap-3 py-2.5">
      <Icon size={16} className="mt-0.5 shrink-0 text-slate-400" />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
        <div className="mt-0.5 flex items-center gap-1.5 text-sm font-medium text-slate-800 dark:text-slate-100">
          {dotClass && (
            <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} aria-hidden />
          )}
          <span className="truncate">{value ?? '—'}</span>
        </div>
      </div>
    </div>
  );
}

interface EditableFieldProps {
  icon: LucideIcon;
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: 'text' | 'number';
  mono?: boolean;
  /** Shown as a tooltip; the field cannot be edited. */
  readOnlyHint?: string;
}

function EditableField({ icon: Icon, label, value, onChange, type = 'text', mono, readOnlyHint }: EditableFieldProps) {
  return (
    <div className="flex items-start gap-3 py-2.5">
      <Icon size={16} className="mt-0.5 shrink-0 text-slate-400" />
      <div className="min-w-0 flex-1">
        <label className="text-xs text-slate-500 dark:text-slate-400">{label}</label>
        <input
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          readOnly={Boolean(readOnlyHint)}
          title={readOnlyHint}
          className={`${inputClass} ${mono ? 'font-mono' : ''} ${readOnlyHint ? 'cursor-not-allowed opacity-60' : ''}`}
        />
      </div>
    </div>
  );
}

interface SortableImageProps {
  id: string;
  url: string;
  index: number;
  canEdit: boolean;
  onRemove: (index: number) => void;
  onZoom: (index: number) => void;
}

function SortableImage({ id, url, index, canEdit, onRemove, onZoom }: SortableImageProps) {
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
        className="block h-16 w-16 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700"
        aria-label="Zoom image"
      >
                            <OptimizedImage src={url} alt="" variant="thumb" aspectRatio="1/1" className="h-full w-full" />
      </button>
      {canEdit && (
        <>
          <button
            type="button"
            className="absolute -top-1 -left-1 cursor-grab rounded bg-slate-700 p-0.5 text-white opacity-0 group-hover:opacity-100 active:cursor-grabbing"
            {...attributes}
            {...listeners}
            aria-label="Drag to reorder"
          >
            <GripVertical size={10} />
          </button>
          <button
            type="button"
            onClick={() => onRemove(index)}
            className="absolute -top-1 -right-1 rounded-full bg-red-600 p-0.5 text-white opacity-0 group-hover:opacity-100 hover:bg-red-500"
            aria-label="Remove image"
          >
            <X size={10} />
          </button>
        </>
      )}
      {index === 0 && (
        <span className="absolute bottom-0 left-0 right-0 rounded-b bg-blue-600 px-0.5 text-center text-[8px] text-white">
          Primary
        </span>
      )}
    </div>
  );
}

export default function CatalogInventoryDetailModal({ id, searchItem, onClose, onSaved, autoEnrichUploads = false, step }: Props) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { has: hasPermission } = usePermissions();
  const canEditListing = hasPermission('listings.update');
  const canEditCatalog = hasPermission('catalog.update');
  const canEdit = canEditListing || canEditCatalog;
  // Brand, part type and country are shared by every marketplace version of
  // the SKU (slice 3c) and need catalogue edit rights.
  const sharedFieldHint = canEditCatalog
    ? undefined
    : 'Shared by all marketplace versions; needs catalogue edit rights';
  const canUploadImages = hasPermission('listings.update');

  const { data, isLoading } = useCatalogListingDetail(id);
  const { data: stores = [], isLoading: storesLoading } = useEligibleStores();
  const listing = data?.listing;
  const catalogProduct = data?.catalogProduct;

  const [editMode, setEditMode] = useState(false);
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [initialProfiles, setInitialProfiles] = useState<ProfileSelection>(EMPTY_PROFILE_SELECTION);
  const [profiles, setProfiles] = useState<ProfileSelection>(EMPTY_PROFILE_SELECTION);
  const [selectedStoreId, setSelectedStoreId] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [copiedSku, setCopiedSku] = useState(false);
  const [uploadZoneKey, setUploadZoneKey] = useState(0);
  const [savingImages, setSavingImages] = useState(false);
  const [localImages, setLocalImages] = useState<string[]>([]);
  const [imageError, setImageError] = useState<string | null>(null);
  const [zoomIndex, setZoomIndex] = useState<number | null>(null);
  const [copiedImageUrls, setCopiedImageUrls] = useState(false);

  const [editingDonorVehicle, setEditingDonorVehicle] = useState(false);
  const [donorVinValue, setDonorVinValue] = useState('');
  const [donorYearValue, setDonorYearValue] = useState('');
  const [donorMakeValue, setDonorMakeValue] = useState('');
  const [donorModelValue, setDonorModelValue] = useState('');
  const [donorVehicleError, setDonorVehicleError] = useState<string | null>(null);
  const updateDonorVehicle = useUpdateDonorVehicle();

  const dndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const { data: storeProfiles, isLoading: profilesLoading } = useQuery({
    queryKey: ['store-profiles', selectedStoreId],
    queryFn: () => getStoreProfiles(selectedStoreId),
    enabled: !!selectedStoreId && editMode,
    staleTime: 60_000,
  });

  const selectedStore = useMemo<Store | null>(() => {
    if (!selectedStoreId) return null;
    return stores.find((s) => s.id === selectedStoreId) ?? null;
  }, [stores, selectedStoreId]);

  const catalogImages = useMemo(() => {
    // Automotive catalog image edits are persisted to listing_records. Treat
    // that row as authoritative even when its saved list is empty; otherwise
    // stale catalog_products.imageUrls can resurrect photos the user removed.
    if (listing?.id) {
      return listing.itemPhotoUrl ? getAllImageUrls(listing.itemPhotoUrl) : [];
    }
    return (catalogProduct?.imageUrls ?? []).filter(Boolean);
  }, [catalogProduct?.imageUrls, listing?.id, listing?.itemPhotoUrl]);

  useEffect(() => {
    setLocalImages(catalogImages);
    setImageError(null);
  }, [catalogImages]);

  const imagesDirty = useMemo(() => {
    if (localImages.length !== catalogImages.length) return true;
    return localImages.some((url, i) => url !== catalogImages[i]);
  }, [localImages, catalogImages]);

  const canManageImages = canUploadImages && !!(catalogProduct?.id || listing);

  const fitmentLabels = useMemo(
    () => dedupeFitments((catalogProduct?.fitmentData ?? []) as Record<string, unknown>[]),
    [catalogProduct?.fitmentData],
  );

  const qty = parseQuantity(editMode && draft ? draft.quantity : listing?.quantity);
  const stockStatus = deriveStockStatus(qty);
  const catalogStatus: CatalogListingStatus =
    searchItem?.catalogStatus ?? (localImages.length === 0 ? 'need_images' : 'ready_to_publish');
  const ebayStatus = EBAY_STATUS[catalogStatus] ?? EBAY_STATUS.ready_to_publish;

  const categoryParts = formatCategoryBreadcrumb(
    catalogProduct?.categoryName ?? listing?.categoryName,
  );

  // Track which store we already seeded defaults for so a profiles refetch
  // cannot clobber a user's shipping/return/payment picks mid-edit.
  const seededStoreDefaultsForRef = useRef<string | null>(null);

  useEffect(() => {
    setEditMode(false);
    setDraft(null);
    setSelectedStoreId('');
    setProfiles(EMPTY_PROFILE_SELECTION);
    setInitialProfiles(EMPTY_PROFILE_SELECTION);
    setSaveError(null);
    setSaveNotice(null);
    seededStoreDefaultsForRef.current = null;
  }, [id]);

  // Seed store policy defaults once per selected store. Keep initialProfiles as
  // the listing's originals so applying a store default counts as a real change.
  // Do NOT reset the field draft here — selecting a store used to wipe price/qty
  // edits (users saved shipping, refreshed, price still $100).
  useEffect(() => {
    if (!editMode || !selectedStoreId || !storeProfiles || !selectedStore || !listing) {
      if (!selectedStoreId) seededStoreDefaultsForRef.current = null;
      return;
    }
    if (seededStoreDefaultsForRef.current === selectedStoreId) return;
    seededStoreDefaultsForRef.current = selectedStoreId;
    setProfiles(defaultProfileSelection(storeProfiles, selectedStore, listing));
  }, [editMode, selectedStoreId, storeProfiles, selectedStore, listing]);

  const isDirty = useMemo(() => {
    if (!editMode || !draft || !listing) return false;
    const base = buildDraft(listing, catalogProduct, searchItem);
    const draftChanged = (Object.keys(base) as (keyof EditDraft)[]).some((k) => draft[k] !== base[k]);
    const profilesChanged =
      profiles.shippingProfileName !== initialProfiles.shippingProfileName ||
      profiles.returnProfileName !== initialProfiles.returnProfileName ||
      profiles.paymentProfileName !== initialProfiles.paymentProfileName;
    return draftChanged || profilesChanged;
  }, [editMode, draft, listing, catalogProduct, searchItem, profiles, initialProfiles]);

  const openFullEditor = useCallback(() => {
    if (!id) return;
    navigate(`/auto-parts/catalog/products/${id}`);
    onClose();
  }, [id, navigate, onClose]);

  const toggleEditMode = () => {
    if (editMode) {
      setDraft(null);
      setSelectedStoreId('');
      setProfiles(EMPTY_PROFILE_SELECTION);
      setInitialProfiles(EMPTY_PROFILE_SELECTION);
      setSaveError(null);
      setSaveNotice(null);
      seededStoreDefaultsForRef.current = null;
      setEditMode(false);
    } else if (listing) {
      // Initialize draft once on enter — never re-seed from listing while editing
      // (store select / react-query refetch must not discard in-progress price edits).
      const nextDraft = buildDraft(listing, catalogProduct, searchItem);
      const fromListing: ProfileSelection = {
        shippingProfileName: listing.shippingProfileName ?? '',
        returnProfileName: listing.returnProfileName ?? '',
        paymentProfileName: listing.paymentProfileName ?? '',
      };
      setDraft(nextDraft);
      setProfiles(fromListing);
      setInitialProfiles(fromListing);
      seededStoreDefaultsForRef.current = null;
      setSaveError(null);
      setSaveNotice(null);
      setEditMode(true);
    }
  };

  const updateDraft = (field: keyof EditDraft, value: string) => {
    setDraft((prev) => (prev ? { ...prev, [field]: value } : prev));
  };

  const handleSave = async () => {
    if (!id || !listing || !draft) return;
    setSaving(true);
    setSaveError(null);
    setSaveNotice(null);
    try {
      const base = buildDraft(listing, catalogProduct, searchItem);

      // One save (PATCH /api/listings/:id/product, Phase 3 slice 3c). The
      // server decides where each field lives:
      // - `listing`: this marketplace version only (title, condition,
      //   location, SKU, policies). The US version also updates the product
      //   master. Localised AU/DE titles are no longer overwritten.
      // - `product`: shared by every version of the SKU (brand, part type,
      //   country; price and quantity, typed in this version's currency and
      //   converted for the others).
      const listingPart: Record<string, string> = {};
      const productPart: Record<string, string> = {};
      if (draft.customLabelSku !== base.customLabelSku) {
        const nextSku = draft.customLabelSku.trim();
        if (!nextSku) throw new Error('SKU cannot be empty');
        listingPart.customLabelSku = nextSku;
      }
      if (draft.title !== base.title) listingPart.title = draft.title;
      if (draft.location !== base.location) listingPart.location = draft.location;
      if (draft.conditionId !== base.conditionId) listingPart.conditionId = draft.conditionId;
      if (profiles.shippingProfileName !== initialProfiles.shippingProfileName) {
        listingPart.shippingProfileName = profiles.shippingProfileName || '';
      }
      if (profiles.returnProfileName !== initialProfiles.returnProfileName) {
        listingPart.returnProfileName = profiles.returnProfileName || '';
      }
      if (profiles.paymentProfileName !== initialProfiles.paymentProfileName) {
        listingPart.paymentProfileName = profiles.paymentProfileName || '';
      }
      if (draft.startPrice !== base.startPrice) {
        productPart.startPrice = draft.startPrice.trim().replace(',', '.');
      }
      if (draft.quantity !== base.quantity) {
        productPart.quantity = draft.quantity.replace(/[^\d]/g, '') || '0';
      }
      const sharedChanged =
        draft.brand !== base.brand ||
        draft.partType !== base.partType ||
        draft.countryOfOrigin !== base.countryOfOrigin;
      if (sharedChanged && !canEditCatalog) {
        throw new Error(
          'Brand, part type and country are shared by all marketplace versions and need catalogue edit rights.',
        );
      }
      if (draft.brand !== base.brand) productPart.brand = draft.brand;
      if (draft.partType !== base.partType) productPart.partType = draft.partType;
      if (draft.countryOfOrigin !== base.countryOfOrigin) {
        productPart.countryOfOrigin = draft.countryOfOrigin;
      }

      const hasChanges =
        Object.keys(listingPart).length > 0 || Object.keys(productPart).length > 0;
      if (hasChanges) {
        if (!canEditListing) throw new Error('You do not have permission to edit listings.');
        const saveProduct = async (version: number) =>
          fetchWithAuth(`/api/listings/${id}/product`, {
            method: 'PATCH',
            body: JSON.stringify({
              version,
              ...(Object.keys(listingPart).length > 0 ? { listing: listingPart } : {}),
              ...(Object.keys(productPart).length > 0 ? { product: productPart } : {}),
            }),
          });

        try {
          await saveProduct(listing.version);
        } catch (err) {
          const status = (err as { status?: number } | null)?.status;
          const msg = err instanceof Error ? err.message : '';
          const isVersionConflict =
            status === 409 ||
            /modified since you loaded it|changed while you were editing/i.test(msg);
          if (!isVersionConflict) throw err;

          // Quiet refresh + one retry: expected when a sync elsewhere bumped
          // the version while the panel was open.
          const fresh = await fetchWithAuth<ListingDetailResponse>(`/api/listings/${id}`);
          const freshVersion = fresh.listing?.version;
          if (typeof freshVersion !== 'number') throw err;
          await saveProduct(freshVersion);
        }
      }

      await qc.invalidateQueries({ queryKey: ['catalog-listing-detail', id] });
      await qc.invalidateQueries({ queryKey: ['listing', id] });
      // The panel's Workbench section and the Workbench list read other caches.
      await qc.invalidateQueries({ queryKey: ['inventory-detail', id] });
      await qc.invalidateQueries({ queryKey: ['inventory-listings'] });
      onSaved?.();
      setEditMode(false);
      setDraft(null);
      setSelectedStoreId('');
      setProfiles(EMPTY_PROFILE_SELECTION);
      setInitialProfiles(EMPTY_PROFILE_SELECTION);
      seededStoreDefaultsForRef.current = null;
    } catch (err) {
      const status = (err as { status?: number } | null)?.status;
      const msg = err instanceof Error ? err.message : 'Failed to save changes';
      const isVersionConflict =
        status === 409 ||
        /modified since you loaded it|changed while you were editing/i.test(msg);
      if (isVersionConflict) {
        setSaveError(null);
        setSaveNotice(
          'This listing changed while you were editing. Your edits are still here — tap Save again to apply them.',
        );
        await qc.invalidateQueries({ queryKey: ['catalog-listing-detail', id] });
      } else {
        setSaveNotice(null);
        setSaveError(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDonorVehicle = async () => {
    if (!id) return;
    setDonorVehicleError(null);
    try {
      await updateDonorVehicle.mutateAsync({
        listingId: id,
        donorVin: donorVinValue.trim(),
        donorYear: donorYearValue.trim(),
        donorMake: donorMakeValue.trim(),
        donorModel: donorModelValue.trim(),
      });
      await qc.invalidateQueries({ queryKey: ['catalog-listing-detail', id] });
      setEditingDonorVehicle(false);
    } catch (err) {
      setDonorVehicleError(
        err instanceof Error ? err.message : 'Failed to save donor vehicle',
      );
    }
  };

  const copySku = () => {
    const sku = listing?.customLabelSku ?? searchItem?.customLabelSku;
    if (!sku) return;
    navigator.clipboard.writeText(sku);
    setCopiedSku(true);
    setTimeout(() => setCopiedSku(false), 1500);
  };

  const copyImageUrls = () => {
    if (localImages.length === 0) return;
    navigator.clipboard.writeText(localImages.join(' | '));
    setCopiedImageUrls(true);
    setTimeout(() => setCopiedImageUrls(false), 1500);
  };

  const persistImages = useCallback(
    async (urls: string[], uploadedAssetIds: string[] = []) => {
      if (!id || !listing) return;
      if (uploadedAssetIds.length > 0 && canEditListing) {
        await fetchWithAuth(`/api/inventory/listings/${id}/images`, {
          method: 'PATCH',
          // No automatic AI enrichment from Catalog (owner decision D3,
          // 2026-12-19); the Workbench intake flow still starts it.
          body: JSON.stringify({ imageUrls: urls, uploadedAssetIds, autoEnrich: autoEnrichUploads }),
        });
      } else if (canEditListing) {
        // Automotive catalog rows are backed by listing_records. The shared
        // /api/catalog-products/:id patch route is only available for the
        // Fashion and Business & Industrial workspaces.
        await fetchWithAuth(`/api/inventory/listings/${id}/images/reorder`, {
          method: 'PATCH',
          body: JSON.stringify({ imageUrls: urls }),
        });
      }
      await qc.invalidateQueries({ queryKey: ['catalog-listing-detail', id] });
      await qc.invalidateQueries({ queryKey: ['listing', id] });
      // The panel's Workbench section and the Workbench list read other caches.
      await qc.invalidateQueries({ queryKey: ['inventory-detail', id] });
      await qc.invalidateQueries({ queryKey: ['inventory-listings'] });
    },
    [id, listing, canEditListing, qc, autoEnrichUploads],
  );

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setLocalImages((prev) => {
      const oldIndex = prev.findIndex((u) => u === active.id);
      const newIndex = prev.findIndex((u) => u === over.id);
      if (oldIndex === -1 || newIndex === -1) return prev;
      return arrayMove(prev, oldIndex, newIndex);
    });
  }, []);

  const handleRemoveImage = useCallback((index: number) => {
    setLocalImages((prev) => {
      const next = [...prev];
      next.splice(index, 1);
      return next;
    });
  }, []);

  const handleSaveImages = useCallback(async () => {
    if (!imagesDirty) return;
    setSavingImages(true);
    setImageError(null);
    try {
      await persistImages(localImages);
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'Failed to save images');
    } finally {
      setSavingImages(false);
    }
  }, [imagesDirty, localImages, persistImages]);

  const handleUploadComplete = useCallback(
    async (uploaded: UploadedImage[]) => {
      if (uploaded.length === 0 || !listing) return;
      const newUrls = uploaded.map((img) => img.cdnUrl).filter(Boolean);
      if (newUrls.length === 0) return;
      const merged = [...new Set([...localImages, ...newUrls])].slice(0, 24);
      setSavingImages(true);
      setImageError(null);
      try {
        // The upload endpoint appends newly stored assets. Persist pending
        // removals/reordering first so the server does not merge new photos
        // back into the old saved list.
        if (imagesDirty) {
          await persistImages(localImages);
        }
        await persistImages(
          newUrls,
          uploaded.map((img) => img.assetId),
        );
        setLocalImages(merged);
        setUploadZoneKey((k) => k + 1);
      } catch (err) {
        setImageError(err instanceof Error ? err.message : 'Failed to upload images');
      } finally {
        setSavingImages(false);
      }
    },
    [imagesDirty, localImages, listing, persistImages],
  );

  useEffect(() => {
    if (!id) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editMode) onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [id, onClose, editMode]);

  if (!id) return null;

  const displayDraft = draft ?? (listing ? buildDraft(listing, catalogProduct, searchItem) : null);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm"
      onClick={editMode ? undefined : onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Part details
          </h3>
          <div className="flex items-center gap-2">
            {step && (
              <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                {([
                  ['Previous part', step.onPrevious, '‹ Previous'],
                  ['Next part', step.onNext, 'Next ›'],
                ] as const).map(([name, go, text]) => (
                  <button
                    key={name}
                    type="button"
                    aria-label={name}
                    disabled={!go}
                    onClick={() => {
                      if (editMode && !window.confirm('Leave this part? Unsaved changes in this panel are lost.')) return;
                      go?.();
                    }}
                    className="rounded-lg border border-slate-200 px-2 py-1.5 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    {text}
                  </button>
                ))}
                {step.label}
              </span>
            )}
            {canEdit && (
              <button
                type="button"
                onClick={toggleEditMode}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  editMode
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'
                }`}
              >
                <Pencil size={13} />
                {editMode ? 'Editing' : 'Edit Details'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              aria-label="Close"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {isLoading && (
          <div className="flex flex-1 items-center justify-center py-24">
            <Loader2 className="h-8 w-8 animate-spin text-blue-500" />
          </div>
        )}

        {!isLoading && listing && displayDraft && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex-1 overflow-y-auto px-5 py-5">
              {/* Hero */}
              <div className="flex gap-4 border-b border-slate-100 pb-5 dark:border-slate-800">
                <div className="h-24 w-24 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800">
                {localImages[0] ? (
                  <button
                    type="button"
                    onClick={() => setZoomIndex(0)}
                    className="block h-full w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800"
                    aria-label="Zoom image"
                  >
                    <OptimizedImage src={localImages[0]} alt="Primary part photo" variant="medium" aspectRatio="1/1" objectFit="contain" className="h-full w-full" />
                  </button>
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-400">
                      <Package size={24} />
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  {editMode ? (
                    <div>
                      <input
                        type="text"
                        value={displayDraft.title}
                        onChange={(e) => updateDraft('title', e.target.value)}
                        className={`${inputClass} text-base font-semibold`}
                        maxLength={80}
                      />
                      <span className="text-[10px] text-slate-400 mt-0.5 block text-right">
                        {displayDraft.title.length}/80 characters
                      </span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={openFullEditor}
                      className="text-left text-base font-semibold leading-snug text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                    >
                      {listing.title ?? 'Untitled'}
                    </button>
                  )}
                  {((listing.customLabelSku ?? searchItem?.customLabelSku) || editMode) && (
                    <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                      {editMode && displayDraft ? (
                        <div className="flex w-full max-w-xs items-center gap-1.5">
                          <span className="shrink-0">SKU:</span>
                          <input
                            type="text"
                            value={displayDraft.customLabelSku}
                            onChange={(e) => updateDraft('customLabelSku', e.target.value)}
                            className={`${inputClass} mt-0 font-mono`}
                            placeholder="Custom label / SKU"
                          />
                        </div>
                      ) : (
                        <>
                          <span>
                            SKU:{' '}
                            <span className="font-mono text-slate-700 dark:text-slate-300">
                              {listing.customLabelSku ?? searchItem?.customLabelSku}
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={copySku}
                            className="rounded p-0.5 hover:bg-slate-100 dark:hover:bg-slate-800"
                            aria-label="Copy SKU"
                          >
                            {copiedSku ? (
                              <Check size={12} className="text-emerald-500" />
                            ) : (
                              <Copy size={12} />
                            )}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Metadata grid */}
              <div className="grid grid-cols-1 gap-x-8 border-b border-slate-100 py-2 sm:grid-cols-2 dark:border-slate-800">
                {editMode ? (
                  <>
                    <EditableField
                      icon={Tag}
                      label="Brand"
                      value={displayDraft.brand}
                      onChange={(v) => updateDraft('brand', v)}
                      readOnlyHint={sharedFieldHint}
                    />
                    <div className="flex items-start gap-3 py-2.5">
                      <Layers size={16} className="mt-0.5 shrink-0 text-slate-400" />
                      <div className="min-w-0 flex-1">
                        <label className="text-xs text-slate-500 dark:text-slate-400">Condition</label>
                        <select
                          value={displayDraft.conditionId}
                          onChange={(e) => updateDraft('conditionId', e.target.value)}
                          className={inputClass}
                        >
                          {Object.entries(CONDITION_MAP).map(([id, label]) => (
                            <option key={id} value={id}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <EditableField
                      icon={Package}
                      label="Part Type"
                      value={displayDraft.partType}
                      onChange={(v) => updateDraft('partType', v)}
                      readOnlyHint={sharedFieldHint}
                    />
                    <EditableField
                      icon={CircleDollarSign}
                      label="Price"
                      value={displayDraft.startPrice}
                      onChange={(v) => updateDraft('startPrice', v)}
                      type="text"
                    />
                    <EditableField
                      icon={Globe}
                      label="Country of Origin"
                      value={displayDraft.countryOfOrigin}
                      onChange={(v) => updateDraft('countryOfOrigin', v)}
                      readOnlyHint={sharedFieldHint}
                    />
                    <EditableField
                      icon={Hash}
                      label="Quantity"
                      value={displayDraft.quantity}
                      onChange={(v) => updateDraft('quantity', v)}
                    />
                    <DetailField
                      icon={Package}
                      label="Stock Status"
                      value={stockStatus.label}
                      dotClass={stockStatus.dotClass}
                      alwaysShow
                    />
                    <DetailField
                      icon={Users}
                      label="Team"
                      value={
                        searchItem?.teamName ? (
                          <TeamBadge name={searchItem.teamName} color={searchItem.teamColor} />
                        ) : '—'
                      }
                      alwaysShow
                    />
                    <DetailField
                      icon={Tag}
                      label="eBay Status"
                      value={ebayStatus.label}
                      dotClass={ebayStatus.dotClass}
                      alwaysShow
                    />
                    <EditableField
                      icon={MapPin}
                      label="Storage Location"
                      value={displayDraft.location}
                      onChange={(v) => updateDraft('location', v)}
                    />
                    <DetailField
                      icon={Calendar}
                      label="Date Added"
                      value={
                        listing.importedAt
                          ? new Date(listing.importedAt).toLocaleDateString(undefined, {
                              month: 'short',
                              day: 'numeric',
                              year: 'numeric',
                            })
                          : '—'
                      }
                      alwaysShow
                    />
                  </>
                ) : (
                  <>
                    <DetailField
                      icon={Tag}
                      label="Brand"
                      value={displayDraft.brand || null}
                    />
                    <DetailField
                      icon={Layers}
                      label="Condition"
                      value={conditionLabel(listing.conditionId)}
                    />
                    <DetailField
                      icon={Package}
                      label="Part Type"
                      value={displayDraft.partType || null}
                    />
                    <DetailField
                      icon={CircleDollarSign}
                      label="Price"
                      value={
                        displayDraft.startPrice
                          ? `$${parseFloat(displayDraft.startPrice.replace(',', '.')).toFixed(2)}`
                          : null
                      }
                    />
                    <DetailField
                      icon={Globe}
                      label="Country of Origin"
                      value={displayDraft.countryOfOrigin || null}
                    />
                    <DetailField
                      icon={Hash}
                      label="Quantity"
                      value={displayDraft.quantity || null}
                    />
                    <DetailField
                      icon={Package}
                      label="Stock Status"
                      value={stockStatus.label}
                      dotClass={stockStatus.dotClass}
                    />
                    <DetailField
                      icon={Users}
                      label="Team"
                      value={
                        searchItem?.teamName ? (
                          <TeamBadge name={searchItem.teamName} color={searchItem.teamColor} />
                        ) : null
                      }
                    />
                    <DetailField
                      icon={Tag}
                      label="eBay Status"
                      value={ebayStatus.label}
                      dotClass={ebayStatus.dotClass}
                    />
                    <DetailField
                      icon={MapPin}
                      label="Storage Location"
                      value={displayDraft.location || null}
                    />
                    {listing.weight != null && (
                      <DetailField
                        icon={Scale}
                        label="Weight"
                        value={`${listing.weight} kg`}
                      />
                    )}
                    <DetailField
                      icon={Calendar}
                      label="Date Added"
                      value={
                        listing.importedAt
                          ? new Date(listing.importedAt).toLocaleDateString(undefined, {
                              month: 'short',
                              day: 'numeric',
                              year: 'numeric',
                            })
                          : null
                      }
                    />
                  </>
                )}
              </div>

              {/* eBay Store & Policies */}
              <div className="border-b border-slate-100 py-4 dark:border-slate-800">
                <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <StoreIcon size={14} />
                  eBay Store &amp; Policies
                </p>

                {editMode ? (
                  <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/50 p-3 dark:border-slate-700 dark:bg-slate-800/30">
                    <div>
                      <label className="mb-1 block text-xs text-slate-500 dark:text-slate-400">
                        Target eBay store
                      </label>
                      {storesLoading ? (
                        <div className="flex items-center gap-2 py-2 text-xs text-slate-500">
                          <Loader2 size={12} className="animate-spin" />
                          Loading stores…
                        </div>
                      ) : stores.length === 0 ? (
                        <p className="text-xs text-amber-500">
                          No eBay stores connected. Add one in Settings → Integrations.
                        </p>
                      ) : (
                        <select
                          value={selectedStoreId}
                          onChange={(e) => setSelectedStoreId(e.target.value)}
                          className={inputClass}
                        >
                          <option value="">— Select a store to load policies —</option>
                          {stores.map((store) => (
                            <option key={store.id} value={store.id}>
                              {store.storeName}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    {selectedStoreId ? (
                      <ProfileSelectors
                        profiles={storeProfiles}
                        loading={profilesLoading}
                        storeLabel={selectedStore?.storeName}
                        value={profiles}
                        onChange={setProfiles}
                      />
                    ) : (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Shipping, return, and payment policies are loaded from the selected store.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700">
                      <p className="text-[10px] uppercase tracking-wider text-slate-500">Shipping</p>
                      <p className="mt-0.5 truncate text-sm text-slate-800 dark:text-slate-200">
                        {listing.shippingProfileName ?? searchItem?.shippingProfileName ?? '—'}
                      </p>
                    </div>
                    <div className="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700">
                      <p className="text-[10px] uppercase tracking-wider text-slate-500">Returns</p>
                      <p className="mt-0.5 truncate text-sm text-slate-800 dark:text-slate-200">
                        {listing.returnProfileName ?? '—'}
                      </p>
                    </div>
                    <div className="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700">
                      <p className="text-[10px] uppercase tracking-wider text-slate-500">Payment</p>
                      <p className="mt-0.5 truncate text-sm text-slate-800 dark:text-slate-200">
                        {listing.paymentProfileName ?? '—'}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* Category */}
              {categoryParts.length > 0 && (
                <div className="border-b border-slate-100 py-4 dark:border-slate-800">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Category
                  </p>
                  <p className="text-sm text-slate-700 dark:text-slate-300">
                    {categoryParts.join(' › ')}
                  </p>
                </div>
              )}

              {/* Part numbers, readiness, where it is listed (from the former Workbench panel) */}
              {id && (
                <ListingInsightsSection listingId={id} showPartFitments={fitmentLabels.length === 0} />
              )}

              {/* Images */}
              <div className="border-b border-slate-100 py-4 dark:border-slate-800">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Product Images ({localImages.length}/24)
                  </p>
                  <div className="flex items-center gap-2">
                    {localImages.length > 0 && (
                      <button
                        type="button"
                        onClick={copyImageUrls}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        {copiedImageUrls ? (
                          <Check size={12} className="text-emerald-500" />
                        ) : (
                          <Copy size={12} />
                        )}
                        {copiedImageUrls ? 'Copied' : 'Copy URLs'}
                      </button>
                    )}
                    {canManageImages && imagesDirty && (
                    <button
                      type="button"
                      onClick={() => void handleSaveImages()}
                      disabled={savingImages}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {savingImages ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Save size={12} />
                      )}
                      Save order
                    </button>
                  )}
                  </div>
                </div>

                {canManageImages ? (
                  <>
                    {localImages.length > 0 ? (
                      <DndContext
                        sensors={dndSensors}
                        collisionDetection={closestCenter}
                        onDragEnd={handleDragEnd}
                      >
                        <SortableContext
                          items={localImages}
                          strategy={horizontalListSortingStrategy}
                        >
                          <div className="flex flex-wrap gap-2 overflow-x-auto pb-1">
                            {localImages.map((url, i) => (
                              <SortableImage
                                key={url}
                                id={url}
                                url={url}
                                index={i}
                                canEdit
                                onRemove={handleRemoveImage}
                                onZoom={(idx) => setZoomIndex(idx)}
                              />
                            ))}
                          </div>
                        </SortableContext>
                      </DndContext>
                    ) : (
                      <div className="flex h-16 items-center justify-center rounded-lg border border-dashed border-slate-300 text-xs text-slate-500 dark:border-slate-600">
                        <ImageIcon size={16} className="mr-1.5" />
                        No images — upload below
                      </div>
                    )}
                    <p className="mt-2 text-[10px] text-slate-500 dark:text-slate-400">
                      Drag to reorder · hover to delete · first image is primary
                    </p>
                    <div className="mt-3 border-t border-slate-200/60 pt-3 dark:border-slate-700/60">
                      <p className="mb-2 text-xs font-medium text-slate-600 dark:text-slate-400">
                        Add images
                      </p>
                      {savingImages ? (
                        <div className="flex items-center gap-2 py-4 text-sm text-slate-500">
                          <Loader2 size={16} className="animate-spin" />
                          Saving…
                        </div>
                      ) : (
                        <ImageUploadZone
                          key={uploadZoneKey}
                          onImagesChange={handleUploadComplete}
                          maxImages={Math.max(0, 24 - localImages.length)}
                        />
                      )}
                    </div>
                    {imageError && (
                      <p className="mt-2 text-xs text-red-500">{imageError}</p>
                    )}
                  </>
                ) : localImages.length > 0 ? (
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {localImages.map((url, i) => (
                      <div
                        key={url}
                        className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700"
                      >
                        <button
                          type="button"
                          onClick={() => setZoomIndex(i)}
                          className="block h-full w-full"
                          aria-label="Zoom image"
                        >
                          <OptimizedImage src={url} alt="" variant="thumb" aspectRatio="1/1" className="h-full w-full" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex h-16 items-center justify-center rounded-lg border border-dashed border-slate-300 text-xs text-slate-500 dark:border-slate-600">
                    <ImageIcon size={16} className="mr-1.5" />
                    No images
                  </div>
                )}
              </div>

              {/* Fitments */}
              {fitmentLabels.length > 0 && (
                <div className="py-4">
                  <p className="mb-2 flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <Car size={14} />
                    Fitments / Compatibility
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {fitmentLabels.map((label) => (
                      <span
                        key={label}
                        className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        <Car size={11} className="text-slate-400" />
                        {label}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Donor Vehicle */}
              <div className="py-4">
                <p className="mb-2 flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <Car size={14} />
                  Donor Vehicle
                </p>
                {editingDonorVehicle ? (
                  <div className="flex flex-col gap-2">
                    <input
                      type="text"
                      value={donorVinValue}
                      onChange={(e) => setDonorVinValue(e.target.value)}
                      placeholder="VIN (17 characters)"
                      maxLength={17}
                      className={inputClass}
                      autoFocus
                    />
                    <div className="grid grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={donorYearValue}
                        onChange={(e) => setDonorYearValue(e.target.value)}
                        placeholder="Year"
                        className={inputClass}
                      />
                      <input
                        type="text"
                        value={donorMakeValue}
                        onChange={(e) => setDonorMakeValue(e.target.value)}
                        placeholder="Make"
                        className={inputClass}
                      />
                      <input
                        type="text"
                        value={donorModelValue}
                        onChange={(e) => setDonorModelValue(e.target.value)}
                        placeholder="Model"
                        className={inputClass}
                      />
                    </div>
                    <p className="text-[11px] text-slate-400">
                      A VIN fills in blank Year/Make/Model on save — it won't overwrite values typed here.
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleSaveDonorVehicle()}
                        disabled={updateDonorVehicle.isPending}
                        className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        {updateDonorVehicle.isPending ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <Check size={14} />
                        )}
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingDonorVehicle(false)}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-white dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setDonorVinValue(catalogProduct?.donorVin ?? '');
                      setDonorYearValue(catalogProduct?.donorYear ?? '');
                      setDonorMakeValue(catalogProduct?.donorMake ?? '');
                      setDonorModelValue(catalogProduct?.donorModel ?? '');
                      setEditingDonorVehicle(true);
                      setDonorVehicleError(null);
                    }}
                    className="text-left text-sm text-slate-800 hover:text-blue-600 dark:text-slate-200 dark:hover:text-blue-400"
                  >
                    {catalogProduct?.donorVin ||
                    catalogProduct?.donorYear ||
                    catalogProduct?.donorMake ||
                    catalogProduct?.donorModel ? (
                      <span>
                        {[
                          catalogProduct?.donorVin,
                          [catalogProduct?.donorYear, catalogProduct?.donorMake, catalogProduct?.donorModel]
                            .filter(Boolean)
                            .join(' '),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    ) : (
                      <span className="italic text-slate-400 dark:text-slate-500">
                        Click to set VIN / Year / Make / Model
                      </span>
                    )}
                  </button>
                )}
                {donorVehicleError && (
                  <p className="mt-1 text-[11px] text-red-400">{donorVehicleError}</p>
                )}
              </div>

              {!editMode && (
                <div className="pt-2">
                  <Link
                    to={`/auto-parts/catalog/products/${id}`}
                    onClick={onClose}
                    className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                  >
                    Open full editor (preview &amp; publish) →
                  </Link>
                </div>
              )}
            </div>

            {/* Save bar */}
            {editMode && (
              <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-900/95">
                {saveNotice && (
                  <p className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-200">
                    {saveNotice}
                  </p>
                )}
                {saveError && (
                  <p className="mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400">
                    {saveError}
                  </p>
                )}
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={toggleEditMode}
                    disabled={saving}
                    className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-white disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSave()}
                    disabled={saving || !isDirty}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {saving ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Save size={14} />
                    )}
                    Save Changes
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {zoomIndex !== null && (
          <ImageZoom
            images={localImages}
            index={zoomIndex}
            onClose={() => setZoomIndex(null)}
          />
        )}

        {!isLoading && !listing && (
          <div className="flex flex-1 items-center justify-center py-24 text-sm text-slate-500">
            Listing not found.
          </div>
        )}
      </div>
    </div>
  );
}
