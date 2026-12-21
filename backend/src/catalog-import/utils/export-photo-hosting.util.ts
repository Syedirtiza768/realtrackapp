/**
 * Seller Hub export photo hosting.
 *
 * Catalogue photos live in our private S3 bucket. eBay fetches the URL in a
 * Seller Hub upload file itself, gets 403, and shows a broken picture, so
 * every photo must be copied to eBay Picture Services (EPS) before the file is
 * written. Products with no photo that eBay can use are left out of the file,
 * because a listing without a picture cannot be uploaded.
 */

/** Hosts source URLs on eBay and returns the hosted URLs in the same order. */
export type PhotoHostFn = (sourceUrls: string[]) => Promise<string[]>;

export interface HostedExportProduct {
  sku: string | null;
  imageUrls?: string[] | null;
}

export interface HostedExportResult<T extends HostedExportProduct> {
  products: T[];
  /** SKUs left out because none of their photos could be hosted. */
  excludedSkus: (string | null)[];
  /** Photos that eBay could not host (for example, the S3 object is missing). */
  failedPhotoCount: number;
}

export async function hostExportProductPhotos<T extends HostedExportProduct>(
  products: T[],
  hostPhotos: PhotoHostFn,
): Promise<HostedExportResult<T>> {
  const kept: T[] = [];
  const excludedSkus: (string | null)[] = [];
  let failedPhotoCount = 0;

  for (const product of products) {
    const sourceUrls = (product.imageUrls ?? [])
      .map((url) => url?.trim())
      .filter((url): url is string => Boolean(url));
    if (!sourceUrls.length) {
      excludedSkus.push(product.sku);
      continue;
    }

    let hosted: string[] = [];
    try {
      hosted = await hostPhotos(sourceUrls);
    } catch {
      // A fatal hosting error (for example, no eBay token) excludes only this
      // product; the caller decides whether the whole export should fail.
      hosted = [];
    }
    failedPhotoCount += sourceUrls.length - hosted.length;

    if (!hosted.length) {
      excludedSkus.push(product.sku);
      continue;
    }

    // Keep the prototype so entity getters and methods still work.
    const copy = Object.assign(Object.create(Object.getPrototypeOf(product)), product) as T;
    copy.imageUrls = hosted;
    kept.push(copy);
  }

  return { products: kept, excludedSkus, failedPhotoCount };
}
