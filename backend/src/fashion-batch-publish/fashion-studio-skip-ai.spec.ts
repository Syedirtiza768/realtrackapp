import type { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import type { FashionListingPipeline, FashionPublishBatch, FashionPublishBatchItem, PipelineImage } from './entities/fashion-publish.entities.js';
import { FashionBatchPublishService } from './fashion-batch-publish.service.js';
import type { EnrichmentOutput } from './fashion-enrichment.service.js';
import { dropUnsentIssues } from './fashion-live-update.rules.js';
import { storedAiBlocks } from './fashion-studio.rules.js';

const photo = { index: 0, hash: 'h0', excluded: null, error: null, flags: [], sourceUrl: 'u', urls: {}, keys: {} } as unknown as PipelineImage;
const product = () =>
  ({ id: 'p1', organizationId: 'o1', vertical: 'fashion', sku: 'AV1', title: 'Nike Shirt', imageUrls: ['u'], verticalAttributes: {} }) as unknown as CatalogProduct;
const output = (extra: object = {}) =>
  ({
    verdict: 'PASS',
    overallConfidence: 'high',
    issues: [],
    imageFindings: [],
    authenticity: { risk: 'low', signals: [], note: '' },
    content: { prohibited: false, adult: false },
    ...extra,
  }) as unknown as EnrichmentOutput;

describe('storedAiBlocks', () => {
  it('keeps an earlier counterfeit verdict and drops doubts', () => {
    const blocks = storedAiBlocks(output({ authenticity: { risk: 'high', signals: ['wrong label'], note: 'fake label' } }), product(), [photo]);
    expect(blocks.map((b) => b.code)).toContain('COUNTERFEIT_SIGNAL');
    expect(blocks[0].message).toMatch(/earlier AI check/);
    expect(storedAiBlocks(output({ overallConfidence: 'low', authenticity: { risk: 'medium', signals: [], note: '' } }), product(), [photo])).toEqual([]);
  });

  it('a photo problem does not stop an update that sends no photos', () => {
    expect(dropUnsentIssues([{ code: 'NO_USABLE_IMAGES' }], ['title'])).toEqual([]);
    expect(dropUnsentIssues([{ code: 'NO_USABLE_IMAGES' }], ['photos'])).toHaveLength(1);
  });
});

/** The private studio steps, with only what they touch. */
function setup(o: { stored?: EnrichmentOutput | null; issues?: object[]; preflight?: object[]; live?: boolean; dryRun?: boolean; skipAi?: boolean } = {}) {
  const listing = o.live ? { api: 'inventory', listingId: '111', sku: 'AV1', offer: {} } : null;
  const s = Object.create(FashionBatchPublishService.prototype) as Record<string, jest.Mock | object>;
  Object.assign(s, {
    fashion: { account: jest.fn().mockResolvedValue({ primaryStoreId: 'st' }) },
    liveUpdate: { find: jest.fn().mockResolvedValue({ listing, checkError: null, conflict: null, note: null, endedTradingChannelId: null }) },
    imagePipeline: { process: jest.fn().mockResolvedValue({ images: [photo], masterUrls: ['m'] }) },
    enrichment: { enrich: jest.fn(), storedFor: jest.fn().mockResolvedValue({ current: o.stored ?? null, resolvedCodes: [] }) },
    productRepo: { create: jest.fn((x: object) => ({ ...x })) },
    db: { query: jest.fn().mockResolvedValue([]) },
    setState: jest.fn(),
    config: jest.fn().mockResolvedValue({}),
    evaluate: jest.fn().mockResolvedValue({ issues: o.issues ?? [], fixes: [], images: [photo], masterUrls: ['m'], fixed: {} }),
    storeEvaluation: jest.fn((p: FashionListingPipeline, e: { issues: never[] }) => { p.issues = e.issues; }),
    applyFixesToProduct: jest.fn(),
    buildPreflight: jest.fn().mockResolvedValue(o.preflight ?? []),
    audit: jest.fn(),
    finish: jest.fn(),
    publish: jest.fn(),
    updateLiveListing: jest.fn(),
    runAiFixer: jest.fn(),
  });
  const batch = { id: 'b1', mode: 'studio', skipAi: o.skipAi ?? true, aiFix: true, dryRun: !!o.dryRun, onExisting: 'update', updateFields: [], policyOverrides: {}, ebayAccountId: 'a', marketplaceId: 'EBAY_US', organizationId: 'o1' } as unknown as FashionPublishBatch;
  const pipeline = { issues: [], images: [], enrichmentId: null, publishAttempt: 0 } as unknown as FashionListingPipeline;
  const item = { id: 'i1' } as unknown as FashionPublishBatchItem;
  const run = () => (s as unknown as { processStudio: (...a: unknown[]) => Promise<void> }).processStudio(item, batch, product(), pipeline);
  return { s: s as Record<string, jest.Mock>, run, pipeline, item, enrich: (s.enrichment as { enrich: jest.Mock }).enrich };
}

describe('a Studio run that skips the AI check', () => {
  it('never calls the AI and publishes a new listing', async () => {
    const t = setup();
    await t.run();
    expect(t.enrich).not.toHaveBeenCalled();
    expect(t.s.runAiFixer).not.toHaveBeenCalled();
    expect(t.s.publish).toHaveBeenCalledTimes(1);
    expect(t.pipeline.issues.map((i) => i.code)).toContain('AI_SKIPPED');
  });

  it('updates a live listing', async () => {
    const t = setup({ live: true });
    await t.run();
    expect(t.s.updateLiveListing).toHaveBeenCalledTimes(1);
    expect(t.s.publish).not.toHaveBeenCalled();
    expect(t.enrich).not.toHaveBeenCalled();
  });

  it('check-only writes and publishes nothing', async () => {
    const t = setup({ dryRun: true });
    await t.run();
    expect(t.s.applyFixesToProduct).not.toHaveBeenCalled();
    expect(t.s.publish).not.toHaveBeenCalled();
    expect(t.s.finish).toHaveBeenCalledWith(t.item, t.pipeline, 'READY', null);
  });

  it('still stops on rule, readiness and earlier counterfeit issues', async () => {
    const rule = setup({ issues: [{ code: 'BRAND_MISSING', severity: 'review', message: 'x' }] });
    await rule.run();
    expect(rule.s.finish).toHaveBeenCalledWith(rule.item, rule.pipeline, 'NEEDS_REVIEW', null);
    const ready = setup({ preflight: [{ code: 'POLICY_MISSING', severity: 'review', message: 'x' }] });
    await ready.run();
    expect(ready.s.finish).toHaveBeenCalledWith(ready.item, ready.pipeline, 'NEEDS_REVIEW', null);
    const fake = setup({ stored: output({ authenticity: { risk: 'high', signals: [], note: 'fake' } }) });
    await fake.run();
    expect(fake.s.finish).toHaveBeenCalledWith(fake.item, fake.pipeline, 'BLOCKED', null);
    expect(fake.s.applyFixesToProduct).not.toHaveBeenCalled();
    for (const t of [rule, ready, fake]) expect(t.s.publish).not.toHaveBeenCalled();
  });

  it('a normal run still calls the AI', async () => {
    const t = setup({ skipAi: false });
    t.enrich.mockRejectedValue(new Error('down'));
    await t.run();
    expect(t.enrich).toHaveBeenCalledTimes(1);
    expect(t.s.finish).toHaveBeenCalledWith(t.item, t.pipeline, 'NEEDS_REVIEW', null);
  });
});

describe('who may start one', () => {
  const start = (dto: object, perms: string[], aiKey = false) => {
    const s = Object.create(FashionBatchPublishService.prototype) as { createBatch: (u: object, d: object) => Promise<unknown> };
    Object.assign(s, {
      organizations: { resolveOrganizationId: jest.fn().mockResolvedValue({ organizationId: 'o1' }) },
      verticals: { assertFeatureEnabled: jest.fn() },
      fashion: { account: jest.fn().mockResolvedValue({ id: 'a', primaryStoreId: 'st', connectionStatus: 'active', primaryStore: { ebayMarketplaceId: 'EBAY_US' }, marketplaces: [{ enabled: true, marketplaceId: 'EBAY_US' }] }) },
      stores: { assertStoreAccess: jest.fn() },
      validatePolicyOverrides: jest.fn().mockResolvedValue({}),
      enrichment: { isConfigured: () => aiKey },
      rbac: { userHasPermission: jest.fn((_u: string, k: string) => Promise.resolve(perms.includes(k))) },
      batchRepo: { create: jest.fn((x: object) => x), save: jest.fn((x: object) => Promise.resolve({ id: 'b', ...x })) },
    });
    const call = s.createBatch({ id: 'u1' }, { size: 1, ebayAccountId: 'a', mode: 'studio', catalogProductIds: ['p1'], waiting: true, ...dto });
    return { call, s: s as unknown as { batchRepo: { create: jest.Mock } } };
  };
  const all = ['fashion.publish.ai_auto', 'fashion.review', 'fashion.authenticity.review'];

  it('a live run needs the authenticity confirmation and the reviewer permissions', async () => {
    await expect(start({ dryRun: false, skipAi: true }, all).call).rejects.toThrow(/authentic/);
    await expect(start({ dryRun: false, skipAi: true, confirmAuthenticity: true }, ['fashion.publish.ai_auto']).call).rejects.toThrow(/reviewer/);
    const ok = start({ dryRun: false, skipAi: true, confirmAuthenticity: true, aiFix: true }, all);
    await ok.call;
    expect(ok.s.batchRepo.create).toHaveBeenCalledWith(expect.objectContaining({ skipAi: true, aiFix: false, confirmedByUserId: 'u1' }));
  });

  it('runs without the AI key only when the AI check is skipped', async () => {
    await expect(start({ dryRun: true }, []).call).rejects.toThrow(/Anthropic/);
    await expect(start({ dryRun: true, skipAi: true }, []).call).resolves.toBeTruthy();
  });
});
