import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react';
import {
  getGoogleDriveSync,
  startGoogleDriveSync,
  type GoogleDriveSyncRun,
} from '../../lib/imageDriveApi';

function summary(run: GoogleDriveSyncRun, running: boolean): string {
  const parts: string[] = [];
  if (running) {
    parts.push(run.imported ? `copying photos, ${run.imported} new so far` : 'checking for new photos');
  } else {
    parts.push(
      `last checked ${new Date(run.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`,
      run.imported ? `${run.imported} new` : 'no new photos',
    );
  }
  if (run.renamed) parts.push(`${run.renamed} moved to renamed folders`);
  if (run.remaining) parts.push(`${run.remaining.toLocaleString()} left to copy`);
  if (run.settling) parts.push(`${run.settling} waiting for the upload to finish`);
  if (run.loose) parts.push(`${run.loose} not in a part-number folder`);
  return parts.join(' · ');
}

/** Status of the Google Drive → Image Drive sync. Hidden until it is set up. */
export default function GoogleDriveSyncBar() {
  const queryClient = useQueryClient();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const { data } = useQuery({
    queryKey: ['image-drive-google-sync'],
    queryFn: getGoogleDriveSync,
    refetchInterval: (query) => (query.state.data?.running ? 5_000 : 60_000),
  });

  // New folders show up without a page reload once a run ends.
  const wasRunning = useRef(false);
  const running = data?.running ?? false;
  useEffect(() => {
    if (wasRunning.current && !running) {
      queryClient.invalidateQueries({ queryKey: ['image-drive-folders'] });
      queryClient.invalidateQueries({ queryKey: ['image-drive-stats'] });
    }
    wasRunning.current = running;
  }, [running, queryClient]);

  if (!data || (!data.configured && !data.setupError)) return null;

  const { lastRun, totals } = data;
  const error =
    startError ??
    data.setupError ??
    (!running && lastRun?.status === 'failed' ? lastRun.error : null);

  const stale = data.staleCatalogue ?? [];

  const syncNow = async () => {
    setStarting(true);
    setStartError(null);
    try {
      await startGoogleDriveSync();
      await queryClient.invalidateQueries({ queryKey: ['image-drive-google-sync'] });
    } catch (err) {
      setStartError(err instanceof Error ? err.message : 'Could not start the sync');
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-200 bg-white px-6 py-2 text-sm dark:border-slate-700 dark:bg-slate-800">
      <span className="font-medium text-slate-700 dark:text-slate-200">Google Drive</span>
      {error ? (
        <span className="inline-flex items-center gap-1.5 text-red-600 dark:text-red-400" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {error}
        </span>
      ) : (
        <span className="text-slate-500 dark:text-slate-400">
          {lastRun ? summary(lastRun, running) : 'waiting for the first check'}
          {totals.failed > 0 && ` · ${totals.failed} could not be copied`}
        </span>
      )}
      {lastRun?.renameWarning && (
        <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {lastRun.renameWarning}
        </span>
      )}
      {stale.length > 0 && (
        <details className="w-full text-amber-700 dark:text-amber-400">
          <summary className="cursor-pointer">
            Catalogue records still under an old part number: {stale.length}
            {stale.length === 20 && ' or more'}
          </summary>
          <ul className="mt-1">
            {stale.map((record) => (
              <li key={record.sku}>
                {record.sku}: {record.oldNumber} is now {record.newNumber} in Google Drive
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="ml-auto flex items-center gap-3">
        {data.folderUrl && (
          <a
            href={data.folderUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open folder
          </a>
        )}
        <button
          onClick={syncNow}
          disabled={running || starting || !data.configured}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200 dark:hover:bg-slate-600"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} />
          {running ? 'Syncing' : 'Sync now'}
        </button>
      </div>
    </div>
  );
}
