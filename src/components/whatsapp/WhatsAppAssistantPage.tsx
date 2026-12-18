/**
 * WhatsApp sales assistant (/whatsapp). Connected WATI accounts, chats the
 * assistant answered, lead stages and handoffs; staff can hand a chat back
 * to the assistant, take it over, or dry-run the assistant on sample messages.
 * Backend: backend/src/wati-assistant (docs/architecture/WATI_ASSISTANT.md).
 * Styling: the shared stock UI kit (light-first, with dark variants).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, MessageCircle, UserRound } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { Badge, Empty, Notice, PrimaryButton, Section, Stat, btn, field, fmtDate } from '../stock/stockUi';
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
  type WatiMessage,
} from '../../lib/watiApi';

const STAGE: Record<WatiLeadStage, { label: string; tone: string }> = {
  new: { label: 'New', tone: 'slate' },
  browsing: { label: 'Browsing', tone: 'blue' },
  interested: { label: 'Interested', tone: 'amber' },
  ready_to_buy: { label: 'Ready to buy', tone: 'green' },
};

/** Compact select for the filter bar (the shared `field` class is full width). */
const filterSelect =
  'min-h-9 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

const REASON: Record<string, string> = {
  ready_to_buy: 'Ready to buy',
  price_or_discount: 'Price or discount',
  delivery_or_payment: 'Delivery or payment',
  sourcing_request: 'Sourcing request',
  asked_for_human: 'Asked for a person',
  complaint_or_order_issue: 'Complaint or order issue',
  cannot_help: 'Assistant could not help',
  ai_error: 'Assistant error',
  no_reply: 'No reply in time',
  turn_limit: 'Daily reply limit',
  staff_assigned: 'Assigned to staff in WATI',
  staff_took_over: 'Taken over by staff',
  staff_replied: 'An agent replied in WATI',
};

export default function WhatsAppAssistantPage() {
  const { permissions } = useAuth();
  const canManage = permissions.includes('whatsapp.manage');
  const [accountId, setAccountId] = useState('');
  const [status, setStatus] = useState('');
  const [stage, setStage] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  const statusQuery = useQuery({ queryKey: ['wati', 'status'], queryFn: getWatiStatus, refetchInterval: 30_000 });
  const accounts = useQuery({ queryKey: ['wati', 'accounts'], queryFn: listWatiAccounts });
  const list = useQuery({
    queryKey: ['wati', 'list', accountId, status, stage],
    queryFn: () => listWatiConversations({ accountId, status, stage }),
    refetchInterval: 15_000,
  });

  const s = statusQuery.data;
  const inScope = <T extends { accountId: string }>(rows: T[] = []) => (accountId ? rows.filter((r) => r.accountId === accountId) : rows);
  const count = (pred: (c: { status: string; stage: WatiLeadStage }) => boolean) =>
    inScope(s?.counts).filter(pred).reduce((n, c) => n + c.count, 0);
  const unanswered = inScope(s?.unanswered).reduce((n, r) => n + r.count, 0);
  const accountName = (id: string) => accounts.data?.find((a) => a.id === id)?.name ?? '';
  const multi = (accounts.data?.length ?? 0) > 1;

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 text-slate-900 sm:p-6 dark:text-slate-100">
      <header className="flex flex-wrap items-start gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
          <MessageCircle className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-2xl font-bold">WhatsApp assistant</h2>
          <p className="mt-1 max-w-3xl text-sm text-slate-600 dark:text-slate-300">
            Customers who message a connected WATI number are answered by Claude Haiku 5.5 from Parts Search. Buyers close to ordering are handed to a
            sales agent in WATI, and any message left unanswered goes to a person.
          </p>
        </div>
      </header>

      {s && !s.anthropicConfigured ? (
        <Notice error="The Anthropic key is missing on the server, so every chat goes straight to a person." />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Chats" value={count(() => true)} hint={multi && accountId ? accountName(accountId) : 'All accounts'} />
        <Stat label="Ready to buy" value={count((c) => c.stage === 'ready_to_buy')} hint="Handed to sales agents" />
        <Stat label="With a person" value={count((c) => c.status === 'human')} hint="Assistant stays silent" />
        <Stat label="Unanswered now" value={unanswered} tone={unanswered ? 'warn' : undefined} hint="Go to a person after each account's limit" />
      </div>

      <WatiAccountsPanel canManage={canManage} />

      {canManage ? <SimulateBox accountId={accountId} /> : null}

      <Section
        title="Chats"
        actions={
          <>
            {multi ? (
              <select aria-label="WATI account" className={filterSelect} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">All WATI accounts</option>
                {accounts.data!.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            ) : null}
            <select aria-label="Who is answering" className={filterSelect} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Everyone answering</option>
              <option value="bot">Assistant answering</option>
              <option value="human">With a person</option>
            </select>
            <select aria-label="Lead stage" className={filterSelect} value={stage} onChange={(e) => setStage(e.target.value)}>
              <option value="">Any stage</option>
              {(Object.keys(STAGE) as WatiLeadStage[]).map((st) => (
                <option key={st} value={st}>
                  {STAGE[st].label}
                </option>
              ))}
            </select>
          </>
        }
      >
        {list.error ? <Notice error={(list.error as Error).message} /> : null}
        {list.data && list.data.items.length === 0 ? (
          <Empty title="No chats yet">Chats appear here as soon as WATI sends the first message from a connected account.</Empty>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800">
              {list.isLoading ? <p className="p-3 text-sm text-slate-500 dark:text-slate-400">Loading chats…</p> : null}
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {list.data?.items.map((c) => (
                  <li key={c.id}>
                    <ConversationRow c={c} account={multi ? accountName(c.accountId) : ''} active={c.id === selected} onClick={() => setSelected(c.id)} />
                  </li>
                ))}
              </ul>
              {list.data ? (
                <p className="border-t border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                  {list.data.total} chat{list.data.total === 1 ? '' : 's'}
                </p>
              ) : null}
            </div>
            <div>
              {selected ? (
                <ConversationDetail id={selected} canManage={canManage} />
              ) : (
                <Empty title="Pick a chat">Select a chat on the left to read it and see any handoff summary.</Empty>
              )}
            </div>
          </div>
        )}
      </Section>
    </div>
  );
}

function ConversationRow({ c, account, active, onClick }: { c: WatiConversation; account: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'true' : undefined}
      className={`block w-full px-3 py-2.5 text-left transition-colors ${
        active ? 'bg-sky-50 dark:bg-sky-500/10' : 'bg-white hover:bg-slate-50 dark:bg-slate-900 dark:hover:bg-slate-800'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium text-slate-900 dark:text-slate-100">{c.senderName || c.customerDetails?.name || `+${c.waId}`}</span>
        <Badge tone={STAGE[c.leadStage].tone}>{STAGE[c.leadStage].label}</Badge>
      </div>
      <div className="mt-1 flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
        {c.status === 'bot' ? <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : <UserRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
        <span className="truncate">{c.status === 'bot' ? 'Assistant answering' : c.handoffAssignee ?? 'With a person'}</span>
        {c.handoffError ? <Badge tone="red">Not assigned</Badge> : null}
      </div>
      <div className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
        {account ? `${account} · ` : ''}
        {c.lastInboundAt ? fmtDate(c.lastInboundAt) : '—'}
      </div>
    </button>
  );
}

function Bubble({ m }: { m: WatiMessage }) {
  const tools = Array.isArray(m.meta?.toolCalls) ? (m.meta!.toolCalls as Array<{ name: string }>).map((t) => t.name) : [];
  if (m.direction === 'note')
    return (
      <div className="rounded-lg border border-dashed border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
        <div className="whitespace-pre-wrap">{m.text}</div>
        <div className="mt-1 text-amber-700/80 dark:text-amber-300/80">{fmtDate(m.createdAt)}</div>
      </div>
    );
  const out = m.direction === 'out';
  return (
    <div className={`flex ${out ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm shadow-sm ${
          out
            ? 'rounded-br-sm bg-emerald-50 text-slate-900 ring-1 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-50 dark:ring-emerald-500/30'
            : 'rounded-bl-sm bg-white text-slate-900 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:ring-slate-700'
        }`}
      >
        <div className="whitespace-pre-wrap break-words">{m.text}</div>
        <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
          {out ? 'Assistant' : 'Customer'} · {fmtDate(m.createdAt)}
          {out && typeof m.meta?.sinceInboundMs === 'number' ? ` · replied in ${Math.round((m.meta.sinceInboundMs as number) / 100) / 10} s` : ''}
          {tools.length ? ` · used ${tools.join(', ')}` : ''}
          {m.meta?.sendError ? <span className="font-medium text-red-700 dark:text-red-300"> · not delivered</span> : null}
        </div>
      </div>
    </div>
  );
}

function ConversationDetail({ id, canManage }: { id: string; canManage: boolean }) {
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['wati', 'chat', id], queryFn: () => getWatiConversation(id), refetchInterval: 10_000 });
  const refresh = () => qc.invalidateQueries({ queryKey: ['wati'] });
  const back = useMutation({ mutationFn: () => returnWatiToBot(id), onSuccess: refresh });
  const take = useMutation({ mutationFn: () => takeOverWati(id), onSuccess: refresh });

  if (detail.isLoading) return <p className="text-sm text-slate-500 dark:text-slate-400">Loading chat…</p>;
  if (detail.error) return <Notice error={(detail.error as Error).message} />;
  const c = detail.data!.conversation;
  const details = Object.entries(c.customerDetails ?? {}).filter(([, v]) => v);
  return (
    <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="font-semibold text-slate-900 dark:text-slate-100">{c.senderName || `+${c.waId}`}</h4>
            <Badge tone={STAGE[c.leadStage].tone}>{STAGE[c.leadStage].label}</Badge>
            <Badge tone={c.status === 'bot' ? 'violet' : 'amber'}>{c.status === 'bot' ? 'Assistant answering' : 'With a person'}</Badge>
          </div>
          <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">+{c.waId}</p>
        </div>
        {canManage ? (
          c.status === 'human' ? (
            <button type="button" className={btn} disabled={back.isPending} onClick={() => back.mutate()}>
              <Bot className="h-4 w-4" aria-hidden="true" /> Hand back to assistant
            </button>
          ) : (
            <button type="button" className={btn} disabled={take.isPending} onClick={() => take.mutate()}>
              <UserRound className="h-4 w-4" aria-hidden="true" /> Take over
            </button>
          )
        ) : null}
      </div>

      {details.length ? (
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          {details.map(([k, v]) => (
            <div key={k} className="flex gap-1.5">
              <dt className="text-slate-500 dark:text-slate-400">{k.replace(/_/g, ' ')}:</dt>
              <dd className="font-medium text-slate-800 dark:text-slate-200">{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {c.handoffReason ? (
        <div
          className={`rounded-lg px-3 py-2 text-sm ${
            c.handoffError
              ? 'bg-red-50 text-red-800 ring-1 ring-red-200 dark:bg-red-500/10 dark:text-red-200 dark:ring-red-500/30'
              : 'bg-sky-50 text-sky-900 ring-1 ring-sky-200 dark:bg-sky-500/10 dark:text-sky-100 dark:ring-sky-500/30'
          }`}
        >
          <p className="font-semibold">
            Handed off: {REASON[c.handoffReason] ?? c.handoffReason}
            {c.handoffAssignee ? ` → ${c.handoffAssignee}` : ''}
            <span className="font-normal"> · {c.handedOffAt ? fmtDate(c.handedOffAt) : ''}</span>
          </p>
          {c.handoffSummary ? <p className="mt-1 whitespace-pre-wrap">{c.handoffSummary}</p> : null}
          {c.handoffError ? <p className="mt-1 font-medium">{c.handoffError}</p> : null}
        </div>
      ) : null}

      <div className="max-h-[60vh] space-y-2 overflow-y-auto rounded-lg bg-slate-50 p-3 dark:bg-slate-950">
        {detail.data!.messages.map((m) => (
          <Bubble key={m.id} m={m} />
        ))}
      </div>
    </div>
  );
}

function SimulateBox({ accountId }: { accountId: string }) {
  const [text, setText] = useState('');
  const run = useMutation({
    mutationFn: () =>
      simulateWati(
        text
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean),
        accountId || undefined,
      ),
  });
  return (
    <Section title="Try the assistant">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        A dry run: it searches parts and asks Claude, but sends nothing to WhatsApp. Write one customer message per line.
      </p>
      <textarea
        aria-label="Customer messages"
        className={`${field} min-h-24`}
        placeholder="Do you have front brake pads for a 2018 Toyota Camry?"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div>
        <PrimaryButton disabled={!text.trim() || run.isPending} onClick={() => run.mutate()}>
          <Bot className="h-4 w-4" aria-hidden="true" /> {run.isPending ? 'Thinking…' : 'Run'}
        </PrimaryButton>
      </div>
      {run.error ? <Notice error={(run.error as Error).message} /> : null}
      {run.data ? (
        <div className="space-y-2">
          <div className="rounded-2xl rounded-br-sm bg-emerald-50 px-3 py-2 text-sm text-slate-900 ring-1 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-50 dark:ring-emerald-500/30">
            <div className="whitespace-pre-wrap">{run.data.reply || '(no reply)'}</div>
          </div>
          {run.data.handoff ? (
            <p className="rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900 ring-1 ring-sky-200 dark:bg-sky-500/10 dark:text-sky-100 dark:ring-sky-500/30">
              <strong>Would hand off:</strong> {REASON[run.data.handoff.reason] ?? run.data.handoff.reason}. {run.data.handoff.summary}
            </p>
          ) : null}
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Tools: {run.data.toolCalls.map((t) => `${t.name}${t.ok ? '' : ' (failed)'}`).join(', ') || 'none'} · tokens in {run.data.usage.input} / out{' '}
            {run.data.usage.output} / cached {run.data.usage.cacheRead}
          </p>
        </div>
      ) : null}
    </Section>
  );
}
