import type React from 'react';
import { Check, ChevronDown, ImageIcon, ShieldAlert, Upload } from 'lucide-react';
import type { CatalogListingStatus } from '../../types/search';

interface Props {
  status: CatalogListingStatus | undefined;
  onPublish?: () => void;
  /** Published rows: show where the part is live (and publish to more stores). */
  onShowLive?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

const CONFIG: Record<
  CatalogListingStatus,
  { label: string; className: string; icon: typeof Upload }
> = {
  ready_to_publish: {
    label: 'Publish',
    className:
      'border-blue-200 text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:text-blue-300 dark:hover:bg-blue-950/40',
    icon: Upload,
  },
  published: {
    label: 'Published',
    className:
      'border-emerald-200 text-emerald-700 bg-emerald-50/50 dark:border-emerald-800 dark:text-emerald-300 dark:bg-emerald-950/30',
    icon: Check,
  },
  need_images: {
    label: 'Need Images',
    className:
      'border-amber-200 text-amber-700 bg-amber-50/50 dark:border-amber-800 dark:text-amber-300 dark:bg-amber-950/30',
    icon: ImageIcon,
  },
  needs_review: {
    label: 'Needs Review',
    className:
      'border-amber-200 text-amber-800 bg-amber-50/70 dark:border-amber-800 dark:text-amber-200 dark:bg-amber-950/40',
    icon: ShieldAlert,
  },
};

export default function ListingStatusCell({ status, onPublish, onShowLive }: Props) {
  const key = status ?? 'ready_to_publish';
  // API status values can reach the frontend before its type/config is updated.
  // Treat unknown values as review holds so the catalog stays usable and cannot
  // accidentally offer a publish action for a status it does not understand.
  const cfg = CONFIG[key] ?? CONFIG.needs_review;
  const Icon = cfg.icon;
  const onClick =
    key === 'ready_to_publish'
      ? onPublish
      : key === 'published'
        ? onShowLive
        : undefined;
  const clickable = Boolean(onClick);

  const badge = (
    <button
      type="button"
      disabled={!clickable}
      onClick={onClick}
      title={key === 'published' && onShowLive ? 'Where it is live · publish to more stores' : undefined}
      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${cfg.className} ${
        clickable ? 'cursor-pointer' : 'cursor-default'
      } disabled:opacity-90`}
    >
      <Icon size={12} />
      {cfg.label}
      {key === 'published' && onShowLive ? <ChevronDown size={12} /> : null}
    </button>
  );

  // A part live on one store can still go to others: published rows get their
  // own Publish button next to the badge (the badge lists where it is live).
  if (key === 'published' && onPublish) {
    return (
      <span className="inline-flex items-center gap-1.5">
        {badge}
        <button
          type="button"
          onClick={onPublish}
          title="Publish to more stores"
          className="inline-flex items-center gap-1 rounded-lg border border-blue-200 px-2.5 py-1 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-50 dark:border-blue-800 dark:text-blue-300 dark:hover:bg-blue-950/40"
        >
          <Upload size={12} />
          Publish
        </button>
      </span>
    );
  }
  return badge;
}
