import {
  isContainerFolderName,
  isLikelyPartNumberFolderName,
  isSupportedImageUpload,
  normalizeFolderUploadPath,
  resolveFolderUploadPath,
} from './image-drive-folder-upload.util.js';

describe('image-drive-folder-upload.util', () => {
  it('normalizes browser paths and rejects traversal', () => {
    expect(normalizeFolderUploadPath('Parts\\12345\\front image.jpg')).toBe(
      'Parts/12345/front image.jpg',
    );
    expect(normalizeFolderUploadPath('../outside/image.jpg')).toBeNull();
    expect(normalizeFolderUploadPath('/absolute/image.jpg')).toBeNull();
  });

  it('recognizes common part-number directory names but not containers', () => {
    expect(isLikelyPartNumberFolderName('6L2Z-17K707-AA')).toBe(true);
    expect(isLikelyPartNumberFolderName('12345')).toBe(true);
    expect(isLikelyPartNumberFolderName('photos')).toBe(false);
    expect(isLikelyPartNumberFolderName('front')).toBe(false);
  });

  it.each([
    '18 DEC 2026',
    '08 dec 2026',
    '29 AUG',
    '29AUG2026',
    'December 18, 2026',
    'DEC 2026',
    '18-12-2026',
    '2026-12-18',
    'New folder (2)',
    'Untitled folder 3',
    'EVENING SHIFT',
    'Shift 2',
  ])('treats %s as a container, not a part number', (name) => {
    expect(isContainerFolderName(name)).toBe(true);
    expect(isLikelyPartNumberFolderName(name)).toBe(false);
  });

  it.each([
    '8K0864376',
    '0055306',
    '18207578215',
    '20261218',
    'A2C53248722',
    'CK5214A073BB',
    '12-05-1234',
    'MAR1234',
    '10DEC50',
  ])('still treats %s as a part number', (name) => {
    expect(isLikelyPartNumberFolderName(name)).toBe(true);
  });

  it('does not file loose photos of a date folder under a date', () => {
    expect(
      resolveFolderUploadPath('STUDIO IMAGES/MORNING SHIFT/18 DEC 2026/a.jpg')
        ?.partNumber,
    ).toBeNull();
    expect(
      resolveFolderUploadPath(
        'STUDIO IMAGES/MORNING SHIFT/18 DEC 2026/8K0864376/a.jpg',
      )?.partNumber,
    ).toBe('8K0864376');
  });

  it('uses the deepest part-number folder and preserves nested image paths', () => {
    expect(
      resolveFolderUploadPath(
        'Incoming/12345/67890/angle/front.jpg',
        'Incoming',
      ),
    ).toEqual({
      relativePath: 'Incoming/12345/67890/angle/front.jpg',
      topLevelFolderName: 'Incoming',
      partNumber: '67890',
      assetPath: 'angle/front.jpg',
    });
  });

  it('keeps unmatched files under the upload root', () => {
    expect(resolveFolderUploadPath('Incoming/photos/front.jpg')).toEqual({
      relativePath: 'Incoming/photos/front.jpg',
      topLevelFolderName: 'Folder Upload',
      partNumber: null,
      assetPath: 'photos/front.jpg',
    });
  });

  it('accepts image MIME types and supported image extensions', () => {
    expect(isSupportedImageUpload('photo.bin', 'image/jpeg')).toBe(true);
    expect(isSupportedImageUpload('photo.webp', '')).toBe(true);
    expect(isSupportedImageUpload('notes.txt', 'text/plain')).toBe(false);
  });
});
