/**
 * WhatsApp sales assistant inbox (/whatsapp). Chats the WATI assistant
 * answered, lead stages and handoffs; staff can hand a chat back to the
 * assistant, take it over, or dry-run the assistant on sample messages.
 * Backend: backend/src/wati-assistant (docs/architecture/WATI_ASSISTANT.md).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import WatiAccountsPanel from './WatiAccountsPanel';
import {
  getWatiConversation,
  getWatiStatus,
  listWatiAccounts,
  listWatiConversations,
  returnWatiToBot,
  simulateWati,
  takeOverWati,
  type WatiConversation,
  type WatiLeadStage,
} from '../../lib/watiApi';

const STAGE_LABEL: Record<WatiLeadStage, string> = {
  new: 'New',
  browsing: 'Browsing',
  interested: 'Interested',
  ready_to_buy: 'Ready to buy',
};

const STAGE_CLASS: Record<WatiLeadStage, string> = {
  new: 'bg-slate-700 text-slate-200',
  browsing: 'bg-sky-900/60 text-sky-200',
  interested: 'bg-amber-900/60 text-amber-200',
  ready_to_buy: 'bg-emerald-900/60 text-emerald-200',
};

function when(value: string | null): string {
  return value ? new Date(value).toLocaleString() : '—';
}

export default function WhatsAppAssistantPage() {
  const { permissions } = useAuth();
  const canManage = permissions.includes('whatsapp.manage');
  const [status, setStatus] = useState('');
  const [stage, setStage] = useState('');
  const [accountId, setAccountId] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  const statusQuery = useQuery({ queryKey: ['wati', 'status'], queryFn: getWatiStatus, refetchInterval: 30_000 });
  const accounts = useQuery({ queryKey: ['wati', 'accounts'], queryFn: listWatiAccounts });
  const list = useQuery({
    queryKey: ['wati', 'list', accountId, status, stage],
    queryFn: () => listWatiConversations({ accountId, status, stage }),
    refetchInterval: 15_000,
  });

  const s = statusQuery.data;
  const inScope = <T extends { accountId: string }>(rows: T[]) =>
    accountId ? rows.filter((r) => r.accountId === accountId) : rows;
  const accountName = (id: string) => accounts.data?.find((a) => a.id === id)?.name ?? '';

  return (
    <div className="space-y-4 p-4 text-slate-200">
      <div>
        <h1 className="text-xl font-semibold">WhatsApp assistant</h1>
        <p className="text-sm text-slate-400">
          Customers on any connected WATI account are answered by Claude Haiku 5.5 from Parts Search. Buyers close to
          ordering are passed to a sales agent in WATI.
        </p>
      </div>

      <WatiAccountsPanel canManage={canManage} />

      {s && (
        <div className="grid gap-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3 text-sm md:grid-cols-3">
          <div>
            <div className="text-slate-400">Claude (Anthropic key)</div>
            <div className={s.anthropicConfigured ? 'text-emerald-300' : 'text-red-300'}>
              {s.anthropicConfigured ? 'Set' : 'Missing: every chat goes to a person'}
            </div>
          </div>
          <div>
            <div className="text-slate-400">Unanswered now</div>
            <div>{inScope(s.unanswered).reduce((n, r) => n + r.count, 0)} (handed to a person after each account's limit)</div>
          </div>
          <div>
            <div className="text-slate-400">Chats</div>
            <div>
              {(['ready_to_buy', 'interested', 'browsing', 'new'] as WatiLeadStage[])
                .map((st) => `${STAGE_LABEL[st]} ${inScope(s.counts).filter((c) => c.stage === st).reduce((a, c) => a + c.count, 0)}`)
                .join(' · ')}
            </div>
          </div>
        </div>
      )}

      {canManage && <SimulateBox accountId={accountId} />}

      <div className="flex flex-wrap gap-2 text-sm">
        {(accounts.data?.length ?? 0) > 1 && (
          <select className="rounded bg-slate-800 px-2 py-1" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">All WATI accounts</option>
            {accounts.data!.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        )}
        <select className="rounded bg-slate-800 px-2 py-1" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All chats</option>
          <option value="bot">Assistant answering</option>
          <option value="human">With a person</option>
        </select>
        <select className="rounded bg-slate-800 px-2 py-1" value={stage} onChange={(e) => setStage(e.target.value)}>
          <option value="">Any stage</option>
          {(Object.keys(STAGE_LABEL) as WatiLeadStage[]).map((st) => (
            <option key={st} value={st}>
              {STAGE_LABEL[st]}
            </option>
          ))}
        </select>
        <span className="self-center text-slate-500">{list.data?.total ?? 0} chats</span>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="overflow-hidden rounded-lg border border-slate-800">
          {list.isLoading && <div className="p-3 text-sm text-slate-400">Loading…</div>}
          {list.error && <div className="p-3 text-sm text-red-300">{(list.error as Error).message}</div>}
          {list.data?.items.map((c) => (
            <ConversationRow
              key={c.id}
              c={c}
              account={(accounts.data?.length ?? 0) > 1 ? accountName(c.accountId) : ''}
              active={c.id === selected}
              onClick={() => setSelected(c.id)}
            />
          ))}
          {list.data && list.data.items.length === 0 && (
            <div className="p-3 text-sm text-slate-400">No chats yet.</div>
          )}
        </div>
        <div>{selected ? <ConversationDetail id={selected} canManage={canManage} /> : null}</div>
      </div>
    </div>
  );
}

function ConversationRow({
  c,
  account,
  active,
  onClick,
}: {
  c: WatiConversation;
  account: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`block w-full border-b border-slate-800 px-3 py-2 text-left text-sm hover:bg-slate-800/60 ${active ? 'bg-slate-800' : ''}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{c.senderName || c.customerDetails?.name || `+${c.waId}`}</span>
        <span className={`rounded px-1.5 py-0.5 text-xs ${STAGE_CLASS[c.leadStage]}`}>{STAGE_LABEL[c.leadStage]}</span>
      </div>
      <div className="flex justify-between text-xs text-slate-400">
        <span>
          {c.status === 'bot' ? 'Assistant' : `Person${c.handoffAssignee ? `: ${c.handoffAssignee}` : ''}`}
          {c.handoffError ? ' · ⚠ assignment failed' : ''}
          {account ? ` · ${account}` : ''}
        </span>
        <span>{when(c.lastInboundAt)}</span>
      </div>
    </button>
  );
}

function ConversationDetail({ id, canManage }: { id: string; canManage: boolean }) {
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['wati', 'chat', id], queryFn: () => getWatiConversation(id), refetchInterval: 10_000 });
  const refresh = () => qc.invalidateQueries({ queryKey: ['wati'] });
  const back = useMutation({ mutationFn: () => returnWatiToBot(id), onSuccess: refresh });
  const take = useMutation({ mutationFn: () => takeOverWati(id), onSuccess: refresh });

  if (detail.isLoading) return <div className="text-sm text-slate-400">Loading…</div>;
  if (detail.error) return <div className="text-sm text-red-300">{(detail.error as Error).message}</div>;
  const c = detail.data!.conversation;
  return (
    <div className="space-y-3 rounded-lg border border-slate-800 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-semibold">{c.senderName || `+${c.waId}`}</div>
          <div className="text-xs text-slate-400">+{c.waId}</div>
        </div>
        {canManage && (
          <div className="flex gap-2">
            {c.status === 'human' ? (
              <button className="rounded bg-sky-700 px-2 py-1 text-xs" disabled={back.isPending} onClick={() => back.mutate()}>
                Hand back to assistant
              </button>
            ) : (
              <button className="rounded bg-amber-700 px-2 py-1 text-xs" disabled={take.isPending} onClick={() => take.mutate()}>
                Take over (assistant stops)
              </button>
            )}
          </div>
        )}
      </div>

      {Object.keys(c.customerDetails ?? {}).length > 0 && (
        <div className="text-xs text-slate-300">
          {Object.entries(c.customerDetails).map(([k, v]) => (
            <span key={k} className="mr-3">
              <span className="text-slate-500">{k.replace('_', ' ')}:</span> {v}
            </span>
          ))}
        </div>
      )}

      {c.handoffReason && (
        <div className={`rounded p-2 text-xs ${c.handoffError ? 'bg-red-950/60 text-red-200' : 'bg-emerald-950/50 text-emerald-200'}`}>
          <div>
            Handed off {when(c.handedOffAt)} · {c.handoffReason}
            {c.handoffAssignee ? ` → ${c.handoffAssignee}` : ''}
          </div>
          {c.handoffSummary && <div className="mt-1 whitespace-pre-wrap">{c.handoffSummary}</div>}
          {c.handoffError && <div className="mt-1">⚠ {c.handoffError}</div>}
        </div>
      )}

      <div className="max-h-[60vh] space-y-2 overflow-y-auto">
        {detail.data!.messages.map((m) => (
          <div
            key={m.id}
            className={
              m.direction === 'in'
                ? 'mr-12 rounded bg-slate-800 p-2'
                : m.direction === 'out'
                  ? 'ml-12 rounded bg-emerald-900/40 p-2'
                  : 'rounded border border-dashed border-slate-700 p-2 text-xs text-slate-400'
            }
          >
            <div className="whitespace-pre-wrap">{m.text}</div>
            <div className="mt-1 text-[10px] text-slate-500">
              {when(m.createdAt)}
              {m.meta && Array.isArray(m.meta.toolCalls) && m.meta.toolCalls.length
                ? ` · tools: ${(m.meta.toolCalls as Array<{ name: string }>).map((t) => t.name).join(', ')}`
                : ''}
              {m.meta?.sendError ? ' · ⚠ not delivered' : ''}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function SimulateBox({ accountId }: { accountId: string }) {
  const [text, setText] = useState('');
  const run = useMutation({
    mutationFn: () => simulateWati(text.split('\n').map((l) => l.trim()).filter(Boolean), accountId || undefined),
  });
  return (
    <details className="rounded-lg border border-slate-800 p-3 text-sm">
      <summary className="cursor-pointer text-slate-300">Try the assistant (dry run, sends nothing to WhatsApp)</summary>
      <textarea
        className="mt-2 h-20 w-full rounded bg-slate-800 p-2"
        placeholder={'One customer message per line, e.g.\nDo you have front brake pads for a 2018 Toyota Camry?'}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button
        className="mt-2 rounded bg-emerald-700 px-3 py-1 disabled:opacity-50"
        disabled={!text.trim() || run.isPending}
        onClick={() => run.mutate()}
      >
        {run.isPending ? 'Thinking…' : 'Run'}
      </button>
      {run.error && <div className="mt-2 text-red-300">{(run.error as Error).message}</div>}
      {run.data && (
        <div className="mt-2 space-y-1">
          <div className="whitespace-pre-wrap rounded bg-emerald-900/40 p-2">{run.data.reply || '(no reply)'}</div>
          {run.data.handoff && (
            <div className="text-emerald-300">
              Would hand off: {run.data.handoff.reason}: {run.data.handoff.summary}
            </div>
          )}
          <div className="text-xs text-slate-400">
            Tools: {run.data.toolCalls.map((t) => `${t.name}${t.ok ? '' : ' (failed)'}`).join(', ') || 'none'} · tokens in{' '}
            {run.data.usage.input} / out {run.data.usage.output} / cached {run.data.usage.cacheRead}
          </div>
        </div>
      )}
    </details>
  );
}
