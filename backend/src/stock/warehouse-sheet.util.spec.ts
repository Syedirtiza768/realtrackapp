import { boxCode, skuKey } from './warehouse-sheet.util.js';

describe('warehouse sheet helpers', () => {
  it('compares SKUs whatever spaces and signs they are typed with', () => {
    expect(skuKey('FA25 -5511')).toBe('FA25-5511');
    expect(skuKey(' av10--1424 ')).toBe('AV10-1424');
    expect(skuKey('AVP_MTH_5002_XL')).toBe('AVP-MTH-5002-XL');
    // The dash decides which item it is.
    expect(skuKey('AV1-018')).not.toBe(skuKey('AV10-18'));
    expect(skuKey(' - ')).toBe('');
  });

  it('reads a box the way each warehouse writes it', () => {
    expect(
      ['Box# 31', 'BOX-1 ', 'Box # K', 'B0X 23', '21', 'Box A7'].map(boxCode),
    ).toEqual(['BOX-31', 'BOX-1', 'BOX-K', 'BOX-23', 'BOX-21', 'BOX-A7']);
    expect(['', '0', null, undefined, 'Box'].map(boxCode)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});
