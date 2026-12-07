import type { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import type { EbayAspect } from '../channels/ebay/ebay-api.types.js';
import type { PipelineImage } from './entities/fashion-publish.entities.js';
import { decide } from './fashion-compliance.rules.js';
import {
  applyPatchToProduct,
  buildEnrichmentPatch,
  parseEnrichmentOutput,
  sizeTypesForSize,
  type EnrichmentOutput,
} from './fashion-enrichment.service.js';
import { ENRICHMENT_SYSTEM_PROMPT, listingDataForPrompt } from './fashion-enrichment.service.js';
import {
  baseSku,
  groupIssues,
  groupStart,
  trackStatus,
  measurementSummary,
  measurementUnit,
  parseSkuInput,
  policiesOf,
  studioGateIssues,
  studioImageDecisions,
  studioModelIssues,
  studioPolicies,
  studioTargets,
  withoutResolved,
} from './fashion-studio.rules.js';

const img = (
  index: number,
  extra: Partial<PipelineImage> = {},
): PipelineImage => ({
  index,
  sourceUrl: `https://img/${index}.jpg`,
  hash: `h${index}`,
  width: 1600,
  height: 1200,
  bytes: 1,
  format: 'jpeg',
  keys: {},
  urls: { ebay_master: `m${index}` },
  flags: [],
  excluded: null,
  error: null,
  ...extra,
});

const product = (patch: Partial<CatalogProduct> = {}): CatalogProduct =>
  ({
    id: 'p1',
    organizationId: 'o1',
    sku: 'AV1-001',
    title: 'Ralph Lauren shirt',
    brand: 'Ralph Lauren',
    description: 'Short text',
    price: 30,
    quantity: 1,
    conditionId: '3000',
    conditionLabel: 'Pre-owned - Good',
    categoryId: '57990',
    categoryName: 'Casual Button-Down Shirts',
    imageUrls: ['https://img/0.jpg', 'https://img/1.jpg', 'https://img/2.jpg'],
    verticalAttributes: { categoryFamily: 'clothing' },
    ...patch,
  }) as unknown as CatalogProduct;

const output = (patch: Partial<EnrichmentOutput> = {}): EnrichmentOutput => ({
  verdict: 'PASS',
  overallConfidence: 'high',
  imageFindings: [
    { hash: 'h0', kind: 'ok', keep: true, note: '' },
    { hash: 'h1', kind: 'label_or_tag', keep: true, note: '' },
    { hash: 'h2', kind: 'ok', keep: true, note: '' },
  ],
  leadPhotoHash: 'h0',
  labelReadings: {
    brand: 'Polo Ralph Lauren',
    size: 'L',
    material: null,
    countryOfManufacture: null,
    other: null,
  },
  authenticity: { risk: 'low', signals: [], note: '' },
  visibleBrands: [],
  logoMatchesDeclaredBrand: true,
  title: 'Polo Ralph Lauren Mens Oxford Button-Down Shirt Blue Large',
  titleConfidence: 'high',
  brand: 'Polo Ralph Lauren',
  itemSpecifics: [],
  descriptionHtml: '<p>Blue oxford shirt.</p><script>x()</script>',
  descriptionConfidence: 'high',
  issues: [],
  ...patch,
});

const aspect = (
  name: string,
  mode: 'FREE_TEXT' | 'SELECTION_ONLY',
  required: boolean,
  values: Array<string | [string, string[]]> = [],
): EbayAspect => ({
  localizedAspectName: name,
  aspectConstraint: {
    aspectDataType: 'STRING',
    aspectMode: mode,
    aspectRequired: required,
    aspectUsage: 'RECOMMENDED',
  },
  aspectValues: values.map((v) =>
    Array.isArray(v)
      ? {
          localizedValue: v[0],
          valueConstraints: [
            {
              applicableForLocalizedAspectName: 'Size Type',
              applicableForLocalizedAspectValues: v[1],
            },
          ],
        }
      : { localizedValue: v },
  ),
});

describe('parseSkuInput', () => {
  it('splits on commas, tabs and semicolons and drops duplicates', () => {
    expect(parseSkuInput('A1, A2;A3\tA1')).toEqual(['A1', 'A2', 'A3']);
  });
  it('keeps one SKU per line when lines have no separators (SKUs with spaces survive)', () => {
    expect(parseSkuInput('AV18 -4809\nFA1-2\n\n')).toEqual([
      'AV18 -4809',
      'FA1-2',
    ]);
  });
  it('splits a single line on spaces', () => {
    expect(parseSkuInput('A1 A2  A3')).toEqual(['A1', 'A2', 'A3']);
  });
  it('maps alias SKUs to the base SKU', () => {
    expect(baseSku('FA15-2108-RT3K9')).toBe('FA15-2108');
    expect(baseSku('FA15-2108')).toBe('FA15-2108');
  });
});

describe('parseEnrichmentOutput', () => {
  it('maps photo numbers to hashes and validates enums', () => {
    const sent = [img(4), img(7)];
    const out = parseEnrichmentOutput(
      {
        verdict: 'FIXABLE',
        overallConfidence: 'weird',
        imageFindings: [
          { photo: 1, kind: 'branded_card', keep: false, note: 'card' },
          { photo: 9, kind: 'ok', keep: true },
        ],
        leadPhoto: 0,
        labelReadings: {},
        authenticity: { risk: 'low', signals: [], note: '' },
        title: 'T',
        itemSpecifics: [
          { name: 'Size', values: ['L'], confidence: 'high', source: 'label' },
          { name: '', values: ['x'] },
        ],
        issues: [
          {
            code: 'NOPE',
            severity: 'fix',
            message: 'm',
            photo: 1,
            fixField: 'dropPhoto',
            fixValue: '1',
          },
        ],
      },
      sent,
    );
    expect(out.verdict).toBe('FIXABLE');
    expect(out.overallConfidence).toBe('low');
    expect(out.imageFindings).toEqual([
      { hash: 'h7', kind: 'branded_card', keep: false, note: 'card' },
    ]);
    expect(out.leadPhotoHash).toBe('h4');
    expect(out.itemSpecifics).toHaveLength(1);
    expect(out.issues[0]).toMatchObject({
      code: 'OTHER',
      photoHash: 'h7',
      fixField: 'dropPhoto',
      fixValue: 'h7',
    });
  });
  it('rejects a reply without verdict or title', () => {
    expect(() => parseEnrichmentOutput({ title: 'x' }, [])).toThrow(/verdict/);
    expect(() => parseEnrichmentOutput({ verdict: 'PASS' }, [])).toThrow(
      /title/,
    );
  });
  it('treats an unknown authenticity risk as high', () => {
    const out = parseEnrichmentOutput(
      { verdict: 'PASS', title: 'x', authenticity: {} },
      [],
    );
    expect(out.authenticity.risk).toBe('high');
  });
});

describe('buildEnrichmentPatch', () => {
  const aspects = [
    aspect('Size', 'SELECTION_ONLY', true, [
      ['L', ['Regular', 'Big & Tall']],
      ['54', ['Big & Tall']],
    ]),
    aspect('Size Type', 'SELECTION_ONLY', true, ['Regular', 'Big & Tall']),
    aspect('Department', 'SELECTION_ONLY', true, ['Men', 'Women']),
    aspect('Color', 'FREE_TEXT', false),
  ];
  const images = [img(0), img(1), img(2)];

  it('writes high-confidence fields, sanitizes HTML and adds the condition line in code', () => {
    const patch = buildEnrichmentPatch(
      product(),
      output({
        itemSpecifics: [
          { name: 'size', values: ['l'], confidence: 'high', source: 'label' },
          {
            name: 'Size Type',
            values: ['Regular'],
            confidence: 'high',
            source: 'label',
          },
          {
            name: 'Department',
            values: ['Men'],
            confidence: 'high',
            source: 'photo',
          },
          {
            name: 'Color',
            values: ['Blue'],
            confidence: 'medium',
            source: 'photo',
          },
        ],
      }),
      aspects,
      images,
    );
    expect(patch.title).toBe(
      'Polo Ralph Lauren Mens Oxford Button-Down Shirt Blue Large',
    );
    expect(patch.attributes.size).toBe('L');
    expect(patch.attributes.department).toBe('Men');
    expect(patch.attributes.color).toBeUndefined();
    expect(
      patch.issues.find((i) => i.code === 'LOW_CONFIDENCE')?.fix,
    ).toMatchObject({ field: 'aspect:Color', to: 'Blue' });
    expect(patch.description).toContain('<p>Blue oxford shirt.</p>');
    expect(patch.description).not.toContain('script');
    expect(patch.description).toContain(
      '<strong>Condition:</strong> Pre-owned - Good',
    );
    // Brand: label confirms, so it replaces the stored brand.
    expect(patch.brand).toBe('Polo Ralph Lauren');
  });

  it('refuses values off eBay list and flags Size Type pairing and missing required aspects', () => {
    const patch = buildEnrichmentPatch(
      product(),
      output({
        itemSpecifics: [
          {
            name: 'Size',
            values: ['XLT'],
            confidence: 'high',
            source: 'label',
          },
        ],
      }),
      aspects,
      images,
    );
    expect(patch.attributes.size).toBeUndefined();
    expect(patch.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['SIZE_NOT_ALLOWED', 'MISSING_REQUIRED_ASPECT']),
    );

    const pairing = buildEnrichmentPatch(
      product({
        verticalAttributes: {
          categoryFamily: 'clothing',
          size: '54',
          sizeType: 'Regular',
          department: 'Men',
        } as never,
      }),
      output(),
      aspects,
      images,
    );
    const mismatch = pairing.issues.find(
      (i) => i.code === 'SIZE_TYPE_MISMATCH',
    );
    expect(mismatch?.fix).toMatchObject({
      field: 'aspect:Size Type',
      to: 'Big & Tall',
    });
  });

  it('never overwrites a stored value unless the label says so, and never writes web-only facts', () => {
    const patch = buildEnrichmentPatch(
      product({
        verticalAttributes: {
          categoryFamily: 'clothing',
          department: 'Women',
        } as never,
      }),
      output({
        itemSpecifics: [
          {
            name: 'Department',
            values: ['Men'],
            confidence: 'high',
            source: 'photo',
          },
          {
            name: 'Color',
            values: ['Navy'],
            confidence: 'high',
            source: 'web',
          },
        ],
      }),
      aspects,
      images,
    );
    expect(patch.attributes.department).toBeUndefined();
    expect(patch.attributes.color).toBeUndefined();
    expect(patch.issues.find((i) => i.code === 'ASPECT_DIFFERS')?.fix?.to).toBe(
      'Men',
    );
  });

  it('keeps fields a person fixed in the report', () => {
    const patch = buildEnrichmentPatch(
      product({
        verticalAttributes: {
          categoryFamily: 'clothing',
          _studioFixedFields: ['title', 'aspect:Size'],
        } as never,
      }),
      output({
        itemSpecifics: [
          { name: 'Size', values: ['L'], confidence: 'high', source: 'label' },
        ],
      }),
      aspects,
      images,
    );
    expect(patch.title).toBeUndefined();
    expect(patch.attributes.size).toBeUndefined();
  });

  it('moves the lead photo by hash', () => {
    const p = product();
    const patch = buildEnrichmentPatch(
      p,
      output({ leadPhotoHash: 'h2' }),
      aspects,
      images,
    );
    expect(patch.leadPhotoUrl).toBe('https://img/2.jpg');
    applyPatchToProduct(p, patch);
    expect(p.imageUrls[0]).toBe('https://img/2.jpg');
    expect(p.imageUrls).toHaveLength(3);
  });

  it('reads Size Type constraints', () => {
    expect(sizeTypesForSize(aspects, 'l')).toEqual(['Regular', 'Big & Tall']);
    expect(sizeTypesForSize(aspects, 'M')).toEqual([]);
  });
});

describe('studio image decisions', () => {
  it('drops store graphics and stock shots while a real photo remains', () => {
    const r = studioImageDecisions(
      output({
        imageFindings: [
          { hash: 'h0', kind: 'ok', keep: true, note: '' },
          { hash: 'h1', kind: 'branded_card', keep: false, note: '' },
          { hash: 'h2', kind: 'stock_or_model', keep: false, note: '' },
        ],
      }),
      [img(0), img(1), img(2)],
    );
    expect([...r.drops.keys()]).toEqual([1, 2]);
    expect(r.issues.every((i) => i.autoFixed || i.severity === 'info')).toBe(
      true,
    );
  });
  it('removes nothing and asks for photos when only stock shots exist', () => {
    const r = studioImageDecisions(
      output({
        imageFindings: [
          { hash: 'h0', kind: 'stock_or_model', keep: false, note: '' },
        ],
      }),
      [img(0)],
    );
    expect(r.drops.size).toBe(0);
    expect(r.issues[0]).toMatchObject({
      code: 'STOCK_OR_MODEL_LEAD_PHOTO',
      severity: 'review',
    });
  });
  it('blocks placeholder-only listings', () => {
    const r = studioImageDecisions(
      output({
        imageFindings: [
          { hash: 'h0', kind: 'placeholder', keep: false, note: '' },
        ],
      }),
      [img(0)],
    );
    expect(r.issues[0]).toMatchObject({
      code: 'PLACEHOLDER_ONLY',
      severity: 'block',
    });
  });
});

describe('auto-publish gate', () => {
  it('passes a clean, high-confidence, low-risk result', () => {
    const issues = studioGateIssues(output(), product(), []);
    expect(decide(issues)).toBe('PASS');
  });
  it('holds medium confidence, medium authenticity risk, zero quantity', () => {
    const issues = studioGateIssues(
      output({
        overallConfidence: 'medium',
        authenticity: { risk: 'medium', signals: ['team jersey'], note: '' },
      }),
      product({ quantity: 0 }),
      [],
    );
    expect(issues.map((i) => i.code)).toEqual([
      'LOW_CONFIDENCE',
      'AUTHENTICITY_RISK',
      'QUANTITY_ZERO',
    ]);
    expect(decide(issues)).toBe('NEEDS_REVIEW');
  });
  it('blocks counterfeit signs and AI BLOCK verdicts', () => {
    expect(
      decide(
        studioGateIssues(
          output({
            authenticity: { risk: 'high', signals: ['logo'], note: '' },
          }),
          product(),
          [],
        ),
      ),
    ).toBe('BLOCKED');
    expect(
      decide(studioGateIssues(output({ verdict: 'BLOCK' }), product(), [])),
    ).toBe('BLOCKED');
  });
  it('accepted codes drop out, block issues never do', () => {
    const issues = studioGateIssues(
      output({
        overallConfidence: 'low',
        authenticity: { risk: 'high', signals: [], note: '' },
      }),
      product(),
      [],
    );
    const left = withoutResolved(issues, [
      'LOW_CONFIDENCE',
      'COUNTERFEIT_SIGNAL',
    ]);
    expect(left.map((i) => i.code)).toEqual(['COUNTERFEIT_SIGNAL']);
  });
  it('data-checked codes stay until the data is right, even when marked resolved', () => {
    const issues = [
      { code: 'MISSING_REQUIRED_ASPECT', severity: 'review' as const, message: 'Inseam' },
      { code: 'MISSING_REQUIRED_ASPECT', severity: 'review' as const, message: 'Size' },
      { code: 'QUANTITY_ZERO', severity: 'review' as const, message: 'q' },
      { code: 'LOW_CONFIDENCE', severity: 'review' as const, message: 'l' },
    ];
    const left = withoutResolved(issues, ['MISSING_REQUIRED_ASPECT', 'QUANTITY_ZERO', 'LOW_CONFIDENCE']);
    expect(left.map((i) => i.code)).toEqual(['MISSING_REQUIRED_ASPECT', 'MISSING_REQUIRED_ASPECT', 'QUANTITY_ZERO']);
  });
  it('clears an accepted rule-check issue such as a collaboration check', () => {
    const rules = [
      { code: 'BRAND_COLLAB_CHECK', severity: 'review' as const, message: 'confirm the collaboration' },
      { code: 'PRICE_MISSING', severity: 'review' as const, message: 'no price' },
    ];
    expect(withoutResolved(rules, ['BRAND_COLLAB_CHECK', 'PRICE_MISSING']).map((i) => i.code)).toEqual(['PRICE_MISSING']);
  });
  it("lets a resolved code clear Claude's own note even when the code is data-checked", () => {
    const notes = [
      { code: 'MISSING_REQUIRED_ASPECT', severity: 'review' as const, message: 'Department is required, but…' },
      { code: 'LOGO_BRAND_MISMATCH', severity: 'block' as const, message: 'logo' },
    ];
    const left = withoutResolved(notes, ['MISSING_REQUIRED_ASPECT', 'LOGO_BRAND_MISMATCH'], { keepDataChecked: false });
    expect(left.map((i) => i.code)).toEqual(['LOGO_BRAND_MISMATCH']);
  });
  it('turns model issues into fixes with the current photo position', () => {
    const issues = studioModelIssues(
      output({
        issues: [
          {
            code: 'BRANDED_CARD_PHOTO',
            severity: 'fix',
            message: 'card',
            photoHash: 'h2',
            fixField: 'dropPhoto',
            fixValue: 'h2',
          },
        ],
      }),
      product(),
      [img(0), img(1), img(2)],
    );
    expect(issues[0]).toMatchObject({
      severity: 'review',
      imageIndex: 2,
      fix: { field: 'dropPhoto', to: 'h2', label: 'Remove photo 3' },
    });
  });
});

describe('measurement unit fix', () => {
  it('summarises imported measurements without zero values', () => {
    expect(
      measurementSummary(
        JSON.stringify([
          { Name: 'Shoulder Width', Label: 'A', Value: 0 },
          { Name: 'Chest / Bust', Label: 'B', Value: 21.5 },
          { Name: 'Body Length', Label: 'D', Value: 28 },
        ]),
      ),
    ).toBe('Chest / Bust 21.5 · Body Length 28');
    expect(measurementSummary(null)).toBeNull();
    expect(measurementSummary('Chest 50 x Length 70')).toBe('Chest 50 x Length 70');
  });
  it('accepts only inches or centimetres', () => {
    expect(measurementUnit('Inches')).toBe('in');
    expect(measurementUnit(' cm ')).toBe('cm');
    expect(measurementUnit('mm')).toBeNull();
  });
});

describe('groupIssues fix state', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    productId: 'a',
    sku: 'A',
    title: 'a',
    thumbnail: null,
    state: 'NEEDS_REVIEW',
    issues: [
      {
        code: 'OTHER',
        severity: 'review' as const,
        message: 'material',
        fix: { field: 'aspect:Material', from: null, to: 'Wool', label: 'Set Material' },
      },
      {
        code: 'OTHER',
        severity: 'review' as const,
        message: 'title',
        fix: { field: 'title', from: null, to: 'T', label: 'Use T' },
      },
      { code: 'QUANTITY_ZERO', severity: 'review' as const, message: 'q' },
      { code: 'LOGO_BRAND_MISMATCH', severity: 'block' as const, message: 'logo' },
    ],
    ...over,
  });

  it('keeps every suggested fix of a code on a row and lists the other open codes', () => {
    const other = groupIssues([row()]).find((g) => g.code === 'OTHER')!;
    expect(other.rows[0].fixes.map((f) => f.field)).toEqual(['aspect:Material', 'title']);
    expect(other.fixable).toBe(1);
    expect(other.rows[0].otherCodes).toEqual(['QUANTITY_ZERO', 'LOGO_BRAND_MISMATCH']);
  });

  it('marks resolved codes done per code, never for block issues', () => {
    const groups = groupIssues([
      row({ resolvedCodes: ['OTHER', 'LOGO_BRAND_MISMATCH'], held: true }),
    ]);
    const by = Object.fromEntries(groups.map((g) => [g.code, g]));
    expect(by.OTHER.rows[0].done).toBe(true);
    expect(by.OTHER.done).toBe(1);
    expect(by.QUANTITY_ZERO.rows[0].done).toBe(false);
    expect(by.LOGO_BRAND_MISMATCH.rows[0].done).toBe(false);
    expect(by.OTHER.rows[0].held).toBe(true);
    // Fully done groups sort last.
    expect(groups[groups.length - 1].code).toBe('OTHER');
  });

  it('leaves out rows that a later run checked again', () => {
    expect(groupIssues([row({ checkedLater: true })])).toEqual([]);
  });
});

describe('groupIssues', () => {
  it('counts a row once when it carries the same code twice', () => {
    const groups = groupIssues([
      {
        productId: 'a',
        sku: 'A',
        title: 'a',
        thumbnail: null,
        state: 'NEEDS_REVIEW',
        issues: [
          { code: 'LOW_CONFIDENCE', severity: 'review', message: 'title low' },
          {
            code: 'LOW_CONFIDENCE',
            severity: 'review',
            message: 'overall low',
            fix: { field: 'title', from: null, to: 'T', label: 'Use T' },
          },
        ],
      },
    ]);
    expect(groups[0]).toMatchObject({
      code: 'LOW_CONFIDENCE',
      count: 1,
      fixable: 1,
    });
    expect(groups[0].rows).toHaveLength(1);
    expect(groups[0].rows[0].message).toBe('title low; overall low');
    expect(groups[0].rows[0].fix?.to).toBe('T');
  });

  it('groups open issues by code, most severe first, ignoring published and skipped rows', () => {
    const groups = groupIssues([
      {
        productId: 'a',
        sku: 'A',
        title: 'a',
        thumbnail: null,
        state: 'NEEDS_REVIEW',
        issues: [
          { code: 'SIZE_NOT_ALLOWED', severity: 'review', message: 'm' },
          { code: 'X', severity: 'info', message: 'i' },
        ],
      },
      {
        productId: 'b',
        sku: 'B',
        title: 'b',
        thumbnail: null,
        state: 'BLOCKED',
        issues: [
          { code: 'COUNTERFEIT_SIGNAL', severity: 'block', message: 'm' },
          {
            code: 'SIZE_NOT_ALLOWED',
            severity: 'review',
            message: 'm',
            fix: {
              field: 'aspect:Size',
              from: null,
              to: 'L',
              label: 'Set Size',
            },
          },
        ],
      },
      {
        productId: 'c',
        sku: 'C',
        title: 'c',
        thumbnail: null,
        state: 'PUBLISHED',
        issues: [
          { code: 'SIZE_NOT_ALLOWED', severity: 'review', message: 'm' },
        ],
      },
    ]);
    expect(groups.map((g) => [g.code, g.count, g.fixable])).toEqual([
      ['COUNTERFEIT_SIGNAL', 1, 0],
      ['SIZE_NOT_ALLOWED', 2, 1],
    ]);
  });
});

describe('multi-store targets', () => {
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  it('keeps the chosen order and drops repeated store/marketplace pairs', () => {
    const t = studioTargets({
      targets: [
        { ebayAccountId: A, marketplaceId: 'EBAY_US' },
        { ebayAccountId: B, marketplaceId: 'EBAY_GB' },
        { ebayAccountId: A, marketplaceId: 'EBAY_US', paymentPolicyId: 'x' },
        { ebayAccountId: A, marketplaceId: 'EBAY_DE' },
      ],
    });
    expect(t.map((x) => `${x.ebayAccountId.slice(0, 1)}:${x.marketplaceId}`)).toEqual(['1:EBAY_US', '2:EBAY_GB', '1:EBAY_DE']);
  });
  it('still accepts the single-store form', () => {
    expect(studioTargets({ ebayAccountId: A, marketplaceId: 'EBAY_US' })).toEqual([{ ebayAccountId: A, marketplaceId: 'EBAY_US' }]);
  });
  it('needs at least one target and at most 20', () => {
    expect(() => studioTargets({})).toThrow(/at least one store/);
    const many = Array.from({ length: 21 }, (_, i) => ({ ebayAccountId: A, marketplaceId: `M${i}` }));
    expect(() => studioTargets({ targets: many })).toThrow(/At most 20/);
  });
  it('sends only chosen policies; blank means store default', () => {
    expect(policiesOf({ fulfillmentPolicyId: '123', paymentPolicyId: '', returnPolicyId: undefined })).toEqual({
      fulfillmentPolicyId: '123',
      paymentPolicyId: undefined,
      returnPolicyId: undefined,
    });
    expect(studioPolicies({ mode: 'studio', policyOverrides: { returnPolicyId: ' 9 ', paymentPolicyId: '  ' } })).toEqual({ returnPolicyId: '9' });
    expect(studioPolicies({ mode: 'next_n', policyOverrides: { returnPolicyId: '9' } })).toEqual({});
  });
  it('carries a chosen eBay merchant location like a policy', () => {
    expect(policiesOf({ merchantLocationKey: 'PK_Karachi' }).merchantLocationKey).toBe('PK_Karachi');
    expect(studioPolicies({ mode: 'studio', policyOverrides: { merchantLocationKey: ' PK_Karachi ', paymentPolicyId: 'p' } })).toEqual({
      paymentPolicyId: 'p',
      merchantLocationKey: 'PK_Karachi',
    });
  });
});

describe('listing data sent to the AI check', () => {
  const product = {
    sku: 'AVP-10212-XS',
    title: "PINK Victoria's Secret Womens Blue Jogger Sweatpants Size XS",
    brand: "Victoria's Secret",
    categoryId: '260954',
    categoryName: null,
    conditionId: '3000',
    conditionLabel: 'Pre-owned',
    price: 116,
    description: '<p>Blue <b>jogger</b></p>',
    verticalAttributes: {
      department: 'Women',
      sizeType: 'Regular',
      size: 'XS',
      categoryFamily: 'clothing',
      _sourceItemSpecifics: 'Brand: Piku; Department: Boys; Size Type: Big Kid',
      _studioFixedFields: ['aspect:Department', 'brand'],
      _confirmedKeys: ['measurementsUnit'],
    },
  } as unknown as CatalogProduct;

  it('sends the current values and keeps the first import apart as history', () => {
    const data = listingDataForPrompt(product);
    expect(data.brand).toBe("Victoria's Secret");
    expect(data.currentItemSpecifics.Department).toEqual(['Women']);
    expect(data.originalImportItemSpecifics).toContain('Piku');
    expect(data).not.toHaveProperty('sellerItemSpecifics');
    expect(data.personCorrected).toEqual(['aspect:Department', 'brand', 'measurementsUnit']);
    expect(data.description.trim()).toBe('Blue jogger');
  });

  it('tells the model not to raise issues from the original import', () => {
    expect(ENRICHMENT_SYSTEM_PROMPT).toContain('Never raise an issue only because the original import differs');
    expect(ENRICHMENT_SYSTEM_PROMPT).toContain('personCorrected');
  });
});

describe('trackStatus (batch tracking)', () => {
  const done = (state: string, dryRun = false) => ({ state, dryRun, batchDone: true });
  it('is published once eBay has the item, and flags a later update that is not through', () => {
    expect(trackStatus(done('PUBLISHED'), '377')).toEqual({ status: 'published', updatePending: false });
    expect(trackStatus(done('NEEDS_REVIEW'), '377')).toEqual({ status: 'published', updatePending: true });
  });
  it('shows a running item as in progress, even for a published listing being updated', () => {
    expect(trackStatus({ state: 'ENRICHING', dryRun: false, batchDone: false }, '377')).toEqual({ status: 'in_progress', updatePending: true });
    expect(trackStatus({ state: 'UNPUBLISHED', dryRun: false, batchDone: false }, null).status).toBe('in_progress');
  });
  it('maps the last state when nothing is published', () => {
    expect(trackStatus(done('NEEDS_REVIEW'), null).status).toBe('needs_fix');
    expect(trackStatus(done('BLOCKED'), null).status).toBe('blocked');
    expect(trackStatus(done('FAILED'), null).status).toBe('failed');
    expect(trackStatus(done('READY', true), null).status).toBe('checked');
    expect(trackStatus(done('ENRICHING'), null).status).toBe('failed');
    expect(trackStatus(null, null).status).toBe('not_started');
  });
});

describe('groupStart (batch tracking)', () => {
  const at = (s: string) => new Date(`2026-12-05T19:${s}Z`);
  it('counts from the earliest batch of the run group', () => {
    const root = at('20:00.902');
    const group = [{ createdAt: at('19:58.636') }, { createdAt: at('20:00.422') }, { createdAt: root }];
    expect(groupStart(root, group)).toEqual(at('19:58.636'));
  });
  it('keeps the root start when it is the earliest or the group has no times', () => {
    const root = at('19:58.000');
    expect(groupStart(root, [{ createdAt: at('20:00.000') }])).toEqual(root);
    expect(groupStart(root, [{}, { createdAt: null }])).toEqual(root);
    expect(groupStart(root, [])).toEqual(root);
  });
});
