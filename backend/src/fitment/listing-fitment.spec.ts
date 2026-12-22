import {
  resolveListingFitment,
  type FitmentValidator,
} from './listing-fitment.js';

const names = (result: Awaited<ReturnType<typeof resolveListingFitment>>) =>
  (result.payload?.compatibleProducts ?? []).map((row) =>
    row.compatibilityProperties.map((p) => `${p.name}=${p.value}`).join('|'),
  );

/** Accepts BMW rows without a Trim. */
const validate: FitmentValidator = async (rows) => ({
  accepted: rows
    .filter((row) => row.Make === 'BMW' && !row.Trim)
    .map((row) => ({ ...row, MvlStatus: 'valid' })),
  apiUnavailable: false,
});

const never: FitmentValidator = async () => {
  throw new Error('should not be called');
};

describe('resolveListingFitment', () => {
  it('sends validated rows, expands ranges and drops Submodel', async () => {
    const result = await resolveListingFitment(
      {
        fitmentData: [
          { make: 'BMW', model: 'X5', yearStart: 2014, yearEnd: 2015, submodel: 'M', MvlStatus: 'valid' },
          { make: 'BMW', model: 'X6', year: '2015', MvlStatus: 'rejected' },
        ],
      },
      never,
    );
    expect(names(result)).toEqual([
      'Make=BMW|Model=X5|Year=2014',
      'Make=BMW|Model=X5|Year=2015',
    ]);
  });

  it('checks never-validated rows and keeps the vehicle when only Trim fails', async () => {
    const result = await resolveListingFitment(
      {
        fitmentData: [
          { Make: 'BMW', Model: 'X5', Year: '2014', Trim: 'Nonsense' },
          { Make: 'Acme', Model: 'Z', Year: '2014' },
        ],
      },
      validate,
    );
    expect(names(result)).toEqual(['Make=BMW|Model=X5|Year=2014']);
  });

  it.each([
    [{}, 'no_fitment'],
    [{ fitmentData: [{ make: 'BMW', model: 'X5', year: 2014, MvlStatus: 'needs_review' }] }, 'not_approved'],
    [{ fitmentData: [{ make: 'Acme', model: 'Z', year: 2014 }] }, 'not_in_vehicle_list'],
    [
      { fitmentData: [{ make: 'BMW', model: 'X5', year: 2014, HeldReason: 'templated_batch_compatibility' }] },
      'held_templated',
    ],
  ])('says why nothing is sent (%j)', async (product, gap) => {
    expect(await resolveListingFitment(product, validate)).toEqual({ gap });
  });

  it('reports an unreadable vehicle list', async () => {
    const result = await resolveListingFitment(
      { fitmentData: [{ make: 'BMW', model: 'X5', year: 2014 }] },
      async () => ({ accepted: [], apiUnavailable: true }),
    );
    expect(result).toEqual({ gap: 'vehicle_list_unavailable' });
  });
});
