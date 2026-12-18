/**
 * Connected WATI accounts: add any WATI workspace, set its rollout mode
 * (off → test numbers → everyone), handoff agents, and copy its webhook URL.
 * The API token is write-only: it is sent once and never shown again.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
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

const MODE_TEXT: Record<WatiMode, string> = {
  off: 'Off: records only, answers nobody',
  test: 'Test: answers only the test numbers',
  all: 'Live: answers every customer',
};

function when(value: string | null): string {
  return value ? new Date(value).toLocaleString() : 'never';
}

const list = (text: string) =>
  text
    .split(/[\n,]/)
    .map((x) => x.trim())
    .filter(Boolean);

export default function WatiAccountsPanel({ canManage }: { canManage: boolean }) {
  const accounts = useQuery({ queryKey: ['wati', 'accounts'], queryFn: listWatiAccounts, refetchInterval: 30_000 });
  const [adding, setAdding] = useState(false);

  return (
    <div className="space-y-2 rounded-lg border border-slate-800 p-3 text-sm">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">WATI accounts</h2>
        {canManage && !adding && (
          <button className="rounded bg-emerald-700 px-2 py-1 text-xs" onClick={() => setAdding(true)}>
            Connect a WATI account
          </button>
        )}
      </div>
      {accounts.error && <div className="text-red-300">{(accounts.error as Error).message}</div>}
      {accounts.data?.length === 0 && !adding && (
        <div className="text-slate-400">No WATI account connected yet.</div>
      )}
      {adding && <AccountForm onDone={() => setAdding(false)} />}
      {accounts.data?.map((a) => <AccountCard key={a.id} account={a} canManage={canManage} />)}
    </div>
  );
}

function AccountCard({ account: a, canManage }: { account: WatiAccount; canManage: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [hook, setHook] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['wati'] });
  const test = useMutation({ mutationFn: () => testWatiAccount(a.id), onSuccess: refresh });
  const reveal = useMutation({ mutationFn: () => getWatiWebhook(a.id), onSuccess: (r) => setHook(webhookUrl(r.path)) });
  const rotate = useMutation({ mutationFn: () => rotateWatiWebhook(a.id), onSuccess: (r) => setHook(webhookUrl(r.path)) });
  const setMode = useMutation({
    mutationFn: (mode: WatiMode) => updateWatiAccount(a.id, { mode }),
    onSuccess: refresh,
  });

  const chooseMode = (mode: WatiMode) => {
    if (mode === a.mode) return;
    if (mode === 'all' && !window.confirm(`Answer EVERY customer on "${a.name}" with the assistant?`)) return;
    if (mode === 'test' && a.testNumbers.length === 0) {
      window.alert('Add at least one test number first (Edit).');
      return;
    }
    setMode.mutate(mode);
  };

  if (editing) return <AccountForm account={a} onDone={() => setEditing(false)} />;
  return (
    <div className="space-y-1 rounded border border-slate-800 bg-slate-900/50 p-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-medium">{a.name}</span>{' '}
          <span className="text-xs text-slate-500">{a.apiEndpoint}</span>
          {!a.isActive && <span className="ml-2 text-xs text-amber-300">disconnected</span>}
        </div>
        <div className="flex gap-1">
          {(['off', 'test', 'all'] as WatiMode[]).map((m) => (
            <button
              key={m}
              disabled={!canManage || setMode.isPending}
              onClick={() => chooseMode(m)}
              title={MODE_TEXT[m]}
              className={`rounded px-2 py-0.5 text-xs ${a.mode === m ? (m === 'all' ? 'bg-emerald-700' : m === 'test' ? 'bg-sky-700' : 'bg-slate-600') : 'bg-slate-800 text-slate-400'}`}
            >
              {m === 'all' ? 'Live' : m === 'test' ? 'Test' : 'Off'}
            </button>
          ))}
        </div>
      </div>
      <div className="text-xs text-slate-400">
        {MODE_TEXT[a.mode]}
        {a.mode === 'test' ? ` (${a.testNumbers.map((n) => `+${n}`).join(', ')})` : ''} · handoff to{' '}
        {a.handoffEmails.length ? a.handoffEmails.join(', ') : <span className="text-amber-300">nobody set</span>} · last
        webhook {when(a.lastWebhookAt)} · connection{' '}
        {a.lastTestOk == null ? 'not tested' : a.lastTestOk ? `OK (${when(a.lastTestedAt)})` : 'FAILED'}
      </div>
      {a.lastError && <div className="text-xs text-red-300">Last error: {a.lastError}</div>}
      {test.data && !test.data.ok && <div className="text-xs text-red-300">Test failed: {test.data.error}</div>}
      {hook && (
        <div className="flex items-center gap-2 text-xs">
          <code className="break-all rounded bg-slate-800 px-1 py-0.5">{hook}</code>
          <button className="rounded bg-slate-700 px-1.5 py-0.5" onClick={() => navigator.clipboard?.writeText(hook)}>
            Copy
          </button>
        </div>
      )}
      {canManage && (
        <div className="flex flex-wrap gap-2 pt-1 text-xs">
          <button className="rounded bg-slate-700 px-2 py-0.5" disabled={test.isPending} onClick={() => test.mutate()}>
            {test.isPending ? 'Testing…' : 'Test connection'}
          </button>
          <button className="rounded bg-slate-700 px-2 py-0.5" onClick={() => reveal.mutate()}>
            Show webhook URL
          </button>
          <button
            className="rounded bg-slate-700 px-2 py-0.5"
            onClick={() => window.confirm('Make a new webhook URL? The old one stops working now; update it in WATI.') && rotate.mutate()}
          >
            New webhook URL
          </button>
          <button className="rounded bg-slate-700 px-2 py-0.5" onClick={() => setEditing(true)}>
            Edit
          </button>
        </div>
      )}
    </div>
  );
}

function AccountForm({ account, onDone }: { account?: WatiAccount; onDone: () => void }) {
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
  });
  const [created, setCreated] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const save = useMutation({
    mutationFn: async () => {
      const input: WatiAccountInput = {
        name: form.name.trim(),
        apiEndpoint: form.apiEndpoint.trim(),
        testNumbers: list(form.testNumbers),
        handoffEmails: list(form.handoffEmails),
        botOperatorEmail: form.botOperatorEmail.trim() || null,
        businessName: form.businessName.trim(),
        partLinkTemplate: form.partLinkTemplate.trim() || null,
        maxSilenceSeconds: Number(form.maxSilenceSeconds) || 180,
        isActive: form.isActive,
        ...(form.apiToken.trim() ? { apiToken: form.apiToken.trim() } : {}),
      };
      if (account) return { updated: await updateWatiAccount(account.id, input) };
      return { created: await createWatiAccount(input) };
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ['wati'] });
      if ('created' in result && result.created) setCreated(webhookUrl(`/api/wati/webhook/${result.created.webhookSecret}`));
      else onDone();
    },
  });

  if (created)
    return (
      <div className="space-y-2 rounded border border-emerald-800 bg-emerald-950/40 p-2 text-xs">
        <div className="font-medium text-emerald-200">Connected. It starts Off (records only).</div>
        <div>In WATI, open Webhooks, add this URL and tick the "Message Received" event:</div>
        <div className="flex items-center gap-2">
          <code className="break-all rounded bg-slate-800 px-1 py-0.5">{created}</code>
          <button className="rounded bg-slate-700 px-1.5 py-0.5" onClick={() => navigator.clipboard?.writeText(created)}>
            Copy
          </button>
        </div>
        <div>Then press Test connection, add your test numbers, and switch to Test.</div>
        <button className="rounded bg-slate-700 px-2 py-0.5" onClick={onDone}>
          Done
        </button>
      </div>
    );

  const field = (label: string, key: keyof typeof form, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block">
      <span className="text-xs text-slate-400">{label}</span>
      <input
        className="mt-0.5 w-full rounded bg-slate-800 px-2 py-1"
        value={String(form[key])}
        onChange={set(key)}
        {...props}
      />
    </label>
  );

  return (
    <form
      className="grid gap-2 rounded border border-slate-700 p-2 md:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {field('Name (for you)', 'name', { required: true, placeholder: 'e.g. PartsBazar360 UAE' })}
      {field('WATI API endpoint (WATI → API Docs)', 'apiEndpoint', {
        required: true,
        placeholder: 'https://live-mt-server.wati.io/123456',
      })}
      {field(account ? 'API token (leave empty to keep the saved one)' : 'API token (WATI → API Docs)', 'apiToken', {
        type: 'password',
        autoComplete: 'off',
        required: !account,
      })}
      {field('Sales agents to hand off to (WATI login emails, comma separated)', 'handoffEmails')}
      {field('Test WhatsApp numbers (with country code, comma separated)', 'testNumbers', {
        placeholder: '971501234567, 923001234567',
      })}
      {field('Business name the assistant uses', 'businessName')}
      {field('Bot operator email in WATI (only for Connect AI Agents)', 'botOperatorEmail')}
      {field('Part link for customers (optional, https URL with {id})', 'partLinkTemplate')}
      {field('Hand to a person if unanswered after (seconds)', 'maxSilenceSeconds', { type: 'number', min: 30, max: 3600 })}
      {account && (
        <label className="flex items-center gap-2 self-end text-xs">
          <input type="checkbox" checked={form.isActive} onChange={set('isActive')} /> Connected (untick to disconnect)
        </label>
      )}
      <div className="flex items-center gap-2 md:col-span-2">
        <button className="rounded bg-emerald-700 px-3 py-1 disabled:opacity-50" disabled={save.isPending} type="submit">
          {save.isPending ? 'Saving…' : account ? 'Save' : 'Connect'}
        </button>
        <button className="rounded bg-slate-700 px-3 py-1" type="button" onClick={onDone}>
          Cancel
        </button>
        {save.error && <span className="text-red-300">{(save.error as Error).message}</span>}
      </div>
    </form>
  );
}
