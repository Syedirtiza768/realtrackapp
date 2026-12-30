import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  Upload,
  Download,
  Loader2,
  AlertCircle,
  Info,
  Plus,
  History,
  CloudUpload,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { useUploadPipelineFile, type PipelineUploadProfileInput } from '../../lib/pipelineApi';
import { storeSupportsVertical, type ProductVertical } from '../../lib/verticalsApi';
import {
  PIPELINE_GRIDX_REQUIRED_HEADERS,
  PIPELINE_GRIDX_SAMPLE_PATH,
  validatePipelineGridxHeaders,
} from '../../lib/pipelineGridxFormat';
import { listTeams, PIPELINE_CONDITIONS, type PipelineConditionLabel } from '../../lib/teamsApi';
import { getStoresByChannel, getStoreProfiles } from '../../lib/multiStoreApi';
import {
  ebayMarketplaceIdToPipelineCode,
  PIPELINE_MARKETPLACE_LABELS,
  type PipelineMarketplaceCode,
} from '../../lib/pipelineMarketplaces';
import ProfileSelectors from '../catalog/ProfileSelectors';
import {
  EMPTY_PROFILE_SELECTION,
  defaultProfileSelection,
  type ProfileSelection,
} from '../catalog/profileUtils';
import type { Store } from '../../types/multiStore';
import { ProcessingStep } from './PipelineWizard';
import PipelineQueue from './PipelineQueue';
import ImageDrivePanel from '../image-drive/ImageDrivePanel';

export interface BulkUploadHandle {
  startUpload: () => void;
  focusUpload: () => void;
}

export default function PipelinePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeJobId = searchParams.get('job');
  const uploadRef = useRef<BulkUploadHandle>(null);
  const queueRef = useRef<HTMLDivElement>(null);

  const closeJob = useCallback(() => {
    setSearchParams({}, { replace: true });
  }, [setSearchParams]);

  const openJob = useCallback(
    (id: string) => {
      setSearchParams({ job: id }, { replace: true });
    },
    [setSearchParams],
  );

  const scrollToQueue = useCallback(() => {
    queueRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  if (activeJobId) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">Pipeline</h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1 text-sm">Job processing detail</p>
        </div>
        <ProcessingStep jobId={activeJobId} onBack={closeJob} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        onUploadHistory={scrollToQueue}
        onStartUpload={() => uploadRef.current?.startUpload()}
      />

      <BulkUploadCard ref={uploadRef} onJobCreated={openJob} />

      <div ref={queueRef}>
        <PipelineQueue onViewJob={openJob} />
      </div>
    </div>
  );
}

function PageHeader({
  onUploadHistory,
  onStartUpload,
}: {
  onUploadHistory: () => void;
  onStartUpload: () => void;
}) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">Pipeline</h1>
        <p className="text-slate-500 dark:text-slate-400 mt-1">
          Bulk upload parts, assign teams, and push inventory into the catalog.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onUploadHistory}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-600 px-3 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
        >
          <History className="h-4 w-4" />
          Upload History
        </button>
        <a
          href={PIPELINE_GRIDX_SAMPLE_PATH}
          download="pipeline-gridx-sample.xlsx"
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-600 px-3 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
        >
          <Download className="h-4 w-4" />
          Download Sample Input
        </a>
        <button
          type="button"
          onClick={onStartUpload}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
        >
          <Plus className="h-4 w-4" />
          Start Upload
        </button>
      </div>
    </div>
  );
}

const BulkUploadCard = forwardRef<BulkUploadHandle, { onJobCreated: (jobId: string) => void }>(
  function BulkUploadCard({ onJobCreated }, ref) {
    const cardRef = useRef<HTMLDivElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [dragOver, setDragOver] = useState(false);
    const [condition, setCondition] = useState<PipelineConditionLabel>('Used');
    const [vertical, setVertical] = useState<ProductVertical>('automotive');
    const [importMode, setImportMode] = useState<
      'legacy_gridx' | 'pre_enriched_febest_v1'
    >('legacy_gridx');
    const [teamId, setTeamId] = useState('');
    const [storeId, setStoreId] = useState('');
    const [profiles, setProfiles] = useState<ProfileSelection>(EMPTY_PROFILE_SELECTION);
    const [pendingFile, setPendingFile] = useState<File | null>(null);
    const [formatError, setFormatError] = useState<string | null>(null);
    const [extractedPartNumbers, setExtractedPartNumbers] = useState<string[]>([]);
    const { upload, uploading, progress, error } = useUploadPipelineFile();

    const { data: teams = [], isLoading: teamsLoading } = useQuery({
      queryKey: ['teams'],
      queryFn: ({ signal }) => listTeams(signal),
    });

    const { data: stores = [], isLoading: storesLoading } = useQuery({
      queryKey: ['pipeline-ebay-stores'],
      queryFn: () => getStoresByChannel('ebay'),
      staleTime: 60_000,
    });

    // Only offer stores that sell the selected vertical, so an automotive
    // upload can never be pointed at a fashion-only store.
    const activeStores = stores.filter(
      (s) => s.status === 'active' && storeSupportsVertical(s.verticalConfig, vertical),
    );

    const selectedTeamId = teamId || teams[0]?.id || '';
    const selectedStoreId = activeStores.some((s) => s.id === storeId)
      ? storeId
      : activeStores[0]?.id || '';
    const selectedStore = activeStores.find((s) => s.id === selectedStoreId) ?? null;
    const marketplace: PipelineMarketplaceCode | null = selectedStore
      ? ebayMarketplaceIdToPipelineCode(
          selectedStore.marketplaceLabel ?? selectedStore.ebayMarketplaceId,
        )
      : null;

    const { data: storeProfiles, isLoading: profilesLoading } = useQuery({
      queryKey: ['pipeline-store-profiles', selectedStoreId],
      queryFn: () => getStoreProfiles(selectedStoreId),
      enabled: !!selectedStoreId,
      staleTime: 60_000,
    });

    useEffect(() => {
      if (!storeProfiles || !selectedStore) return;
      setProfiles(defaultProfileSelection(storeProfiles, selectedStore));
    }, [storeProfiles, selectedStore]);

    const profileInput: PipelineUploadProfileInput | null =
      profiles.shippingProfileName &&
      profiles.returnProfileName &&
      profiles.paymentProfileName &&
      selectedStoreId &&
      marketplace
        ? {
            marketplace,
            storeId: selectedStoreId,
            importMode,
            shippingProfileName: profiles.shippingProfileName,
            returnProfileName: profiles.returnProfileName,
            paymentProfileName: profiles.paymentProfileName,
            fulfillmentPolicyId: profiles.fulfillmentPolicyId,
            paymentPolicyId: profiles.paymentPolicyId,
            returnPolicyId: profiles.returnPolicyId,
          }
        : null;

    const canUpload =
      !!selectedTeamId &&
      teams.length > 0 &&
      !!selectedStoreId &&
      activeStores.length > 0 &&
      !!marketplace &&
      !!profileInput;

    const submitUpload = useCallback(
      async (file: File) => {
        if (!canUpload || !profileInput) {
          alert('Select team, eBay store, and all three business profiles before uploading.');
          return;
        }
        try {
          const result = await upload(file, selectedTeamId, condition, profileInput, vertical);
          if (result?.job?.id) onJobCreated(result.job.id);
        } catch {
          // hook sets error
        }
      },
      [upload, selectedTeamId, condition, profileInput, vertical, canUpload, onJobCreated],
    );

    const handleFile = useCallback(async (file: File) => {
      const ext = file.name.split('.').pop()?.toLowerCase();
      if (!ext || !['xlsx', 'xls', 'csv'].includes(ext)) {
        setPendingFile(null);
        setFormatError('Please upload a CSV or XLSX file');
        return;
      }
      try {
        const XLSX = await import('xlsx');
        const buffer = await file.arrayBuffer();
        const wb = XLSX.read(buffer, { type: 'array' });
        if (importMode === 'pre_enriched_febest_v1') {
          const requiredSheets = ['Manifest', 'Products', 'Fitments'];
          const missingSheets = requiredSheets.filter((sheet) => !wb.SheetNames.includes(sheet));
          if (missingSheets.length > 0) {
            setPendingFile(null);
            setFormatError(
              `FEBEST workbook is missing required sheets: ${missingSheets.join(', ')}`,
            );
            return;
          }
          const rows = XLSX.utils.sheet_to_json(wb.Sheets.Products, {
            header: 1,
            defval: '',
          }) as unknown[][];
          const headerRow = (rows[0] ?? []) as unknown[];
          const pnIdx = headerRow.findIndex((h) => String(h ?? '').trim() === 'SKU / MPN');
          const partNums = pnIdx >= 0
            ? rows.slice(1).map((row) => String((row as unknown[])[pnIdx] ?? '').trim()).filter(Boolean)
            : [];
          setExtractedPartNumbers([...new Set(partNums)]);
          setFormatError(null);
          setPendingFile(file);
          return;
        }
        const sheetName =
          wb.SheetNames.find((n) => !/instruction/i.test(n)) || wb.SheetNames[0];
        const rows = sheetName
          ? (XLSX.utils.sheet_to_json(wb.Sheets[sheetName], {
              header: 1,
              defval: '',
            }) as unknown[][])
          : [];
        const check = validatePipelineGridxHeaders(rows);
        if (!check.ok) {
          setPendingFile(null);
          setFormatError(check.message);
          return;
        }
        setFormatError(null);
        setPendingFile(file);

        // Extract part numbers for Image Drive lookup
        const headerRow = rows[check.headers.length > 0 ? 0 : 0] as string[];
        const pnIdx = headerRow?.findIndex(
          (h: unknown) => /part\s*number/i.test(String(h ?? '')),
        );
        if (pnIdx !== undefined && pnIdx >= 0) {
          const partNums: string[] = [];
          for (let r = 1; r < rows.length; r++) {
            const row = rows[r] as unknown[];
            const pn = row?.[pnIdx] ? String(row[pnIdx]).trim() : '';
            if (pn && pn.toLowerCase() !== 'part number') partNums.push(pn);
          }
          setExtractedPartNumbers([...new Set(partNums)]);
        } else {
          setExtractedPartNumbers([]);
        }
      } catch (err) {
        setPendingFile(null);
        setFormatError(
          `Could not read file. Use the GridX sample input. (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    }, [importMode]);

    const startUpload = useCallback(() => {
      if (pendingFile) {
        void submitUpload(pendingFile);
      } else {
        cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        fileInputRef.current?.click();
      }
    }, [pendingFile, submitUpload]);

    useImperativeHandle(ref, () => ({
      startUpload,
      focusUpload: () => {
        cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        fileInputRef.current?.click();
      },
    }));

    return (
      <div ref={cardRef}>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <CloudUpload className="h-4 w-4 text-slate-500" />
            Bulk Upload
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <label className="block text-sm">
              <span className="font-medium text-slate-600 dark:text-slate-300">eBay Store</span>
              <select
                value={selectedStoreId}
                onChange={(e) => {
                  setStoreId(e.target.value);
                  setProfiles(EMPTY_PROFILE_SELECTION);
                }}
                disabled={storesLoading || activeStores.length === 0}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800"
              >
                {activeStores.length === 0 ? (
                  <option value="">No active eBay stores for this vertical</option>
                ) : (
                  activeStores.map((s: Store) => (
                    <option key={s.id} value={s.id}>
                      {s.storeName}
                    </option>
                  ))
                )}
              </select>
              {marketplace && (
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Marketplace: {marketplace} — {PIPELINE_MARKETPLACE_LABELS[marketplace]}
                </p>
              )}
            </label>
            <label className="block text-sm">
              <span className="font-medium text-slate-600 dark:text-slate-300">Import mode</span>
              <select
                value={importMode}
                onChange={(e) => {
                  setImportMode(e.target.value as 'legacy_gridx' | 'pre_enriched_febest_v1');
                  setPendingFile(null);
                  setFormatError(null);
                  setExtractedPartNumbers([]);
                }}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
              >
                <option value="legacy_gridx">Legacy GridX enrichment</option>
                <option value="pre_enriched_febest_v1">Pre-enriched FEBEST v1</option>
              </select>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                The server validates the exact FEBEST three-sheet schema before enqueueing.
              </p>
            </label>
            <label className="block text-sm">
              <span className="font-medium text-slate-600 dark:text-slate-300">Product vertical</span>
              <select
                value={vertical}
                onChange={(e) => {
                  setVertical(e.target.value as ProductVertical);
                  setStoreId('');
                  setProfiles(EMPTY_PROFILE_SELECTION);
                }}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
              >
                <option value="automotive">Automotive</option>
                <option value="business_industrial">Business &amp; Industrial</option>
                <option value="fashion">Fashion</option>
              </select>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Choose the eBay selling vertical for this upload.
              </p>
            </label>
            <label className="block text-sm">
              <span className="font-medium text-slate-600 dark:text-slate-300">Condition</span>
              <select
                value={condition}
                onChange={(e) => setCondition(e.target.value as PipelineConditionLabel)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800"
              >
                {PIPELINE_CONDITIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm sm:col-span-2 lg:col-span-3">
              <span className="font-medium text-slate-600 dark:text-slate-300">Team</span>
              <select
                value={selectedTeamId}
                onChange={(e) => setTeamId(e.target.value)}
                disabled={teamsLoading || teams.length === 0}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 sm:max-w-xs"
              >
                {teams.length === 0 ? (
                  <option value="">No teams available</option>
                ) : (
                  teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))
                )}
              </select>
            </label>
          </div>

          {selectedStore && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-700 dark:bg-slate-800/40">
              <p className="mb-3 text-xs font-medium text-slate-600 dark:text-slate-300">
                Business profiles (required) — applied to every listing in this upload unless a row already specifies different values.
                A row with a Weight Major (kg) gets this store&apos;s shipping policy for that weight instead.
              </p>
              <ProfileSelectors
                profiles={storeProfiles}
                loading={profilesLoading}
                storeLabel={selectedStore.storeName}
                value={profiles}
                onChange={setProfiles}
                disabled={!selectedStoreId}
              />
            </div>
          )}

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const file = e.dataTransfer.files?.[0];
              if (file) void handleFile(file);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`cursor-pointer rounded-lg border-2 border-dashed p-10 text-center transition ${
              dragOver
                ? 'border-blue-400 bg-blue-50 dark:bg-blue-500/10'
                : 'border-slate-200 hover:border-slate-400 dark:border-slate-600'
            } ${uploading ? 'pointer-events-none opacity-60' : ''}`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFile(file);
                e.target.value = '';
              }}
            />
            {uploading ? (
              <div className="space-y-2">
                <Loader2 className="mx-auto h-10 w-10 animate-spin text-blue-500" />
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  Uploading… {progress}%
                </p>
              </div>
            ) : (
              <>
                <Upload className="mx-auto mb-3 h-10 w-10 text-slate-400" />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  {pendingFile
                    ? pendingFile.name
                    : 'Drag and drop your file here or click to browse'}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {importMode === 'pre_enriched_febest_v1'
                    ? 'FEBEST v1 XLSX — exact Manifest, Products, and Fitments sheets required'
                    : 'GridX CSV/XLSX up to 50MB — headers must match the sample'}
                </p>
              </>
            )}
          </div>

          <div className="flex items-start gap-2 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-700 dark:bg-blue-500/10 dark:text-blue-300">
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Use{' '}
              <a
                href={PIPELINE_GRIDX_SAMPLE_PATH}
                download="pipeline-gridx-sample.xlsx"
                className="font-medium underline underline-offset-2"
                onClick={(e) => e.stopPropagation()}
              >
                Download Sample Input
              </a>{' '}
              and keep these header names unchanged:{' '}
              {PIPELINE_GRIDX_REQUIRED_HEADERS.join(', ')}. Renaming or duplicating
              headers (e.g. every column as &quot;Part Number&quot;) will be rejected.
              Team, store, and business profiles apply to every part in this upload.
            </span>
          </div>

          {extractedPartNumbers.length > 0 && !uploading && (
            <ImageDrivePanel
              partNumbers={extractedPartNumbers}
              compact={false}
            />
          )}

          {(formatError || error) && (
            <div className="flex items-center gap-2 text-sm text-red-500">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {formatError || error}
            </div>
          )}

          {pendingFile && !uploading && (
            <button
              type="button"
              onClick={() => void submitUpload(pendingFile)}
              disabled={!canUpload}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 py-2.5 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 sm:w-auto sm:px-6"
            >
              <Plus className="h-4 w-4" />
              Start Upload
            </button>
          )}
        </CardContent>
      </Card>
      </div>
    );
  },
);
