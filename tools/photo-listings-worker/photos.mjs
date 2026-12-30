import path from 'node:path';
import sharp from 'sharp';
import { readBarcodes } from 'zxing-wasm/reader';
import { cleanSku } from './lib.mjs';

/**
 * Our stickers are printed with gaps in the dots, which breaks many a sharp QR
 * code. Blurring or shrinking closes the gaps: on 2026-12-30 this read the SKU of
 * more than half of the folders that could not be scanned before.
 */
const SOFTER = [
  (image) => image.blur(2),
  (image) => image.blur(3),
  (image) => image.resize(700, 700, { fit: 'inside', withoutEnlargement: true }),
];

async function scan(image, options) {
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const symbols = await readBarcodes(
    { data: new Uint8ClampedArray(data), width: info.width, height: info.height },
    { tryHarder: true, tryRotate: true, tryDownscale: true, maxNumberOfSymbols: 8, ...options },
  );
  return symbols.map((s) => s.text.trim()).filter(Boolean);
}

/** Every code in a photo; one without our SKU gets a second, softer look. */
export async function readCodes(original) {
  const codes = await scan(
    sharp(original).rotate().resize(3000, 3000, { fit: 'inside', withoutEnlargement: true }),
  );
  if (!codes.some(cleanSku)) {
    const small = await sharp(original)
      .rotate()
      .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 0 })
      .toBuffer();
    for (const soften of SOFTER) {
      const found = (await scan(soften(sharp(small)), { formats: ['QRCode'] })).filter(cleanSku);
      if (found.length) {
        codes.push(...found);
        break;
      }
    }
  }
  return [...new Set(codes)];
}

/** A server restart takes about a minute; without waiting it fails folder after folder. */
async function download(url, name) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) }).catch((err) => err);
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    const down = !res.status || [502, 503, 504].includes(res.status);
    if (!down || attempt >= 8) throw new Error(`Photo ${name}: ${res.status ?? res.message}`);
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
}

/** Download a photo, read its barcodes at full size, keep a small copy for Claude. */
export async function readPhoto(server, photo, index, dir) {
  const original = await download(server + photo.path, photo.filename);
  const codes = await readCodes(original);
  const file = `photo-${String(index + 1).padStart(2, '0')}.jpg`;
  await sharp(original)
    .rotate()
    .resize(1100, 1100, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toFile(path.join(dir, file));
  return {
    id: photo.id,
    file,
    originalName: photo.filename,
    codes,
  };
}
