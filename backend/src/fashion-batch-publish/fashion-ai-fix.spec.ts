import type { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import type { EbayAspect } from '../channels/ebay/ebay-api.types.js';
import {
  AI_FIX_SYSTEM_PROMPT,
  canAcceptByAi,
  checkChange,
  issuesForFixer,
  parseAiFixOutput,
  ruleFixes,
  toRecommendedFix,
} from './fashion-ai-fix.rules.js';
import type { StudioIssue } from './fashion-enrichment.service.js';
import { groupIssues, issueFixes } from './fashion-studio.rules.js';
import { writeStudioField } from './fashion-studio-fix.util.js';

const aspect = (
  name: string,
  mode: 'FREE_TEXT' | 'SELECTION_ONLY',
  values: Array<string | [string, string[]]> = [],
): EbayAspect => ({
  localizedAspectName: name,
  aspectConstraint: {
    aspectDataType: 'STRING',
    aspectMode: mode,
    aspectRequired: true,
    aspectUsage: 'RECOMMENDED',
  },
  aspectValues: values.map((v) =>
    Array.isArray(v)
      ? {
          localizedValue: v[0],
          valueConstraints: [
            { applicableForLocalizedAspectName: 'Size Type', applicableForLocalizedAspectValues: v[1] },
          ],
        }
      : { localizedValue: v },
  ),
});

const aspects: EbayAspect[] = [
  aspect('Department', 'SELECTION_ONLY', ['Men', 'Women', 'Unisex Adults', 'Boys', 'Girls']),
  aspect('Size', 'SELECTION_ONLY', [['L', ['Regular', 'Big & Tall']], ['14', ['Big Kids']]]),
  aspect('Size Type', 'SELECTION_ONLY', ['Regular', 'Big & Tall', 'Big Kids']),
  aspect('Material', 'FREE_TEXT'),
];
const photos = [{ hash: 'h0' }, { hash: 'h1' }];
const issue = (code: string, severity: StudioIssue['severity'] = 'review', extra: Partial<StudioIssue> = {}): StudioIssue => ({
  code,
  severity,
  message: `${code} message`,
  ...extra,
});

describe('issuesForFixer / canAcceptByAi', () => {
  it('asks about open review issues, not notes, blocks or auto-fixed ones', () => {
    const issues = [
      issue('LOW_CONFIDENCE'),
      issue('IMAGE_LOW_RESOLUTION', 'info'),
      issue('COUNTERFEIT_SIGNAL', 'block'),
      issue('PRICE_MISSING', 'review', { autoFixed: true }),
    ];
    expect(issuesForFixer(issues).map((i) => i.code)).toEqual(['LOW_CONFIDENCE']);
  });
  it('never lets the AI accept authenticity, data-checked or builder issues', () => {
    expect(canAcceptByAi(issue('LOW_CONFIDENCE'))).toBe(true);
    expect(canAcceptByAi(issue('DEPARTMENT_MISMATCH'))).toBe(true);
    for (const code of ['AUTHENTICITY_RISK', 'PRICE_MISSING', 'MISSING_REQUIRED_ASPECT', 'MEASUREMENT_UNITS', 'LISTING_BUILD', 'POLICY_MISSING'])
      expect(canAcceptByAi(issue(code))).toBe(false);
  });
});

describe('checkChange', () => {
  it('copies allowed values in eBay spelling and refuses others', () => {
    expect(checkChange('aspect:department', 'women', aspects, photos)).toEqual({ field: 'aspect:Department', value: 'Women' });
    expect(checkChange('aspect:Department', 'Ladies', aspects, photos)).toEqual({ why: '"Ladies" is not an allowed Department' });
    expect(checkChange('aspect:Material', '100% Cotton', aspects, photos)).toEqual({ field: 'aspect:Material', value: '100% Cotton' });
  });
  it('checks price, quantity, unit, title and photos', () => {
    expect(checkChange('price', '$24.5', aspects, photos)).toEqual({ field: 'price', value: '24.50' });
    expect(checkChange('price', '3', aspects, photos)).toHaveProperty('why');
    expect(checkChange('quantity', '0', aspects, photos)).toHaveProperty('why');
    expect(checkChange('measurementsUnit', 'inches', aspects, photos)).toEqual({ field: 'measurementsUnit', value: 'in' });
    expect(checkChange('title', 'x'.repeat(81), aspects, photos)).toHaveProperty('why');
    expect(checkChange('leadPhoto', '1', aspects, photos)).toEqual({ field: 'leadPhoto', value: 'h1' });
    expect(checkChange('leadPhoto', '5', aspects, photos)).toHaveProperty('why');
    expect(checkChange('categoryId', '123', aspects, photos)).toHaveProperty('why');
  });
});

describe('parseAiFixOutput', () => {
  const issues = [issue('SIZE_NOT_ALLOWED'), issue('LOW_CONFIDENCE'), issue('PRICE_MISSING'), issue('AUTHENTICITY_RISK'), issue('BRAND_MISSING')];

  it('validates each answer and pairs Size Type with Size', () => {
    const out = parseAiFixOutput(
      {
        fixes: [
          { issue: 0, action: 'set', changes: [{ field: 'aspect:Size', value: '14' }], confidence: 'high', reason: 'label 14' },
          { issue: 1, action: 'accept', changes: [], confidence: 'high', reason: 'all agree' },
          { issue: 2, action: 'set', changes: [{ field: 'price', value: '29.99' }], confidence: 'medium', reason: 'comps' },
          { issue: 3, action: 'accept', changes: [], confidence: 'high', reason: 'looks fine' },
          { issue: 4, action: 'set', changes: [{ field: 'aspect:Department', value: 'Ladies' }], confidence: 'high', reason: 'x' },
          { issue: 9, action: 'set', changes: [], confidence: 'high', reason: 'out of range' },
          { issue: 0, action: 'none', changes: [], confidence: 'low', reason: 'duplicate' },
        ],
      },
      issues,
      aspects,
      photos,
    );
    expect(out).toHaveLength(5);
    expect(out[0]).toMatchObject({
      action: 'set',
      changes: [
        { field: 'aspect:Size', value: '14' },
        { field: 'aspect:Size Type', value: 'Big Kids' },
      ],
    });
    expect(out[1]).toMatchObject({ code: 'LOW_CONFIDENCE', action: 'accept' });
    expect(out[2]).toMatchObject({ action: 'set', confidence: 'medium', changes: [{ field: 'price', value: '29.99' }] });
    // The AI may never accept an authenticity issue.
    expect(out[3]).toMatchObject({ code: 'AUTHENTICITY_RISK', action: 'none' });
    // Nothing valid left → none, with the refusal kept.
    expect(out[4].action).toBe('none');
    expect(out[4].refused[0].why).toMatch(/not an allowed Department/);
  });

  it('refuses a Size Type eBay does not pair with the Size', () => {
    const [d] = parseAiFixOutput(
      {
        fixes: [
          {
            issue: 0,
            action: 'set',
            changes: [
              { field: 'aspect:Size', value: 'L' },
              { field: 'aspect:Size Type', value: 'Big Kids' },
            ],
            confidence: 'high',
            reason: 'label L',
          },
        ],
      },
      issues,
      aspects,
      photos,
    );
    expect(d.changes).toEqual([{ field: 'aspect:Size', value: 'L' }]);
    expect(d.refused[0].why).toMatch(/Size Type must be one of Regular, Big & Tall/);
  });

  it('keeps category keywords for the service to look up', () => {
    const [d] = parseAiFixOutput(
      { fixes: [{ issue: 0, action: 'set', changes: [{ field: 'categoryKeywords', value: 'boys jogger pants' }], confidence: 'high', reason: 'joggers' }] },
      issues,
      aspects,
      photos,
    );
    expect(d).toMatchObject({ action: 'set', categoryKeywords: 'boys jogger pants', changes: [] });
  });
});

describe('ruleFixes', () => {
  it('sets quantity 0 to 1 without asking the AI', () => {
    const fixes = ruleFixes([issue('LOW_CONFIDENCE'), issue('QUANTITY_ZERO')]);
    expect([...fixes.keys()]).toEqual([1]);
    expect(fixes.get(1)).toMatchObject({ action: 'set', confidence: 'high', changes: [{ field: 'quantity', value: '1' }] });
  });
});

describe('AI fixes in the report', () => {
  const product = { title: 'Old', brand: null, categoryId: '1', price: null } as unknown as CatalogProduct;

  it('turns changes into one-click fixes and groups every field of one issue', () => {
    const fixes = [
      toRecommendedFix({ field: 'aspect:Size', value: '14' }, product, []),
      toRecommendedFix({ field: 'aspect:Size Type', value: 'Big Kids' }, product, []),
    ];
    expect(fixes[0].label).toBe('Set Size to 14');
    const withFixes = issue('SIZE_NOT_ALLOWED', 'review', {
      fixes,
      fix: fixes[0],
      aiFix: { action: 'set', confidence: 'medium', reason: 'label 14', applied: false },
    });
    expect(issueFixes(withFixes)).toHaveLength(2);
    const [g] = groupIssues([
      { productId: 'p1', sku: 'S', title: 'T', thumbnail: null, state: 'NEEDS_REVIEW', issues: [withFixes] },
    ]);
    expect(g.fixable).toBe(1);
    expect(g.rows[0].fixes.map((f) => f.field)).toEqual(['aspect:Size', 'aspect:Size Type']);
    expect(g.rows[0].ai).toMatchObject({ reason: 'label 14', applied: false });
  });

  it('hides issues the AI already fixed', () => {
    const groups = groupIssues([
      {
        productId: 'p1',
        sku: 'S',
        title: 'T',
        thumbnail: null,
        state: 'NEEDS_REVIEW',
        issues: [issue('PRICE_MISSING', 'review', { autoFixed: true }), issue('AI_FIXED', 'info')],
      },
    ]);
    expect(groups).toEqual([]);
  });

  it('writes a measurement unit the same way as the listing editor', () => {
    const p = { verticalAttributes: { _measurementUnitReviewRequired: true } } as unknown as CatalogProduct;
    writeStudioField(p, [], 'measurementsUnit', 'cm');
    expect(p.verticalAttributes).toMatchObject({
      measurementsUnit: 'cm',
      _measurementUnitReviewRequired: false,
      _confirmedKeys: ['measurementsUnit'],
    });
  });
});

describe('AI_FIX_SYSTEM_PROMPT', () => {
  it('keeps authenticity with a person and only applies high confidence', () => {
    expect(AI_FIX_SYSTEM_PROMPT).toMatch(/Never claim an item is genuine/);
    expect(AI_FIX_SYSTEM_PROMPT).toMatch(/Only "high" answers are applied without a person/);
  });
});
