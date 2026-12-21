import { useEffect, useRef, useState } from 'react';
import { Pencil, Plus, Settings2, Trash2 } from 'lucide-react';
import { pimApi, type PimStockSource } from '../../lib/pimApi';
import { fmtInt, inputClass, primaryButtonClass } from './pimShared';

type Editing = { kind: 'source' | 'vendor'; id: number } | null;

/**
 * "Manage sources": add stock sources and the vendors under each, rename them
 * (their products follow) and delete empty ones. The built-in sources
 * (New vendor, Used vendor, AKAA Own Stock, Blackline Owned Used, 600-car
 * inventory) keep their names because the daily catalogue sync writes them,
 * but they take vendors like any other. Backend: /api/pim/stock-sources and
 * /api/pim/stock-vendors.
 */
export default function PimStockManager({
  sources,
  buttonClass,
  onChanged,
}: {
  sources: PimStockSource[];
  buttonClass: string;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [newSource, setNewSource] = useState('');
  const [newVendor, setNewVendor] = useState<Record<number, string>>({});
  const [editing, setEditing] = useState<Editing>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      setEditing(null);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  const edit = (kind: 'source' | 'vendor', id: number, name: string) => {
    setEditing({ kind, id });
    setDraft(name);
  };
  const isEditing = (kind: 'source' | 'vendor', id: number) => editing?.kind === kind && editing.id === id;

  const nameCell = (kind: 'source' | 'vendor', id: number, name: string, canRename: boolean) =>
    isEditing(kind, id) ? (
      <form
        className="flex flex-1 items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => (kind === 'source' ? pimApi.renameStockSource(id, draft) : pimApi.renameStockVendor(id, draft)));
        }}
      >
        <input className={`${inputClass} min-w-0 flex-1`} value={draft} maxLength={kind === 'source' ? 40 : 120} onChange={(e) => setDraft(e.target.value)} autoFocus />
        <button type="submit" className={primaryButtonClass} disabled={busy || !draft.trim()}>
          Save
        </button>
        <button type="button" className="text-slate-600 underline-offset-2 hover:underline dark:text-slate-300" onClick={() => setEditing(null)}>
          Cancel
        </button>
      </form>
    ) : (
      <>
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
        {canRename ? (
          <button type="button" aria-label={`Rename ${name}`} className="text-slate-500 hover:text-slate-900 dark:hover:text-white" onClick={() => edit(kind, id, name)}>
            <Pencil size={14} aria-hidden="true" />
          </button>
        ) : null}
      </>
    );

  return (
    <div ref={ref} className="relative">
      <button type="button" className={buttonClass} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Settings2 size={14} aria-hidden="true" />
        Manage sources
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Manage stock sources and vendors"
          className="absolute left-0 z-30 mt-2 max-h-[70vh] w-[28rem] max-w-[90vw] space-y-3 overflow-y-auto rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900"
        >
          <p className="text-slate-600 dark:text-slate-300">
            A source says where stock comes from; vendors split a source (for example which new vendor or which used
            vendor). Built-in sources keep their names but can have vendors. Renaming moves the products with it; a
            source or vendor can be deleted once no product uses it.
          </p>
          {error ? <p role="alert" className="text-red-600 dark:text-red-400">{error}</p> : null}

          {sources.map((s) => (
            <section key={s.id} className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
              <div className="flex items-center gap-2">
                {nameCell('source', s.id, s.name, !s.locked)}
                <span className="whitespace-nowrap text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {fmtInt(s.products)} products
                </span>
                {!s.locked ? (
                  <button
                    type="button"
                    aria-label={`Delete ${s.name}`}
                    disabled={busy || s.products > 0 || s.vendors.length > 0}
                    title={s.products > 0 ? 'Products still use it' : s.vendors.length > 0 ? 'Delete its vendors first' : 'Delete'}
                    className="text-slate-500 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-40"
                    onClick={() => void run(() => pimApi.deleteStockSource(s.id))}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                ) : (
                  <span className="text-xs text-slate-400">built in</span>
                )}
              </div>
              <ul className="space-y-1 pl-3">
                {s.vendors.map((v) => (
                  <li key={v.id} className="flex items-center gap-2">
                    {nameCell('vendor', v.id, v.name, true)}
                    <span className="whitespace-nowrap text-xs tabular-nums text-slate-500 dark:text-slate-400">
                      {fmtInt(v.products)}
                    </span>
                    <button
                      type="button"
                      aria-label={`Delete vendor ${v.name}`}
                      disabled={busy || v.products > 0}
                      title={v.products > 0 ? 'Products still use it' : 'Delete'}
                      className="text-slate-500 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-40"
                      onClick={() => void run(() => pimApi.deleteStockVendor(v.id))}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </li>
                ))}
                {s.vendors.length === 0 ? <li className="text-xs text-slate-400">No vendors yet.</li> : null}
                {s.noVendor > 0 && s.vendors.length > 0 ? (
                  <li className="text-xs text-slate-500 dark:text-slate-400">{fmtInt(s.noVendor)} products without a vendor</li>
                ) : null}
              </ul>
              <form
                className="flex items-center gap-2 pl-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = (newVendor[s.id] ?? '').trim();
                  if (name) void run(async () => {
                    await pimApi.createStockVendor(s.id, name);
                    setNewVendor((m) => ({ ...m, [s.id]: '' }));
                  });
                }}
              >
                <input
                  className={`${inputClass} min-w-0 flex-1`}
                  value={newVendor[s.id] ?? ''}
                  maxLength={120}
                  placeholder="Add a vendor"
                  aria-label={`New vendor under ${s.name}`}
                  onChange={(e) => setNewVendor((m) => ({ ...m, [s.id]: e.target.value }))}
                />
                <button type="submit" className={buttonClass} disabled={busy || !(newVendor[s.id] ?? '').trim()}>
                  <Plus size={14} aria-hidden="true" />
                  Add
                </button>
              </form>
            </section>
          ))}

          <form
            className="flex items-center gap-2 border-t border-slate-200 pt-3 dark:border-slate-700"
            onSubmit={(e) => {
              e.preventDefault();
              const name = newSource.trim();
              if (name) void run(async () => {
                await pimApi.createStockSource(name);
                setNewSource('');
              });
            }}
          >
            <input
              className={`${inputClass} min-w-0 flex-1`}
              value={newSource}
              maxLength={40}
              placeholder="New source, for example Wholesale"
              aria-label="New source name"
              onChange={(e) => setNewSource(e.target.value)}
            />
            <button type="submit" className={primaryButtonClass} disabled={busy || !newSource.trim()}>
              <Plus size={14} aria-hidden="true" />
              Add source
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
