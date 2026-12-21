import { onePerPart, partKeyOf } from './same-part.util';

describe('same part in a store list', () => {
  it('ignores part numbers too short to identify a part', () => {
    expect(partKeyOf('A12')).toBeNull();
    expect(partKeyOf(null)).toBeNull();
    expect(partKeyOf(' 4H0907064GF ')).toBe('4H0907064GF');
  });

  it('keeps the first of each part number picked together', () => {
    const { kept, duplicates } = onePerPart([
      { id: 'a', mpnNormalized: 'DK62611J00AC' },
      { id: 'b', mpnNormalized: 'DK62611J00AC' },
      { id: 'c', mpnNormalized: '4H0907064GF' },
      { id: 'd', mpnNormalized: null },
      { id: 'e', mpnNormalized: null },
      { id: 'f', mpnNormalized: 'A12' },
      { id: 'g', mpnNormalized: 'A12' },
    ]);
    expect(kept.map((p) => p.id)).toEqual(['a', 'c', 'd', 'e', 'f', 'g']);
    expect(duplicates.map((p) => p.id)).toEqual(['b']);
  });
});
