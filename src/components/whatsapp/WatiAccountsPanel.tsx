/**
 * Connected WATI accounts: connect any WATI workspace, set its rollout mode
 * (Off → Test numbers → Live), handoff agents, and copy its webhook URL.
 * The API token is write-only: it is sent once and never shown again.
 * Styling: the shared stock UI kit (light-first, with dark variants).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Plug, RefreshCw } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import ConfirmDialog from '../ui/ConfirmDialog';
import { Badge, Drawer, Empty, Notice, PrimaryButton, Section, btn, card, field, fmtDate } from '../stock/stockUi';
import {
  createWatiAccount,
  getWatiWebhook,
  listWatiAccounts,
  rotateWatiWebhook,
  testWatiAccount,
  updateWatiAccount,
  webhookUrl,
  type WatiAccount,
  type WatiAccountInput,
  type WatiMode,
} from '../../lib/watiApi';

const MODES: Array<{ value: WatiMode; label: string; hint: string }> = [
  { value: 'off', label: 'Off', hint: 'Records messages only. Nobody is answered.' },
  { value: 'test', label: 'Test', hint: 'Answers only the test numbers.' },
  { value: 'all', label: 'Live', hint: 'Answers every customer.' },
];

export const MODE_BADGE: Record<WatiMode, { tone: string; label: string }> = {
  off: { tone: 'slate', label: 'Off' },
  test: { tone: 'blue', label: 'Test' },
  all: { tone: 'green', label: 'Live' },
};

const splitList = (text: string) =>
  text
    .split(/[\n,]/)
    .map((x) => x.trim())
    .filter(Boolean);

export default function WatiAccountsPanel({ canManage }: { canManage: boolean }) {
  const accounts = useQuery({ queryKey: ['wati', 'accounts'], queryFn: listWatiAccounts, refetchInterval: 30_000 });
  const [form, setForm] = useState<{ account?: WatiAccount } | null>(null);

  return (
    <Section
      title="WATI accounts"
      actions={
        canManage ? (
          <PrimaryButton onClick={() => setForm({})}>
            <Plug className="h-4 w-4" aria-hidden="true" /> Connect a WATI account
          </PrimaryButton>
        ) : null
      }
    >
      {accounts.error ? <Notice error={(accounts.error as Error).message} /> : null}
      {accounts.isLoading ? <p className="text-sm text-slate-500 dark:text-slate-400">Loading accounts…</p> : null}
      {accounts.data?.length === 0 ? (
        <Empty title="No WATI account connected yet">
          {canManage
            ? 'Connect one with the API endpoint and token from WATI → API Docs. It starts Off, so nobody is answered until you switch it on.'
            : 'Ask an admin to connect a WATI account.'}
        </Empty>
      ) : null}
      <div className="space-y-3">
        {accounts.data?.map((a) => (
          <AccountCard key={a.id} account={a} canManage={canManage} onEdit={() => setForm({ account: a })} />
        ))}
      </div>
      {form ? <AccountDrawer account={form.account} onClose={() => setForm(null)} /> : null}
    </Section>
  );
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-slate-800 dark:text-slate-200">{children}</dd>
    </div>
  );
}

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <input
        readOnly
        aria-label="Webhook URL"
        className={`${field} mt-0 font-mono text-xs sm:text-xs`}
        value={value}
        onFocus={(e) => e.currentTarget.select()}
      />
      <button type="button" className={btn} onClick={copy}>
        {copied ? <Check className="h-4 w-4 text-emerald-600" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

function ModeSwitch({ value, disabled, onChange }: { value: WatiMode; disabled: boolean; onChange: (mode: WatiMode) => void }) {
  return (
    <div role="radiogroup" aria-label="Assistant mode" className="inline-flex rounded-lg border border-slate-300 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-800">
      {MODES.map((m) => {
        const active = m.value === value;
        const activeTone =
          m.value === 'all'
            ? 'bg-emerald-600 text-white shadow-sm'
            : m.value === 'test'
              ? 'bg-sky-600 text-white shadow-sm'
              : 'bg-white text-slate-900 shadow-sm dark:bg-slate-600 dark:text-white';
        return (
          <button
            key={m.value}
            type="button"
            role="radio"
            aria-checked={active}
            title={m.hint}
            disabled={disabled}
            onClick={() => onChange(m.value)}
            className={`min-h-9 min-w-[4.5rem] rounded-md px-3 text-sm font-semibold transition-colors disabled:cursor-not-allowed ${
              active ? activeTone : 'text-slate-600 hover:bg-white/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-white'
            }`}
          >
            {m.label}
          </button>
        );
      })}
    </div>
  );
}

function AccountCard({ account: a, canManage, onEdit }: { account: WatiAccount; canManage: boolean; onEdit: () => void }) {
  const qc = useQueryClient();
  const [hook, setHook] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'live' | 'rotate' | null>(null);
  const [notice, setNotice] = useState<{ error?: string; message?: string }>({});
  const refresh = () => qc.invalidateQueries({ queryKey: ['wati'] });

  const test = useMutation({
    mutationFn: () => testWatiAccount(a.id),
    onSuccess: (r) => {
      setNotice(r.ok ? { message: 'Connection OK: WATI accepted the endpoint and token.' } : { error: `Connection failed: ${r.error}` });
      refresh();
    },
    onError: (e) => setNotice({ error: (e as Error).message }),
  });
  const reveal = useMutation({ mutationFn: () => getWatiWebhook(a.id), onSuccess: (r) => setHook(webhookUrl(r.path)) });
  const rotate = useMutation({
    mutationFn: () => rotateWatiWebhook(a.id),
    onSuccess: (r) => {
      setHook(webhookUrl(r.path));
      setConfirm(null);
      setNotice({ message: 'New webhook URL made. Paste it into WATI → Webhooks; the old one no longer works.' });
    },
  });
  const setMode = useMutation({
    mutationFn: (mode: WatiMode) => updateWatiAccount(a.id, { mode }),
    onSuccess: (r) => {
      setConfirm(null);
      setNotice({ message: `Mode is now ${MODE_BADGE[r.mode].label}.` });
      refresh();
    },
    onError: (e) => setNotice({ error: (e as Error).message }),
  });

  const chooseMode = (mode: WatiMode) => {
    if (mode === a.mode) return;
    setNotice({});
    if (mode === 'test' && a.testNumbers.length === 0) {
      setNotice({ error: 'Add at least one test number first (Edit settings).' });
      return;
    }
    if (mode === 'all') {
      setConfirm('live');
      return;
    }
    setMode.mutate(mode);
  };

  const connection =
    a.lastTestOk == null ? (
      <Badge tone="slate">Not tested</Badge>
    ) : a.lastTestOk ? (
      <Badge tone="green">Connection OK</Badge>
    ) : (
      <Badge tone="red">Connection failed</Badge>
    );

  return (
    <article className={`${card} space-y-4`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-base font-semibold text-slate-900 dark:text-slate-100">{a.name}</h4>
            <Badge tone={MODE_BADGE[a.mode].tone}>{MODE_BADGE[a.mode].label}</Badge>
            {!a.isActive ? <Badge tone="amber">Disconnected</Badge> : null}
            {connection}
          </div>
          <p className="mt-1 break-all font-mono text-xs text-slate-500 dark:text-slate-400">{a.apiEndpoint}</p>
        </div>
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <ModeSwitch value={a.mode} disabled={!canManage || setMode.isPending || !a.isActive} onChange={chooseMode} />
          <p className="text-xs text-slate-500 dark:text-slate-400">{MODES.find((m) => m.value === a.mode)?.hint}</p>
        </div>
      </div>

      <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <InfoRow label="Hands off to">
          {a.handoffEmails.length ? (
            <ul>
              {a.handoffEmails.map((e) => (
                <li key={e} className="truncate" title={e}>
                  {e}
                </li>
              ))}
            </ul>
          ) : (
            <span className="font-medium text-amber-700 dark:text-amber-300">Nobody set</span>
          )}
        </InfoRow>
        <InfoRow label="Test numbers">
          {a.testNumbers.length ? (
            <ul>
              {a.testNumbers.map((n) => (
                <li key={n}>+{n}</li>
              ))}
            </ul>
          ) : (
            '—'
          )}
        </InfoRow>
        <InfoRow label="Last message from WATI">{a.lastWebhookAt ? fmtDate(a.lastWebhookAt) : 'None yet'}</InfoRow>
        <InfoRow label="Person takes over after">{a.maxSilenceSeconds} s without a reply</InfoRow>
        <InfoRow label="Chats WATI assigns to an agent">
          {a.answerAssignedChats ? 'Assistant answers until the agent replies' : 'Left to the agent'}
        </InfoRow>
      </dl>

      {a.lastError ? <Notice error={`Last error: ${a.lastError}`} /> : null}
      <Notice error={notice.error} message={notice.message} />

      {hook ? (
        <div className="space-y-1">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
            Webhook URL <span className="font-normal text-slate-500 dark:text-slate-400">(WATI → Webhooks, event “Message Received”)</span>
          </p>
          <CopyField value={hook} />
        </div>
      ) : null}

      {canManage ? (
        <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
          <button type="button" className={btn} disabled={test.isPending} onClick={() => test.mutate()}>
            <RefreshCw className={`h-4 w-4 ${test.isPending ? 'animate-spin' : ''}`} aria-hidden="true" />
            {test.isPending ? 'Testing…' : 'Test connection'}
          </button>
          <button type="button" className={btn} disabled={reveal.isPending} onClick={() => reveal.mutate()}>
            Show webhook URL
          </button>
          <button type="button" className={btn} onClick={onEdit}>
            Edit settings
          </button>
          <button type="button" className={`${btn} text-red-700 dark:text-red-300`} onClick={() => setConfirm('rotate')}>
            New webhook URL
          </button>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirm === 'live'}
        title={`Go live on “${a.name}”?`}
        description="The assistant will answer every customer who messages this WhatsApp number. Buyers close to ordering are handed to your sales agents."
        confirmLabel="Go live"
        busy={setMode.isPending}
        onConfirm={() => setMode.mutate('all')}
        onClose={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'rotate'}
        title="Make a new webhook URL?"
        description="The current URL stops working at once. You must paste the new one into WATI → Webhooks, or messages stop reaching the assistant."
        confirmLabel="Make new URL"
        tone="danger"
        busy={rotate.isPending}
        onConfirm={() => rotate.mutate()}
        onClose={() => setConfirm(null)}
      />
    </article>
  );
}

function FormField({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-slate-700 dark:text-slate-200">
        {label}
      </label>
      {children}
      {hint ? <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{hint}</p> : null}
    </div>
  );
}

function AccountDrawer({ account, onClose }: { account?: WatiAccount; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    name: account?.name ?? '',
    apiEndpoint: account?.apiEndpoint ?? '',
    apiToken: '',
    testNumbers: account?.testNumbers.join(', ') ?? '',
    handoffEmails: account?.handoffEmails.join(', ') ?? '',
    botOperatorEmail: account?.botOperatorEmail ?? '',
    businessName: account?.businessName ?? 'PartsBazar360',
    partLinkTemplate: account?.partLinkTemplate ?? '',
    maxSilenceSeconds: String(account?.maxSilenceSeconds ?? 180),
    isActive: account?.isActive ?? true,
    answerAssignedChats: account?.answerAssignedChats ?? false,
  });
  const [created, setCreated] = useState<string | null>(null);
  const update = (key: keyof typeof form, value: string | boolean) => setForm((f) => ({ ...f, [key]: value }));

  const save = useMutation({
    mutationFn: async () => {
      const input: WatiAccountInput = {
        name: form.name.trim(),
        apiEndpoint: form.apiEndpoint.trim(),
        testNumbers: splitList(form.testNumbers),
        handoffEmails: splitList(form.handoffEmails),
        botOperatorEmail: form.botOperatorEmail.trim() || null,
        businessName: form.businessName.trim(),
        partLinkTemplate: form.partLinkTemplate.trim() || null,
        maxSilenceSeconds: Number(form.maxSilenceSeconds) || 180,
        isActive: form.isActive,
        answerAssignedChats: form.answerAssignedChats,
        ...(form.apiToken.trim() ? { apiToken: form.apiToken.trim() } : {}),
      };
      if (account) return { updated: await updateWatiAccount(account.id, input) };
      return { created: await createWatiAccount(input) };
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ['wati'] });
      if ('created' in result && result.created) setCreated(webhookUrl(`/api/wati/webhook/${result.created.webhookSecret}`));
      else onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  if (created)
    return (
      <Drawer title="WATI account connected" subtitle="It starts Off, so nobody is answered yet." onClose={onClose}>
        <div className="space-y-4">
          <ol className="list-decimal space-y-3 pl-5 text-sm text-slate-700 dark:text-slate-200">
            <li>
              In WATI, open <strong>Webhooks</strong>, add this URL and tick the <strong>Message Received</strong> event:
              <div className="mt-2">
                <CopyField value={created} />
              </div>
            </li>
            <li>
              Back here, press <strong>Test connection</strong> on the account.
            </li>
            <li>
              Switch the mode to <strong>Test</strong> and message the number from one of your test phones.
            </li>
            <li>
              When the replies look right, switch to <strong>Live</strong>.
            </li>
          </ol>
          <PrimaryButton onClick={onClose}>Done</PrimaryButton>
        </div>
      </Drawer>
    );

  return (
    <Drawer
      title={account ? `Edit ${account.name}` : 'Connect a WATI account'}
      subtitle="Endpoint and token are in WATI → API Docs."
      onClose={onClose}
    >
      <form className="space-y-4" onSubmit={submit}>
        <FormField id="wati-name" label="Name" hint="Only for you, e.g. the brand or country of this WhatsApp number.">
          <input id="wati-name" className={field} required value={form.name} onChange={(e) => update('name', e.target.value)} placeholder="PartsBazar360 UAE" />
        </FormField>
        <FormField id="wati-endpoint" label="API endpoint">
          <input
            id="wati-endpoint"
            className={field}
            required
            inputMode="url"
            value={form.apiEndpoint}
            onChange={(e) => update('apiEndpoint', e.target.value)}
            placeholder="https://live-mt-server.wati.io/123456"
          />
        </FormField>
        <FormField
          id="wati-token"
          label="API token"
          hint={account ? 'Leave empty to keep the saved token. Saved tokens are encrypted and never shown again.' : 'Stored encrypted and never shown again.'}
        >
          <input
            id="wati-token"
            className={field}
            type="password"
            autoComplete="off"
            required={!account}
            value={form.apiToken}
            onChange={(e) => update('apiToken', e.target.value)}
          />
        </FormField>
        <FormField id="wati-agents" label="Sales agents to hand off to" hint="Their WATI login emails, separated by commas. Each customer keeps the same agent.">
          <input id="wati-agents" className={field} value={form.handoffEmails} onChange={(e) => update('handoffEmails', e.target.value)} placeholder="sales1@company.com, sales2@company.com" />
        </FormField>
        <FormField id="wati-tests" label="Test WhatsApp numbers" hint="With country code, separated by commas. Only these get answers in Test mode.">
          <input id="wati-tests" className={field} inputMode="tel" value={form.testNumbers} onChange={(e) => update('testNumbers', e.target.value)} placeholder="971501234567, 923001234567" />
        </FormField>
        <FormField id="wati-business" label="Business name the assistant uses">
          <input id="wati-business" className={field} value={form.businessName} onChange={(e) => update('businessName', e.target.value)} />
        </FormField>
        <FormField id="wati-silence" label="Hand to a person if not answered within (seconds)" hint="Safety net: a holding reply is sent and the chat goes to an agent.">
          <input id="wati-silence" className={field} type="number" min={30} max={3600} value={form.maxSilenceSeconds} onChange={(e) => update('maxSilenceSeconds', e.target.value)} />
        </FormField>
        <label className="flex items-start gap-3 rounded-lg border border-slate-200 bg-white p-3 text-sm dark:border-slate-800 dark:bg-slate-900">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4"
            checked={form.answerAssignedChats}
            onChange={(e) => update('answerAssignedChats', e.target.checked)}
          />
          <span>
            <span className="block font-medium text-slate-800 dark:text-slate-100">Answer chats that WATI auto-assigns to an agent</span>
            <span className="mt-0.5 block text-xs text-slate-500 dark:text-slate-400">
              Use this if WATI assigns every new chat to someone. The assistant keeps answering until that agent actually replies in WATI, then stops.
              Needs the <strong>Session Message Sent</strong> event ticked on the same webhook in WATI, otherwise it cannot see agent replies.
            </span>
          </span>
        </label>
        <details className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
          <summary className="cursor-pointer text-sm font-medium text-slate-700 dark:text-slate-200">Advanced</summary>
          <div className="mt-3 space-y-4">
            <FormField id="wati-bot" label="Bot operator email in WATI" hint="Only if you use WATI's Connect AI Agents add-on.">
              <input id="wati-bot" className={field} value={form.botOperatorEmail} onChange={(e) => update('botOperatorEmail', e.target.value)} />
            </FormField>
            <FormField id="wati-link" label="Part link for customers" hint="Optional https URL containing {id}, sent with each option.">
              <input id="wati-link" className={field} value={form.partLinkTemplate} onChange={(e) => update('partLinkTemplate', e.target.value)} placeholder="https://partsbazar360.com/parts/{id}" />
            </FormField>
            {account ? (
              <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                <input type="checkbox" className="h-4 w-4" checked={form.isActive} onChange={(e) => update('isActive', e.target.checked)} />
                Connected (untick to disconnect this account; its webhook stops working)
              </label>
            ) : null}
          </div>
        </details>
        {save.error ? <Notice error={(save.error as Error).message} /> : null}
        <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
          <PrimaryButton type="submit" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : account ? 'Save changes' : 'Connect account'}
          </PrimaryButton>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Drawer>
  );
}
