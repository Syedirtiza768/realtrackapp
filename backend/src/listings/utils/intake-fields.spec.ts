import {
  computeMissingFields,
  enrichmentStatusFromState,
  isPhotoIdentityReview,
  parsePhotoUrls,
} from './intake-fields';

const TWO_PHOTOS = 'https://cdn.test/a.jpg|https://cdn.test/b.jpg';

describe('intake-fields', () => {
  describe('parsePhotoUrls', () => {
    it('splits on | and drops blanks', () => {
      expect(parsePhotoUrls(' a | |b ')).toEqual(['a', 'b']);
      expect(parsePhotoUrls(null)).toEqual([]);
      expect(parsePhotoUrls('   ')).toEqual([]);
    });
  });

  describe('computeMissingFields', () => {
    it('lists everything an empty listing lacks', () => {
      expect(computeMissingFields({})).toEqual([
        'Title',
        'Brand',
        'OEM/MPN',
        'Images (min 2)',
        'Price',
        'Quantity',
        'Category',
        'Description',
      ]);
    });

    it('accepts either part number, numeric price/qty and a category name', () => {
      expect(
        computeMissingFields({
          title: 'Alternator',
          cBrand: 'Bosch',
          cManufacturerPartNumber: 'AL-1',
          itemPhotoUrl: TWO_PHOTOS,
          startPriceNum: 10,
          quantityNum: 0,
          categoryName: 'Alternators',
          description: 'Tested',
        }),
      ).toEqual([]);
    });

    it('needs two photos, not one', () => {
      expect(
        computeMissingFields({ itemPhotoUrl: 'https://cdn.test/a.jpg' }),
      ).toContain('Images (min 2)');
    });
  });

  describe('enrichmentStatusFromState', () => {
    it('follows the inline stage first', () => {
      expect(
        enrichmentStatusFromState({ enrichmentStage: 'vision_lookup' }),
      ).toBe('enriching');
      expect(enrichmentStatusFromState({ enrichmentStage: 'completed' })).toBe(
        'completed',
      );
      expect(
        enrichmentStatusFromState({ enrichmentStage: 'needs_review' }),
      ).toBe('needs_review');
      expect(
        enrichmentStatusFromState(
          { enrichmentStage: 'completed' },
          { status: 'failed' },
        ),
      ).toBe('completed');
    });

    it('turns a failed photo-identity run with 2+ photos into needs_review', () => {
      const reason = 'Photos did not confirm this part number';
      expect(
        enrichmentStatusFromState({
          enrichmentStage: 'failed',
          enrichmentLastFailureReason: reason,
          itemPhotoUrl: TWO_PHOTOS,
        }),
      ).toBe('needs_review');
      expect(
        enrichmentStatusFromState({
          enrichmentStage: 'failed',
          enrichmentLastFailureReason: reason,
          itemPhotoUrl: 'https://cdn.test/a.jpg',
        }),
      ).toBe('failed');
      expect(
        enrichmentStatusFromState({
          enrichmentStage: 'failed',
          enrichmentLastFailureReason: 'system_timeout',
          itemPhotoUrl: TWO_PHOTOS,
        }),
      ).toBe('failed');
    });

    it('falls back to the pipeline job, then to the photo count', () => {
      expect(
        enrichmentStatusFromState({}, { optimizationStatus: 'running' }),
      ).toBe('enriching');
      expect(
        enrichmentStatusFromState({}, { optimizationStatus: 'needs_review' }),
      ).toBe('needs_review');
      expect(enrichmentStatusFromState({}, { status: 'completed' })).toBe(
        'completed',
      );
      expect(enrichmentStatusFromState({}, { status: 'uploading' })).toBe(
        'enriching',
      );
      expect(enrichmentStatusFromState({ itemPhotoUrl: TWO_PHOTOS })).toBe(
        'ready',
      );
      expect(enrichmentStatusFromState({})).toBe('idle');
    });
  });

  describe('isPhotoIdentityReview', () => {
    it('ignores code bugs even when the text matches', () => {
      expect(
        isPhotoIdentityReview(
          'permanent_cannot_read_properties photos did not confirm this part number',
          3,
        ),
      ).toBe(false);
      expect(
        isPhotoIdentityReview(
          'Part number could not be verified from photos',
          2,
        ),
      ).toBe(true);
    });
  });
});
