import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { usePermissions } from '../../hooks/usePermissions';
import {
  Badge, Drawer, Empty, Notice, PrimaryButton, Stat, Thumb, btn, card, field, fmtDate, fmtDay, fmtMoney, td, th, useAction, useLoad,
} from '../stock/stockUi';
import {
  CLAIM_LABEL, LISTING_LABEL, LISTING_TONE, virtualStoreApi,
  type Claim, type ClaimPage, type PublishableStore,
} from './virtualStoreApi';

/**
 * My Store: PIM units the signed-in person holds, split across the eBay stores
 * assigned to them. Managers also see the team and everyone's items.
 * Business rules: docs/product/virtual-stores.md
 */

type Tab = 'mine' | 'team' | 'all';
type Panel =
  | { kind: 'publish'; claim: Claim }
  | { kind: 'quantity'; claim: Claim }
  | { kind: 'release'; claim: Claim }
  | { kind: 'reassign'; claim: Claim }
  | { kind: 'history'; claim: Claim };

const MAX_PER_STORE = 10;

function openListings(claim: Claim) {
  return claim.listings.filter((l) => l.status === 'pending' || l.status === 'live');
}

function PublishPanel({ org, claim, stores, onDone }: { org: string; claim: Claim; stores: PublishableStore[]; onDone: () => void }) {
  const open = openListings(claim);
  const [rows, setRows] = useState<Record<string, { on: boolean; qty: string; price: string }>>(() =>
    Object.fromEntries(stores.map((s) => {
      const current = open.find((l) => l.storeId === s.storeId);
      return [s.storeId, { on: false, qty: String(current?.qtyListed ?? 1), price: '' }];
    })));
  const { busy, error, message, run, setError } = useAction();
  const chosen = stores.filter((s) => rows[s.storeId]?.on);
  const untouched = open.filter((l) => !rows[l.storeId]?.on).reduce((n, l) => n + l.qtyListed, 0);
  const planned = untouched + chosen.reduce((n, s) => n + (Number(rows[s.storeId].qty) || 0), 0);
  const set = (id: string, patch: Partial<{ on: boolean; qty: string; price: string }>) =>
    setRows((cur) => ({ ...cur, [id]: { ...cur[id], ...patch } }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!chosen.length) return setError('Choose at least one store.');
    if (planned > claim.qtyClaimed) return setError(`That lists ${planned} units but you hold ${claim.qtyClaimed}.`);
    const targets = chosen.map((s) => ({
      storeId: s.storeId,
      qty: Number(rows[s.storeId].qty),
      ...(rows[s.storeId].price ? { price: Number(rows[s.storeId].price) } : {}),
    }));
    await run(() => virtualStoreApi.publish(org, claim.id, targets), (r) => {
      const failed = r.listings.filter((l) => l.status === 'failed');
      return failed.length
        ? `Publishing started; ${failed.length} store${failed.length === 1 ? '' : 's'} failed checks: ${failed.map((f) => f.error).join('; ')}`
        : 'Publishing started. Status updates on this page.';
    });
    // Failed stores are recorded too, so refresh either way.
    onDone();
  }

  if (!stores.length)
    return <Empty title="No stores assigned to you">Ask a manager to assign an eBay store to you in Settings → Store access.</Empty>;

  return <form className="space-y-4" onSubmit={submit}>
    <p className="text-sm text-slate-600 dark:text-slate-300">
      You hold <strong>{claim.qtyClaimed}</strong> unit{claim.qtyClaimed === 1 ? '' : 's'}. The quantities across all stores can add up to that, at most {MAX_PER_STORE} per store.
      A store you already list on is updated to the new quantity.
    </p>
    <div className="space-y-2">
      {stores.map((s) => {
        const row = rows[s.storeId];
        const current = open.find((l) => l.storeId === s.storeId);
        return <div key={s.storeId} className={`${card} grid items-end gap-3 sm:grid-cols-[1fr_6rem_7rem]`}>
          <label className="flex items-start gap-2 text-sm font-medium">
            <input type="checkbox" className="mt-1" aria-label={`List on ${s.storeName}`} checked={row.on} onChange={(e) => set(s.storeId, { on: e.target.checked })} />
            <span>{s.storeName}
              <span className="block text-xs font-normal text-slate-500">{s.marketplaceId}{current ? ` · now ${LISTING_LABEL[current.status].toLowerCase()} with ${current.qtyListed}` : ''}</span>
            </span>
          </label>
          <label className="text-xs font-medium">Units
            <input className={field} type="number" min={1} max={MAX_PER_STORE} step={1} disabled={!row.on}
              value={row.qty} onChange={(e) => set(s.storeId, { qty: e.target.value })} />
          </label>
          <label className="text-xs font-medium">Price (optional)
            <input className={field} type="number" min="0.01" step="0.01" disabled={!row.on} placeholder={claim.price ?? ''}
              value={row.price} onChange={(e) => set(s.storeId, { price: e.target.value })} />
          </label>
        </div>;
      })}
    </div>
    <p className={`text-sm ${planned > claim.qtyClaimed ? 'text-red-600 dark:text-red-400' : 'text-slate-600 dark:text-slate-300'}`}>
      Listed after this: {planned} of {claim.qtyClaimed}
    </p>
    <Notice error={error} message={message} />
    <PrimaryButton type="submit" disabled={busy || !chosen.length}>{busy ? 'Publishing…' : 'Publish'}</PrimaryButton>
  </form>;
}

function QuantityPanel({ org, claim, onDone }: { org: string; claim: Claim; onDone: () => void }) {
  const listed = openListings(claim).reduce((n, l) => n + l.qtyListed, 0);
  const [qty, setQty] = useState(String(claim.qtyClaimed));
  const { busy, error, message, run } = useAction();
  async function submit(event: FormEvent) {
    event.preventDefault();
    const out = await run(() => virtualStoreApi.setQuantity(org, claim.id, Number(qty)), 'Quantity saved.');
    if (out) onDone();
  }
  return <form className="space-y-3" onSubmit={submit}>
    <p className="text-sm text-slate-600 dark:text-slate-300">{listed} unit{listed === 1 ? ' is' : 's are'} listed on eBay, so you can go down to {listed}. Setting 0 gives every unit back to PIM.</p>
    <label className="block text-sm font-medium">Units to hold
      <input className={field} type="number" min={listed} step={1} value={qty} onChange={(e) => setQty(e.target.value)} />
    </label>
    <Notice error={error} message={message} />
    <PrimaryButton type="submit" disabled={busy}>Save</PrimaryButton>
  </form>;
}

function ReleasePanel({ org, claim, mine, onDone }: { org: string; claim: Claim; mine: boolean; onDone: () => void }) {
  const open = openListings(claim);
  const [confirm, setConfirm] = useState(false);
  const { busy, error, message, run } = useAction();
  async function submit() {
    const out = await run(() => virtualStoreApi.release(org, claim.id, open.length > 0), 'Released to PIM.');
    if (out) onDone();
  }
  return <div className="space-y-3 text-sm">
    <p>{claim.qtyClaimed} unit{claim.qtyClaimed === 1 ? '' : 's'} of {claim.sku ?? claim.title} go back to PIM for anyone to pick{mine ? '' : `, and ${claim.userName} is told`}.</p>
    {open.length > 0 && <>
      <p className="font-medium text-amber-700 dark:text-amber-300">These eBay listings will be ended first:</p>
      <ul className="list-inside list-disc">{open.map((l) => <li key={l.id}>{l.storeName}: {l.qtyListed} unit{l.qtyListed === 1 ? '' : 's'}</li>)}</ul>
      <label className="flex items-center gap-2"><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />End these listings on eBay</label>
    </>}
    <Notice error={error} message={message} />
    <PrimaryButton disabled={busy || (open.length > 0 && !confirm)} onClick={submit}>{busy ? 'Releasing…' : 'Release'}</PrimaryButton>
  </div>;
}

function ReassignPanel({ org, claim, onDone }: { org: string; claim: Claim; onDone: () => void }) {
  const people = useLoad((signal) => virtualStoreApi.people(org, signal), [org]);
  const [to, setTo] = useState('');
  const { busy, error, message, run } = useAction();
  async function submit(event: FormEvent) {
    event.preventDefault();
    const out = await run(() => virtualStoreApi.reassign(org, claim.id, to), (r) =>
      r.storesWithoutAccess.length
        ? `Moved. The new holder is not assigned to ${r.storesWithoutAccess.length} store(s) this item is listed on; assign the store or end those listings.`
        : 'Moved.');
    if (out) onDone();
  }
  return <form className="space-y-3" onSubmit={submit}>
    <p className="text-sm">Move {claim.qtyClaimed} unit(s) and their eBay listings from {claim.userName} to:</p>
    <Notice error={people.error} />
    <select className={field} value={to} onChange={(e) => setTo(e.target.value)} required>
      <option value="">Choose a person</option>
      {(people.data ?? []).filter((p) => p.id !== claim.userId).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.email})</option>)}
    </select>
    <Notice error={error} message={message} />
    <PrimaryButton type="submit" disabled={busy || !to}>Move</PrimaryButton>
  </form>;
}

const ACTION_LABEL: Record<string, string> = {
  claim: 'Added to store', claim_add: 'Added more units', quantity: 'Changed quantity', release: 'Released', expire: 'Expired',
  reassign: 'Moved to another person', publish: 'Published', end_listing: 'Ended a listing', sale: 'Sold', stock_reduced: 'PIM stock went down',
};

function HistoryPanel({ org, claim }: { org: string; claim: Claim }) {
  const history = useLoad((signal) => virtualStoreApi.history(org, claim.id, signal), [org, claim.id]);
  if (history.loading) return <p role="status" className="text-sm">Loading history…</p>;
  return <div className="space-y-2">
    <Notice error={history.error} />
    {(history.data ?? []).map((e) => <div key={e.id} className="border-b border-slate-200 pb-2 text-sm dark:border-slate-800">
      <div className="font-medium">{ACTION_LABEL[e.action] ?? e.action}</div>
      <div className="text-xs text-slate-500">{fmtDate(e.createdAt)}{e.actor ? ` · ${e.actor}` : ''}</div>
      {Object.keys(e.detail ?? {}).length > 0 && <pre className="mt-1 whitespace-pre-wrap text-xs text-slate-600 dark:text-slate-400">{JSON.stringify(e.detail, null, 1)}</pre>}
    </div>)}
  </div>;
}

function ClaimsTable({ org, page, mineOnly, userId, onPanel, onChanged }: {
  org: string;
  page: ClaimPage;
  mineOnly: boolean;
  userId: string | undefined;
  onPanel: (p: Panel) => void;
  onChanged: () => void;
}) {
  const { has } = usePermissions();
  const canManage = has('virtual_store.manage');
  const ending = useAction();
  async function end(listingId: string) {
    if (!window.confirm('End this listing on eBay? Its units stay in the store.')) return;
    const out = await ending.run(() => virtualStoreApi.endListing(org, listingId), 'Listing ended.');
    if (out) onChanged();
  }
  if (!page.items.length) return <Empty title={mineOnly ? 'Your store is empty' : 'No items'}>
    {mineOnly && <>Pick stock from <Link className="text-blue-700 underline dark:text-blue-300" to="/auto-parts/catalog/pim">Product data › Review &amp; stock</Link> with “Add to my store”.</>}
  </Empty>;
  return <div className="space-y-2">
    <Notice error={ending.error} message={ending.message} />
    <div className="overflow-x-auto">
      <table className="w-full min-w-[60rem]">
        <thead><tr>
          <th className={th}>Part</th>
          {!mineOnly && <th className={th}>Held by</th>}
          <th className={th}>Units</th>
          <th className={th}>eBay stores</th>
          <th className={th}>Status</th>
          <th className={th} />
        </tr></thead>
        <tbody>{page.items.map((c) => {
          const mine = c.userId === userId;
          const active = c.status === 'active';
          const listed = openListings(c).reduce((n, l) => n + l.qtyListed, 0);
          return <tr key={c.id} className="border-t border-slate-200 dark:border-slate-800">
            <td className={td}>
              <div className="flex gap-2">
                <Thumb src={c.imageUrl} alt="" />
                <div className="min-w-0">
                  <Link className="font-medium text-blue-700 hover:underline dark:text-blue-300" to={`/auto-parts/catalog/products/${c.catalogProductId}`}>{c.title}</Link>
                  <div className="text-xs text-slate-500">{c.sku} · {fmtMoney(c.price)}</div>
                </div>
              </div>
            </td>
            {!mineOnly && <td className={td}>{c.userName}</td>}
            <td className={td}>
              <div className="whitespace-nowrap"><strong>{c.qtyClaimed}</strong> held</div>
              <div className="whitespace-nowrap text-xs text-slate-500">{listed} listed · {c.qtySold} sold</div>
            </td>
            <td className={td}>
              {c.listings.length ? <ul className="space-y-1">{c.listings.map((l) => <li key={l.id} className="flex flex-wrap items-center gap-1.5">
                <Badge tone={LISTING_TONE[l.status]}>{LISTING_LABEL[l.status]}</Badge>
                <span>{l.storeName}</span>
                {(l.status === 'live' || l.status === 'pending') && <span className="text-xs text-slate-500">× {l.qtyListed}</span>}
                {l.listingUrl && l.status === 'live' && <a className="text-xs text-blue-700 underline dark:text-blue-300" href={l.listingUrl} target="_blank" rel="noreferrer">View</a>}
                {l.status === 'live' && active && (mine || canManage) && <button type="button" className="text-xs text-red-700 underline dark:text-red-300" onClick={() => end(l.id)}>End</button>}
                {l.lastError && <span className="block w-full text-xs text-red-700 dark:text-red-300">{l.lastError}</span>}
              </li>)}</ul> : <span className="text-sm text-slate-500">Not listed yet</span>}
            </td>
            <td className={td}>
              <Badge tone={active ? 'green' : c.status === 'sold_out' ? 'blue' : 'slate'}>{CLAIM_LABEL[c.status]}</Badge>
              {active && c.expiresAt && <div className="mt-1 text-xs text-amber-700 dark:text-amber-300">Returns to PIM {fmtDay(c.expiresAt)} unless listed</div>}
            </td>
            <td className={td}>
              <div className="flex flex-wrap justify-end gap-1.5">
                {active && (mine || canManage) && <>
                  <PrimaryButton onClick={() => onPanel({ kind: 'publish', claim: c })}>{listed ? 'Change listings' : 'Publish'}</PrimaryButton>
                  <button type="button" className={btn} onClick={() => onPanel({ kind: 'quantity', claim: c })}>Quantity</button>
                  <button type="button" className={btn} onClick={() => onPanel({ kind: 'release', claim: c })}>Release</button>
                </>}
                {active && canManage && !mine && <button type="button" className={btn} onClick={() => onPanel({ kind: 'reassign', claim: c })}>Move</button>}
                <button type="button" className={btn} onClick={() => onPanel({ kind: 'history', claim: c })}>History</button>
              </div>
            </td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </div>;
}

function Workspace({ org }: { org: string }) {
  const { user } = useAuth();
  const { has } = usePermissions();
  const canSeeAll = has('virtual_store.view_all');
  const [tab, setTab] = useState<Tab>('mine');
  const [filters, setFilters] = useState({ q: '', storeId: '', status: 'open', userId: '' });
  const [inputQ, setInputQ] = useState('');
  const [offset, setOffset] = useState(0);
  const [panel, setPanel] = useState<Panel | null>(null);

  const stores = useLoad((signal) => virtualStoreApi.stores(org, signal), [org]);
  const claims = useLoad((signal) => tab === 'team'
    ? Promise.resolve(null)
    : virtualStoreApi.claims(org, { scope: tab === 'all' ? 'all' : 'mine', ...filters, offset }, signal), [org, tab, filters, offset]);
  const team = useLoad((signal) => tab === 'team' ? virtualStoreApi.team(org, signal) : Promise.resolve(null), [org, tab]);

  // While something is publishing, refresh every 15 s so statuses settle on their own.
  const publishing = useMemo(() => claims.data?.items.some((c) => c.listings.some((l) => l.status === 'pending')) ?? false, [claims.data]);
  const { reload } = claims;
  useEffect(() => {
    if (!publishing) return;
    const timer = window.setInterval(reload, 15_000);
    return () => window.clearInterval(timer);
  }, [publishing, reload]);

  const setFilter = (patch: Partial<typeof filters>) => { setFilters((f) => ({ ...f, ...patch })); setOffset(0); };
  const close = () => setPanel(null);
  const done = () => { claims.reload(); };
  const totals = claims.data?.totals;

  return <div className="space-y-4">
    {canSeeAll && <nav aria-label="Store views" className="flex flex-wrap gap-2">
      {([['mine', 'My store'], ['team', 'Team'], ['all', 'All items']] as [Tab, string][]).map(([value, label]) =>
        <button key={value} type="button" className={btn} aria-pressed={tab === value}
          onClick={() => { setTab(value); setOffset(0); if (value !== 'all') setFilter({ userId: '' }); }}>{label}</button>)}
    </nav>}

    {tab === 'team' ? <section className={`${card} space-y-2`}>
      <Notice error={team.error} />
      {team.loading ? <p role="status" className="text-sm">Loading team…</p> : !team.data?.length
        ? <Empty title="Nobody has picked stock yet" />
        : <div className="overflow-x-auto"><table className="w-full min-w-[44rem]">
          <thead><tr>{['Person', 'Items', 'Units held', 'Listed', 'Sold', 'Expiring in 2 days', 'Value held', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody>{team.data.map((r) => <tr key={r.userId} className="border-t border-slate-200 dark:border-slate-800">
            <td className={td}>{r.userName}</td><td className={td}>{r.openItems}</td><td className={td}>{r.held}</td>
            <td className={td}>{r.listed}</td><td className={td}>{r.sold}</td>
            <td className={td}>{r.expiringSoon ? <Badge tone="amber">{r.expiringSoon}</Badge> : 0}</td>
            <td className={td}>{fmtMoney(r.heldValue)}</td>
            <td className={td}><button type="button" className={btn} onClick={() => { setTab('all'); setFilter({ userId: r.userId }); }}>View items</button></td>
          </tr>)}</tbody>
        </table></div>}
    </section> : <>
      {totals && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Items" value={totals.claims} />
        <Stat label="Units held" value={totals.held} />
        <Stat label="Units listed" value={totals.listed} hint={totals.held > totals.listed ? `${totals.held - totals.listed} not listed yet` : undefined} tone={totals.held > totals.listed ? 'warn' : undefined} />
        <Stat label="Units sold" value={totals.sold} />
        <Stat label="Value held" value={fmtMoney(totals.value)} />
      </div>}
      <section className={`${card} space-y-3`} aria-busy={claims.loading}>
        <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(e) => { e.preventDefault(); setFilter({ q: inputQ }); }}>
          <label className="block text-sm font-medium">Find a part
            <input className={field} value={inputQ} maxLength={120} onChange={(e) => setInputQ(e.target.value)} placeholder="SKU or title" />
          </label>
          <label className="block text-sm font-medium">eBay store
            <select className={field} value={filters.storeId} onChange={(e) => setFilter({ storeId: e.target.value })}>
              <option value="">All my stores</option>
              {(stores.data ?? []).map((s) => <option key={s.storeId} value={s.storeId}>{s.storeName}</option>)}
            </select>
          </label>
          <label className="block text-sm font-medium">Status
            <select className={field} value={filters.status} onChange={(e) => setFilter({ status: e.target.value })}>
              <option value="open">In store</option>
              <option value="sold_out">Sold out</option>
              <option value="released">Released</option>
              <option value="expired">Expired</option>
            </select>
          </label>
          <button type="submit" className={`${btn} self-end`}>Search</button>
        </form>
        {tab === 'all' && filters.userId && <p className="text-sm">Showing one person's items. <button type="button" className="text-blue-700 underline dark:text-blue-300" onClick={() => setFilter({ userId: '' })}>Show everyone</button></p>}
        <Notice error={claims.error || stores.error} />
        {claims.loading && !claims.data ? <p role="status" className="text-sm">Loading your store…</p> : claims.data && <>
          <ClaimsTable org={org} page={claims.data} mineOnly={tab === 'mine'} userId={user?.id}
            onPanel={setPanel} onChanged={done} />
          {claims.data.total > claims.data.pageSize && <div className="flex items-center gap-3">
            <button type="button" className={btn} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - claims.data!.pageSize))}>Previous</button>
            <span className="text-sm">Page {Math.floor(offset / claims.data.pageSize) + 1}</span>
            <button type="button" className={btn} disabled={offset + claims.data.pageSize >= claims.data.total} onClick={() => setOffset(offset + claims.data!.pageSize)}>Next</button>
          </div>}
        </>}
      </section>
    </>}

    {panel && <Drawer wide={panel.kind === 'publish'} onClose={close}
      title={{ publish: 'Publish to my stores', quantity: 'Change quantity', release: 'Release to PIM', reassign: 'Move to another person', history: 'History' }[panel.kind]}
      subtitle={[panel.claim.sku, panel.claim.title].filter(Boolean).join(' · ')}>
      {panel.kind === 'publish' && <PublishPanel org={org} claim={panel.claim} stores={stores.data ?? []} onDone={done} />}
      {panel.kind === 'quantity' && <QuantityPanel org={org} claim={panel.claim} onDone={() => { done(); close(); }} />}
      {panel.kind === 'release' && <ReleasePanel org={org} claim={panel.claim} mine={panel.claim.userId === user?.id} onDone={() => { done(); close(); }} />}
      {panel.kind === 'reassign' && <ReassignPanel org={org} claim={panel.claim} onDone={done} />}
      {panel.kind === 'history' && <HistoryPanel org={org} claim={panel.claim} />}
    </Drawer>}
  </div>;
}

export default function MyStorePage() {
  const { activeOrganizationId, organizations } = useAuth();
  const [params, setParams] = useSearchParams();
  const requested = params.get('organizationId') ?? '';
  const current = organizations.find((o) => o.organizationId === requested)
    ?? organizations.find((o) => o.organizationId === activeOrganizationId)
    ?? organizations[0];

  return <main className="space-y-4 text-slate-900 dark:text-slate-100">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="text-2xl font-bold">My Store</h2>
        <p className="text-sm text-slate-600 dark:text-slate-400">PIM stock you picked, ready to list on your eBay stores.</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {organizations.length > 1 && <label className="block text-sm font-medium">Workspace
          <select className={field} value={current?.organizationId ?? ''}
            onChange={(e) => setParams({ organizationId: e.target.value }, { replace: true })}>
            {organizations.map((o) => <option key={o.organizationId} value={o.organizationId}>{o.name}</option>)}
          </select>
        </label>}
        <Link className={btn} to="/auto-parts/catalog/pim">Pick from PIM</Link>
      </div>
    </header>
    {current ? <Workspace key={current.organizationId} org={current.organizationId} /> : <p>Your account has no workspace access.</p>}
  </main>;
}
