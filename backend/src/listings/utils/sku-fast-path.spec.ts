import { looksLikeWholeSku, skuOnlyMatchWhere } from './sku-fast-path.js';

describe('sku fast path', () => {
  it('treats one token of 4+ characters as a possible SKU', () => {
    expect(looksLikeWholeSku('BMW-X5-4619-EN-H')).toBe(true);
    expect(looksLikeWholeSku('  BLAP-20229 ')).toBe(true);
  });

  it('leaves free text and very short queries on the fuzzy path', () => {
    expect(looksLikeWholeSku('BMW X5 harness')).toBe(false);
    expect(looksLikeWholeSku('BMW')).toBe(false);
    expect(looksLikeWholeSku('')).toBe(false);
  });

  it('matches the lowered SKU exactly or as a prefix', () => {
    const m = skuOnlyMatchWhere(' BMW-X5-4619-EN-H ');
    expect(m.sql).toContain('LOWER(r."customLabelSku") = :skuExact');
    expect(m.sql).toContain("LIKE :skuPrefix ESCAPE '\\'");
    expect(m.params).toEqual({
      skuExact: 'bmw-x5-4619-en-h',
      skuPrefix: 'bmw-x5-4619-en-h%',
    });
  });

  it('escapes LIKE wildcards in the SKU', () => {
    expect(skuOnlyMatchWhere('AB_C%1').params.skuPrefix).toBe('ab\\_c\\%1%');
  });
});
