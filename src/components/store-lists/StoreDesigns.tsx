import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, Copy, Monitor, Pencil, Plus, Smartphone, Trash2, Upload } from 'lucide-react';
import { Badge, Empty, Notice, PrimaryButton, Section, btn, card, field, useAction, useLoad } from '../stock/stockUi';
import { storeListApi, type DesignBlock, type DesignBlockType, type DesignDraft, type StoreDesign, type StoreListStore } from './storeListApi';

/** A store's listing designs, with a live preview on a real part. Rules: docs/product/store-designs.md */

const BLOCKS: Record<DesignBlockType, { label: string; about: string }> = {
  header: { label: 'Store header', about: 'Store name, logo or banner' },
  title: { label: 'Title', about: "The listing's title" },
  photos: { label: 'Photos', about: 'The first photos of the listing' },
  description: { label: 'Description', about: 'The text of the part. Needed in every design' },
  condition: { label: 'Condition', about: 'The condition note' },
  specifics: { label: 'Item specifics', about: 'Brand, part number and the rest as a table' },
  vehicles: { label: 'Vehicles', about: 'The vehicles the part fits. Hidden when there are none' },
  shipping: { label: 'Shipping', about: 'Handling time from the shipping policy, plus your text' },
  returns: { label: 'Returns', about: 'The terms of the return policy, plus your text' },
  text: { label: 'Your text', about: 'Any text, with an optional heading' },
  html: { label: 'Your HTML', about: 'For advanced users. eBay refuses scripts, forms and outside links' },
};
const FONTS = ['Arial', 'Verdana', 'Trebuchet MS', 'Georgia'];
const HAS_TEXT: DesignBlockType[] = ['shipping', 'returns', 'text', 'html', 'description', 'condition', 'vehicles'];
const NO_HEADING: DesignBlockType[] = ['title', 'photos', 'html'];

/** What the server needs: empty fields left out. */
const tidy = (d: DesignDraft): DesignDraft => ({
  ...d,
  blocks: d.blocks.map((b) => Object.fromEntries(Object.entries(b).filter(([, v]) => v !== '' && v !== undefined)) as DesignBlock),
});

function BlockFields({ org, store, block, onChange }: { org: string; store: StoreListStore; block: DesignBlock; onChange: (patch: Partial<DesignBlock>) => void }) {
  const { busy, error, run } = useAction();
  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const out = await run(() => storeListApi.uploadDesignImage(org, store.storeId, file));
    if (out) onChange({ imageUrl: out.url, imageStyle: block.imageStyle ?? 'logo' });
  }
  return (
    <div className="space-y-3">
      {!NO_HEADING.includes(block.type) && (
        <label className="block text-sm font-medium">{block.type === 'header' ? 'Name shown' : 'Heading'}
          <input className={field} value={block.heading ?? ''} maxLength={120} placeholder={block.type === 'header' ? store.storeName : block.type === 'text' ? 'No heading' : 'Standard heading'} onChange={(e) => onChange({ heading: e.target.value })} />
        </label>
      )}
      {block.type === 'photos' && (
        <label className="block text-sm font-medium">How many photos
          <input className={field} type="number" min={1} max={12} value={block.count ?? 1} onChange={(e) => onChange({ count: Math.min(12, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) })} />
        </label>
      )}
      {block.type === 'header' && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className={`${btn} cursor-pointer`}><Upload className="h-4 w-4" /> {busy ? 'Uploading…' : block.imageUrl ? 'Change picture' : 'Upload a logo or banner'}
              <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={busy} onChange={(e) => void pick(e)} />
            </label>
            {block.imageUrl && <button type="button" className={btn} onClick={() => onChange({ imageUrl: undefined, imageStyle: undefined })}>Remove picture</button>}
          </div>
          {block.imageUrl && (
            <label className="block text-sm font-medium">Show it as
              <select className={field} value={block.imageStyle ?? 'logo'} onChange={(e) => onChange({ imageStyle: e.target.value as 'logo' | 'banner' })}>
                <option value="logo">Logo on the store colour</option>
                <option value="banner">Banner across the page</option>
              </select>
            </label>
          )}
          <Notice error={error} />
        </div>
      )}
      {HAS_TEXT.includes(block.type) && (
        <label className="block text-sm font-medium">{block.type === 'html' ? 'HTML' : block.type === 'text' ? 'Text' : 'Text to add below'}
          <textarea className={`${field} ${block.type === 'html' ? 'font-mono' : ''}`} rows={block.type === 'html' ? 8 : 4} maxLength={60000} value={block.text ?? ''} onChange={(e) => onChange({ text: e.target.value })} />
        </label>
      )}
    </div>
  );
}

function Preview({ org, store, draft }: { org: string; store: StoreListStore; draft: DesignDraft }) {
  const [phone, setPhone] = useState(false);
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState<{ sku: string; title: string; html: string } | null>(null);
  const [error, setError] = useState('');
  const body = JSON.stringify({ look: draft.look, blocks: tidy(draft).blocks });

  // Follows typing, half a second behind, and keeps the last good page on screen.
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      storeListApi.previewDesign(org, store.storeId, { ...(JSON.parse(body) as Pick<DesignDraft, 'look' | 'blocks'>), search: search || undefined })
        .then((r) => { if (live) { setShown(r); setError(''); } })
        .catch((e: Error) => { if (live) setError(e.message); });
    }, 500);
    return () => { live = false; window.clearTimeout(timer); };
  }, [org, store.storeId, body, search]);

  return (
    <div className="min-w-0 space-y-3 lg:sticky lg:top-4 lg:self-start">
      <div className="flex flex-wrap items-end gap-2">
        <form className="flex min-w-0 flex-1 items-end gap-2" onSubmit={(e) => { e.preventDefault(); setSearch(input.trim()); }}>
          <label className="min-w-0 flex-1 text-sm font-medium">Preview with
            <input className={field} value={input} maxLength={120} placeholder="SKU, title or part number" onChange={(e) => setInput(e.target.value)} />
          </label>
          <button type="submit" className={btn}>Show</button>
        </form>
        <div className="flex gap-1" role="group" aria-label="Screen size">
          <button type="button" className={btn} aria-pressed={!phone} aria-label="Desktop" title="Desktop" onClick={() => setPhone(false)}><Monitor className={`h-4 w-4 ${phone ? '' : 'text-blue-600'}`} /></button>
          <button type="button" className={btn} aria-pressed={phone} aria-label="Phone" title="Phone" onClick={() => setPhone(true)}><Smartphone className={`h-4 w-4 ${phone ? 'text-blue-600' : ''}`} /></button>
        </div>
      </div>
      <Notice error={error} />
      {shown ? (
        <>
          <p className="truncate text-xs text-slate-500">{shown.sku} · {shown.title}</p>
          <iframe title="Listing preview" sandbox="" srcDoc={`<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:12px;background:#fff">${shown.html}`}
            className={`mx-auto block h-[70vh] rounded-lg border border-slate-200 bg-white dark:border-slate-700 ${phone ? 'w-[375px] max-w-full' : 'w-full'}`} />
          <p className="text-xs text-slate-500">Return and handling times here come from the store's default policies. Each listing shows the terms of the policy it is published with.</p>
        </>
      ) : !error && <p role="status" className="text-sm">Preparing the preview…</p>}
    </div>
  );
}

function Editor({ org, store, start, id, onClose, onSaved }: { org: string; store: StoreListStore; start: DesignDraft; id?: string; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState(start);
  const [categories, setCategories] = useState(start.categoryIds.join(', '));
  const [openBlock, setOpenBlock] = useState<number | null>(null);
  const { busy, error, run, setError } = useAction();
  const before = useRef(JSON.stringify([start, start.categoryIds.join(', ')]));
  const dirty = JSON.stringify([draft, categories]) !== before.current;
  const blocks = draft.blocks;
  const change = (edit: (blocks: DesignBlock[]) => DesignBlock[]) => setDraft((d) => ({ ...d, blocks: edit(d.blocks) }));
  const move = (i: number, by: number) => {
    change((list) => { const next = [...list]; [next[i], next[i + by]] = [next[i + by], next[i]]; return next; });
    setOpenBlock(null);
  };
  // A refusal belongs to the version that was refused.
  useEffect(() => { setError(''); }, [draft, categories, setError]);
  async function save() {
    const categoryIds = categories.split(/[\s,;]+/).filter(Boolean);
    const wrong = categoryIds.find((c) => !/^\d{1,10}$/.test(c));
    if (wrong) { setError(`"${wrong}" is not an eBay category number.`); return; }
    if (await run(() => storeListApi.saveDesign(org, store.storeId, { ...tidy(draft), name: draft.name.trim(), categoryIds }, id))) { onSaved(); onClose(); }
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className={btn} onClick={() => { if (!dirty || window.confirm('Leave without saving your changes?')) onClose(); }}><ArrowLeft className="h-4 w-4" /> All designs</button>
        <PrimaryButton disabled={busy || !draft.name.trim() || (!dirty && !!id)} onClick={() => void save()}>{busy ? 'Saving…' : 'Save design'}</PrimaryButton>
      </div>
      <Notice error={error} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(19rem,2fr)_3fr]">
        <div className="min-w-0 space-y-4">
          <div className={`${card} space-y-3`}>
            <label className="block text-sm font-medium">Name<input className={field} value={draft.name} maxLength={80} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-medium">Store colour
                <input className={`${field} h-10 p-1`} type="color" value={draft.look.accent} onChange={(e) => setDraft({ ...draft, look: { ...draft.look, accent: e.target.value } })} /></label>
              <label className="block text-sm font-medium">Font
                <select className={field} value={draft.look.font} onChange={(e) => setDraft({ ...draft, look: { ...draft.look, font: e.target.value } })}>{FONTS.map((f) => <option key={f}>{f}</option>)}</select></label>
            </div>
            <label className="block text-sm font-medium">Only for these eBay categories (optional)
              <input className={field} value={categories} placeholder="Category numbers, separated by commas" onChange={(e) => setCategories(e.target.value)} />
              <span className="mt-1 block text-xs font-normal text-slate-500">Parts in these categories use this design instead of the default one.</span>
            </label>
          </div>
          <ol className="space-y-2" aria-label="Blocks">
            {blocks.map((b, i) => (
              <li key={i} className="rounded-xl border border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-center gap-1">
                  <button type="button" className="min-w-0 flex-1 text-left" aria-expanded={openBlock === i} onClick={() => setOpenBlock(openBlock === i ? null : i)}>
                    <span className="block text-sm font-medium">{BLOCKS[b.type].label}{b.heading ? `: ${b.heading}` : ''}</span>
                    <span className="block truncate text-xs text-slate-500">{BLOCKS[b.type].about}</span>
                  </button>
                  <button type="button" className={btn} aria-label={`Move ${BLOCKS[b.type].label} up`} disabled={!i} onClick={() => move(i, -1)}><ArrowUp className="h-4 w-4" /></button>
                  <button type="button" className={btn} aria-label={`Move ${BLOCKS[b.type].label} down`} disabled={i === blocks.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-4 w-4" /></button>
                  <button type="button" className={btn} aria-label={`Remove ${BLOCKS[b.type].label}`} disabled={b.type === 'description' && blocks.filter((x) => x.type === 'description').length === 1}
                    onClick={() => { change((list) => list.filter((x) => x !== b)); setOpenBlock(null); }}><Trash2 className="h-4 w-4" /></button>
                </div>
                {openBlock === i && b.type !== 'title' && (
                  <div className="mt-3 border-t border-slate-200 pt-3 dark:border-slate-800">
                    <BlockFields org={org} store={store} block={b} onChange={(patch) => change((list) => list.map((x, n) => (n === i ? { ...x, ...patch } : x)))} />
                  </div>
                )}
              </li>
            ))}
          </ol>
          <label className="block text-sm font-medium">Add a block
            <select className={field} value="" disabled={blocks.length >= 30} onChange={(e) => { if (e.target.value) { const type = e.target.value as DesignBlockType; change((list) => [...list, { type }]); setOpenBlock(blocks.length); } }}>
              <option value="">Choose…</option>
              {(Object.keys(BLOCKS) as DesignBlockType[]).map((t) => <option key={t} value={t}>{BLOCKS[t].label}: {BLOCKS[t].about}</option>)}
            </select>
          </label>
          <p className="text-xs text-slate-500">In headings and texts you can use {'{title} {sku} {mpn} {brand} {store} {condition} {returns} {handling}'}. An empty line starts a new paragraph; lines starting with "- " make a list.</p>
        </div>
        <Preview org={org} store={store} draft={draft} />
      </div>
    </div>
  );
}

export function StoreDesigns({ org, store, stores, canEdit }: { org: string; store: StoreListStore; stores: StoreListStore[]; canEdit: boolean }) {
  const { data, error, loading, reload, setData } = useLoad((signal) => storeListApi.designs(org, store.storeId, signal), [org, store.storeId]);
  const [editing, setEditing] = useState<{ start: DesignDraft; id?: string } | null>(null);
  const { busy, error: actionError, message, run } = useAction();
  const targets = stores.filter((s) => s.canEdit && s.storeId !== store.storeId);
  if (!data) return error ? <Notice error={error} /> : <p role="status" className="text-sm">{loading ? 'Loading designs…' : ''}</p>;
  if (editing) return <Editor org={org} store={store} start={editing.start} id={editing.id} onClose={() => setEditing(null)} onSaved={reload} />;

  const toDraft = (d: Pick<StoreDesign, 'name' | 'look' | 'blocks'> & { categoryIds?: string[] }): DesignDraft => ({ name: d.name, look: d.look, blocks: d.blocks, categoryIds: d.categoryIds ?? [] });
  async function useAsDefault(d: StoreDesign) {
    const out = await run(() => storeListApi.defaultDesign(org, store.storeId, d.isDefault ? null : d.id), d.isDefault ? 'New listings use the plain description.' : `New listings use "${d.name}".`);
    if (out) setData(out);
  }
  async function remove(d: StoreDesign) {
    if (!window.confirm(`Delete "${d.name}"? Listings already on eBay keep their description.`)) return;
    if (await run(() => storeListApi.removeDesign(org, store.storeId, d.id), 'Design deleted.')) reload();
  }
  const copyTo = (d: StoreDesign, targetStoreId: string) => run(() => storeListApi.copyDesign(org, store.storeId, d.id, targetStoreId),
    (r) => `Copied to ${r.storeName}. It is not in use there until somebody makes it the default.${r.withoutPictures ? ' The logo or banner was left out; upload that store\'s own.' : ''}`);

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        The page buyers see under "Item description". It is used for every part published to {store.storeName} from now on, from here or from the Catalog. Listings already on eBay do not change. Old layouts inside a part's description, with fixed shipping and return terms, are left out.
      </p>
      <Notice error={actionError || error} message={message} />
      <Section title="Listing designs">
        {!data.designs.length ? <Empty title="No design yet">{canEdit ? 'Start from one of the designs below. Without a default design, listings use the plain description.' : 'Listings use the plain description.'}</Empty> : (
          <ul className="space-y-2">
            {data.designs.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-3 border-t border-slate-200 pt-3 first:border-0 first:pt-0 dark:border-slate-800">
                <span className="h-8 w-8 shrink-0 rounded-lg" style={{ backgroundColor: d.look.accent }} />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 font-medium"><span className="truncate">{d.name}</span>{d.isDefault && <Badge tone="green">Default</Badge>}</p>
                  <p className="text-xs text-slate-500">{d.categoryIds.length ? `For categories ${d.categoryIds.join(', ')}` : d.isDefault ? 'For every part without a design of its own' : 'Not in use'} · version {d.version}</p>
                </div>
                {canEdit && (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={btn} onClick={() => setEditing({ start: toDraft(d), id: d.id })}><Pencil className="h-4 w-4" /> Edit</button>
                    <button type="button" className={btn} disabled={busy} onClick={() => void useAsDefault(d)}>{d.isDefault ? 'Stop using' : 'Make default'}</button>
                    {targets.length > 0 && (
                      <label className={`${btn} relative cursor-pointer`}><Copy className="h-4 w-4" /> Copy to…
                        <select aria-label={`Copy ${d.name} to another store`} className="absolute inset-0 cursor-pointer opacity-0" value="" disabled={busy} onChange={(e) => { if (e.target.value) void copyTo(d, e.target.value); }}>
                          <option value="">Choose a store</option>
                          {targets.map((s) => <option key={s.storeId} value={s.storeId}>{s.storeName}</option>)}
                        </select>
                      </label>
                    )}
                    <button type="button" className={btn} aria-label={`Delete ${d.name}`} disabled={busy} onClick={() => void remove(d)}><Trash2 className="h-4 w-4" /></button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {canEdit && (
        <Section title="Start a new design">
          <div className="grid gap-3 sm:grid-cols-3">
            {data.starters.map((s) => (
              <button key={s.name} type="button" className={`${card} space-y-1 text-left hover:border-blue-400`} onClick={() => setEditing({ start: toDraft(s) })}>
                <span className="flex items-center gap-2 font-medium"><span className="h-4 w-4 rounded" style={{ backgroundColor: s.look.accent }} /><Plus className="h-4 w-4" /> {s.name}</span>
                <span className="block text-xs text-slate-500">{s.blocks.map((b) => BLOCKS[b.type].label).join(', ')}</span>
              </button>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}
