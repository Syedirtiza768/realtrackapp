import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { Badge, Empty, Notice, PrimaryButton, btn, card, field, fmtDate, fmtDay, useAction, useLoad } from '../stock/stockUi';
import { Choice } from './DeskUi';
import { CarrierFields } from './StoreOrders';
import { setWorkspace } from './storeWorkspace';
import { parcels, warehouseOrdersApi, warehouseText, type CheckedSheet, type LineStatus, type OrderSheet, type SheetMode, type WarehouseLine, type WarehouseOrders } from './warehouseOrdersApi';

/**
 * New Fashion orders on the warehouses' Google Sheets, and the tracking numbers
 * the warehouses type there, confirmed by a person before eBay gets them.
 * Rules: docs/product/warehouse-orders.md
 */
const VIEWS: ReadonlyArray<readonly [string, string, readonly LineStatus[]]> = [
  ['person', 'Needs a person', ['choose', 'problem', 'stop']],
  ['tracking', 'Tracking to confirm', ['to_confirm']],
  ['warehouse', 'With the warehouse', ['on_sheet', 'queued', 'writing']],
  ['test', 'Test run', ['test']],
  ['done', 'Done', ['sent', 'closed']],
];
const LABEL: Record<LineStatus, [string, string]> = {
  choose: ['Which warehouse?', 'amber'], problem: ['Problem', 'red'], stop: ['Do not send', 'red'], to_confirm: ['Tracking found', 'blue'],
  on_sheet: ['On the sheet', 'green'], queued: ['Will be added', 'slate'], writing: ['Being added', 'slate'], test: ['Test run', 'violet'],
  sent: ['Sent', 'green'], closed: ['Closed', 'slate'],
};
const MODES = [['off', 'Off'], ['test', 'Test run'], ['on', 'On']] as const;
const MODE_TEXT: Record<SheetMode, string> = {
  off: 'Omni does not touch this sheet.',
  test: 'Omni only reads the sheet and shows here what it would add. Nothing is written.',
  on: 'Omni adds each new order from now on as a new row. Orders placed before stay with your team.',
};
const sheetUrl = (id: string) => `https://docs.google.com/spreadsheets/d/${id}`;
// A number the sheet cut off (9.4E+21) is not offered for sending.
const SHORTENED = /^\d+E\d+$/i;
const link = 'text-blue-700 hover:underline dark:text-blue-300';

function SheetForm({ org, data, sheet, onDone }: { org: string; data: WarehouseOrders; sheet: OrderSheet | null; onDone: (message: string) => void }) {
  const free = data.warehouses.filter((w) => !data.sheets.some((s) => s.warehouseId === w.id));
  const [warehouseId, setWarehouseId] = useState(sheet?.warehouseId ?? '');
  const [url, setUrl] = useState(sheet ? sheetUrl(sheet.spreadsheetId) : '');
  const [checked, setChecked] = useState<CheckedSheet | null>(null);
  const [tab, setTab] = useState(sheet?.tab ?? '');
  const [mode, setMode] = useState<SheetMode>(sheet?.mode ?? 'test');
  const [auto, setAuto] = useState(sheet?.autoTracking ?? false);
  const action = useAction();
  const check = async () => {
    const found = await action.run(() => warehouseOrdersApi.check(org, url));
    setChecked(found ?? null);
    if (found) setTab((cur) => (found.tabs.some((t) => t.title === cur && t.missing) ? cur : found.tabs.find((t) => t.missing?.length === 0)?.title ?? ''));
  };
  const save = async () => {
    const saved = await action.run(() => warehouseOrdersApi.save(org, { warehouseId, link: url, tab, mode, autoTracking: auto }));
    if (saved) onDone('The sheet is saved.');
  };
  const usable = checked?.tabs.filter((t) => t.missing) ?? [];
  const missing = usable.find((t) => t.title === tab)?.missing ?? [];
  const name = data.warehouses.find((w) => w.id === warehouseId)?.name;
  return (
    <div className="space-y-4 rounded-lg border border-slate-200 p-4 dark:border-slate-700">
      {!sheet && (
        <label className="block text-sm font-medium">Warehouse
          <select className={field} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
            <option value="">Choose…</option>
            {free.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}
          </select>
        </label>
      )}
      <div>
        <label className="block text-sm font-medium">Link of the Google Sheet
          <input className={field} type="url" value={url} onChange={(e) => { setUrl(e.target.value); setChecked(null); }} placeholder="https://docs.google.com/spreadsheets/d/…" />
        </label>
        <p className="mt-1 text-xs text-slate-500">
          It has to be a real Google Sheet: for an Excel file choose File → Save as Google Sheets first.
          {data.shareWith ? <> Share it with <strong className="select-all break-all">{data.shareWith}</strong> as Editor.</> : ' The Google service account is not set up on the server yet.'}
        </p>
        <button type="button" className={`${btn} mt-2`} disabled={!url.trim() || action.busy} onClick={() => void check()}>Check the sheet</button>
      </div>
      {checked && (
        <div className="space-y-2 text-sm">
          <p><strong>{checked.title}</strong>{checked.canEdit ? '' : ': Omni may only read it, which is enough for a test run'}</p>
          {usable.length ? (
            <label className="block font-medium">Tab with the orders
              <select className={field} value={tab} onChange={(e) => setTab(e.target.value)}>
                <option value="">Choose…</option>
                {usable.map((t) => <option key={t.title} value={t.title}>{t.title}</option>)}
              </select>
            </label>
          ) : <p className="text-amber-800 dark:text-amber-300">No tab has the headings Order ID and SKU. Add an order tab with the headings Order ID, SKU, Customer Details, Tracking and Carrier.</p>}
          {missing.length > 0 && <p className="text-amber-800 dark:text-amber-300">This tab has no heading for: {missing.join(', ')}.</p>}
        </div>
      )}
      {(checked || sheet) && (
        <>
          <div className="space-y-1">
            <Choice label="What Omni does with this sheet" value={mode} options={MODES} onChange={setMode} />
            <p className="text-sm text-slate-600 dark:text-slate-300">{MODE_TEXT[mode]}</p>
          </div>
          {mode === 'on' && (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              <span><span className="font-medium">Send tracking to eBay without asking.</span> <span className="text-slate-600 dark:text-slate-300">Only for numbers without any doubt, in your name. Leave this off until the confirmed numbers have proved reliable.</span></span>
            </label>
          )}
          {mode === 'on' && name && <p className="text-sm">From now on, name, address and phone of buyers whose item is in <strong>{name}</strong> are written to this sheet. Everyone who can open the sheet can read them.</p>}
        </>
      )}
      <Notice error={action.error} />
      <div className="flex flex-wrap gap-2">
        <PrimaryButton disabled={action.busy || !warehouseId || !tab || (mode !== 'off' && (!checked || missing.length > 0))} onClick={() => void save()}>Save</PrimaryButton>
        <button type="button" className={btn} onClick={() => onDone('')}>Cancel</button>
        {mode !== 'off' && !checked && <span className="self-center text-xs text-slate-500">Check the sheet before saving.</span>}
      </div>
    </div>
  );
}

function Sheets({ org, data, onChanged }: { org: string; data: WarehouseOrders; onChanged: () => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const active = data.sheets.filter((s) => s.mode !== 'off');
  const setUp = data.maySetUp && data.may.ship;
  const done = (text: string) => { setEditing(null); setMessage(text); if (text) onChanged(); };
  return (
    <details className={`${card} text-sm`} open={!data.sheets.length || undefined}>
      <summary className="cursor-pointer font-medium">Sheets: {active.map((s) => `${s.name}${s.mode === 'test' ? ' (test run)' : ''}`).join(', ') || 'off for every warehouse'}</summary>
      <div className="mt-3 space-y-3">
        <p className="text-slate-600 dark:text-slate-300">Omni looks up in which warehouse an item is, adds the order to the order tab of that warehouse, and reads the tracking number back. Orders for a warehouse without a sheet here are not shown on this page.</p>
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {data.sheets.map((s) => (
            <li key={s.warehouseId} className="space-y-2 py-2">
              <div className="flex flex-wrap items-center gap-3">
                <span className="min-w-40 font-medium">{s.name}</span>
                <Badge tone={s.mode === 'on' ? 'green' : s.mode === 'test' ? 'violet' : 'slate'}>{MODES.find(([m]) => m === s.mode)?.[1]}</Badge>
                <a className={link} href={sheetUrl(s.spreadsheetId)} target="_blank" rel="noreferrer">{s.title ?? 'Open the sheet'}, tab {s.tab}</a>
                {s.autoTracking && s.mode === 'on' && <Badge tone="blue">Tracking goes to eBay by itself</Badge>}
                {s.startedAt && <span className="text-xs text-slate-500">for orders since {fmtDate(s.startedAt)}{s.updatedByName ? `, set by ${s.updatedByName}` : ''}{s.readAt ? ` · last read ${fmtDate(s.readAt)}` : ''}</span>}
                {setUp && editing !== s.warehouseId && <button type="button" className={`${btn} ml-auto`} onClick={() => { setMessage(''); setEditing(s.warehouseId); }}>Change</button>}
              </div>
              {editing === s.warehouseId && <SheetForm org={org} data={data} sheet={s} onDone={done} />}
            </li>
          ))}
        </ul>
        {editing === 'new' ? <SheetForm org={org} data={data} sheet={null} onDone={done} />
          : setUp ? data.sheets.length < data.warehouses.length && <button type="button" className={btn} onClick={() => { setMessage(''); setEditing('new'); }}>Connect a sheet</button>
            : <p className="text-xs text-slate-500">Your account may not connect sheets. This needs the right to manage warehouses.</p>}
        <Notice message={message} />
      </div>
    </details>
  );
}

/** What the warehouse has not been told yet, as a text to paste into its chat. */
function Tell({ org, sheet, lines, onDone }: { org: string; sheet: OrderSheet; lines: WarehouseLine[]; onDone: () => void }) {
  const action = useAction();
  const [copied, setCopied] = useState(false);
  const open = lines.filter((l) => l.warehouseId === sheet.warehouseId && !l.toldAt);
  const fresh = open.filter((l) => l.status === 'on_sheet' && l.addedBy === 'omni');
  const stop = open.filter((l) => l.status === 'stop');
  if (!fresh.length && !stop.length) return null;
  const text = warehouseText(sheet, fresh, stop);
  const copy = async () => { await navigator.clipboard.writeText(text); setCopied(true); };
  return (
    <details className={`${card} text-sm`}>
      <summary className="cursor-pointer font-medium">Tell {sheet.name}: {[fresh.length && `${fresh.length} new`, stop.length && `${stop.length} not to send`].filter(Boolean).join(', ')}</summary>
      <div className="mt-3 space-y-2">
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 font-sans text-sm dark:bg-slate-950">{text}</pre>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} onClick={() => void action.run(copy)}>{copied ? 'Copied' : 'Copy the message'}</button>
        <button type="button" className={btn} disabled={action.busy} onClick={() => void action.run(() => warehouseOrdersApi.told(org, [...fresh, ...stop].map((l) => l.id))).then((ok) => ok && onDone())}>The warehouse knows</button>
        <span className="text-xs text-slate-500">Omni does not send this itself. It has no buyer names or addresses.</span>
      </div>
      <Notice error={action.error} />
      </div>
    </details>
  );
}

function Row({ line: l, warehouse, children }: { line: WarehouseLine; warehouse?: string; children?: ReactNode }) {
  const [label, tone] = LABEL[l.status];
  const late = l.shipBy && !['sent', 'closed'].includes(l.status) && new Date(l.shipBy) < new Date();
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link className={`font-semibold ${link}`} to={`/fashion/store-workspace?${new URLSearchParams({ store: l.storeId, view: 'orders', orders: 'all', q: l.orderNumber })}`}>{l.orderNumber}</Link>
        <Badge>{l.storeName}</Badge>
        <Badge tone={tone}>{label}</Badge>
        {warehouse && <Badge tone="slate">{warehouse}{l.sheetRow ? `, row ${l.sheetRow}` : ''}</Badge>}
        {l.addedBy === 'hand' && <span className="text-xs text-slate-500">typed by the team</span>}
        <span className="text-xs text-slate-500">ordered {fmtDay(l.orderedAt)}</span>
        {l.shipBy && !['sent', 'closed'].includes(l.status) && <span className={`text-xs ${late ? 'font-medium text-red-700 dark:text-red-300' : 'text-slate-500'}`}>send by {fmtDay(l.shipBy)}</span>}
      </div>
      <p className="break-words text-sm">
        {l.itemId ? <a className={link} href={`https://www.ebay.com/itm/${l.itemId}`} target="_blank" rel="noreferrer">{l.title}</a> : l.title}
        <span className="text-slate-500"> · {l.sku ?? 'no SKU'}{l.box ? ` · ${l.box.replace(/BOX-/g, 'Box ')}` : ''}{l.quantity > 1 ? ` · ${l.quantity} pieces` : ''}</span>
      </p>
      {l.reason && <p className={`text-sm ${l.status === 'closed' ? 'text-slate-500' : 'text-amber-800 dark:text-amber-300'}`}>{l.reason}</p>}
      {children}
    </div>
  );
}

function Choose({ org, line, sheets, onDone }: { org: string; line: WarehouseLine; sheets: OrderSheet[]; onDone: (m: string) => void }) {
  const action = useAction();
  const [warehouseId, setWarehouseId] = useState('');
  const go = async (to?: OrderSheet) => {
    if (await action.run(() => warehouseOrdersApi.choose(org, line.id, to?.warehouseId)))
      onDone(to ? `${line.orderNumber} goes to ${to.name}${to.mode === 'test' ? ' (test run, nothing is written)' : ' within a few minutes'}.` : `${line.orderNumber} is off the list.`);
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {line.status === 'choose' && (
          <>
            <select aria-label={`Warehouse for ${line.orderNumber}`} className={`${field} mt-0 sm:max-w-xs`} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">Which warehouse has it?</option>
              {sheets.map((s) => <option key={s.warehouseId} value={s.warehouseId}>{s.name}</option>)}
            </select>
            <PrimaryButton disabled={!warehouseId || action.busy} onClick={() => void go(sheets.find((s) => s.warehouseId === warehouseId))}>Add to its sheet</PrimaryButton>
          </>
        )}
        {(line.status !== 'stop' || line.channelStatus !== 'cancel_requested') && <button type="button" className={btn} disabled={action.busy} onClick={() => void go()}>I take care of it</button>}
      </div>
      <Notice error={action.error} />
    </div>
  );
}

function Parcel({ org, lines, warehouse, canSend, onDone }: { org: string; lines: WarehouseLine[]; warehouse?: string; canSend: boolean; onDone: (m: string) => void }) {
  const action = useAction();
  const [ship, setShip] = useState({ carrier: lines[0].carrier ?? '', tracking: SHORTENED.test(lines[0].trackingNumber ?? '') ? '' : lines[0].trackingNumber ?? '' });
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const chosen = lines.filter((l) => !off.has(l.id));
  const others = lines[0].linesInOrder - chosen.length;
  const send = async () => {
    const done = await action.run(() => warehouseOrdersApi.confirm(org, { lineIds: chosen.map((l) => l.id), carrier: ship.carrier.trim(), trackingNumber: ship.tracking.trim() }));
    if (done) onDone(`${lines[0].orderNumber}: ${done.result}`);
  };
  return (
    <li className={`${card} space-y-3`}>
      {lines.map((l) => (
        <div key={l.id} className="flex items-start gap-3">
          {lines.length > 1 && <input type="checkbox" className="mt-1" aria-label={`${l.sku ?? l.title} is in this parcel`} checked={!off.has(l.id)} onChange={() => setOff((cur) => { const next = new Set(cur); if (!next.delete(l.id)) next.add(l.id); return next; })} />}
          <Row line={l} warehouse={warehouse} />
        </div>
      ))}
      {canSend && (
        <>
          <CarrierFields carrier={ship.carrier} tracking={ship.tracking} onChange={setShip} />
          <div className="flex flex-wrap items-center gap-3">
            <PrimaryButton disabled={action.busy || !chosen.length || !ship.carrier.trim() || !ship.tracking.trim()} onClick={() => void send()}>{action.busy ? 'Sending…' : 'Confirm and send to eBay'}</PrimaryButton>
            <span className="text-xs text-slate-500">The order is marked as sent and the buyer sees the number.{others > 0 ? ` ${others} other item${others === 1 ? '' : 's'} of this order stay${others === 1 ? 's' : ''} open.` : ''}</span>
          </div>
        </>
      )}
      <Notice error={action.error} />
    </li>
  );
}

function Preview({ line }: { line: WarehouseLine }) {
  if (!line.preview) return null;
  const p = line.preview;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-slate-600 dark:text-slate-300">What Omni {line.status === 'test' ? 'would write' : 'writes'}</summary>
      <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[8rem_1fr]">
        {([['Date and store', p.label], ['Order', p.order], ['Item', p.item], ['SKU', p.sku], ['Box', p.box], ['Address', p.address]] as const).map(([k, v]) => <div key={k} className="contents"><dt className="text-slate-500">{k}</dt><dd className="whitespace-pre-line break-words">{v || '—'}</dd></div>)}
      </dl>
    </details>
  );
}

function Orders({ org }: { org: string }) {
  const [params, setParams] = useSearchParams();
  const { data, error, loading, reload } = useLoad((signal) => warehouseOrdersApi.page(org, signal), [org]);
  const [message, setMessage] = useState('');
  // The server looks at the sheets every two minutes.
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) reload(); }, 60_000);
    return () => clearInterval(timer);
  }, [reload]);
  if (!data) return error ? <Notice error={error} /> : <p role="status" className="text-sm">Loading…</p>;

  const count = (statuses: readonly LineStatus[]) => data.lines.filter((l) => statuses.includes(l.status)).length;
  const views = VIEWS.filter(([v, , s]) => v !== 'test' || count(s) > 0 || data.sheets.some((x) => x.mode === 'test'));
  const view = views.find(([v]) => v === params.get('view')) ?? views.find(([, , s]) => count(s) > 0) ?? views[0];
  const items = data.lines.filter((l) => view[2].includes(l.status));
  const active = data.sheets.filter((s) => s.mode !== 'off');
  const nameOf = (l: WarehouseLine) => data.warehouses.find((w) => w.id === l.warehouseId)?.name;
  const mine = (l: WarehouseLine) => data.may.ship && data.canEdit.includes(l.storeId);
  const done = (m: string) => { setMessage(m); reload(); };
  return (
    <div className="space-y-4">
      <Sheets org={org} data={data} onChanged={reload} />
      {data.sheets.filter((s) => s.error && s.mode !== 'off').map((s) => <p key={s.warehouseId} role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"><strong>{s.name}</strong>: {s.error}</p>)}
      {data.may.ship && active.filter((s) => s.mode === 'on').map((s) => <Tell key={s.warehouseId} org={org} sheet={s} lines={data.lines.filter(mine)} onDone={reload} />)}
      <div className="flex flex-wrap items-center gap-3">
        <div className="max-w-full overflow-x-auto"><Choice label="Which orders" value={view[0]} options={views.map(([v, text, s]) => [v, `${text}${v === 'done' ? '' : ` (${count(s)})`}`] as const)} onChange={(v) => { setMessage(''); setParams({ view: v }, { replace: true }); }} /></div>
        <button type="button" className={btn} disabled={loading} onClick={reload}><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Load again</button>
      </div>
      <Notice error={error} message={message} />
      {view[0] === 'test' && items.length > 0 && <p className="text-sm text-slate-600 dark:text-slate-300">Compare with what the team did: {items.filter((l) => l.sheetRow && !l.reason).length} of {items.length} orders are on the same sheet that Omni chose, {items.filter((l) => l.reason).length} on another one, {items.filter((l) => !l.sheetRow).length} not on a sheet yet.</p>}
      {!items.length ? (
        <Empty title={active.length ? 'Nothing here' : 'No sheet is switched on'}>{active.length ? view[0] === 'done' ? 'Finished orders stay here for 14 days.' : undefined : 'Nothing is written to any sheet, and no tracking goes to eBay from here.'}</Empty>
      ) : (
        <ul className="space-y-2" aria-busy={loading}>
          {view[0] === 'tracking'
            ? parcels(items).map((p) => <Parcel key={`${p[0].id}${p[0].trackingNumber}${p[0].carrier}`} org={org} lines={p} warehouse={nameOf(p[0])} canSend={p.every(mine)} onDone={done} />)
            : items.map((l) => (
              <li key={l.id} className={card}>
                <Row line={l} warehouse={nameOf(l)}>
                  {l.trackingNumber && l.status !== 'choose' && <p className="text-sm">{[l.carrier, l.trackingNumber].filter(Boolean).join(' ')}{l.sentAt ? ` · ${fmtDate(l.sentAt)}${l.sentBy ? ` by ${l.sentBy}` : ''}` : ''}</p>}
                  <Preview line={l} />
                  {view[0] === 'person' && mine(l) && <Choose org={org} line={l} sheets={active} onDone={done} />}
                </Row>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}

export default function StoreWarehouseOrdersPage() {
  // Before any child asks the API for anything.
  setWorkspace('fashion');
  const { activeOrganizationId: org } = useAuth();
  return (
    <main className="space-y-5 text-slate-900 dark:text-slate-100">
      <header>
        <h1 className="text-2xl font-bold">Warehouse orders</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">New orders go to the sheet of the warehouse that has the item. Its tracking numbers come back here and, once confirmed, go to eBay.</p>
      </header>
      {org ? <Orders org={org} /> : <Empty title="Your account has no workspace access" />}
    </main>
  );
}
