import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Bot, CheckCircle2, Loader2, ShieldAlert, XCircle } from 'lucide-react';
import {
  approveAiAction,
  cancelAiAction,
  getAiApproval,
  listAiApprovals,
  rejectAiAction,
  type AiAction,
  type AiApproval,
} from '../../lib/aiApprovalsApi';
import { ImportRows } from '../store-lists/StoreListFiles';

/**
 * /ai-approvals and /ai-approvals/:id — changes an AI assistant prepared
 * through the Omni Core MCP connector wait here until the signed-in user
 * approves or rejects them. The assistant itself can never approve.
 * Backend: backend/src/mcp/mcp-approvals.controller.ts.
 */
export default function AiApprovalsPage() {
  const { id } = useParams<{ id?: string }>();
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950">
      <div className="mx-auto max-w-4xl px-4 py-8">
        <button
          type="button"
          onClick={() => (window.history.length > 1 ? window.history.back() : window.location.assign('/auto-parts'))}
          className="mb-4 text-sm text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
        >
          ← Back to Omni Core
        </button>
        <header className="mb-6 flex items-center gap-3">
          <Bot className="h-7 w-7 text-blue-600" />
          <div>
            <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
              AI assistant approvals
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Changes your AI assistant prepared. Nothing happens until you approve it here.
            </p>
          </div>
        </header>
        {id ? <ApprovalDetail id={id} /> : <ApprovalList />}
      </div>
    </div>
  );
}

const STATUS_STYLE: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  approved: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200',
  rejected: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  expired: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  queued: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200',
  selecting: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200',
  running: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200',
  done: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200',
  failed: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
  cancelled: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
};

function Badge({ status }: { status: string }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[status] ?? ''}`}>
      {status}
    </span>
  );
}

const card =
  'rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900';

function DisabledNotice() {
  return (
    <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100">
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
      AI assistant changes are switched off on this server, so nothing can be approved right now.
    </div>
  );
}

function ApprovalList() {
  const [data, setData] = useState<Awaited<ReturnType<typeof listAiApprovals>> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listAiApprovals().then(setData, (e: Error) => setError(e.message));
  }, []);

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!data) return <Loader2 className="h-5 w-5 animate-spin text-slate-400" />;
  return (
    <div className="space-y-6">
      {!data.enabled && <DisabledNotice />}
      <section className={card}>
        <h2 className="mb-3 font-medium text-slate-900 dark:text-slate-100">Prepared changes</h2>
        {data.approvals.length === 0 ? (
          <p className="text-sm text-slate-500">Nothing prepared yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {data.approvals.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                <Link to={`/ai-approvals/${a.id}`} className="text-sm text-blue-600 hover:underline">
                  {a.title}
                </Link>
                <span className="flex items-center gap-2 text-xs text-slate-500">
                  {new Date(a.createdAt).toLocaleString()} <Badge status={a.status} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className={card}>
        <h2 className="mb-3 font-medium text-slate-900 dark:text-slate-100">Runs</h2>
        {data.actions.length === 0 ? (
          <p className="text-sm text-slate-500">No runs yet.</p>
        ) : (
          <div className="space-y-3">
            {data.actions.map((a) => (
              <ActionProgress key={a.actionId} action={a} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function ApprovalDetail({ id }: { id: string }) {
  const [approval, setApproval] = useState<AiApproval | null>(null);
  const [action, setAction] = useState<AiAction | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await getAiApproval(id);
      setApproval(res.approval);
      setAction(res.action);
      setEnabled(res.enabled);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Follow a running action.
  useEffect(() => {
    if (!action || !['queued', 'selecting', 'running'].includes(action.status)) return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [action, load]);

  const decide = async (approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await (approve ? approveAiAction(id, approval!.expiresAt) : rejectAiAction(id));
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    if (!action) return;
    setBusy(true);
    try {
      setAction(await cancelAiAction(action.actionId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!approval) {
    return error ? (
      <p className="text-sm text-red-600">{error}</p>
    ) : (
      <Loader2 className="h-5 w-5 animate-spin text-slate-400" />
    );
  }

  const summary = approval.summary ?? {};
  const warnings = Array.isArray(summary.warnings) ? (summary.warnings as string[]) : [];
  const sample = Array.isArray(summary.sample)
    ? (summary.sample as { id?: string; title?: string; sku?: string }[])
    : [];
  const itemChanges = Array.isArray(summary.itemChanges)
    ? (summary.itemChanges as { id: string; note?: string; changes: Record<string, string> }[])
    : [];
  const itemImages = Array.isArray(summary.itemImages)
    ? (summary.itemImages as {
        id: string;
        note?: string;
        position?: string;
        images: { preview: string; size: string; source: string }[];
      }[])
    : [];
  const itemFitment = Array.isArray(summary.itemFitment)
    ? (summary.itemFitment as {
        id: string;
        sku?: string;
        title?: string;
        mode: string;
        note?: string;
        counts: { proposed: number; valid: number; needsReview: number; rejected: number };
        liveListingsToRevise?: number;
        vehicles: string[];
        moreVehicles: number;
      }[])
    : [];
  const itemRevisions = Array.isArray(summary.itemRevisions)
    ? (summary.itemRevisions as {
        id: string;
        sku?: string;
        title?: string;
        liveListings: number;
        skippedListings?: number;
        stores: string[];
      }[])
    : [];
  const storeParts = Array.isArray(summary.storeParts)
    ? (summary.storeParts as { sku: string | null; title: string | null; price?: number | null; note?: string }[])
    : [];
  const storeImport = summary.storeImport as { organizationId: string; storeId: string; importId: string; allowLowPrices: boolean } | undefined;
  const details = Object.entries(summary).filter(
    ([k]) =>
      ![
        'warnings',
        'sample',
        'action',
        'itemChanges',
        'moreItems',
        'itemImages',
        'itemFitment',
        'itemRevisions',
        'storeParts',
        'storeImport',
      ].includes(k),
  );

  return (
    <div className="space-y-4">
      <Link to="/ai-approvals" className="text-sm text-blue-600 hover:underline">
        ← All approvals
      </Link>
      {!enabled && approval.status === 'pending' && <DisabledNotice />}
      <section className={card}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{approval.title}</h2>
            <p className="text-sm text-slate-500">
              {String(summary.action ?? approval.kind)} · prepared {new Date(approval.createdAt).toLocaleString()}
              {approval.client ? ` by ${approval.client}` : ''}
            </p>
          </div>
          <Badge status={approval.status} />
        </div>

        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-[12rem_1fr]">
          {details.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="font-medium text-slate-600 dark:text-slate-300">{k}</dt>
              <dd className="break-words text-slate-900 dark:text-slate-100">
                <Value value={v} />
              </dd>
            </div>
          ))}
        </dl>

        {sample.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">Sample items</h3>
            <ul className="text-sm text-slate-600 dark:text-slate-300">
              {sample.map((s) => (
                <li key={s.id}>
                  {s.title ?? s.id}
                  {s.sku ? <span className="text-slate-400"> · SKU {s.sku}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        )}

        {itemChanges.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-medium text-slate-700 dark:text-slate-200">
              Proposed values per item
              {Number(summary.moreItems) > 0 ? ` (first ${itemChanges.length}; ${String(summary.moreItems)} more)` : ''}
            </h3>
            <ul className="space-y-2">
              {itemChanges.map((item) => (
                <li key={item.id} className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
                  <div className="mb-1 font-mono text-slate-500">{item.id}</div>
                  {item.note && <div className="mb-1 italic text-slate-500">{item.note}</div>}
                  <dl className="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-0.5">
                    {Object.entries(item.changes).map(([field, value]) => (
                      <div key={field} className="contents">
                        <dt className="text-slate-600 dark:text-slate-300">{field}</dt>
                        <dd className="break-words text-slate-900 dark:text-slate-100">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>
          </div>
        )}

        {itemFitment.length > 0 && (
          <div className="mt-4 space-y-2">
            <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">Vehicle fitment per item</h3>
            {itemFitment.map((item) => (
              <div key={item.id} className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
                <div className="mb-1 text-slate-900 dark:text-slate-100">
                  {item.title ?? item.id}
                  {item.sku ? <span className="text-slate-400"> · SKU {item.sku}</span> : null}
                  <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {item.mode === 'replace' ? 'replaces current fitment' : 'adds to current fitment'}
                  </span>
                </div>
                <div className="mb-1 text-slate-500">
                  {item.counts.valid} valid · {item.counts.needsReview} need review · {item.counts.rejected} rejected by eBay (dropped)
                  {item.liveListingsToRevise !== undefined
                    ? ` · ${item.liveListingsToRevise} live eBay listing(s) revised after saving`
                    : ''}
                </div>
                {item.note && <div className="mb-1 italic text-slate-500">{item.note}</div>}
                <ul className="columns-1 text-slate-700 sm:columns-2 dark:text-slate-300">
                  {item.vehicles.map((v) => (
                    <li key={v}>{v}</li>
                  ))}
                </ul>
                {item.moreVehicles > 0 && <div className="text-slate-400">+ {item.moreVehicles} more</div>}
              </div>
            ))}
          </div>
        )}

        {itemRevisions.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-medium text-slate-700 dark:text-slate-200">Live eBay listings to revise</h3>
            <ul className="space-y-1 text-xs">
              {itemRevisions.map((item) => (
                <li key={item.id} className="rounded border border-slate-200 px-3 py-2 dark:border-slate-800">
                  <span className="text-slate-900 dark:text-slate-100">{item.title ?? item.id}</span>
                  {item.sku ? <span className="text-slate-400"> · SKU {item.sku}</span> : null}
                  <span className="text-slate-500">
                    {' '}· {item.liveListings} listing(s) in {item.stores.join(', ')}
                  </span>
                  {item.skippedListings ? (
                    <span className="text-amber-700 dark:text-amber-300">
                      {' '}· {item.skippedListings} skipped (part number not in title, or no access)
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        )}

        {storeParts.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-medium text-slate-700 dark:text-slate-200">Parts</h3>
            <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 text-sm dark:divide-slate-800 dark:border-slate-800">
              {storeParts.map((p, i) => (
                <li key={p.sku ?? i} className="flex items-start justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <p className="break-words text-slate-900 dark:text-slate-100">{p.title ?? p.sku}</p>
                    <p className="break-words text-xs text-slate-500">{[p.sku, p.note].filter(Boolean).join(' · ')}</p>
                  </div>
                  {p.price != null && <span className="shrink-0 tabular-nums text-slate-700 dark:text-slate-200">{String(summary.currency ?? '')} {p.price.toFixed(2)}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}

        {storeImport && (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-medium text-slate-700 dark:text-slate-200">Old and new values</h3>
            <ImportRows key={`${approval.expiresAt}${action?.status ?? ''}`} org={storeImport.organizationId} storeId={storeImport.storeId} id={storeImport.importId}
              goes={(r) => r.status === 'ok' && (!r.lowPrice || storeImport.allowLowPrices)} />
          </div>
        )}

        {itemImages.length > 0 && (
          <div className="mt-4 space-y-3">
            <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">Photos to add</h3>
            {itemImages.map((item) => (
              <div key={item.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                <div className="mb-1 font-mono text-xs text-slate-500">
                  {item.id} · added at the {item.position === 'start' ? 'start' : 'end'}
                </div>
                {item.note && <div className="mb-2 text-xs italic text-slate-500">{item.note}</div>}
                <div className="flex flex-wrap gap-2">
                  {item.images.map((img) => (
                    <figure key={img.preview} className="w-32">
                      <img
                        src={img.preview}
                        alt=""
                        loading="lazy"
                        className="h-32 w-32 rounded border border-slate-200 object-contain dark:border-slate-700"
                      />
                      <figcaption className="mt-0.5 truncate text-[10px] text-slate-500" title={img.source}>
                        {img.size}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {warnings.length > 0 && (
          <ul className="mt-4 space-y-1 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">
            {warnings.map((w) => (
              <li key={w}>• {w}</li>
            ))}
          </ul>
        )}

        {approval.status === 'pending' && (
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={busy || !enabled}
              onClick={() => void decide(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" /> Approve and run
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void decide(false)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <XCircle className="h-4 w-4" /> Reject
            </button>
            <span className="text-xs text-slate-500">
              Expires {new Date(approval.expiresAt).toLocaleTimeString()}. Only approve changes you asked for.
            </span>
          </div>
        )}
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      </section>

      {action && (
        <section className={card}>
          <ActionProgress action={action} onStop={stop} busy={busy} />
        </section>
      )}
    </div>
  );
}

function Value({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === '') return <span className="text-slate-400">—</span>;
  if (Array.isArray(value)) return <>{value.map((v) => (typeof v === 'object' ? JSON.stringify(v) : String(v))).join(', ')}</>;
  if (typeof value === 'object') {
    return (
      <ul>
        {Object.entries(value as Record<string, unknown>).map(([k, v]) => (
          <li key={k}>
            <span className="text-slate-500">{k}:</span>{' '}
            {typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)}
          </li>
        ))}
      </ul>
    );
  }
  return <>{String(value)}</>;
}

function ActionProgress({
  action,
  onStop,
  busy,
}: {
  action: AiAction;
  onStop?: () => void;
  busy?: boolean;
}) {
  const { total, done, failed } = action.progress;
  const pct = total ? Math.min(100, Math.round(((done + failed) / total) * 100)) : 0;
  const active = ['queued', 'selecting', 'running'].includes(action.status);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-slate-900 dark:text-slate-100">{action.title}</span>
        <span className="flex items-center gap-2">
          <Badge status={action.status} />
          {active && onStop && (
            <button
              type="button"
              disabled={busy}
              onClick={onStop}
              className="rounded border border-red-300 px-2 py-0.5 text-xs text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-800 dark:text-red-300"
            >
              Stop
            </button>
          )}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded bg-slate-100 dark:bg-slate-800">
        <div className="h-full bg-blue-600" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1 text-xs text-slate-500">
        {done} done · {failed} failed · {total} total
        {action.publishJobIds.length ? ` · ${action.publishJobIds.length} publish job(s)` : ''}
      </p>
      {action.notes.length > 0 && (
        <ul className="mt-2 text-xs text-slate-600 dark:text-slate-300">
          {action.notes.map((n) => (
            <li key={n}>• {n}</li>
          ))}
        </ul>
      )}
      {action.errors.length > 0 && (
        <details className="mt-2 text-xs text-red-700 dark:text-red-300">
          <summary>
            {action.errors.length + action.moreErrors} error(s)
          </summary>
          <ul className="mt-1 space-y-0.5">
            {action.errors.map((e, i) => (
              <li key={`${e.item ?? ''}-${i}`}>
                {e.item ? `${e.item}: ` : ''}
                {e.message}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
