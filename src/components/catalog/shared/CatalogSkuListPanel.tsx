import { FileUp, Loader2, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { parseSkuText, skusFromFile } from '../../../lib/skuList';

type Props = {
  value: string[];
  accent: 'blue' | 'cyan';
  onApply: (skus: string[]) => void;
  onClose: () => void;
};

const MAX_SKUS = 20000;
const input = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-white';

/**
 * Filter the catalogue to an exact SKU list, typed/pasted or read from a
 * CSV/Excel file. Same parsing rules as Publish Studio.
 */
export default function CatalogSkuListPanel({ value, accent, onApply, onClose }: Props) {
  const [paste, setPaste] = useState(() => value.join('\n'));
  const [fileInfo, setFileInfo] = useState<{ name: string; count: number; columns: string[]; column: string | null } | null>(null);
  const [fileSkus, setFileSkus] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pendingFile = useRef<File | null>(null);
  const pasted = useMemo(() => parseSkuText(paste), [paste]);
  const all = useMemo(() => {
    const seen = new Set<string>();
    return [...pasted, ...fileSkus].filter((sku) => (seen.has(sku.toLowerCase()) ? false : (seen.add(sku.toLowerCase()), true)));
  }, [pasted, fileSkus]);
  const tooMany = all.length > MAX_SKUS;
  const primary = accent === 'cyan' ? 'bg-cyan-600 hover:bg-cyan-700' : 'bg-blue-600 hover:bg-blue-700';

  async function onFile(file: File, column?: string) {
    pendingFile.current = file;
    setBusy(true);
    setError('');
    try {
      const result = await skusFromFile(file, column);
      setFileInfo({ name: file.name, count: result.skus.length, columns: result.columns, column: result.column });
      setFileSkus(result.skus);
      if (!result.column) setError('No SKU column found in that file. Pick the column that holds the SKUs.');
    } catch {
      setError('Could not read that file. Use a .csv, .xlsx or .xls file.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="catalog-sku-list" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="catalog-sku-list" className="text-sm font-semibold text-slate-900 dark:text-white">Show only these SKUs</h2>
          <p className="mt-0.5 text-xs text-slate-500">Exact match, not case-sensitive. Combines with the search box and the other filters. Up to {MAX_SKUS.toLocaleString()} SKUs.</p>
        </div>
        <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Close SKU list">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-200">Type or paste
          <textarea className={`${input} h-36 font-mono`} placeholder={'AVP-15776-M\nAVP-5587-M\nAVP-7184- XL'} value={paste} onChange={(e) => setPaste(e.target.value)} />
          <span className="mt-1 block text-xs font-normal text-slate-500">One per line, or separated by commas. {pasted.length ? `${pasted.length.toLocaleString()} SKU(s)` : ''}</span>
        </label>
        <div className="text-sm">
          <span className="font-medium text-slate-700 dark:text-slate-200">Upload CSV or Excel</span>
          <label className="mt-1 flex h-36 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-slate-300 px-3 text-center text-slate-500 hover:border-blue-400 dark:border-slate-700">
            {busy ? <Loader2 className="animate-spin motion-reduce:animate-none" size={20} aria-hidden="true" /> : <FileUp size={20} aria-hidden="true" />}
            <span>{fileInfo ? `${fileInfo.name} · ${fileInfo.count.toLocaleString()} SKU(s)` : 'Choose a .csv, .xlsx or .xls file'}</span>
            <input type="file" className="sr-only" accept=".csv,.xlsx,.xls,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ''; }} />
          </label>
          {fileInfo && fileInfo.columns.length ? (
            <label className="mt-2 block text-xs">SKU column
              <select className={input} value={fileInfo.column ?? ''} onChange={(e) => pendingFile.current && void onFile(pendingFile.current, e.target.value)}>
                <option value="" disabled>Pick a column</option>
                {fileInfo.columns.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
          ) : null}
          {fileInfo ? (
            <button type="button" className="mt-2 text-xs text-slate-500 underline" onClick={() => { setFileInfo(null); setFileSkus([]); pendingFile.current = null; }}>Remove file</button>
          ) : null}
        </div>
      </div>
      {error ? <p role="alert" className="mt-3 text-xs text-red-700 dark:text-red-300">{error}</p> : null}
      {tooMany ? <p role="alert" className="mt-3 text-xs text-red-700 dark:text-red-300">{all.length.toLocaleString()} SKUs is more than the {MAX_SKUS.toLocaleString()} limit. Split the list.</p> : null}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" disabled={!all.length || tooMany} onClick={() => onApply(all)} className={`inline-flex min-h-11 items-center rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${primary}`}>
          {all.length ? `Show ${all.length.toLocaleString()} SKU${all.length === 1 ? '' : 's'}` : 'Show SKUs'}
        </button>
        {value.length ? (
          <button type="button" onClick={() => onApply([])} className="inline-flex min-h-11 items-center rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">Clear SKU list</button>
        ) : null}
        <button type="button" onClick={onClose} className="inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-sm text-slate-500 hover:text-slate-700 dark:hover:text-slate-300">Cancel</button>
      </div>
    </section>
  );
}
