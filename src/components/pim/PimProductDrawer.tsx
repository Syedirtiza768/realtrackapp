import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { pimApi, pimFieldLabel, pimValuePreview, PIM_SOURCE_LABEL, type PimProductDetail } from '../../lib/pimApi';
import { toProxyUrl } from '../../lib/imageUrl';
import { ErrorState, LoadingPlaceholder } from '../ui/StatusBlock';
import { buttonClass, fmtDateTime, fmtInt, fmtPrice, ImpactBadge, IssueDetail, ScorePill, StatusBadge } from './pimShared';

const KIND_LABEL: Record<string, string> = {
  mpn: 'Part-number field',
  mpn_spec: 'Manufacturer Part Number',
  oem: 'OE/OEM',
  interchange: 'Interchange',
  superseded: 'Superseded',
  upc: 'UPC / EAN',
};

const fieldLabel = pimFieldLabel;

const yearSpan = (from: number, to: number) => (from === to ? String(from) : `${from}–${to}`);

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-slate-200 px-5 py-4 dark:border-slate-800">
      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function Fact({ label, value, note }: { label: string; value: React.ReactNode; note?: string | null }) {
  return (
    <div>
      <dt className="text-xs text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="text-sm text-slate-900 dark:text-slate-100">
        {value ?? <span className="text-slate-400">Not set</span>}
        {note ? <span className="ml-1 text-xs text-slate-500">({note})</span> : null}
      </dd>
    </div>
  );
}

export default function PimProductDrawer({
  id,
  canManage,
  onClose,
  onOpen,
  onChanged,
}: {
  id: string;
  canManage: boolean;
  onClose: () => void;
  onOpen: (id: string) => void;
  onChanged: () => void;
}) {
  const [product, setProduct] = useState<PimProductDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    try {
      setProduct(await pimApi.detail(id));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the product');
    }
  }, [id]);

  useEffect(() => {
    setProduct(null);
    setNotice(null);
    void load();
  }, [load]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const decide = async (suggestionId: string, action: 'apply' | 'reject') => {
    setBusy(suggestionId);
    try {
      if (action === 'apply') {
        const result = await pimApi.applySuggestions({ ids: [suggestionId] });
        setNotice(
          result.applied > 0
            ? 'Applied. Findings and the score update when the analysis that just started finishes.'
            : 'That suggestion was no longer pending. The list below is current.',
        );
      } else {
        await pimApi.rejectSuggestions({ ids: [suggestionId] });
      }
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the decision');
    } finally {
      setBusy(null);
    }
  };

  const pending = product?.suggestions.filter((s) => s.status === 'pending') ?? [];
  const numbersByKind = new Map<string, string[]>();
  for (const n of product?.partNumbers ?? []) {
    numbersByKind.set(n.kind, [...(numbersByKind.get(n.kind) ?? []), n.raw]);
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Product details">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-slate-900/40" onClick={onClose} />
      <aside className="relative h-full w-full max-w-2xl overflow-y-auto bg-white shadow-xl dark:bg-slate-950">
        <header className="sticky top-0 z-10 flex items-start gap-3 border-b border-slate-200 bg-white px-5 py-4 dark:border-slate-800 dark:bg-slate-950">
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">{product?.sku ?? 'Loading…'}</p>
            <h2 className="mt-0.5 text-base font-semibold text-slate-900 dark:text-slate-100">{product?.title ?? ''}</h2>
            {product ? (
              <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
                <StatusBadge status={product.ebayStatus} />
                <span className="text-slate-600 dark:text-slate-300">
                  Quality <ScorePill score={product.qualityScore} /> / 100
                </span>
                <span className="text-slate-600 dark:text-slate-300">
                  {product.sellingPrice ? `Selling ${fmtPrice(product.sellingPrice, product.sellingCurrency)} · Source ` : ''}
                  {fmtPrice(product.price, product.currency)} · {fmtInt(product.quantity)} in stock
                </span>
              </div>
            ) : null}
          </div>
          <button ref={closeRef} type="button" onClick={onClose} className={buttonClass} aria-label="Close product details">
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        {error ? <div className="p-5"><ErrorState message={error} onRetry={() => void load()} /></div> : null}
        {!product && !error ? <div className="p-5"><LoadingPlaceholder rows={5} /></div> : null}

        {product ? (
          <>
            {product.images.length > 0 ? (
              <div className="flex gap-2 overflow-x-auto px-5 py-4">
                {product.images.slice(0, 24).map((url) => (
                  <a key={url} href={url} target="_blank" rel="noreferrer" className="shrink-0">
                    <img src={toProxyUrl(url)} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-24 w-24 rounded-lg border border-slate-200 object-cover dark:border-slate-800" />
                  </a>
                ))}
              </div>
            ) : (
              <p className="px-5 py-4 text-sm text-red-700 dark:text-red-400">No photos.</p>
            )}

            <Section title={`Findings (${product.issues.length})`}>
              {product.issues.length === 0 ? (
                <p className="text-sm text-slate-500">Nothing found. This product is ready to list.</p>
              ) : (
                <ul className="space-y-3">
                  {product.issues.map((issue) => (
                    <li key={issue.code} className="text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-slate-900 dark:text-slate-100">{issue.label}</span>
                        <ImpactBadge rule={issue} />
                      </div>
                      {issue.detail ? <p className="mt-0.5 text-xs"><IssueDetail detail={issue.detail} /></p> : null}
                      <p className="mt-0.5 text-slate-600 dark:text-slate-300">{issue.fix}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            {product.suggestions.length > 0 ? (
              <Section title={`Enrichment suggestions (${pending.length} pending)`}>
                {notice ? <p className="mb-2 text-sm text-emerald-700 dark:text-emerald-400" role="status">{notice}</p> : null}
                <ul className="space-y-3">
                  {product.suggestions.map((s) => (
                    <li key={s.id} className="flex items-start gap-3 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="text-slate-900 dark:text-slate-100">
                          <span className="font-medium">{fieldLabel(s.field)}</span>
                          {s.currentValue ? <span className="text-slate-500"> {pimValuePreview(s.field, s.currentValue)} →</span> : null}{' '}
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">{pimValuePreview(s.field, s.suggestedValue)}</span>
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                          {s.basis} Confidence {Math.round(s.confidence * 100)}%.
                        </p>
                      </div>
                      {s.status === 'pending' && canManage ? (
                        <div className="flex shrink-0 gap-1.5">
                          <button type="button" className={buttonClass} disabled={busy === s.id} onClick={() => void decide(s.id, 'apply')}>
                            <Check size={14} aria-hidden="true" />
                            Apply
                          </button>
                          <button type="button" className={buttonClass} disabled={busy === s.id} onClick={() => void decide(s.id, 'reject')}>
                            Reject
                          </button>
                        </div>
                      ) : (
                        <span className="shrink-0 text-xs capitalize text-slate-500">{s.status}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}

            <Section title="Details">
              <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
                <Fact label="Brand" value={product.brand} note={product.enriched.brand ? 'enriched' : null} />
                <Fact label="Part number" value={product.mpn} note={product.enriched.mpn ? 'enriched' : null} />
                <Fact label="Category" value={product.categoryPath ? `${product.categoryPath} (${product.categoryId ?? 'no id'})` : product.categoryId} />
                <Fact label="Part type" value={product.partType} note={product.partTypeBasis === 'title' ? 'read from title' : null} />
                <Fact label="Vehicle" value={[product.yearFrom && product.yearTo && product.yearFrom !== product.yearTo ? `${product.yearFrom}-${product.yearTo}` : product.yearFrom, product.make].filter(Boolean).join(' ') || null} note="read from title" />
                <Fact label="Condition" value={product.condition} note={product.conditionBasis ? `from ${product.conditionBasis}` : null} />
                <Fact label="Placement" value={product.placement} />
                <Fact label="Country of origin" value={product.country} />
                <Fact label="Source" value={[product.source, product.enrichmentSource].filter(Boolean).join(' · ') || null} />
                <Fact label="Updated in source" value={fmtDateTime(product.sourceUpdatedAt)} />
                {product.vin ? <Fact label="Donor VIN" value={product.vin} /> : null}
                {product.donorId ? <Fact label="PartOut ID" value={product.donorId} /> : null}
              </dl>
            </Section>

            <Section title={`Item specifics (${product.specificsCount})`}>
              {product.specificsCount === 0 ? (
                <p className="text-sm text-red-700 dark:text-red-400">None.</p>
              ) : (
                <dl className="grid grid-cols-[minmax(0,14rem)_1fr] gap-x-4 gap-y-1.5 text-sm">
                  {Object.entries(product.specifics).map(([name, values]) => (
                    <div key={name} className="contents">
                      <dt className="text-slate-500 dark:text-slate-400">
                        {name}
                        {product.enriched[`specifics.${name}`] ? <span className="ml-1 text-xs">(enriched)</span> : null}
                      </dt>
                      <dd className="break-words text-slate-900 dark:text-slate-100">{values.join(', ')}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </Section>

            {numbersByKind.size > 0 ? (
              <Section title="Part numbers">
                <dl className="grid grid-cols-[minmax(0,14rem)_1fr] gap-x-4 gap-y-1.5 text-sm">
                  {[...numbersByKind.entries()].map(([kind, numbers]) => (
                    <div key={kind} className="contents">
                      <dt className="text-slate-500 dark:text-slate-400">{KIND_LABEL[kind] ?? kind}</dt>
                      <dd className="break-words text-slate-900 dark:text-slate-100">{numbers.join(', ')}</dd>
                    </div>
                  ))}
                </dl>
              </Section>
            ) : null}

            <Section title={`Vehicle fitment (${fmtInt(product.fitmentCount)}${product.fitmentCount > product.fitments.length ? `, first ${product.fitments.length} shown` : ''})`}>
              {product.fitments.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  None. Omni Core has no fitment for this SKU, nor for another SKU with the same part number and brand.
                </p>
              ) : (
                <div className="max-h-80 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500 dark:bg-slate-900 dark:text-slate-400">
                      <tr>
                        <th className="px-3 py-1.5 font-medium">Years</th>
                        <th className="px-3 py-1.5 font-medium">Make</th>
                        <th className="px-3 py-1.5 font-medium">Model</th>
                        <th className="px-3 py-1.5 font-medium">Trim / engine</th>
                        <th className="px-3 py-1.5 font-medium">From</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {product.fitments.map((f, i) => (
                        <tr key={i}>
                          <td className="whitespace-nowrap px-3 py-1.5 tabular-nums">{yearSpan(f.yearFrom, f.yearTo)}</td>
                          <td className="px-3 py-1.5">{f.make}</td>
                          <td className="px-3 py-1.5">{f.model}</td>
                          <td className="px-3 py-1.5 text-slate-600 dark:text-slate-300">{[f.trim, f.engine].filter(Boolean).join(' · ') || '-'}</td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-xs text-slate-500">{PIM_SOURCE_LABEL[f.source] ?? f.source}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>

            <Section title="In Omni Core">
              {product.sources.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400">This SKU is not in the catalogue, the eBay listings or the listing records.</p>
              ) : (
                <ul className="space-y-1.5 text-sm">
                  {product.sources.map((s) => (
                    <li key={s.source} className="text-slate-700 dark:text-slate-200">
                      <span className="font-medium">{PIM_SOURCE_LABEL[s.source] ?? s.source}</span>
                      <span className="text-slate-500 dark:text-slate-400">
                        {s.source === 'listing'
                          ? ` · ${fmtInt(s.listings)} listing${s.listings === 1 ? '' : 's'}, ${fmtInt(s.liveListings)} live${s.marketplace ? `, best on ${s.marketplace}` : ''}`
                          : ''}
                        {s.condition ? ` · ${s.condition}` : ''}
                        {` · ${fmtInt(s.imageCount)} photos · ${fmtInt(s.specificsCount)} specifics`}
                        {s.fitmentCount ? ` · ${fmtInt(s.fitmentCount)} fitment rows` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title="Description">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {product.descriptionKind === 'empty'
                  ? 'The product has no description.'
                  : product.descriptionKind === 'html'
                    ? `${fmtInt(product.descriptionLength)} characters of HTML in the export; ${fmtInt(product.descriptionSpecificLength)} are about this part. Store template text is left out.`
                    : 'Plain text description.'}
              </p>
              {product.descriptionText ? (
                <p className="mt-2 whitespace-pre-line text-sm text-slate-800 dark:text-slate-200">{product.descriptionText}</p>
              ) : null}
            </Section>

            {product.samePartOtherSkus.length > 0 ? (
              <Section title={`Same part number on other SKUs (${product.samePartOtherSkus.length})`}>
                <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
                  {product.samePartOtherSkus.map((other) => (
                    <li key={other.id} className="flex items-center gap-3 py-2">
                      <button type="button" onClick={() => onOpen(other.id)} className="min-w-0 flex-1 text-left">
                        <span className="block truncate font-medium text-slate-900 underline-offset-2 hover:underline dark:text-slate-100">{other.title}</span>
                        <span className="block truncate text-xs text-slate-500">{other.sku} · {other.source}</span>
                      </button>
                      <span className="shrink-0 tabular-nums">{fmtPrice(other.price, other.currency)}</span>
                      <span className="w-12 shrink-0 text-right tabular-nums text-slate-500">×{other.quantity}</span>
                      <StatusBadge status={other.ebayStatus} short />
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}
          </>
        ) : null}
      </aside>
    </div>
  );
}
