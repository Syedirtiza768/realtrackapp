import {
  compatibilityHasOptionalFields,
  findTemplatedCompatibilityIndexes,
  fitmentDataToCompatibilityPayload,
  holdTemplatedCompatibilityRows,
  isSameMakeVariant,
  isTemplatedCompatibilityHeld,
  parseFitmentEntry,
  pickCanonicalPropertyValue,
  selectPublishFitmentSource,
  toCoreCompatibilityPayload,
} from './fitment-mvl.util.js';

describe('isSameMakeVariant', () => {
  // Regression coverage for a DB audit run after the "Bently"/"Lincon" title
  // incidents: fitmentData[0].Make is not always the same manufacturer as
  // the raw brand — cross-brand platform-sharing is common (a Nissan part's
  // compatible-vehicle rows can legitimately list Infiniti), and blindly
  // preferring fitmentData there would mislabel a genuine Nissan part as
  // Infiniti. Only typos/formatting variants of the SAME make should match.
  it('recognizes typos and formatting variants as the same make', () => {
    expect(isSameMakeVariant('Lincon', 'Lincoln')).toBe(true);
    expect(isSameMakeVariant('CADILAC', 'Cadillac')).toBe(true);
    expect(isSameMakeVariant('Bently', 'Bentley')).toBe(true);
    expect(isSameMakeVariant('MERCEDES', 'Mercedes-Benz')).toBe(true);
    expect(isSameMakeVariant('LandRover', 'Land Rover')).toBe(true);
    expect(isSameMakeVariant('Audi A4', 'Audi')).toBe(true);
  });

  it('rejects genuinely different manufacturers even when platforms are shared', () => {
    expect(isSameMakeVariant('NISSAN', 'INFINITI')).toBe(false);
    expect(isSameMakeVariant('Lincoln', 'FORD')).toBe(false);
    expect(isSameMakeVariant('AUDI', 'BMW')).toBe(false);
    expect(isSameMakeVariant('CHEVROLET', 'Buick')).toBe(false);
    expect(isSameMakeVariant('MINI', 'BMW')).toBe(false);
    expect(isSameMakeVariant('Toyota', 'Lexus')).toBe(false);
  });
});

describe('fitment-mvl.util', () => {
  it('parseFitmentEntry accepts Make/Model/Year keys', () => {
    expect(
      parseFitmentEntry({ Make: 'Toyota', Model: 'Camry', Year: '2018' }),
    ).toEqual({ year: '2018', make: 'Toyota', model: 'Camry' });
  });

  it('parseFitmentEntry accepts lowercase year/make/model keys', () => {
    expect(
      parseFitmentEntry({
        make: 'BMW',
        model: 'X5',
        year: '2015',
        trim: 'xDrive35i',
      }),
    ).toEqual({ year: '2015', make: 'BMW', model: 'X5', trim: 'xDrive35i' });
  });

  it('fitmentDataToCompatibilityPayload builds Inventory API shape', () => {
    const payload = fitmentDataToCompatibilityPayload([
      {
        Make: 'Toyota',
        Model: 'Camry',
        Year: '2018',
        Trim: 'LE',
        MvlStatus: 'valid',
      },
      { make: 'Honda', model: 'Civic', year: '2019', MvlStatus: 'rejected' },
    ]);

    expect(payload?.compatibleProducts).toHaveLength(1);
    expect(payload?.compatibleProducts[0].compatibilityProperties).toEqual(
      expect.arrayContaining([
        { name: 'Make', value: 'Toyota' },
        { name: 'Model', value: 'Camry' },
        { name: 'Year', value: '2018' },
        { name: 'Trim', value: 'LE' },
      ]),
    );
  });

  it('skips rows rejected by validationStatus', () => {
    const payload = fitmentDataToCompatibilityPayload([
      {
        make: 'Ford',
        model: 'F-150',
        year: '2020',
        validationStatus: 'rejected',
      },
      {
        make: 'Chevy',
        model: 'Silverado',
        year: '2021',
        validationStatus: 'valid',
      },
    ]);

    expect(payload?.compatibleProducts).toHaveLength(1);
    expect(payload?.compatibleProducts[0].compatibilityProperties).toEqual(
      expect.arrayContaining([
        { name: 'Make', value: 'Chevy' },
        { name: 'Model', value: 'Silverado' },
        { name: 'Year', value: '2021' },
      ]),
    );
  });

  it('skips needs_review rows so soft-invalid fitment never reaches eBay', () => {
    const payload = fitmentDataToCompatibilityPayload([
      {
        Make: 'Mercedes-Benz',
        Model: '170',
        Year: '2008',
        MvlStatus: 'needs_review',
      },
      {
        Make: 'Mercedes-Benz',
        Model: 'C-Class',
        Year: '2008',
        validationStatus: 'valid',
      },
    ]);

    expect(payload?.compatibleProducts).toHaveLength(1);
    expect(payload?.compatibleProducts[0].compatibilityProperties).toEqual(
      expect.arrayContaining([
        { name: 'Make', value: 'Mercedes-Benz' },
        { name: 'Model', value: 'C-Class' },
        { name: 'Year', value: '2008' },
      ]),
    );
  });

  it('selectPublishFitmentSource prefers valid fitmentRows over status-blind fitmentData', () => {
    const source = selectPublishFitmentSource(
      [{ Make: 'Mercedes-Benz', Model: '170', Year: '2008' }],
      [
        {
          make: 'Mercedes-Benz',
          model: 'C-Class',
          year: '2008',
          validationStatus: 'valid',
        },
      ],
    );
    expect(source).toHaveLength(1);
    expect(source?.[0].model).toBe('C-Class');
  });

  it('selectPublishFitmentSource omits when rows are only needs_review (no fitmentData fallback)', () => {
    const source = selectPublishFitmentSource(
      [{ Make: 'Mercedes-Benz', Model: '170', Year: '2008' }],
      [
        {
          make: 'Mercedes-Benz',
          model: '170',
          year: '2008',
          validationStatus: 'needs_review',
        },
      ],
    );
    expect(source).toBeUndefined();
  });

  it('omits untagged legacy fitment data when publishing requires MVL validation', () => {
    const source = selectPublishFitmentSource(
      [{ Make: 'Mercedes-Benz', Model: 'S-Class', Year: '2008' }],
      [],
      { requireValidated: true },
    );
    expect(source).toBeUndefined();
  });

  it('pickCanonicalPropertyValue refuses short fuzzy matches like s→S-Class or 17→170', () => {
    const options = [
      { value: '170' },
      { value: 'C-Class' },
      { value: 'S-Class' },
      { value: 'X5' },
    ];
    expect(pickCanonicalPropertyValue(options, 's')).toBeUndefined();
    expect(pickCanonicalPropertyValue(options, '1')).toBeUndefined();
    expect(pickCanonicalPropertyValue(options, '17')).toBeUndefined();
    expect(pickCanonicalPropertyValue(options, 'X5')).toBe('X5');
    expect(pickCanonicalPropertyValue(options, 'C-Class')).toBe('C-Class');
  });

  it('expands yearStart/yearEnd ranges into per-year compatibility rows', () => {
    const payload = fitmentDataToCompatibilityPayload([
      {
        make: 'BMW',
        model: 'X5',
        yearStart: 2015,
        yearEnd: 2017,
        engine: '3.0L',
      },
    ]);

    expect(payload?.compatibleProducts).toHaveLength(3);
    expect(
      payload?.compatibleProducts.map(
        (p) =>
          p.compatibilityProperties.find((prop) => prop.name === 'Year')?.value,
      ),
    ).toEqual(['2015', '2016', '2017']);
    expect(payload?.compatibleProducts[0].compatibilityProperties).toEqual(
      expect.arrayContaining([{ name: 'Engine', value: '3.0L' }]),
    );
  });

  it('normalizes array notes to a string', () => {
    const payload = fitmentDataToCompatibilityPayload([
      { make: 'Audi', model: 'A4', year: '2018', notes: ['AWD only', 'sedan'] },
    ]);

    expect(payload?.compatibleProducts[0].notes).toBe('AWD only; sedan');
  });

  it('deduplicates identical structured compatibility rows', () => {
    const payload = fitmentDataToCompatibilityPayload([
      { make: 'Audi', model: 'A4', year: '2018', trim: 'Premium' },
      { Make: 'Audi', Model: 'A4', Year: '2018', Trim: 'Premium' },
    ]);

    expect(payload?.compatibleProducts).toHaveLength(1);
  });

  it('ignores invalid year ranges', () => {
    const payload = fitmentDataToCompatibilityPayload([
      { make: 'BMW', model: 'X5', yearStart: 1800, yearEnd: 2020 },
    ]);

    expect(payload).toBeUndefined();
  });

  it('omits Submodel because US Motors Inventory API does not accept that property', () => {
    const payload = fitmentDataToCompatibilityPayload([
      {
        Make: 'BMW',
        Model: 'X3',
        Year: '2017',
        Trim: 'sDrive 18 d',
        Engine: 'BMW B47 D20 A',
        Submodel: 'xDrive35i',
      },
    ]);

    expect(payload?.compatibleProducts[0].compatibilityProperties).toEqual([
      { name: 'Make', value: 'BMW' },
      { name: 'Model', value: 'X3' },
      { name: 'Year', value: '2017' },
      { name: 'Trim', value: 'sDrive 18 d' },
      { name: 'Engine', value: 'BMW B47 D20 A' },
    ]);
  });

  it('toCoreCompatibilityPayload keeps unique Make/Model/Year and drops optional fields', () => {
    const core = toCoreCompatibilityPayload({
      compatibleProducts: [
        {
          compatibilityProperties: [
            { name: 'Make', value: 'BMW' },
            { name: 'Model', value: 'X3' },
            { name: 'Year', value: '2017' },
            { name: 'Trim', value: 'sDrive 18 d' },
            { name: 'Engine', value: 'BMW B47 D20 A' },
            { name: 'Submodel', value: 'xDrive35i' },
          ],
          notes: 'Official FEBEST application; MVL match score 0.58',
        },
        {
          compatibilityProperties: [
            { name: 'Make', value: 'BMW' },
            { name: 'Model', value: 'X3' },
            { name: 'Year', value: '2017' },
            { name: 'Trim', value: 'xDrive35i' },
          ],
        },
      ],
    });

    expect(core).toEqual({
      compatibleProducts: [
        {
          compatibilityProperties: [
            { name: 'Make', value: 'BMW' },
            { name: 'Model', value: 'X3' },
            { name: 'Year', value: '2017' },
          ],
        },
      ],
    });
    expect(
      compatibilityHasOptionalFields({
        compatibleProducts: [
          {
            compatibilityProperties: [
              { name: 'Make', value: 'BMW' },
              { name: 'Model', value: 'X3' },
              { name: 'Year', value: '2017' },
              { name: 'Trim', value: 'sDrive 18 d' },
            ],
          },
        ],
      }),
    ).toBe(true);
    expect(compatibilityHasOptionalFields(core)).toBe(false);
  });
});

describe('findTemplatedCompatibilityIndexes (batch-template gate)', () => {
  const vanFitment = [
    { Year: '2010', Make: 'Volkswagen', Model: 'Transporter', Trim: 'Base' },
    { Year: '2015', Make: 'Volkswagen', Model: 'Transporter', Trim: 'Base' },
  ];
  // One upload: the same Transporter set on every row, brands spread over
  // several vehicle makes (mirrors the 8 Dec Primemotive workbook).
  const mixedBrands = ['Audi', 'Mercedes-Benz', 'BMW', 'Volkswagen', 'Bentley', 'Jaguar', 'Porsche', 'Toyota'];
  const templated = Array.from({ length: 40 }, (_, i) => ({
    brand: mixedBrands[i % mixedBrands.length],
    fitment: vanFitment,
  }));

  it('holds every row of a batch that pastes one vehicle set onto mixed-make parts', () => {
    const held = findTemplatedCompatibilityIndexes(templated);
    expect(held.size).toBe(templated.length);
  });

  it('does not hold a genuine single-make batch whose brand matches the vehicle', () => {
    const genuine = Array.from({ length: 40 }, () => ({
      brand: 'Volkswagen',
      fitment: vanFitment,
    }));
    expect(findTemplatedCompatibilityIndexes(genuine).size).toBe(0);
  });

  it('does not hold an aftermarket batch for one model (brands are not vehicle makes)', () => {
    const aftermarket = Array.from({ length: 40 }, (_, i) => ({
      brand: ['Bosch', 'Mahle', 'Febi', 'Lemforder'][i % 4],
      fitment: vanFitment,
    }));
    expect(findTemplatedCompatibilityIndexes(aftermarket).size).toBe(0);
  });

  it('does not hold small batches', () => {
    expect(findTemplatedCompatibilityIndexes(templated.slice(0, 10)).size).toBe(0);
  });

  it('does not hold when the same vehicle set covers too few fitted products', () => {
    const diverse = [
      ...templated.slice(0, 20),
      ...Array.from({ length: 30 }, (_, i) => ({
        brand: 'Audi',
        fitment: [{ Year: '2008', Make: 'Audi', Model: `Model${i}` }],
      })),
    ];
    // 20 of 50 fitted rows share the Transporter set (40%), below the 80% bar.
    expect(findTemplatedCompatibilityIndexes(diverse).size).toBe(0);
  });

  it('ignores products without compatibility when computing the share', () => {
    const withGaps = [
      ...templated,
      ...Array.from({ length: 5 }, () => ({ brand: 'Audi', fitment: null })),
    ];
    expect(findTemplatedCompatibilityIndexes(withGaps).size).toBe(templated.length);
  });
});

describe('templated compatibility hold rows', () => {
  it('tags every row as needs_review with the hold reason', () => {
    const held = holdTemplatedCompatibilityRows([
      { Year: '2010', Make: 'Volkswagen', Model: 'Transporter', MvlStatus: 'valid' },
    ]);
    expect(held).toEqual([
      expect.objectContaining({
        MvlStatus: 'needs_review',
        HeldReason: 'templated_batch_compatibility',
      }),
    ]);
    expect(isTemplatedCompatibilityHeld(held)).toBe(true);
  });

  it('keeps held rows out of publish selection', () => {
    const held = holdTemplatedCompatibilityRows([
      { Year: '2010', Make: 'Volkswagen', Model: 'Transporter', MvlStatus: 'valid' },
    ]);
    expect(selectPublishFitmentSource(held, null)).toBeUndefined();
    expect(selectPublishFitmentSource(held, null, { requireValidated: true })).toBeUndefined();
  });

  it('does not flag ordinary validated compatibility as held', () => {
    expect(
      isTemplatedCompatibilityHeld([
        { Year: '2010', Make: 'Volkswagen', Model: 'Transporter', MvlStatus: 'valid' },
      ]),
    ).toBe(false);
    expect(isTemplatedCompatibilityHeld(null)).toBe(false);
  });
});
