import path from 'node:path';
import sharp from 'sharp';
import { readBarcodes } from 'zxing-wasm/reader';

/** Download a photo, read its barcodes at full size, keep a small copy for Claude. */
export async function readPhoto(server, photo, index, dir) {
  const res = await fetch(server + photo.path, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Photo ${photo.filename}: ${res.status}`);
  const original = Buffer.from(await res.arrayBuffer());
  const { data, info } = await sharp(original)
    .rotate()
    .resize(3000, 3000, { fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const symbols = await readBarcodes(
    { data: new Uint8ClampedArray(data), width: info.width, height: info.height },
    { tryHarder: true, tryRotate: true, tryDownscale: true, maxNumberOfSymbols: 8 },
  );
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
    codes: [...new Set(symbols.map((s) => s.text.trim()).filter(Boolean))],
  };
}
