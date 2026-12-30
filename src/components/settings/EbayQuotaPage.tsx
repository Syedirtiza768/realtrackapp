import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { fetchWithAuth } from '../../lib/authApi';

interface Quota {
  key: string;
  label: string;
  used: number;
  limit: number;
  remaining: number;
  reset: string | null;
}

const USED_FOR: Record<string, string> = {
  browse: 'Finding other sellers’ listings of a part: prices, categories and vehicles',
  taxonomy: 'eBay’s categories and the item specifics each one asks for',
  trading: 'Changing, ending and reading listings, and taking sold parts off other stores',
  create: 'Putting new listings on eBay',
};

/** What is left today of eBay's call limits, which all stores share. */
export default function EbayQuotaPage() {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['ebay-quota'],
    queryFn: () => fetchWithAuth<{ checkedAt: string; quotas: Quota[] }>('/api/ebay/quota'),
    refetchInterval: 60_000,
    retry: 1,
  });

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6 text-slate-900 dark:text-slate-100">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">eBay quota</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Calls to eBay left today. All stores share these limits.
          </p>
        </div>
        <button
          onClick={() => void refetch()}
          disabled={isFetching}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200 dark:hover:bg-slate-600"
        >
          <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error.message}
        </p>
      )}
      {!data && !error && <p className="text-sm text-slate-500 dark:text-slate-400">Asking eBay</p>}

      {data && (
        <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
          {data.quotas.map((q) => {
            const share = q.limit ? q.remaining / q.limit : 0;
            const colour = share <= 0 ? 'bg-red-600' : share < 0.15 ? 'bg-amber-500' : 'bg-blue-600';
            return (
              <li key={q.key} className="space-y-2 p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <span className="font-medium">{q.label}</span>
                  <span className="text-sm tabular-nums">
                    <span className="font-semibold">{q.remaining.toLocaleString()}</span> of{' '}
                    {q.limit.toLocaleString()} left
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
                  <div className={`h-full ${colour}`} style={{ width: `${share * 100}%` }} />
                </div>
                <div className="flex flex-wrap justify-between gap-x-4 text-xs text-slate-500 dark:text-slate-400">
                  <span>{USED_FOR[q.key]}</span>
                  {q.reset && (
                    <span>
                      Full again{' '}
                      {new Date(q.reset).toLocaleString([], {
                        weekday: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {data && (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Checked {new Date(data.checkedAt).toLocaleTimeString()}. eBay’s own count can be a few minutes behind.
        </p>
      )}
    </div>
  );
}
