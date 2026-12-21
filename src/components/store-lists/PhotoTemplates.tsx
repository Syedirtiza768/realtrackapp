import { useRef, useState, type ChangeEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { toProxyUrl } from '../../lib/imageUrl';
import { Badge, Drawer, Empty, Notice, PrimaryButton, Section, btn, field, useAction, useLoad } from '../stock/stockUi';
import { storeListApi, type PhotoArea, type PhotoPreview, type PhotoSetup, type PhotoTemplate, type PhotoTemplateDraft, type StoreListStore } from './storeListApi';

/** A store's photo templates and closing photos. Rules: docs/product/store-workspace.md */

const MIN = 0.05;
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
const percent = (n: number) => `${n * 100}%`;

/** The design with a stand-in photo where product photos go. */
function DesignPreview({ design, size = 'w-full', children }: { design: Pick<PhotoTemplate, 'imageUrl' | 'area' | 'layer' | 'name'>; size?: string; children?: React.ReactNode }) {
  const { area } = design;
  return (
    <div className={`relative overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-700 ${size}`}>
      <div className="absolute flex items-center justify-center bg-slate-300 text-xs font-medium text-slate-700" style={{ left: percent(area.x), top: percent(area.y), width: percent(area.w), height: percent(area.h), zIndex: design.layer === 'under' ? 0 : 2 }}>Product photo</div>
      <img src={toProxyUrl(design.imageUrl)} alt={`Template ${design.name}`} draggable={false} className="relative z-[1] block w-full select-none" />
      {children}
    </div>
  );
}

/** Drag the box to move the photo area; drag its corner to resize it. */
function AreaEditor({ draft, onChange }: { draft: PhotoTemplateDraft; onChange: (area: PhotoArea) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const { area } = draft;
  function drag(event: ReactPointerEvent, resize: boolean) {
    event.preventDefault();
    event.stopPropagation();
    const frame = box.current!.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY, area };
    const move = (e: PointerEvent) => {
      const dx = (e.clientX - start.x) / frame.width;
      const dy = (e.clientY - start.y) / frame.height;
      const a = start.area;
      onChange(resize
        ? { ...a, w: clamp(a.w + dx, MIN, 1 - a.x), h: clamp(a.h + dy, MIN, 1 - a.y) }
        : { ...a, x: clamp(a.x + dx, 0, 1 - a.w), y: clamp(a.y + dy, 0, 1 - a.h) });
    };
    const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }
  const number = (key: keyof PhotoArea, label: string) => (
    <label className="text-xs font-medium">{label} %
      <input className={field} type="number" min={0} max={100} step={0.5} value={Math.round(area[key] * 1000) / 10}
        onChange={(e) => {
          const v = Number(e.target.value) / 100;
          const next = { ...area };
          if (key === 'x') next.x = clamp(v, 0, 1 - area.w);
          if (key === 'y') next.y = clamp(v, 0, 1 - area.h);
          if (key === 'w') next.w = clamp(v, MIN, 1 - area.x);
          if (key === 'h') next.h = clamp(v, MIN, 1 - area.y);
          onChange(next);
        }} />
    </label>
  );
  return (
    <div className="space-y-2">
      <div ref={box} className="mx-auto max-w-md touch-none">
        <DesignPreview design={draft}>
          <div onPointerDown={(e) => drag(e, false)} className="absolute z-10 cursor-move border-2 border-dashed border-blue-600"
            style={{ left: percent(area.x), top: percent(area.y), width: percent(area.w), height: percent(area.h) }}>
            <span onPointerDown={(e) => drag(e, true)} className="absolute -bottom-2 -right-2 h-5 w-5 cursor-nwse-resize rounded-full border-2 border-white bg-blue-600" />
          </div>
        </DesignPreview>
      </div>
      <div className="grid grid-cols-4 gap-2">{number('x', 'Left')}{number('y', 'Top')}{number('w', 'Width')}{number('h', 'Height')}</div>
    </div>
  );
}

const POSITIONS = Array.from({ length: 12 }, (_, i) => i + 1);
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

type PanelProps = { org: string; store: StoreListStore; onClose: () => void; onSaved: () => void };

function TemplatePanel({ org, store, template, onClose, onSaved }: PanelProps & { template: PhotoTemplate | null }) {
  const [draft, setDraft] = useState<PhotoTemplateDraft | null>(template && { name: template.name, imageUrl: template.imageUrl, area: template.area, layer: template.layer, fit: template.fit, positions: template.positions });
  const [found, setFound] = useState<boolean | null>(null);
  const { busy, error, run } = useAction();
  const set = (patch: Partial<PhotoTemplateDraft>) => setDraft((cur) => cur && { ...cur, ...patch });

  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const out = await run(() => storeListApi.uploadSample(org, store.storeId, file, 'template'));
    if (!out) return;
    setFound(out.found);
    setDraft((cur) => ({
      name: cur?.name ?? file.name.replace(/\.[^.]+$/, '').slice(0, 80),
      positions: cur?.positions ?? [2, 3, 5],
      fit: cur?.fit ?? 'contain',
      imageUrl: out.url, area: out.area, layer: out.layer,
    }));
  }
  async function save() {
    if (draft && await run(() => storeListApi.saveTemplate(org, store.storeId, draft, template?.id))) { onSaved(); onClose(); }
  }
  const toggle = (n: number) => set({ positions: draft!.positions.includes(n) ? draft!.positions.filter((p) => p !== n) : [...draft!.positions, n].sort((a, b) => a - b) });

  return (
    <Drawer wide title={template ? `Edit “${template.name}”` : 'New photo template'} subtitle={store.storeName} onClose={onClose}>
      <div className="space-y-5">
        <div>
          <label className={`${btn} cursor-pointer`}><Upload className="h-4 w-4" /> {busy ? 'Working…' : draft ? 'Upload a new sample' : 'Upload a sample'}
            <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={busy} onChange={(e) => void pick(e)} />
          </label>
          <p className="mt-2 text-xs text-slate-500">PNG, JPG or WebP, at least 800 pixels. Leave the place for the product photo see-through or in one plain colour, and it is found for you. 1600 × 1600 looks best on eBay.</p>
        </div>
        {found === false && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">No empty place was found in this sample. Move the blue box to where the product photo should go.</p>}
        {draft && (
          <>
            <label className="block text-sm font-medium">Name<input className={field} value={draft.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} /></label>
            <AreaEditor draft={draft} onChange={(area) => set({ area })} />
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm font-medium">Product photo goes
                <select className={field} value={draft.layer} onChange={(e) => set({ layer: e.target.value as 'under' | 'over' })}>
                  <option value="over">On top of the template</option>
                  <option value="under">Behind it, seen through a clear window</option>
                </select>
              </label>
              <label className="block text-sm font-medium">Product photo is
                <select className={field} value={draft.fit} onChange={(e) => set({ fit: e.target.value as 'contain' | 'cover' })}>
                  <option value="contain">Shown whole</option>
                  <option value="cover">Cropped to fill the place</option>
                </select>
              </label>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Use it on which photos of a listing?</legend>
              <div className="flex flex-wrap gap-2">
                {POSITIONS.map((n) => <button key={n} type="button" aria-pressed={draft.positions.includes(n)} onClick={() => toggle(n)}
                  className={`${btn} min-w-12 ${draft.positions.includes(n) ? '!border-blue-600 !bg-blue-50 !text-blue-800 dark:!bg-blue-500/20 dark:!text-blue-100' : ''}`}>{ordinal(n)}</button>)}
              </div>
              <p className="text-xs text-slate-500">A listing with fewer photos skips the missing ones.</p>
              {draft.positions.includes(1) && <p className="text-sm text-amber-700 dark:text-amber-300">The 1st photo is the one in eBay search. eBay's picture rules don't allow borders, text or artwork added to photos, and it is strictest with the 1st, so a plain product photo is safer there.</p>}
            </fieldset>
          </>
        )}
        <Notice error={error} />
        <div className="flex gap-2">
          <PrimaryButton disabled={busy || !draft?.name.trim() || !draft.positions.length} onClick={() => void save()}>{busy ? 'Saving…' : 'Save template'}</PrimaryButton>
          <button type="button" className={btn} onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Drawer>
  );
}

const KIND = { photo: 'Plain', designed: 'With template', closing: 'Closing photo' } as const;

/** What buyers would see for one real part. */
export function PhotoPreviewPanel({ org, store, catalogProductId, setup, onClose }: { org: string; store: StoreListStore; catalogProductId: string; setup: PhotoSetup; onClose: () => void }) {
  const [choice, setChoice] = useState('default');
  const { data, error, loading } = useLoad<PhotoPreview>(() => storeListApi.previewPhotos(org, store.storeId, catalogProductId, choice), [org, store.storeId, catalogProductId, choice]);
  return (
    <Drawer wide title="Photos on eBay" subtitle={data ? `${data.sku ?? ''} · ${data.title}` : store.storeName} onClose={onClose}>
      <div className="space-y-4">
        <TemplateSelect setup={setup} value={choice} onChange={setChoice} label="Preview with" />
        <Notice error={error} />
        {loading && <p role="status" className="text-sm">Making the preview…</p>}
        {data?.warnings.map((w) => <p key={w} className="text-sm text-amber-700 dark:text-amber-300">{w}</p>)}
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-busy={loading}>
          {data?.pictures.map((p) => (
            <li key={p.position} className="space-y-1 text-center text-xs text-slate-600 dark:text-slate-300">
              {p.image ? <img src={p.image} alt={`Photo ${p.position}`} className="aspect-square w-full rounded-lg border border-slate-200 bg-white object-contain dark:border-slate-700" />
                : <div className="flex aspect-square items-center justify-center rounded-lg border border-dashed border-slate-300 p-2">This photo could not be opened</div>}
              {p.position}. {KIND[p.kind]}
            </li>
          ))}
        </ol>
      </div>
    </Drawer>
  );
}

export function TemplateSelect({ setup, value, onChange, label }: { setup: PhotoSetup; value: string; onChange: (v: string) => void; label: string }) {
  const def = setup.templates.find((t) => t.id === setup.defaultTemplateId);
  return (
    <label className="block text-sm font-medium">{label}
      <select className={field} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="default">Store default ({def ? def.name : 'no template'})</option>
        {setup.templates.map((t) => <option key={t.id} value={t.id}>{t.name}: photo {t.positions.join(', ')}</option>)}
        <option value="none">No template</option>
      </select>
    </label>
  );
}

export default function PhotoTemplates({ org, store, canEdit }: { org: string; store: StoreListStore; canEdit: boolean }) {
  const { data, error, loading, reload, setData } = useLoad((signal) => storeListApi.photoSetup(org, store.storeId, signal), [org, store.storeId]);
  const [editing, setEditing] = useState<PhotoTemplate | 'new' | null>(null);
  const { busy, error: actionError, message, run } = useAction();
  if (loading && !data) return <p role="status" className="text-sm">Loading templates…</p>;
  if (!data) return <Notice error={error} />;
  const setup = data;

  async function saveSettings(patch: Partial<Pick<PhotoSetup, 'defaultTemplateId' | 'closingImages'>>, done: string) {
    const out = await run(() => storeListApi.savePhotoSettings(org, store.storeId, { defaultTemplateId: setup.defaultTemplateId, closingImages: setup.closingImages, ...patch }), done);
    if (out) setData(out);
  }
  async function addClosing(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const out = await run(() => storeListApi.uploadSample(org, store.storeId, file, 'closing'));
    if (out) await saveSettings({ closingImages: [...setup.closingImages, { url: out.url, name: file.name.slice(0, 200) }] }, 'Closing photo added.');
  }
  async function remove(t: PhotoTemplate) {
    const n = setup.partsWithOwnChoice[t.id] ?? 0;
    if (!window.confirm(`Delete “${t.name}”?${n ? ` ${n} part${n === 1 ? '' : 's'} chosen for it will use the store default.` : ''} Listings already on eBay keep their photos.`)) return;
    if (await run(() => storeListApi.removeTemplate(org, store.storeId, t.id), 'Template deleted.')) reload();
  }
  const closing = setup.closingImages;
  const move = (i: number, by: number) => {
    const next = [...closing];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    void saveSettings({ closingImages: next }, 'Order saved.');
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600 dark:text-slate-300">Used for every part published to {store.storeName} from now on. To change listings already on eBay, choose them in “Live on eBay” and click Photo template.</p>
      <Notice error={actionError} message={message} />
      <Section title="Photo templates" actions={canEdit && <PrimaryButton onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> New template</PrimaryButton>}>
        {!setup.templates.length ? <Empty title="No templates yet">Upload a sample of your design, then choose which photos of a listing it goes on.</Empty> : (
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {setup.templates.map((t) => (
              <li key={t.id} className="space-y-2">
                <DesignPreview design={t} />
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{t.name}</span>
                  {t.id === setup.defaultTemplateId && <Badge tone="green">Default</Badge>}
                </div>
                <p className="text-xs text-slate-500">On photo {t.positions.join(', ')} · {t.width} × {t.height}</p>
                {canEdit && (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={btn} onClick={() => setEditing(t)}><Pencil className="h-4 w-4" /> Edit</button>
                    <button type="button" className={btn} disabled={busy} onClick={() => void saveSettings({ defaultTemplateId: t.id === setup.defaultTemplateId ? null : t.id }, t.id === setup.defaultTemplateId ? 'New listings use plain photos.' : `New listings use “${t.name}”.`)}>
                      {t.id === setup.defaultTemplateId ? 'Stop using' : 'Make default'}</button>
                    <button type="button" className={btn} aria-label={`Delete ${t.name}`} disabled={busy} onClick={() => void remove(t)}><Trash2 className="h-4 w-4" /></button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={`Closing photos (${closing.length} of 6)`} actions={canEdit && closing.length < 6 && (
        <label className={`${btn} cursor-pointer`}><Upload className="h-4 w-4" /> {busy ? 'Working…' : 'Add photo'}
          <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={busy} onChange={(e) => void addClosing(e)} /></label>)}>
        <p className="text-sm text-slate-600 dark:text-slate-300">Added after the last photo of every listing in this store, in this order. For example shipping, returns or contact cards. New parts also keep the shared “New condition” cards, which come before these.</p>
        {closing.length > 0 && (
          <ol className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {closing.map((c, i) => (
              <li key={c.url} className="space-y-1">
                <img src={toProxyUrl(c.url)} alt={c.name} className="aspect-square w-full rounded-lg border border-slate-200 bg-white object-contain dark:border-slate-700" />
                <p className="truncate text-xs text-slate-500" title={c.name}>{i + 1}. {c.name}</p>
                {canEdit && (
                  <div className="flex gap-1">
                    <button type="button" className={btn} aria-label={`Move ${c.name} earlier`} disabled={busy || i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-4 w-4" /></button>
                    <button type="button" className={btn} aria-label={`Move ${c.name} later`} disabled={busy || i === closing.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-4 w-4" /></button>
                    <button type="button" className={btn} aria-label={`Remove ${c.name}`} disabled={busy} onClick={() => void saveSettings({ closingImages: closing.filter((_, x) => x !== i) }, 'Closing photo removed.')}><Trash2 className="h-4 w-4" /></button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </Section>
      {editing && <TemplatePanel org={org} store={store} template={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={reload} />}
    </div>
  );
}
