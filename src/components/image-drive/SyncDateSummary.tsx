import { AlertTriangle, Calendar } from 'lucide-react';
import type { GoogleDriveSyncSummary } from '../../lib/imageDriveApi';
import type { SheetProgress } from '../../lib/photoListingsApi';
import { lastDays, type SyncDateRange } from './syncDateRange';

const PRESETS: Array<{ label: string; range: () => SyncDateRange }> = [
  { label: 'Today', range: () => lastDays(1) },
  { label: 'Yesterday', range: () => lastDays(1, 1) },
  { label: 'Last 7 days', range: () => lastDays(7) },
];

const INPUT =
  'rounded-lg border border-slate-300 bg-white px-2 py-1 text-slate-700 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200';
const BUTTON = 'rounded-lg border px-2.5 py-1 font-medium';
const IDLE =
  'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200 dark:hover:bg-slate-600';
const ACTIVE =
  'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-600 dark:bg-blue-900/30 dark:text-blue-300';

const dayLabel = (day: string) =>
  new Date(`${day}T00:00:00`).toLocaleDateString([], { dateStyle: 'medium' });

/** Filter on the day photos were uploaded to Google Drive (or here by hand), and what came in then. */
export default function SyncDateSummary({
  range,
  onChange,
  summary,
  sheet,
  error,
}: {
  range: SyncDateRange | null;
  onChange: (range: SyncDateRange | null) => void;
  summary: GoogleDriveSyncSummary | undefined;
  /** How far the photos of these dates are read; none for more than two days. */
  sheet: SheetProgress | undefined;
  error: string | null;
}) {
  const setFrom = (from: string) => {
    if (!from) return onChange(null);
    onChange({ from, to: range && range.to >= from ? range.to : from });
  };
  const setTo = (to: string) => {
    if (!to) return onChange(null);
    onChange({ from: range && range.from <= to ? range.from : to, to });
  };

  return (
    <div className="border-b border-slate-200 bg-white px-6 py-2 text-sm dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
          <Calendar className="h-4 w-4 text-slate-400" />
          Upload date
        </span>
        <button type="button" onClick={() => onChange(null)} className={`${BUTTON} ${range ? IDLE : ACTIVE}`}>
          All
        </button>
        {PRESETS.map((preset) => {
          const value = preset.range();
          const active = range?.from === value.from && range.to === value.to;
          return (
            <button
              key={preset.label}
              type="button"
              onClick={() => onChange(value)}
              className={`${BUTTON} ${active ? ACTIVE : IDLE}`}
            >
              {preset.label}
            </button>
          );
        })}
        <label className="ml-2 flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
          From
          <input type="date" value={range?.from ?? ''} onChange={(e) => setFrom(e.target.value)} className={INPUT} />
        </label>
        <label className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
          To
          <input type="date" value={range?.to ?? ''} onChange={(e) => setTo(e.target.value)} className={INPUT} />
        </label>
      </div>

      {range && error && (
        <p className="mt-2 inline-flex items-center gap-1.5 text-red-600 dark:text-red-400" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {error}
        </p>
      )}
      {range && !error && !summary && <p className="mt-2 text-slate-400">Counting…</p>}
      {range && !error && summary && (
        <section aria-label="Production summary" className="mt-3 pb-1">
          <dl className="flex flex-wrap gap-3">
            {[
              ['Photos uploaded', summary.photos],
              ['Part folders', summary.parts],
              ['In catalogue', summary.inCatalogue],
              ['Not in catalogue', summary.notInCatalogue],
              ['Waiting for a sheet', summary.waitingForSheet],
            ].map(([label, value]) => (
              <div key={label} className="min-w-32 rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700">
                <dt className="text-xs text-slate-500 dark:text-slate-400">{label}</dt>
                <dd className="text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
                  {value.toLocaleString()}
                </dd>
              </div>
            ))}
          </dl>
          {sheet && sheet.folders > 0 && (
            <p className="mt-2 text-slate-600 dark:text-slate-300">
              {sheet.waiting === 0
                ? 'Pipeline sheet: ready to download without waiting.'
                : `Pipeline sheet: ${(sheet.folders - sheet.waiting).toLocaleString()} of ${sheet.folders.toLocaleString()} folders ready. The rest are read at the end of the day, or as soon as you download the sheet (about ${sheet.minutes} min).`}
            </p>
          )}
          {summary.byDay.length > 0 && (
            <div className="mt-3 max-h-40 overflow-auto">
              <table className="text-left text-slate-600 dark:text-slate-300">
                <thead className="text-xs text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-1 pr-6 font-medium">Uploaded on</th>
                    <th className="py-1 pr-6 font-medium">Shift</th>
                    <th className="py-1 pr-6 text-right font-medium">Photos</th>
                    <th className="py-1 text-right font-medium">Part folders</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {summary.byDay.map((row) => (
                    <tr key={`${row.day} ${row.shift}`} className="border-t border-slate-100 dark:border-slate-700">
                      <td className="py-1 pr-6">{dayLabel(row.day)}</td>
                      <td className="py-1 pr-6">{row.shift ?? 'No shift folder'}</td>
                      <td className="py-1 pr-6 text-right">{row.photos.toLocaleString()}</td>
                      <td className="py-1 text-right">{row.parts.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
