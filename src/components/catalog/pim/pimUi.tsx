import type { InputHTMLAttributes } from 'react';

export const panel = 'rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900';
export const field = 'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-950';
export const link = 'font-medium text-blue-700 hover:underline dark:text-blue-300';
export const cell = 'px-3 py-2 text-left align-top';

export function PimSelect({ label, options, value, onChange, blank = 'All', disabled = false }: {
  label: string;
  options: Record<string, string>;
  value: string;
  onChange: (value: string) => void;
  blank?: string;
  disabled?: boolean;
}) {
  return (
    <label className="block text-sm font-medium">
      {label}
      <select className={field} value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
        <option value="">{blank}</option>
        {Object.entries(options).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </select>
    </label>
  );
}

export function PimInput({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return <label className="block text-sm font-medium">{label}<input className={field} {...props} /></label>;
}
