import { useEffect, useId, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { isFashionMeasurementValue, useFashionMeasurementTemplates } from '../fashion/FashionMeasurementChart';
import { usePermissions } from '../../hooks/usePermissions';
import { Badge, Drawer, Empty, Notice, PrimaryButton, Section, btn, card, field, fmtDate, td, th, useAction, useLoad } from '../stock/stockUi';
import { autoMessagesApi, type AutoMessages, type MessageMode, type MessageRule, type MessageStatus, type MessageTrigger, type MessageView, type MissingItem, type MissingOrder, type Preview, type RuleDraft } from './autoMessagesApi';
import { Choice, ItemLink, NotAllowed, type DeskProps } from './DeskUi';
import { useStoreMay } from './storeWorkspace';

/**
 * Messages a Fashion store sends its buyers by itself: what, how long after
 * which event, the ones that wait for measurements, and what went out.
 * Rules: docs/product/auto-messages.md
 */
const TRIGGERS: ReadonlyArray<readonly [MessageTrigger, string]> = [['sold', 'Order placed'], ['shipped', 'Order shipped'], ['delivered', 'Order delivered']];
const UNITS = [['minutes', 'minutes', 1], ['hours', 'hours', 60], ['days', 'days', 1440]] as const;
type Unit = (typeof UNITS)[number][0];
const MAX = 2000;

/** What can be put in a message, and after which events it has a value. */
const PLACEHOLDERS: ReadonlyArray<readonly [string, string, readonly MessageTrigger[]]> = [
  ['buyer', 'Buyer name', ['sold', 'shipped', 'delivered']],
  ['items', 'Item titles', ['sold', 'shipped', 'delivered']],
  ['measurements', 'Measurements', ['sold', 'shipped', 'delivered']],
  ['tracking_number', 'Tracking number', ['shipped', 'delivered']],
  ['carrier', 'Carrier', ['shipped', 'delivered']],
  ['feedback_link', 'Feedback link', ['delivered']],
  ['order_number', 'Order number', ['sold', 'shipped', 'delivered']],
  ['store_name', 'Store name', ['sold', 'shipped', 'delivered']],
];

function splitDelay(minutes: number): { n: number; unit: Unit } {
  const [unit, , size] = [...UNITS].reverse().find(([, , s]) => minutes >= s && minutes % s === 0) ?? UNITS[0];
  return { n: minutes / size, unit };
}
function whenText(r: Pick<MessageRule, 'trigger' | 'delayMinutes'>) {
  const event = r.trigger === 'sold' ? 'the order is placed' : r.trigger === 'shipped' ? 'it ships' : 'it is delivered';
  if (!r.delayMinutes) return `As soon as ${event}`;
  const { n, unit } = splitDelay(r.delayMinutes);
  return `${n} ${n === 1 ? unit.slice(0, -1) : unit} after ${event}`;
}

// ─── On and off ───

const MODE_TEXT: Record<MessageMode, string> = {
  off: 'Nothing is sent to buyers.',
  test: 'Omni writes down what it would send for each new order. Buyers get nothing.',
  on: 'Buyers of new orders get these messages on eBay.',
};

function ModeCard({ org, store, data, canEdit, onChange }: DeskProps & { data: AutoMessages; canEdit: boolean; onChange: (d: AutoMessages) => void }) {
  const [asking, setAsking] = useState(false);
  const [sure, setSure] = useState(false);
  const action = useAction();
  async function set(mode: MessageMode) {
    const out = await action.run(() => autoMessagesApi.setMode(org, store.storeId, mode));
    if (out) { setAsking(false); setSure(false); onChange(out); }
  }
  const pick = (mode: MessageMode) => { if (mode === data.mode) setAsking(false); else if (mode === 'on') setAsking(true); else void set(mode); };
  return (
    <div className={`${card} space-y-3`}>
      <div className="flex flex-wrap items-center gap-3">
        {canEdit ? <Choice label="Automatic messages" value={data.mode} options={[['off', 'Off'], ['test', 'Test run'], ['on', 'On']]} onChange={pick} />
          : <Badge tone={data.mode === 'on' ? 'green' : data.mode === 'test' ? 'blue' : 'slate'}>{data.mode === 'on' ? 'On' : data.mode === 'test' ? 'Test run' : 'Off'}</Badge>}
        <p className="text-sm">{MODE_TEXT[data.mode]}{data.mode !== 'off' && data.startedAt ? ` Orders placed since ${fmtDate(data.startedAt)}.` : ''}</p>
      </div>
      {!data.connected && <Notice error="This store's eBay login has expired. Messages wait until it is reconnected." />}
      {asking && (
        <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
          <p>From now on, buyers of new orders in <strong>{store.storeName}</strong> get {data.rules.filter((r) => r.enabled).length} message{data.rules.filter((r) => r.enabled).length === 1 ? '' : 's'} by themselves. Earlier orders get nothing.</p>
          <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={sure} onChange={(e) => setSure(e.target.checked)} /> <span>The same messages are switched off in 3Dsellers for this store. Otherwise buyers get both.</span></label>
          <div className="flex gap-2">
            <PrimaryButton disabled={!sure || action.busy} onClick={() => void set('on')}>{action.busy ? 'Switching on…' : 'Switch on'}</PrimaryButton>
            <button type="button" className={btn} onClick={() => { setAsking(false); setSure(false); }}>Cancel</button>
          </div>
        </div>
      )}
      <Notice error={action.error} />
    </div>
  );
}

// ─── The messages ───

const EMPTY: RuleDraft = { name: '', trigger: 'sold', delayMinutes: 5, subject: '', body: '', enabled: true };

function RuleEditor({ org, store, rule, onClose, onSaved }: DeskProps & { rule: MessageRule | null; onClose: () => void; onSaved: (d: AutoMessages, message: string) => void }) {
  const id = useId();
  const [draft, setDraft] = useState<RuleDraft>(rule ?? EMPTY);
  const start = splitDelay(draft.delayMinutes);
  const [amount, setAmount] = useState(String(start.n));
  const [unit, setUnit] = useState<Unit>(start.unit);
  const [preview, setPreview] = useState<Preview | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const action = useAction();
  const look = useAction();
  const set = (patch: Partial<RuleDraft>) => { setDraft((d) => ({ ...d, ...patch })); setPreview(null); };
  const delayMinutes = Number(amount) * (UNITS.find(([u]) => u === unit)?.[2] ?? 1);
  const delayOk = /^\d+$/.test(amount.trim()) && delayMinutes <= 43_200;
  const ready = draft.name.trim().length > 1 && draft.subject.trim().length > 1 && draft.body.trim().length > 1 && delayOk;

  function insert(name: string) {
    const el = box.current;
    const at = el?.selectionStart ?? draft.body.length;
    const end = el?.selectionEnd ?? at;
    const text = `{${name}}`;
    set({ body: draft.body.slice(0, at) + text + draft.body.slice(end) });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + text.length, at + text.length); });
  }
  async function save() {
    const out = await action.run(() => autoMessagesApi.saveRule(org, store.storeId, { ...draft, delayMinutes }));
    if (out) onSaved(out, `Saved: ${draft.name.trim()}`);
  }
  async function remove() {
    if (!rule || !window.confirm(`Remove "${rule.name}"? Messages of it that are waiting won't be sent.`)) return;
    const out = await action.run(() => autoMessagesApi.removeRule(org, store.storeId, rule.id));
    if (out) onSaved(out, `Removed: ${rule.name}`);
  }
  async function show() {
    const out = await look.run(() => autoMessagesApi.preview(org, store.storeId, draft));
    if (out) setPreview(out);
  }
  return (
    <Drawer wide title={rule ? rule.name : 'New message'} subtitle={store.storeName} onClose={onClose}>
      <div className="space-y-4">
        <div><label htmlFor={`${id}n`} className="block text-sm font-medium">Name, only seen by the team</label>
          <input id={`${id}n`} className={field} maxLength={80} value={draft.name} onChange={(e) => set({ name: e.target.value })} /></div>
        <div className="space-y-2">
          <p className="text-sm font-medium">When</p>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <input aria-label="How long after" inputMode="numeric" className={`${field} !mt-0 !w-20`} value={amount} onChange={(e) => setAmount(e.target.value)} />
            <select aria-label="Unit" className={`${field} !mt-0 !w-auto`} value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>{UNITS.map(([u, l]) => <option key={u} value={u}>{l}</option>)}</select>
            <span>after</span>
            <Choice label="After which event" value={draft.trigger} options={TRIGGERS} onChange={(trigger) => set({ trigger })} />
          </div>
          {!delayOk && <p className="text-sm text-red-700 dark:text-red-300">Enter a whole number, at most 30 days.</p>}
          {draft.trigger === 'delivered' && <p className="text-xs text-slate-500">eBay reports a delivery only for tracked parcels, and Omni asks every 3 hours. Orders without tracking get no message.</p>}
        </div>
        <div><label htmlFor={`${id}s`} className="block text-sm font-medium">Subject</label>
          <input id={`${id}s`} className={field} maxLength={200} value={draft.subject} onChange={(e) => set({ subject: e.target.value })} /></div>
        <div className="space-y-2">
          <label htmlFor={`${id}b`} className="block text-sm font-medium">Message</label>
          <textarea id={`${id}b`} ref={box} className={`${field} min-h-64`} maxLength={MAX} value={draft.body} onChange={(e) => set({ body: e.target.value })} />
          <p className="text-xs tabular-nums text-slate-500">{draft.body.length} of {MAX}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-slate-500">Insert:</span>
            {PLACEHOLDERS.map(([name, label, works]) => (
              <button key={name} type="button" disabled={!works.includes(draft.trigger)} title={works.includes(draft.trigger) ? `{${name}}` : works.length === 1 ? 'Known once the parcel is delivered' : 'Known once the order is shipped'}
                className="rounded-full border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700 hover:border-blue-400 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200" onClick={() => insert(name)}>{label}</button>
            ))}
          </div>
          {draft.body.includes('{measurements}') && <p className="text-xs text-slate-500">Orders whose measurements are not complete wait in the "Measurements missing" list instead of getting this message.</p>}
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Send this message</label>
        <div className="space-y-2">
          <button type="button" className={btn} disabled={look.busy || !ready} onClick={() => void show()}>{look.busy ? 'Filling in…' : 'Preview'}</button>
          <Notice error={look.error || preview?.problems.join(' ')} />
          {preview?.body && (
            <div className={`${card} space-y-2 text-sm`}>
              <p className="text-xs text-slate-500">{preview.orderNumber ? `As order ${preview.orderNumber} would get it. Nothing is sent.` : 'With made-up details, because no order has all of them yet.'}</p>
              <p className="font-medium">{preview.subject}</p>
              <p className="whitespace-pre-wrap break-words">{preview.body}</p>
            </div>
          )}
        </div>
        <Notice error={action.error} />
        <div className="flex flex-wrap gap-2">
          <PrimaryButton disabled={!ready || action.busy} onClick={() => void save()}>{action.busy ? 'Saving…' : 'Save'}</PrimaryButton>
          {rule && <button type="button" className={btn} disabled={action.busy} onClick={() => void remove()}>Remove</button>}
        </div>
      </div>
    </Drawer>
  );
}

function StartHere({ org, store, onAdded }: DeskProps & { onAdded: (d: AutoMessages, message: string) => void }) {
  const { data } = useLoad((signal) => autoMessagesApi.copyable(org, store.storeId, signal), [org, store.storeId]);
  const action = useAction();
  const add = async (work: () => Promise<AutoMessages>) => {
    const out = await action.run(work);
    if (out) onAdded(out, 'Messages added. Read them through before you switch this on.');
  };
  return (
    <Empty title="No messages set up yet">
      <p>Start with five suggested messages and change the wording, or copy them from another store.</p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        <PrimaryButton disabled={action.busy} onClick={() => void add(() => autoMessagesApi.addSuggested(org, store.storeId))}>Add suggested messages</PrimaryButton>
        {(data ?? []).map((s) => <button key={s.storeId} type="button" className={btn} disabled={action.busy} onClick={() => void add(() => autoMessagesApi.copy(org, store.storeId, s.storeId))}>Copy from {s.storeName}</button>)}
      </div>
      <div className="mt-3"><Notice error={action.error} /></div>
    </Empty>
  );
}

function Rules({ org, store, data, canEdit, onChange }: DeskProps & { data: AutoMessages; canEdit: boolean; onChange: (d: AutoMessages, message?: string) => void }) {
  const [open, setOpen] = useState<MessageRule | 'new' | null>(null);
  const action = useAction();
  const toggle = async (r: MessageRule) => {
    const out = await action.run(() => autoMessagesApi.saveRule(org, store.storeId, { ...r, enabled: !r.enabled }));
    if (out) onChange(out);
  };
  return (
    <div className="space-y-4">
      {!data.rules.length ? (canEdit ? <StartHere org={org} store={store} onAdded={onChange} /> : <Empty title="No messages set up yet">A manager can add them.</Empty>) : (
        <ul className="space-y-2">
          {data.rules.map((r) => (
            <li key={r.id} className={`${card} flex flex-wrap items-start gap-3`}>
              <div className="min-w-0 flex-1 basis-64">
                <p className="flex flex-wrap items-center gap-2"><strong className="text-sm">{r.name}</strong><span className="text-xs text-slate-500">{whenText(r)}</span>{!r.enabled && <Badge>Off</Badge>}</p>
                <p className="mt-1 text-sm font-medium">{r.subject}</p>
                <p className="line-clamp-2 break-words text-sm text-slate-600 dark:text-slate-300">{r.body}</p>
                {r.sent > 0 && <p className="mt-1 text-xs text-slate-500">Sent {r.sent.toLocaleString()} time{r.sent === 1 ? '' : 's'}</p>}
              </div>
              {canEdit && (
                <div className="flex gap-2">
                  <button type="button" className={btn} disabled={action.busy} onClick={() => void toggle(r)}>{r.enabled ? 'Switch off' : 'Switch on'}</button>
                  <button type="button" className={btn} onClick={() => setOpen(r)}>Edit</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <Notice error={action.error} />
      {canEdit && <button type="button" className={btn} onClick={() => setOpen('new')}><Plus className="h-4 w-4" /> New message</button>}
      {data.upcoming.length > 0 && (
        <Section title="Next to go out">
          <ul className="space-y-1 text-sm">{data.upcoming.map((u) => <li key={`${u.orderNumber}${u.message}`}><span className="tabular-nums">{fmtDate(u.dueAt)}</span> · {u.message} to {u.buyer} <span className="text-slate-500">({u.orderNumber})</span></li>)}</ul>
        </Section>
      )}
      {open && <RuleEditor org={org} store={store} rule={open === 'new' ? null : open} onClose={() => setOpen(null)} onSaved={(d, m) => { setOpen(null); onChange(d, m); }} />}
    </div>
  );
}

// ─── Measurements missing ───

function MeasureItem({ org, store, order, item, onSaved }: DeskProps & { order: MissingOrder; item: MissingItem; onSaved: (message: string) => void }) {
  const { templates, error } = useFashionMeasurementTemplates(org);
  const garments = templates.filter((t) => t.family === 'clothing');
  const [typing, setTyping] = useState(item.state === 'missing');
  const [templateId, setTemplateId] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [unit, setUnit] = useState<'in' | 'cm' | ''>('');
  const action = useAction();
  const words = item.title.toLowerCase();
  const template = garments.find((t) => t.id === templateId) ?? garments.find((t) => t.keywords.some((k) => words.includes(k))) ?? garments[0];
  const filled = (template?.points ?? []).filter((p) => values[p.key]?.trim());
  const ok = unit !== '' && (!typing || (filled.length >= 2 && filled.every((p) => isFashionMeasurementValue(values[p.key]))));
  async function save() {
    if (!item.sku || unit === '') return;
    const sku = item.sku;
    const out = await action.run(() => autoMessagesApi.saveMeasurements(org, store.storeId, {
      messageId: order.id, sku, unit,
      ...(typing && template ? { templateId: template.id, values: Object.fromEntries(filled.map((p) => [p.key, Number(values[p.key].trim().replace(',', '.'))])) } : {}),
    }));
    if (out) onSaved(`${item.sku}: ${out.result}`);
  }
  if (!item.inCatalogue)
    return <p className="text-sm text-slate-600 dark:text-slate-300">{item.sku ? `${item.sku} is` : 'This item is'} not in the Fashion catalogue, so there is nowhere to keep its measurements. Write to the buyer by hand, then leave this message out.</p>;
  return (
    <div className="space-y-3">
      {!typing && (
        <div className="text-sm">
          <p>These came with the item, without a unit. Inches or centimetres?</p>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">{item.values.map((v) => <li key={v.label}>{v.label}: <strong className="tabular-nums">{v.value}</strong></li>)}</ul>
        </div>
      )}
      {typing && (
        <>
          <Notice error={error} />
          <label className="block text-sm font-medium">Garment
            <select className={`${field} max-w-xs`} value={template?.id ?? ''} onChange={(e) => setTemplateId(e.target.value)}>{garments.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            {(template?.points ?? []).map((p) => (
              <label key={p.key} className="block text-xs font-medium">{p.label}
                <input inputMode="decimal" className={field} aria-invalid={Boolean(values[p.key]?.trim()) && !isFashionMeasurementValue(values[p.key])} value={values[p.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [p.key]: e.target.value }))} />
              </label>
            ))}
          </div>
          <p className="text-xs text-slate-500">Measure the garment lying flat. At least two values, only numbers you measured.</p>
        </>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Choice<'in' | 'cm' | ''> label="Unit" value={unit} options={[['in', 'Inches'], ['cm', 'Centimetres']]} onChange={setUnit} />
        <PrimaryButton disabled={!ok || action.busy} onClick={() => void save()}>{action.busy ? 'Saving…' : 'Save'}</PrimaryButton>
        {item.state === 'unit' && <button type="button" className="text-sm text-blue-700 underline dark:text-blue-300" onClick={() => setTyping((t) => !t)}>{typing ? 'Use the numbers that came with it' : 'Type in new numbers'}</button>}
      </div>
      <Notice error={action.error} />
    </div>
  );
}

function Missing({ org, store, canSave, canAnswer, onChanged }: DeskProps & { canSave: boolean; canAnswer: boolean; onChanged: (message: string) => void }) {
  const { data, error, loading, reload } = useLoad((signal) => autoMessagesApi.missing(org, store.storeId, signal), [org, store.storeId]);
  const action = useAction();
  const done = (message: string) => { reload(); onChanged(message); };
  const skip = async (o: MissingOrder) => {
    if (!window.confirm(`Leave out the measurements message for ${o.buyer}?`)) return;
    const out = await action.run(() => autoMessagesApi.skip(org, store.storeId, o.id));
    if (out) done(`${out.result}: ${o.orderNumber}`);
  };
  if (loading && !data) return <p role="status" className="text-sm">Loading…</p>;
  return (
    <div className="space-y-3">
      <Notice error={error || action.error} />
      {data && !data.items.length && <Empty title="No order is waiting for measurements" />}
      {data?.items.map((o) => (
        <Section key={o.id} title={<>{o.buyer} <span className="text-sm font-normal text-slate-500">{o.orderNumber} · {fmtDate(o.orderedAt)}</span> {o.test && <Badge tone="blue">Test run</Badge>}</>}
          actions={canAnswer && <button type="button" className={btn} disabled={action.busy} onClick={() => void skip(o)}>Leave out</button>}>
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {o.items.map((i, n) => (
              <li key={`${i.sku ?? i.itemId}${n}`} className="space-y-3 py-3 first:pt-0 last:pb-0">
                <p className="text-sm"><ItemLink store={store} itemId={i.itemId}>{i.title}</ItemLink><span className="block text-xs text-slate-500">{[i.sku, i.size && `tag size ${i.size}`].filter(Boolean).join(' · ')}</span></p>
                {canSave ? <MeasureItem org={org} store={store} order={o} item={i} onSaved={done} /> : <p className="text-sm text-slate-500">Your account can't change catalogue items.</p>}
              </li>
            ))}
          </ul>
        </Section>
      ))}
    </div>
  );
}

// ─── What went out ───

const VIEWS: ReadonlyArray<readonly [MessageView, string]> = [['all', 'All'], ['sent', 'Sent'], ['open', 'Waiting'], ['problems', 'Problems'], ['skipped', 'Not sent'], ['test', 'Test run']];
const STATUS: Record<MessageStatus, readonly [string, string]> = {
  queued: ['Goes out next', 'blue'], waiting: ['Waiting', 'amber'], sending: ['Sending', 'blue'], sent: ['Sent', 'green'],
  failed: ['Refused by eBay', 'red'], unknown: ['Not certain', 'amber'], skipped: ['Not sent', 'slate'], test: ['Would be sent', 'violet'],
};

function History({ org, store, canAnswer, tick, onChanged }: DeskProps & { canAnswer: boolean; tick: number; onChanged: (message: string) => void }) {
  const [view, setView] = useState<MessageView>('all');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState('');
  const { data, error, loading } = useLoad((signal) => autoMessagesApi.list(org, store.storeId, view, page, signal), [org, store.storeId, view, page, tick]);
  const action = useAction();
  const act = async (work: () => Promise<{ result: string }>) => { const out = await action.run(work); if (out) onChanged(out.result); };
  return (
    <div className="space-y-4">
      <Choice label="Which messages" value={view} options={VIEWS} onChange={(v) => { setView(v); setPage(1); }} />
      <Notice error={error || action.error} />
      {loading && !data ? <p role="status" className="text-sm">Loading…</p> : !data?.items.length ? !error && <Empty title="Nothing here yet" /> : (
        <div className={`${card} overflow-x-auto p-0`} aria-busy={loading}>
          <table className="w-full min-w-[44rem]">
            <thead><tr>{['Order', 'Message', 'When', 'Result', ''].map((h, i) => <th key={h || i} scope="col" className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {data.items.map((m) => (
                <tr key={m.id} className="border-t border-slate-200 dark:border-slate-800">
                  <td className={td}>{m.buyer}<span className="block text-xs text-slate-500">{m.orderNumber}</span></td>
                  <td className={td}>
                    {m.body ? <button type="button" aria-expanded={open === m.id} className="text-left text-blue-700 hover:underline dark:text-blue-300" onClick={() => setOpen(open === m.id ? '' : m.id)}>{m.message}</button> : m.message}
                    {m.title && <span className="block max-w-xs truncate text-xs text-slate-500">{m.title}</span>}
                    {open === m.id && <div className="mt-2 max-w-md space-y-1"><p className="font-medium">{m.subject}</p><p className="whitespace-pre-wrap break-words">{m.body}</p></div>}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{fmtDate(m.sentAt ?? m.dueAt)}</td>
                  <td className={td}><Badge tone={STATUS[m.status][1]}>{STATUS[m.status][0]}</Badge>{m.reason && <span className="mt-1 block max-w-sm text-xs text-slate-500">{m.reason}</span>}</td>
                  <td className={`${td} whitespace-nowrap`}>
                    {canAnswer && (m.status === 'failed' || m.status === 'unknown') && <button type="button" className={btn} disabled={action.busy}
                      onClick={() => { if (m.status !== 'unknown' || window.confirm('Have you checked on eBay that the buyer did not get this message?')) void act(() => autoMessagesApi.retry(org, store.storeId, m.id)); }}>Send again</button>}
                    {canAnswer && (m.status === 'queued' || m.status === 'waiting') && <button type="button" className={btn} disabled={action.busy} onClick={() => void act(() => autoMessagesApi.skip(org, store.storeId, m.id))}>Leave out</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.pages > 1 && (
        <div className="flex items-center gap-3 text-sm">
          <button type="button" className={btn} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page} of {data.pages}</span>
          <button type="button" className={btn} disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
    </div>
  );
}

export default function StoreAutoMessages({ org, store }: DeskProps) {
  const may = useStoreMay();
  const { hasAll } = usePermissions();
  const [tab, setTab] = useState<'rules' | 'missing' | 'history'>('rules');
  const [message, setMessage] = useState('');
  const [tick, setTick] = useState(0);
  const { data, error, loading, reload, setData } = useLoad((signal) => autoMessagesApi.overview(org, store.storeId, signal), [org, store.storeId]);
  useEffect(() => { setMessage(''); }, [tab]);
  if (!may.buyers) return <NotAllowed what="see automatic messages" />;
  const canEdit = store.canEdit && may.automate;
  const canAnswer = store.canEdit && may.answer;
  const change = (d: AutoMessages, text = '') => { setData(d); setMessage(text); setTick((n) => n + 1); };
  const changed = (text: string) => { setMessage(text); setTick((n) => n + 1); reload(); };
  const missing = data?.counts.measurements ?? 0;
  const problems = (data?.counts.failed ?? 0) + (data?.counts.unknown ?? 0);
  const tabs = [['rules', 'Messages', 0], ['missing', 'Measurements missing', missing], ['history', 'Sent and waiting', problems]] as const;
  return (
    <div className="space-y-4">
      <Notice error={error} />
      {!data && loading && <p role="status" className="text-sm">Loading…</p>}
      {data && (
        <>
          <ModeCard org={org} store={store} data={data} canEdit={canEdit} onChange={change} />
          <div className="flex flex-wrap gap-2">
            {tabs.map(([t, label, n]) => (
              <button key={t} type="button" aria-pressed={tab === t} className={`${btn} ${tab === t ? '!border-blue-500 !text-blue-700 dark:!text-blue-300' : ''}`} onClick={() => { setTab(t); reload(); }}>
                {label}{n > 0 && <span className="rounded-full bg-amber-100 px-1.5 text-xs tabular-nums text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">{n}</span>}
              </button>
            ))}
          </div>
          <Notice message={message} />
          {tab === 'rules' ? <Rules org={org} store={store} data={data} canEdit={canEdit} onChange={change} />
            : tab === 'missing' ? <Missing org={org} store={store} canAnswer={canAnswer} canSave={canAnswer && hasAll(['fashion.access', 'fashion.listings.update'])} onChanged={changed} />
              : <History org={org} store={store} canAnswer={canAnswer} tick={tick} onChanged={changed} />}
        </>
      )}
    </div>
  );
}
