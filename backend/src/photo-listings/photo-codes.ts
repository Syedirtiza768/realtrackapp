import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { prepareZXingModule, readBarcodes, type ReaderOptions, type ReadResult } from 'zxing-wasm/reader';
import { cleanSku } from './photo-listings.rules.js';

/**
 * Our stickers carry the SKU as a QR code and the part number as a barcode. A
 * code is read exactly or not at all. Some stickers have another SKU in print
 * than in their code (BU1-17968 with the code BU1-17967, December 2026), so a
 * code that differs from the print calls for a close look and does not win.
 */
export interface PhotoCodes {
  /** SKUs from QR codes. */
  skus: string[];
  /** Barcodes next to such a QR code: the part number printed on our sticker. */
  numbers: string[];
  /** Close-up of the sticker (JPEG, base64), for when print and code differ. */
  label?: string;
}

const OPTIONS: ReaderOptions = {
  formats: ['QRCode', 'Code128'],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  maxNumberOfSymbols: 8,
};
/** Pixels of the longest side; more only costs time. */
const MOST_PIXELS = 3000;
/** A photo is enlarged once when nothing was read: studio photos are 720 px wide. */
const ENLARGE = 2;

let ready: Promise<unknown> | null = null;
/** The package would fetch its .wasm from the internet; it is in node_modules as well. */
function prepare(): Promise<unknown> {
  ready ??= readFile(require.resolve('zxing-wasm/reader/zxing_reader.wasm'))
    .then((wasm) =>
      prepareZXingModule({
        overrides: {
          wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer,
        },
        fireImmediately: true,
      }),
    )
    .catch((err: Error) => {
      ready = null;
      throw err;
    });
  return ready;
}

async function symbols(photo: Buffer, size: number, enlarge: boolean) {
  const image = sharp(photo)
    .rotate()
    .resize(size, size, { fit: 'inside', withoutEnlargement: !enlarge });
  const { data, info } = await (enlarge ? image.sharpen() : image)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return readBarcodes(
    { data: new Uint8ClampedArray(data), width: info.width, height: info.height } as ImageData,
    OPTIONS,
  );
}

/** The sticker around its QR code, whichever way it lies: the print is next to the code. */
async function closeUp(photo: Buffer, size: number, code: ReadResult): Promise<string> {
  const { topLeft, topRight, bottomLeft, bottomRight } = code.position;
  const corners = [topLeft, topRight, bottomLeft, bottomRight];
  const x = corners.reduce((sum, c) => sum + c.x, 0) / 4;
  const y = corners.reduce((sum, c) => sum + c.y, 0) / 4;
  const side = Math.hypot(topRight.x - topLeft.x, topRight.y - topLeft.y);
  const { data, info } = await sharp(photo)
    .rotate()
    .resize(size, size, { fit: 'inside' })
    .toBuffer({ resolveWithObject: true });
  const reach = Math.max(60, side * 4.5);
  const left = Math.max(0, Math.floor(x - reach));
  const top = Math.max(0, Math.floor(y - reach));
  return (
    await sharp(data)
      .extract({
        left,
        top,
        width: Math.min(info.width - left, Math.ceil(reach * 2)),
        height: Math.min(info.height - top, Math.ceil(reach * 2)),
      })
      .resize(1200, 1200, { fit: 'inside' })
      .jpeg({ quality: 90 })
      .toBuffer()
  ).toString('base64');
}

const unique = (values: string[]) => [...new Set(values)];

/** What the codes in a photo say; `photo` is the file as it was uploaded. */
export async function readCodes(photo: Buffer): Promise<PhotoCodes> {
  await prepare();
  const { width = 0, height = 0 } = await sharp(photo).metadata();
  const longest = Math.max(width, height);
  const passes = [Math.min(longest, MOST_PIXELS)];
  if (longest * ENLARGE <= MOST_PIXELS) passes.push(longest * ENLARGE);
  for (const size of passes) {
    const found = await symbols(photo, size, size > longest);
    const skus = unique(
      found
        .filter((s) => s.format === 'QRCode')
        .map((s) => cleanSku(s.text))
        .filter((sku): sku is string => Boolean(sku)),
    );
    if (!skus.length) continue;
    const numbers = unique(
      found.filter((s) => s.format === 'Code128').map((s) => s.text.trim()).filter(Boolean),
    );
    const code = found.find((s) => s.format === 'QRCode' && cleanSku(s.text));
    return { skus, numbers, label: await closeUp(photo, size, code!) };
  }
  return { skus: [], numbers: [] };
}
