import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { usePermissions } from '../../../hooks/usePermissions';
import { Drawer, PrimaryButton, btn } from '../../stock/stockUi';
import { ENGINE_CONDITIONS, PART_CLASSES, PRODUCTION, REVIEW, SOURCES, pimWrite, type PimMetadata, type PimProduct } from './pimApi';
import { PimInput, PimSelect, field, link } from './pimUi';

export default function PimProductReview({ org, item, onClose, onSaved }: {
  org: string;
  item: PimProduct;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { has } = usePermissions();
  const { user } = useAuth();
  const [metadata, setMetadata] = useState<PimMetadata>({
    pimStockSource: item.pimStockSource ?? null,
    pimProductionType: item.pimProductionType ?? null,
    pimProducedOn: item.pimProducedOn ?? null,
    pimStockedOn: item.pimStockedOn ?? null,
    pimPartClass: item.pimPartClass ?? null,
    pimEngineCondition: item.pimEngineCondition ?? null,
    pimBinReference: item.pimBinReference ?? null,
  });
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const canEdit = has('catalog.update');
  const canApprove = has('pim.review.approve') && item.pimReviewState === 'submitted'
    && item.pimReviewEvidence.submittedBy !== user?.id;
  const dirty = Object.entries(metadata).some(([key, value]) => (item[key as keyof PimMetadata] ?? null) !== value);
  const set = <K extends keyof PimMetadata>(key: K, value: PimMetadata[K]) => setMetadata((current) => ({ ...current, [key]: value }));

  async function action(kind: 'save' | 'submit' | 'approve') {
    setBusy(true);
    setError('');
    try {
      const path = `products/${item.id}`;
      if (kind === 'save') {
        const changed = Object.fromEntries(Object.entries(metadata).filter(([key, value]) => (item[key as keyof PimMetadata] ?? null) !== value));
        await pimWrite(path, org, 'PATCH', changed);
      } else {
        await pimWrite(`${path}/${kind}`, org, 'POST', kind === 'submit' ? { note } : {});
      }
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void action('save');
  }

  return <Drawer title="PIM part review" subtitle={item.title} onClose={onClose}>
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap gap-3">
        <Link to={`/auto-parts/catalog/products/${item.id}`} className={link}>Open photos and product details</Link>
        {has('ebay.publish') && <Link to={`/auto-parts/catalog/products/${item.id}/publish/ebay`} className={link}>Validate for eBay</Link>}
      </div>
      <form className="space-y-3" onSubmit={submit}>
        <fieldset disabled={!canEdit || busy} className="grid gap-3 sm:grid-cols-2">
          <PimSelect label="Stock source" options={SOURCES} blank="Unclassified" value={metadata.pimStockSource ?? ''}
            onChange={(value) => setMetadata((current) => ({ ...current, pimStockSource: (value || null) as PimMetadata['pimStockSource'], pimProductionType: value === 'blackline' ? current.pimProductionType : null }))} />
          <PimSelect label="Production type" options={PRODUCTION} blank="Unassigned" value={metadata.pimProductionType ?? ''} disabled={metadata.pimStockSource !== 'blackline'}
            onChange={(value) => set('pimProductionType', (value || null) as PimMetadata['pimProductionType'])} />
          <PimSelect label="Part class" options={PART_CLASSES} blank="Unclassified" value={metadata.pimPartClass ?? ''}
            onChange={(value) => setMetadata((current) => ({ ...current, pimPartClass: (value || null) as PimMetadata['pimPartClass'], pimEngineCondition: value === 'engine' ? current.pimEngineCondition : null }))} />
          <PimSelect label="Engine condition" options={ENGINE_CONDITIONS} blank="Unrecorded" value={metadata.pimEngineCondition ?? ''} disabled={metadata.pimPartClass !== 'engine'}
            onChange={(value) => set('pimEngineCondition', (value || null) as PimMetadata['pimEngineCondition'])} />
          <PimInput label="Produced on" type="date" value={metadata.pimProducedOn ?? ''} onChange={(e) => set('pimProducedOn', e.target.value || null)} />
          <PimInput label="Stocked on" type="date" value={metadata.pimStockedOn ?? ''} onChange={(e) => set('pimStockedOn', e.target.value || null)} />
          <div className="sm:col-span-2">
            <PimInput label="SellerPundit QR or bin reference" maxLength={120} value={metadata.pimBinReference ?? ''} onChange={(e) => set('pimBinReference', e.target.value || null)} />
          </div>
        </fieldset>
        {canEdit && <PrimaryButton type="submit" disabled={busy || !dirty}>Save classification</PrimaryButton>}
      </form>
      <section className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-700">
        <h3 className="font-semibold">{REVIEW[item.pimReviewState]}</h3>
        {item.pimReviewEvidence.note && <p className="whitespace-pre-wrap">{item.pimReviewEvidence.note}</p>}
        {canEdit && item.pimReviewState === 'pending' && <>
          <label className="block font-medium">Inspection notes
            <textarea className={field} rows={4} maxLength={1200} value={note} disabled={busy || dirty}
              onChange={(event) => setNote(event.target.value)} placeholder="Record what you checked on the physical part and photos." />
          </label>
          <button className={btn} type="button" disabled={busy || dirty || !note.trim()} onClick={() => void action('submit')}>Submit to owner</button>
        </>}
        {canApprove && <PrimaryButton type="button" disabled={busy || dirty} onClick={() => void action('approve')}>Approve inspection</PrimaryButton>}
      </section>
      {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
    </div>
  </Drawer>;
}
