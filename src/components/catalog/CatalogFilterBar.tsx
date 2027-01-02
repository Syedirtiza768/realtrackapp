import { useEffect, useRef, useState } from 'react';
import { ChevronDown, SlidersHorizontal, Check } from 'lucide-react';
import type {
  ActiveFilters,
  DynamicFacets,
  DateAddedPreset,
  StockLevelFilter,
  CatalogListingStatus,
} from '../../types/search';
import { conditionLabel } from '../../types/search';

interface Props {
  facets: DynamicFacets | null;
  filters: ActiveFilters;
  onChange: (updater: ActiveFilters | ((prev: ActiveFilters) => ActiveFilters)) => void;
  onAdvancedClick: () => void;
  advancedFilterCount: number;
  loading?: boolean;
}

function FilterDropdown({
  label,
  summary,
  children,
  align = 'left',
}: {
  label: string;
  summary: string;
  children: React.ReactNode;
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <span className="text-slate-500 dark:text-slate-400">{label}</span>
        <span className="max-w-[8rem] truncate">{summary}</span>
        <ChevronDown size={14} className="text-slate-400" />
      </button>
      {open && (
        <div
          className={`absolute top-full z-30 mt-1 min-w-[12rem] rounded-xl border border-slate-200 bg-white py-1 shadow-xl dark:border-slate-700 dark:bg-slate-900 ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {children}
        </div>
      )}
    </div>
  );
}

function CheckboxOption({
  checked,
  label,
  count,
  dotColor,
  onToggle,
}: {
  checked: boolean;
  label: string;
  count?: number;
  dotColor?: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
    >
      <span
        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
          checked
            ? 'border-blue-600 bg-blue-600 text-white'
            : 'border-slate-300 dark:border-slate-600'
        }`}
      >
        {checked && <Check size={10} />}
      </span>
      {dotColor && (
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ backgroundColor: dotColor }}
          aria-hidden
        />
      )}
      <span className="flex-1 truncate">{label}</span>
      {count != null && (
        <span className="text-slate-400 tabular-nums">{count.toLocaleString()}</span>
      )}
    </button>
  );
}

const STOCK_OPTIONS: { value: StockLevelFilter; label: string }[] = [
  { value: 'in_stock', label: 'In stock' },
  { value: 'low_stock', label: 'Low stock (1–2)' },
  { value: 'out_of_stock', label: 'Out of stock' },
];

const STATUS_OPTIONS: { value: CatalogListingStatus; label: string }[] = [
  { value: 'published', label: 'Published' },
  { value: 'ready_to_publish', label: 'Ready to Publish' },
  { value: 'needs_review', label: 'Needs Review' },
  { value: 'need_images', label: 'Need Images' },
];

const DATE_OPTIONS: { value: DateAddedPreset; label: string }[] = [
  { value: 'all', label: 'All time' },
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'last_7', label: 'Last 7 days' },
  { value: 'last_30', label: 'Last 30 days' },
  { value: 'last_90', label: 'Last 90 days' },
  { value: 'custom', label: 'Custom Range' },
];

/** A link can ask for any number of days, e.g. `last_35`. */
function dateOptions(preset: DateAddedPreset) {
  const days = /^last_(\d+)$/.exec(preset)?.[1];
  if (!days || DATE_OPTIONS.some((o) => o.value === preset)) return DATE_OPTIONS;
  return [...DATE_OPTIONS, { value: preset, label: `Last ${days} days` }];
}

function DateFilterDropdown({
  label,
  preset,
  from,
  to,
  onPreset,
  onFrom,
  onTo,
}: {
  label: string;
  preset: DateAddedPreset;
  from: string;
  to: string;
  onPreset: (value: DateAddedPreset) => void;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
}) {
  const summary =
    preset === 'custom'
      ? from || to
        ? `${from || '…'} – ${to || '…'}`
        : 'Custom Range'
      : dateOptions(preset).find((o) => o.value === preset)?.label ?? 'All time';

  return (
    <FilterDropdown label={label} summary={summary}>
      {dateOptions(preset).map((opt) => (
        <CheckboxOption
          key={opt.value}
          checked={preset === opt.value}
          label={opt.label}
          onToggle={() => onPreset(opt.value)}
        />
      ))}
      {preset === 'custom' && (
        <div className="border-t border-slate-200 dark:border-slate-700 px-3 py-2 space-y-2">
          {([['From', from, onFrom], ['To', to, onTo]] as const).map(([side, value, set]) => (
            <label key={side} className="block text-[10px] text-slate-500 dark:text-slate-400">
              <span className="block mb-0.5">{side}</span>
              <input
                type="date"
                value={value}
                onChange={(e) => set(e.target.value)}
                className="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs text-slate-700 dark:text-slate-200"
              />
            </label>
          ))}
        </div>
      )}
    </FilterDropdown>
  );
}

export default function CatalogFilterBar({
  facets,
  filters,
  onChange,
  onAdvancedClick,
  advancedFilterCount,
  loading,
}: Props) {
  const stockSummary =
    filters.stockLevels.length === 0
      ? 'All'
      : filters.stockLevels.length === 1
        ? STOCK_OPTIONS.find((o) => o.value === filters.stockLevels[0])?.label ?? 'Selected'
        : `${filters.stockLevels.length} selected`;

  const brandSummary =
    filters.brands.length === 0
      ? 'All'
      : filters.brands.length === 1
        ? filters.brands[0]
        : `${filters.brands.length} selected`;

  const conditionSummary =
    filters.conditions.length === 0
      ? 'All'
      : filters.conditions.length === 1
        ? conditionLabel(filters.conditions[0])
        : `${filters.conditions.length} selected`;

  const teamSummary =
    filters.teamIds.length === 0
      ? 'All'
      : filters.teamIds.length === 1
        ? facets?.teams.find((t) => t.value === filters.teamIds[0])?.label ?? '1 team'
        : `${filters.teamIds.length} teams`;

  const shippingSummary =
    filters.shippingProfiles.length === 0
      ? 'All'
      : filters.shippingProfiles.length === 1
        ? filters.shippingProfiles[0]
        : `${filters.shippingProfiles.length} selected`;

  const statusSummary =
    filters.catalogStatuses.length === 0
      ? 'All'
      : filters.catalogStatuses.length === 1
        ? STATUS_OPTIONS.find((o) => o.value === filters.catalogStatuses[0])?.label ?? 'Selected'
        : `${filters.catalogStatuses.length} selected`;

  const toggleInList = <T extends string>(list: T[], value: T): T[] =>
    list.includes(value) ? list.filter((v) => v !== value) : [...list, value];

  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterDropdown label="Stock Level" summary={stockSummary}>
        {STOCK_OPTIONS.map((opt) => (
          <CheckboxOption
            key={opt.value}
            checked={filters.stockLevels.includes(opt.value)}
            label={opt.label}
            onToggle={() =>
              onChange((prev) => ({
                ...prev,
                stockLevels: toggleInList(prev.stockLevels, opt.value),
              }))
            }
          />
        ))}
      </FilterDropdown>

      <FilterDropdown label="Brand" summary={brandSummary}>
        {(facets?.brands ?? []).slice(0, 30).map((b) => (
          <CheckboxOption
            key={b.value}
            checked={filters.brands.includes(b.value)}
            label={b.value}
            count={b.count}
            onToggle={() =>
              onChange((prev) => ({ ...prev, brands: toggleInList(prev.brands, b.value) }))
            }
          />
        ))}
        {!loading && (facets?.brands.length ?? 0) === 0 && (
          <p className="px-3 py-2 text-xs text-slate-400">No brands in results</p>
        )}
      </FilterDropdown>

      <FilterDropdown label="Condition" summary={conditionSummary}>
        {(facets?.conditions ?? []).map((c) => (
          <CheckboxOption
            key={c.value}
            checked={filters.conditions.includes(c.value)}
            label={conditionLabel(c.value)}
            count={c.count}
            onToggle={() =>
              onChange((prev) => ({
                ...prev,
                conditions: toggleInList(prev.conditions, c.value),
              }))
            }
          />
        ))}
      </FilterDropdown>

      <FilterDropdown label="Team" summary={teamSummary}>
        {(facets?.teams ?? []).map((t) => (
          <CheckboxOption
            key={t.value}
            checked={filters.teamIds.includes(t.value)}
            label={t.label}
            count={t.count}
            dotColor={t.color}
            onToggle={() =>
              onChange((prev) => ({
                ...prev,
                teamIds: toggleInList(prev.teamIds, t.value),
              }))
            }
          />
        ))}
        {!loading && (facets?.teams.length ?? 0) === 0 && (
          <p className="px-3 py-2 text-xs text-slate-400">No teams in results</p>
        )}
      </FilterDropdown>

      <FilterDropdown label="Shipping" summary={shippingSummary}>
        {(facets?.shippingProfiles ?? []).map((s) => (
          <CheckboxOption
            key={s.value}
            checked={filters.shippingProfiles.includes(s.value)}
            label={s.value}
            count={s.count}
            onToggle={() =>
              onChange((prev) => ({
                ...prev,
                shippingProfiles: toggleInList(prev.shippingProfiles, s.value),
              }))
            }
          />
        ))}
        {!loading && (facets?.shippingProfiles?.length ?? 0) === 0 && (
          <p className="px-3 py-2 text-xs text-slate-400">No shipping profiles</p>
        )}
      </FilterDropdown>

      <FilterDropdown label="Status" summary={statusSummary}>
        {STATUS_OPTIONS.map((opt) => (
          <CheckboxOption
            key={opt.value}
            checked={filters.catalogStatuses.includes(opt.value)}
            label={opt.label}
            onToggle={() =>
              onChange((prev) => ({
                ...prev,
                catalogStatuses: toggleInList(prev.catalogStatuses, opt.value),
              }))
            }
          />
        ))}
      </FilterDropdown>

      <DateFilterDropdown
        label="Studio Day"
        preset={filters.studioDayPreset}
        from={filters.studioDayFrom}
        to={filters.studioDayTo}
        onPreset={(v) => onChange((prev) => ({ ...prev, studioDayPreset: v }))}
        onFrom={(v) => onChange((prev) => ({ ...prev, studioDayFrom: v }))}
        onTo={(v) => onChange((prev) => ({ ...prev, studioDayTo: v }))}
      />

      <DateFilterDropdown
        label="Date Added"
        preset={filters.dateAddedPreset}
        from={filters.dateAddedFrom}
        to={filters.dateAddedTo}
        onPreset={(v) => onChange((prev) => ({ ...prev, dateAddedPreset: v }))}
        onFrom={(v) => onChange((prev) => ({ ...prev, dateAddedFrom: v }))}
        onTo={(v) => onChange((prev) => ({ ...prev, dateAddedTo: v }))}
      />

      <DateFilterDropdown
        label="Date Published"
        preset={filters.datePublishedPreset}
        from={filters.datePublishedFrom}
        to={filters.datePublishedTo}
        onPreset={(v) => onChange((prev) => ({ ...prev, datePublishedPreset: v }))}
        onFrom={(v) => onChange((prev) => ({ ...prev, datePublishedFrom: v }))}
        onTo={(v) => onChange((prev) => ({ ...prev, datePublishedTo: v }))}
      />

      <button
        type="button"
        role="switch"
        aria-checked={filters.hasPrice}
        onClick={() => onChange((prev) => ({ ...prev, hasPrice: !prev.hasPrice }))}
        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
          filters.hasPrice
            ? 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800'
        }`}
      >
        {filters.hasPrice && <Check size={12} />}
        Has Price
      </button>

      <button
        type="button"
        onClick={onAdvancedClick}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <SlidersHorizontal size={14} />
        Advanced Filters
        {advancedFilterCount > 0 && (
          <span className="rounded-full bg-blue-600 px-1.5 py-0.5 text-[10px] text-white">
            {advancedFilterCount}
          </span>
        )}
      </button>
    </div>
  );
}
