import { useCallback, useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { pimApi, pimFieldLabel, pimValuePreview, type PimSuggestion, type PimSuggestionRule } from '../../lib/pimApi';
import ConfirmDialog from '../ui/ConfirmDialog';
import { EmptyState, ErrorState, LoadingPlaceholder } from '../ui/StatusBlock';
import { buttonClass, Card, fmtInt, primaryButtonClass } from './pimShared';

const PAGE_SIZE = 50;

const fieldLabel = pimFieldLabel;

/**
 * Enrichment: values the analysis can fill from data already in the product
 * master. Nothing is written until someone applies it, per row or per rule.
 */
export default function PimEnrichmentTab({
  canManage,
  onChanged,
  analysisRunning,
}: {
  canManage: boolean;
  onChanged: () => void;
  analysisRunning: boolean;
}) {
  const [rules, setRules] = useState<PimSuggestionRule[] | null>(null);
  const [rule, setRule] = useState<string | null>(null);
  const [items, setItems] = useState<PimSuggestion[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ action: 'apply' | 'reject'; rule: PimSuggestionRule } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await pimApi.suggestions({ rule: rule ?? undefined, status: 'pending', page, pageSize: PAGE_SIZE });
      setRules(data.rules);
      setItems(rule ? data.items : []);
      setTotal(rule ? data.total : 0);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load suggestions');
    }
  }, [rule, page]);

  useEffect(() => {
    void load();
  }, [load]);

  // Suggestions are rebuilt by the analysis; reload when a run finishes.
  useEffect(() => {
    if (!analysisRunning) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysisRunning]);

  const decide = async (action: 'apply' | 'reject', body: { ids?: string[]; rule?: string }) => {
    setBusy(true);
    try {
      if (action === 'apply') {
        const result = await pimApi.applySuggestions(body);
        setNotice(
          `${fmtInt(result.applied)} value${result.applied === 1 ? '' : 's'} written. ` +
            (result.analysisStarted
              ? 'The analysis is re-running to update findings and scores.'
              : result.analysisQueued
                ? 'An analysis is already running; another one follows it to include these values.'
                : ''),
        );
      } else {
        const result = await pimApi.rejectSuggestions(body);
        setNotice(`${fmtInt(result.rejected)} suggestion${result.rejected === 1 ? '' : 's'} rejected. They will not be proposed again.`);
      }
      setConfirm(null);
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the decision');
    } finally {
      setBusy(false);
    }
  };

  if (error && !rules) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!rules) return <LoadingPlaceholder rows={4} />;

  const selected = rules.find((r) => r.rule === rule) ?? null;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const withWork = rules.filter((r) => (r.pending ?? 0) + (r.applied ?? 0) + (r.rejected ?? 0) > 0);

  return (
    <div className="space-y-5">
      <p className="max-w-3xl text-sm text-slate-600 dark:text-slate-300">
        Each rule proposes a value taken from data the product already has: an item specific, the title, or other
        products in the same category. No AI is involved and nothing is written until you apply it.
        {canManage ? '' : ' You can review suggestions; applying them needs the PIM manage permission.'}
      </p>
      {notice ? <p className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300" role="status">{notice}</p> : null}
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}

      {withWork.length === 0 ? (
        <EmptyState title="No suggestions" description="The last analysis found nothing it could fill in." />
      ) : (
        <Card title="Rules">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem] text-sm">
              <thead className="text-left text-xs text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-2 font-medium">Rule</th>
                  <th className="px-3 py-2 text-right font-medium">Pending</th>
                  <th className="px-3 py-2 text-right font-medium">Applied</th>
                  <th className="px-3 py-2 text-right font-medium">Confidence</th>
                  <th className="px-4 py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {withWork.map((r) => (
                  <tr key={r.rule} className={r.rule === rule ? 'bg-slate-50 dark:bg-slate-800/60' : ''}>
                    <td className="px-4 py-2.5">
                      <span className="block font-medium text-slate-900 dark:text-slate-100">{r.label}</span>
                      <span className="block max-w-xl text-xs text-slate-500 dark:text-slate-400">
                        Fills {fieldLabel(r.field)}. {r.basis}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{fmtInt(r.pending)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{fmtInt(r.applied)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{r.confidence ? `${Math.round(r.confidence * 100)}%` : '-'}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          className={buttonClass}
                          disabled={!r.pending}
                          onClick={() => {
                            setRule(r.rule === rule ? null : r.rule);
                            setPage(1);
                          }}
                        >
                          {r.rule === rule ? 'Hide' : 'Review'}
                        </button>
                        {canManage ? (
                          <button type="button" className={primaryButtonClass} disabled={!r.pending || busy} onClick={() => setConfirm({ action: 'apply', rule: r })}>
                            <Check size={14} aria-hidden="true" />
                            Apply all
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {selected ? (
        <Card
          title={`${selected.label}: ${fmtInt(total)} pending`}
          action={
            canManage && total > 0 ? (
              <button type="button" className={buttonClass} disabled={busy} onClick={() => setConfirm({ action: 'reject', rule: selected })}>
                Reject all
              </button>
            ) : null
          }
        >
          {items.length === 0 ? (
            <p className="p-4 text-sm text-slate-500">Nothing pending for this rule.</p>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((s) => (
                <li key={s.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-slate-900 dark:text-slate-100">{s.title}</p>
                    <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                      {s.sku}
                      {s.currentValue ? ` · now: ${pimValuePreview(s.field, s.currentValue)}` : ' · now empty'}
                    </p>
                  </div>
                  <span className="max-w-[20rem] shrink-0 truncate rounded bg-slate-100 px-2 py-1 dark:bg-slate-800" title={pimValuePreview(s.field, s.suggestedValue)}>
                    {s.field.startsWith('specifics.') ? `${s.field.slice(10)}: ` : ''}{pimValuePreview(s.field, s.suggestedValue)}
                  </span>
                  {canManage ? (
                    <div className="flex shrink-0 gap-1.5">
                      <button type="button" className={buttonClass} disabled={busy} onClick={() => void decide('apply', { ids: [s.id] })}>
                        Apply
                      </button>
                      <button type="button" className={buttonClass} disabled={busy} onClick={() => void decide('reject', { ids: [s.id] })}>
                        Reject
                      </button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {pages > 1 ? (
            <div className="flex items-center justify-between gap-3 border-t border-slate-200 px-4 py-3 text-sm dark:border-slate-800">
              <span className="text-slate-500">
                Page {fmtInt(page)} of {fmtInt(pages)}
              </span>
              <div className="flex gap-2">
                <button type="button" className={buttonClass} disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  Previous
                </button>
                <button type="button" className={buttonClass} disabled={page >= pages} onClick={() => setPage(page + 1)}>
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </Card>
      ) : null}

      <ConfirmDialog
        open={confirm !== null}
        title={
          confirm
            ? confirm.action === 'apply'
              ? `Apply ${fmtInt(confirm.rule.pending)} suggestions?`
              : `Reject ${fmtInt(confirm.rule.pending)} suggestions?`
            : ''
        }
        description={
          confirm ? (
            confirm.action === 'apply' ? (
              <>
                This writes {fieldLabel(confirm.rule.field)} on {fmtInt(confirm.rule.pending)} products in the product
                master. It does not change anything on eBay. Applied values are marked as enriched on each product.
              </>
            ) : (
              <>Rejected suggestions are not proposed again by later analysis runs.</>
            )
          ) : null
        }
        confirmLabel={confirm?.action === 'apply' ? 'Apply all' : 'Reject all'}
        tone={confirm?.action === 'reject' ? 'danger' : 'default'}
        busy={busy}
        onConfirm={() => confirm && void decide(confirm.action, { rule: confirm.rule.rule })}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}
