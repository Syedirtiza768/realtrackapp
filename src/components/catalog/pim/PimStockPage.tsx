import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { usePermissions } from '../../../hooks/usePermissions';
import { PrimaryButton } from '../../stock/stockUi';
import { SOURCES, pimRead, pimWrite, type LookupResult, type PimInquiry } from './pimApi';
import { PimInput, PimSelect, link, panel } from './pimUi';

function PimStockLookup({ org }: { org: string }) {
  const { has } = usePermissions();
  const [partNumber, setPartNumber] = useState('');
  const [vin, setVin] = useState('');
  const [result, setResult] = useState<LookupResult | null>(null);
  const [inquiries, setInquiries] = useState<PimInquiry[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<string | null>(null);
  const [inboxError, setInboxError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const rows = await pimRead<PimInquiry[]>('inquiries', org, {}, controller.signal);
        if (!controller.signal.aborted) {
          setInquiries(rows);
          setInboxError('');
        }
      } catch (err) {
        if (!controller.signal.aborted) setInboxError((err as Error).message);
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    return () => { window.clearInterval(timer); controller.abort(); };
  }, [org]);

  async function lookup(event?: FormEvent, inquiry?: PimInquiry) {
    event?.preventDefault();
    setBusy(true);
    setError('');
    setResult(null);
    setSelectedEvent(inquiry?.eventId ?? null);
    try {
      setResult(inquiry
        ? await pimRead<LookupResult>(`inquiries/${encodeURIComponent(inquiry.eventId)}/matches`, org)
        : await pimWrite<LookupResult>('lookup', org, 'POST', {
          organizationId: org, partNumber: partNumber.trim(), ...(vin.trim() ? { vin: vin.trim() } : {}),
        }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="space-y-4 text-slate-900 dark:text-slate-100">
      <h2 className="text-2xl font-bold">PIM Stock Lookup</h2>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-4">
          <form className={`${panel} grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end`} onSubmit={lookup}>
            <PimInput label="MPN or OE part number" required maxLength={120} value={partNumber} onChange={(e) => setPartNumber(e.target.value)} />
            <PimInput label="VIN (optional)" maxLength={17} pattern="[A-HJ-NPR-Za-hj-npr-z0-9]{17}" value={vin} onChange={(e) => setVin(e.target.value)} />
            <PrimaryButton disabled={busy || !partNumber.trim()} type="submit">{busy ? 'Checking…' : 'Check stock'}</PrimaryButton>
          </form>
          {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
          {result && <section className={`${panel} space-y-3`} aria-live="polite">
            <h3 className="font-semibold">{result.matches.length} matching parts</h3>
            {result.vehicle && <p className="text-sm">Catalog fitment for {result.vehicle.year} {result.vehicle.make} {result.vehicle.model}. Verify trim and engine before booking.</p>}
            {result.truncated && <p className="text-sm">Showing the first 100 matches. Add a VIN to narrow the results.</p>}
            {result.matches.map((item) => {
              const vendor = item.pimStockSource === 'new_vendor';
              const available = item.bins.reduce((sum, bin) => sum + bin.available, 0);
              const stockItemId = item.bins[0]?.itemId;
              return <article key={item.id} className="border-t border-slate-200 pt-3 dark:border-slate-700">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{item.title}</span>
                  <span className="rounded-full bg-slate-100 px-2 py-1 text-xs dark:bg-slate-800">{SOURCES[item.pimStockSource]}</span>
                  {available > 0
                    ? <span className="rounded-full bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-800">{available} in stock</span>
                    : vendor && Number(item.vendorReportedQuantity) > 0
                      ? <span className="rounded-full bg-amber-100 px-2 py-1 text-xs font-medium text-amber-900">{item.vendorReportedQuantity} vendor-reported</span>
                      : <span className="text-xs text-slate-500">No pickable stock confirmed</span>}
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm">
                  {item.sku && <span>SKU {item.sku}</span>}
                  {item.bins.map((bin, index) => <span key={index}>{bin.warehouse}{bin.bin ? ` / ${bin.bin}` : ''} ({bin.available})</span>)}
                  {(item.locations ?? []).map((loc, index) => (
                    <span key={`loc-${index}`} title={loc.warehouseName}>
                      Located {loc.warehouse}{loc.bin ? ` / ${loc.bin}` : ''}{loc.batchNo ? ` · batch ${loc.batchNo}` : ''}
                      {loc.sku.toUpperCase() !== item.sku?.toUpperCase() ? ` (label ${loc.sku})` : ''}
                    </span>
                  ))}
                  {stockItemId && has('stock.view') && <Link className={link} to={`/auto-parts/stock?tab=items&item=${stockItemId}`}>Open warehouse item</Link>}
                  {has('catalog.view') && <Link className={link} to={`/auto-parts/catalog/products/${item.id}`}>Open part</Link>}
                </div>
              </article>;
            })}
          </section>}
        </div>
        <section className={`${panel} self-start`}>
          <h3 className="font-semibold">Incoming inquiries</h3>
          {inboxError && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{inboxError}</p>}
          {!inboxError && !inquiries.length && <p className="mt-2 text-sm text-slate-500">No recent inquiries.</p>}
          <ul className="mt-2 max-h-[32rem] divide-y divide-slate-200 overflow-auto dark:divide-slate-700">
            {inquiries.map((inquiry) => <li key={inquiry.eventId}>
              <button type="button" className="w-full px-1 py-2 text-left text-sm hover:bg-slate-100 disabled:opacity-60 dark:hover:bg-slate-800"
                aria-pressed={selectedEvent === inquiry.eventId} disabled={busy} onClick={() => void lookup(undefined, inquiry)}>
                <span className="font-medium">{inquiry.partNumber}</span>
                {inquiry.vehicle && <span className="ml-2">{inquiry.vehicle.year} {inquiry.vehicle.make} {inquiry.vehicle.model}</span>}
                <span className="block text-xs text-slate-500">{new Date(inquiry.createdAt).toLocaleString()}</span>
              </button>
            </li>)}
          </ul>
        </section>
      </div>
    </main>
  );
}

export default function PimStockPage() {
  const { activeOrganizationId, organizations } = useAuth();
  const [params, setParams] = useSearchParams();
  const requested = params.get('organizationId');
  const current = organizations.find(({ organizationId }) => organizationId === requested)
    ?? organizations.find(({ organizationId }) => organizationId === activeOrganizationId)
    ?? organizations[0];
  if (!current) return <p>Your account has no workspace access.</p>;

  const options = Object.fromEntries(organizations.map(({ organizationId, name }) => [organizationId, name]));
  return <div className="space-y-4">
    <div className="max-w-sm">
      <PimSelect label="Stock workspace" blank="Use session workspace" options={options}
        value={current.organizationId} onChange={(organizationId) => setParams(organizationId ? { organizationId } : {})} />
    </div>
    <PimStockLookup org={current.organizationId} key={current.organizationId} />
  </div>;
}
