import { useEffect, useId, useState, type FormEvent } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { ENGINE_CONDITIONS, PART_CLASSES, PRODUCTION, REVIEW, SOURCES } from '../catalog/pim/pimApi';
import { PIM_STATUS_LABEL } from '../../lib/pimApi';
import { PrimaryButton, btn, card, field } from '../stock/stockUi';
import type { Facet, Facets } from './storeListApi';

/** The Catalog's and PIM's filters, for a store's parts and its live listings. */

type Spec = {
  key: string;
  label: string;
  type?: 'text' | 'number' | 'date';
  /** Fixed choices. */
  options?: Record<string, string>;
  /** Suggestions while typing. */
  facet?: keyof Facets;
  /** Shown before "More filters" is opened. */
  main?: boolean;
};

export const PART_FILTERS: Spec[] = [
  { key: 'q', label: 'Find a part', main: true },
  { key: 'brand', label: 'Brand', facet: 'brand', main: true },
  { key: 'make', label: 'Vehicle make', facet: 'make', main: true },
  { key: 'category', label: 'Category', facet: 'category', main: true },
  { key: 'partType', label: 'Part type', facet: 'partType', main: true },
  { key: 'condition', label: 'Condition', options: { new: 'New', used: 'Used', refurbished: 'Refurbished', parts: 'For parts', none: 'Not set' } },
  { key: 'stock', label: 'Stock', options: { in_stock: 'In stock', low_stock: 'Low stock (1–2)', out_of_stock: 'Out of stock' } },
  { key: 'photos', label: 'Photos', options: { yes: 'With photos', no: 'No photos', one: 'Only one photo' } },
  { key: 'fitment', label: 'Fitment', options: { yes: 'With fitment', no: 'No fitment' } },
  { key: 'elsewhere', label: 'Other stores', options: { yes: 'Live in another store', no: 'Not live in any other store' } },
  { key: 'ebayStatus', label: 'PIM eBay status', options: PIM_STATUS_LABEL },
  { key: 'sku', label: 'SKU' },
  { key: 'title', label: 'Title' },
  { key: 'mpn', label: 'Part number' },
  { key: 'minPrice', label: 'Minimum PIM price', type: 'number' },
  { key: 'maxPrice', label: 'Maximum PIM price', type: 'number' },
  { key: 'source', label: 'Stock source', options: { ...SOURCES, unclassified: 'Unclassified' } },
  { key: 'production', label: 'Production type', options: PRODUCTION },
  { key: 'partClass', label: 'Part class', options: PART_CLASSES },
  { key: 'engineCondition', label: 'Engine condition', options: ENGINE_CONDITIONS },
  { key: 'review', label: 'Review status', options: REVIEW },
  { key: 'dateAddedFrom', label: 'Date added from', type: 'date' },
  { key: 'dateAddedTo', label: 'Date added through', type: 'date' },
  { key: 'stockedFrom', label: 'Stocked from', type: 'date' },
  { key: 'stockedTo', label: 'Stocked through', type: 'date' },
];
/** Only meaningful for parts already in the store's list. */
export const LIST_ONLY_FILTERS: Spec[] = [
  { key: 'addedAs', label: 'Came into the list', options: { picked: 'Picked by the team', existing: 'Already on eBay' } },
  { key: 'priceDiffers', label: 'eBay price', options: { yes: 'Differs from the store price' } },
];
export const PART_SORTS: Record<string, string> = {
  added: 'Newest first', oldest: 'Oldest first', sku: 'SKU', title: 'Title',
  price_asc: 'Price: low to high', price_desc: 'Price: high to low', stock_desc: 'Stock: high to low', stock_asc: 'Stock: low to high',
};

export const LIVE_FILTERS: Spec[] = [
  { key: 'q', label: 'Title, SKU or item number', main: true },
  { key: 'status', label: 'Status', options: { out_of_stock: 'Out of stock', ended: 'Ended' }, main: true },
  { key: 'inCatalog', label: 'Our catalogue', options: { yes: 'Part is in our catalogue', no: 'Not in our catalogue' }, main: true },
  { key: 'brand', label: 'Brand', facet: 'brand', main: true },
  { key: 'category', label: 'Category', main: true },
  { key: 'sku', label: 'SKU' },
  { key: 'title', label: 'Title' },
  { key: 'minPrice', label: 'Minimum eBay price', type: 'number' },
  { key: 'maxPrice', label: 'Maximum eBay price', type: 'number' },
  { key: 'minQuantity', label: 'Minimum quantity', type: 'number' },
  { key: 'maxQuantity', label: 'Maximum quantity', type: 'number' },
  { key: 'hasSales', label: 'Sales', options: { yes: 'Has sold', no: 'Never sold' } },
  { key: 'listedFrom', label: 'Listed from', type: 'date' },
  { key: 'listedTo', label: 'Listed through', type: 'date' },
];
export const LIVE_SORTS: Record<string, string> = {
  sku: 'SKU', newest: 'Newest first', oldest: 'Oldest first', price_asc: 'Price: low to high', price_desc: 'Price: high to low', sold: 'Most sold', title: 'Title',
};

function Suggest({ id, values }: { id: string; values: Facet[] }) {
  return <datalist id={id}>{values.map((f) => <option key={f.value} value={f.value}>{f.n.toLocaleString()}</option>)}</datalist>;
}

/** Filters live in the page address, so a filtered view can be shared as a link. */
export default function StoreFilters({ specs, values, sorts, defaultSort, facets, onApply }: {
  specs: Spec[];
  values: Record<string, string>;
  sorts: Record<string, string>;
  defaultSort: string;
  facets?: Facets | null;
  onApply: (next: Record<string, string | undefined>) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(values);
  const hidden = specs.filter((s) => !s.main);
  const [more, setMore] = useState(() => hidden.some((s) => values[s.key]));
  const address = JSON.stringify(values);
  useEffect(() => { setDraft(JSON.parse(address) as Record<string, string>); }, [address]);

  const active = specs.filter((s) => values[s.key]);
  const set = (key: string, value: string) => setDraft((cur) => ({ ...cur, [key]: value }));
  function submit(event: FormEvent) {
    event.preventDefault();
    onApply(Object.fromEntries(specs.map((s) => [s.key, draft[s.key]?.trim() || undefined])));
  }

  return (
    <form className={`${card} space-y-3`} onSubmit={submit} aria-label="Filters">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {specs.filter((s) => s.main || more).map((s) => (
          <label key={s.key} className="block text-sm font-medium">{s.label}
            {s.options ? (
              // Choices apply at once; typed values wait for Enter or the button.
              <select className={field} value={draft[s.key] ?? ''} onChange={(e) => { set(s.key, e.target.value); onApply({ ...Object.fromEntries(specs.map((x) => [x.key, draft[x.key]?.trim() || undefined])), [s.key]: e.target.value || undefined }); }}>
                <option value="">{s.key === 'status' ? 'Active' : 'All'}</option>
                {Object.entries(s.options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            ) : (
              <input className={field} type={s.type ?? 'text'} min={s.type === 'number' ? 0 : undefined} step={/price/i.test(s.key) ? '0.01' : undefined} maxLength={s.type ? undefined : 120}
                value={draft[s.key] ?? ''} list={s.facet ? `${id}-${s.facet}` : undefined} onChange={(e) => set(s.key, e.target.value)} />
            )}
          </label>
        ))}
        {facets && specs.filter((s) => s.facet).map((s) => <Suggest key={s.key} id={`${id}-${s.facet}`} values={facets[s.facet!]} />)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <PrimaryButton type="submit">Apply filters</PrimaryButton>
        <button type="button" className={btn} aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />} {more ? 'Fewer filters' : `More filters (${hidden.length})`}
        </button>
        <label className="ml-auto flex items-center gap-2 text-sm">Sort
          <select className={`${field} !mt-0`} value={values.sort || defaultSort} onChange={(e) => onApply({ sort: e.target.value === defaultSort ? undefined : e.target.value })}>
            {Object.entries(sorts).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      {active.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {active.map((s) => (
            <button key={s.key} type="button" onClick={() => onApply({ [s.key]: undefined })} aria-label={`Remove filter ${s.label}`}
              className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-800 hover:bg-blue-100 dark:bg-blue-500/10 dark:text-blue-200">
              {s.label}: {s.options?.[values[s.key]] ?? values[s.key]} <X className="h-3 w-3" />
            </button>
          ))}
          <button type="button" className="text-xs text-slate-500 underline" onClick={() => onApply(Object.fromEntries(specs.map((s) => [s.key, undefined])))}>Clear all</button>
        </div>
      )}
    </form>
  );
}
