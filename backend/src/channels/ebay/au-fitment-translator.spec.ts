import {
  matchAuModel,
  matchAuVariants,
  parseUsEngine,
  translateToAuFitment,
  type AuVehicleLookup,
} from './au-fitment-translator.js';
import { toCoreCompatibilityPayload } from '../../fitment/fitment-mvl.util.js';

// eBay AU vehicle list for BMW X5 (Taxonomy API, category 9886, 2026-12-20).
const X5_2003 = [
  'AWD Diesel 3.0L 6cyl 135kW M57 D30 (306D1)',
  'AWD Diesel 3.0L 6cyl 160kW M57 D30 (306D2)',
  'AWD Petrol 3.0L 6cyl 168kW M54 B30 (306S3)',
  'AWD Petrol 3.0L 6cyl 170kW M54 B30 (306S3)',
  'AWD Petrol 4.4L 8cyl 210kW M62 B44 (448S2)',
  'AWD Petrol 4.4L 8cyl 235kW N62 B44 A',
  'AWD Petrol 4.6L 8cyl 255kW M62 B46 (468S1)',
];
const BMW_MODELS = ['1 Series', '3 Series', '5 Series', 'X3', 'X5', 'X6', 'Z4'];

const usRow = (year: string, make: string, model: string, engine?: string) => ({
  compatibilityProperties: [
    { name: 'Year', value: year },
    { name: 'Make', value: make },
    { name: 'Model', value: model },
    { name: 'Trim', value: 'Sport Utility 4-Door' },
    ...(engine ? [{ name: 'Engine', value: engine }] : []),
  ],
});

const lookup = (variants: Record<string, string[]>): AuVehicleLookup => ({
  makes: async () => ['Audi', 'BMW', 'Mercedes-Benz'],
  models: async (_cat, make) =>
    make === 'BMW' ? BMW_MODELS : ['C-Class', 'E-Class'],
  variants: async (_cat, make, model, year) =>
    variants[`${make}|${model}|${year}`] ?? [],
});

describe('AU fitment translator', () => {
  it('reads size and fuel from US engine text', () => {
    expect(
      parseUsEngine('3.0L 2979CC l6 GAS DOHC Naturally Aspirated'),
    ).toEqual({ liters: 3, fuel: 'Petrol' });
    expect(parseUsEngine('3.0L 2993CC l6 DIESEL DOHC Turbocharged')).toEqual({
      liters: 3,
      fuel: 'Diesel',
    });
    expect(parseUsEngine('')).toEqual({ liters: null, fuel: null });
  });

  it('keeps only the AU variants with the same engine size and fuel', () => {
    expect(matchAuVariants('3.0L 2979CC l6 GAS DOHC', X5_2003)).toEqual([
      'AWD Petrol 3.0L 6cyl 168kW M54 B30 (306S3)',
      'AWD Petrol 3.0L 6cyl 170kW M54 B30 (306S3)',
    ]);
    expect(matchAuVariants('4.6L 4598CC V8 GAS DOHC', X5_2003)).toEqual([
      'AWD Petrol 4.6L 8cyl 255kW M62 B46 (468S1)',
    ]);
  });

  it('maps a row without engine detail to every variant of that year', () => {
    expect(matchAuVariants(undefined, X5_2003)).toHaveLength(7);
  });

  it("maps US model names to eBay AU's", () => {
    expect(matchAuModel('BMW', 'X5', BMW_MODELS)).toBe('X5');
    expect(matchAuModel('BMW', '328i', BMW_MODELS)).toBe('3 Series');
    expect(matchAuModel('Mercedes-Benz', 'C300', ['C-Class', 'E-Class'])).toBe(
      'C-Class',
    );
    expect(matchAuModel('BMW', 'Isetta', BMW_MODELS)).toBeNull();
  });

  it('turns US rows into AU Make/Model/Year/Variant rows and counts the rest', async () => {
    const result = await translateToAuFitment(
      {
        compatibleProducts: [
          usRow(
            '2003',
            'BMW',
            'X5',
            '3.0L 2979CC l6 GAS DOHC Naturally Aspirated',
          ),
          usRow(
            '2003',
            'BMW',
            'X5',
            '3.0L 2979CC l6 GAS DOHC Naturally Aspirated',
          ),
          usRow('2003', 'BMW', 'Isetta', '0.3L GAS'),
          usRow('2003', 'Saab', '9-3', '2.0L GAS'),
        ],
      },
      '9886',
      lookup({ 'BMW|X5|2003': X5_2003 }),
    );
    expect(result).toMatchObject({
      inputRows: 4,
      outputRows: 2,
      unmatchedRows: 2,
    });
    expect(
      result.payload?.compatibleProducts[0].compatibilityProperties,
    ).toEqual([
      { name: 'Make', value: 'BMW' },
      { name: 'Model', value: 'X5' },
      { name: 'Year', value: '2003' },
      { name: 'Variant', value: 'AWD Petrol 3.0L 6cyl 168kW M54 B30 (306S3)' },
    ]);
  });

  it('returns no payload when nothing matches', async () => {
    const result = await translateToAuFitment(
      { compatibleProducts: [usRow('2003', 'Saab', '9-3', '2.0L GAS')] },
      '9886',
      lookup({}),
    );
    expect(result.payload).toBeUndefined();
  });

  it('keeps the Variant when AddItem trims rows to their core fields', () => {
    const core = toCoreCompatibilityPayload({
      compatibleProducts: [
        {
          compatibilityProperties: [
            { name: 'Make', value: 'BMW' },
            { name: 'Model', value: 'X5' },
            { name: 'Year', value: '2003' },
            {
              name: 'Variant',
              value: 'AWD Petrol 3.0L 6cyl 168kW M54 B30 (306S3)',
            },
          ],
        },
      ],
    });
    expect(
      core?.compatibleProducts[0].compatibilityProperties.map((p) => p.name),
    ).toEqual(['Make', 'Model', 'Year', 'Variant']);
  });
});
