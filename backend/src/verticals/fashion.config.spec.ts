import {
  applyFashionAnalysisMeta,
  buildFashionListingContent,
  compatibleFashionAttributes,
  fashionAspectsFromAttributes,
  mergeFashionSuggestions,
  normalizeFashionCategoryFamily,
  normalizeFashionDepartment,
  validateFashionAttributes,
} from './fashion.config.js';

describe('Fashion domain configuration', () => {
  it('defaults unknown families to clothing and maps footwear aliases', () => {
    expect(normalizeFashionCategoryFamily('Dress')).toBe('clothing');
    expect(normalizeFashionCategoryFamily('shoes')).toBe('footwear');
    expect(normalizeFashionCategoryFamily('bag')).toBe('accessories');
  });

  it('rejects automotive and industrial attributes without dropping Fashion fields', () => {
    const result = validateFashionAttributes({
      department: 'Women',
      size: 'M',
      fitment: '2018 Civic',
      vin: 'not applicable',
      voltage: '12V',
    });
    expect(result.attributes.department).toBe('Women');
    expect(result.attributes.size).toBe('M');
    expect(result.errors.some((error) => error.includes('fitment'))).toBe(true);
    expect(result.errors.some((error) => error.includes('voltage'))).toBe(true);
    expect(result.attributes.fitment).toBeUndefined();
    expect(result.attributes.voltage).toBeUndefined();
  });

  it('keeps label size separate from measured dimensions and requires a unit', () => {
    const missingUnit = validateFashionAttributes({
      categoryFamily: 'clothing',
      size: 'M',
      chestMeasurement: '42',
    });
    expect(missingUnit.warnings.some((warning) => warning.includes('measurementsUnit'))).toBe(true);
    expect(missingUnit.errors).toEqual([]);

    const valid = validateFashionAttributes({
      categoryFamily: 'clothing',
      size: 'M',
      chestMeasurement: '42',
      measurementsUnit: 'in',
      measurements: 'Chest 42 in laid flat',
    });
    expect(valid.errors).toEqual([]);
    expect(valid.attributes.size).toBe('M');
    expect(valid.attributes.chestMeasurement).toBe('42');
  });

  it('drops incompatible values when the category family changes', () => {
    const clothing = validateFashionAttributes({
      categoryFamily: 'clothing',
      sleeveLength: 'Long sleeve',
      shoeSize: '9',
    });
    expect(clothing.attributes.sleeveLength).toBe('Long sleeve');
    expect(clothing.attributes.shoeSize).toBeUndefined();

    const footwear = compatibleFashionAttributes('footwear', clothing.attributes);
    expect(footwear.sleeveLength).toBeUndefined();
    expect(footwear.categoryFamily).toBe('footwear');
  });

  it('does not overwrite confirmed values when merging suggestions', () => {
    const merged = mergeFashionSuggestions({
      current: { brand: 'User Brand', color: 'Navy' },
      suggested: { brand: 'Guessed Brand', color: 'Black', size: 'M' },
      confirmedKeys: ['brand'],
    });
    expect(merged.attributes.brand).toBe('User Brand');
    expect(merged.attributes.size).toBe('M');
    expect(merged.attributes.color).toBe('Navy');
    expect(merged.suggestedKeys).toEqual(['size']);
    expect(merged.conflicts).toEqual([
      { key: 'brand', current: 'User Brand', suggested: 'Guessed Brand' },
      { key: 'color', current: 'Navy', suggested: 'Black' },
    ]);
  });

  it('builds Fashion listing text from confirmed facts and reported defects', () => {
    const content = buildFashionListingContent({
      brand: 'Example',
      attributes: {
        itemType: 'Linen shirt',
        department: 'Women',
        color: 'White',
        size: 'M',
        stains: 'Faint mark on cuff',
        conditionDetails: 'Gently worn',
      },
    });
    expect(content.title.toLowerCase()).toContain('shirt');
    expect(content.description).toContain('Reported defects and wear');
    expect(content.description).toContain('Faint mark on cuff');
    expect(content.description).not.toMatch(/vin|vehicle|fitment|oem/i);
  });

  it('omits identification metadata and automotive keys from marketplace aspects', () => {
    const attributes = applyFashionAnalysisMeta(
      { color: 'Navy', fitment: 'should not publish' },
      {
        suggestedKeys: ['color'],
        conflicts: [],
        warnings: ['review the photo set'],
        multipleItems: false,
        analysisStatus: 'suggested',
      },
    );
    const aspects = fashionAspectsFromAttributes(attributes, 'Acme');
    expect(aspects.Color).toEqual(['Navy']);
    expect(aspects.Brand).toEqual(['Acme']);
    expect(aspects._suggestedKeys).toBeUndefined();
    expect(aspects.fitment).toBeUndefined();
  });

  it('publishes eBay item-specific names only, never raw attribute keys, measurements or defect notes', () => {
    const aspects = fashionAspectsFromAttributes(
      {
        itemType: 'Cardigan',
        productType: 'Boiled wool cardigan',
        categoryFamily: 'clothing',
        department: 'Women',
        size: 'LG',
        sizeType: 'Regular',
        fabricType: 'Boiled wool',
        countryOfManufacture: 'China',
        features: 'Pockets, Buttons',
        vintage: 'No',
        chestMeasurement: '21',
        measurementsUnit: 'in',
        stains: 'faint discoloration visible on the lower front panel near the second button',
        conditionDetails: 'Light wear',
        composition: '100% wool',
        style: 'x'.repeat(90),
      },
      'L.L.Bean',
    );
    expect(aspects).toMatchObject({
      Brand: ['L.L.Bean'],
      Type: ['Cardigan'],
      Department: ['Women'],
      Size: ['LG'],
      'Size Type': ['Regular'],
      'Fabric Type': ['Boiled wool'],
      'Country/Region of Manufacture': ['China'],
      Features: ['Pockets', 'Buttons'],
      Vintage: ['No'],
    });
    expect(Object.keys(aspects).some((name) => /^[a-z]/.test(name))).toBe(false);
    expect(aspects.Style[0].length).toBeLessThanOrEqual(65);
  });

  it('maps AI department wording to eBay Department values', () => {
    expect(normalizeFashionDepartment("men's")).toBe('Men');
    expect(normalizeFashionDepartment('WOMENS')).toBe('Women');
    expect(normalizeFashionDepartment('unisex')).toBe('Unisex Adults');
    expect(normalizeFashionDepartment('Toddler')).toBe('Toddler');
    expect(normalizeFashionDepartment('  ')).toBeNull();
  });

  it('preserves identification metadata keys through Fashion validation', () => {
    const result = validateFashionAttributes({
      color: 'Navy',
      _suggestedKeys: ['color'],
      _confirmedKeys: ['brand'],
      _analysisStatus: 'suggested',
    });
    expect(result.errors).toEqual([]);
    expect(result.attributes._suggestedKeys).toEqual(['color']);
    expect(result.attributes._confirmedKeys).toEqual(['brand']);
    expect(result.attributes._analysisStatus).toBe('suggested');
  });
});

describe('imported custom item specifics with commas', () => {
  const imported = {
    categoryFamily: 'clothing',
    features: ['Stretch', 'Pockets'],
    customAspectNames: ['Fabric Wash', 'Accents', 'Pocket Type'],
    customAspectValues: ['Machine Wash Cold, With Like Colors', 'Logo Patch', 'Zip, Slash'],
    _sourceItemSpecifics:
      'Brand: L.L.Bean; Fabric Wash: Machine Wash Cold, With Like Colors; Accents: Logo Patch; Features: Stretch, Pockets',
  };

  it('sends a value that is still exactly the imported one as one value', () => {
    const aspects = fashionAspectsFromAttributes(imported as never, 'L.L.Bean');
    expect(aspects['Fabric Wash']).toEqual(['Machine Wash Cold, With Like Colors']);
    expect(aspects.Accents).toEqual(['Logo Patch']);
    expect(aspects.Features).toEqual(['Stretch', 'Pockets']);
  });

  it('keeps the list behaviour for values a person or the AI wrote', () => {
    // Pocket Type was not in the import, so its comma still separates values.
    const aspects = fashionAspectsFromAttributes(imported as never, 'L.L.Bean');
    expect(aspects['Pocket Type']).toEqual(['Zip', 'Slash']);
    const edited = { ...imported, customAspectValues: ['Cold, Gentle', 'Logo Patch', 'Zip'] };
    expect(fashionAspectsFromAttributes(edited as never, 'L.L.Bean')['Fabric Wash']).toEqual(['Cold', 'Gentle']);
  });

  it('keeps the old split for the stored-check fingerprint', () => {
    const aspects = fashionAspectsFromAttributes(imported as never, 'L.L.Bean', { legacyCommaSplit: true });
    expect(aspects['Fabric Wash']).toEqual(['Machine Wash Cold', 'With Like Colors']);
  });
});
