import sharp from 'sharp';

/** Where the product photo goes, as fractions of the design's width and height. */
export type PhotoArea = { x: number; y: number; w: number; h: number };
/**
 * under: the photo sits behind the design and shows through its clear window.
 * over: the photo is placed on top of the design.
 */
export type PhotoLayer = 'under' | 'over';
export type PhotoFit = 'contain' | 'cover';

export type PhotoDesign = {
  area: PhotoArea;
  layer: PhotoLayer;
  fit: PhotoFit;
};

/** eBay zooms from 1,600 px; larger files only slow the upload. */
export const MAX_SIDE = 1600;
/** eBay's own minimum is 500 px; below this a design would look soft. */
export const MIN_SIDE = 800;
/** Same cap as image-processor.service: refuses decompression bombs. */
const MAX_PIXELS = 50_000_000;
const DETECT_SIDE = 160;
const CENTRE: PhotoArea = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };

export type SampleReading = {
  width: number;
  height: number;
  area: PhotoArea;
  layer: PhotoLayer;
  /** False when no clear or plain window was found and the centre is used. */
  found: boolean;
};

/** The upright size; phone photos are often stored turned (EXIF). */
async function uprightSize(input: Buffer) {
  const m = await sharp(input, { limitInputPixels: MAX_PIXELS }).metadata();
  const turned = (m.orientation ?? 1) >= 5;
  const [width, height] = turned ? [m.height, m.width] : [m.width, m.height];
  if (!width || !height) throw new Error('The file is not a readable image');
  return { width, height };
}

/** Largest rectangle of `true` cells in a w×h grid. */
export function largestRectangle(cells: boolean[], w: number, h: number) {
  const heights = new Array<number>(w).fill(0);
  let best = { x: 0, y: 0, w: 0, h: 0 };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++)
      heights[x] = cells[y * w + x] ? heights[x] + 1 : 0;
    const stack: number[] = [];
    for (let x = 0; x <= w; x++) {
      const now = x < w ? heights[x] : 0;
      while (stack.length && heights[stack[stack.length - 1]] >= now) {
        const top = heights[stack.pop()!];
        const left = stack.length ? stack[stack.length - 1] + 1 : 0;
        if (top * (x - left) > best.w * best.h)
          best = { x: left, y: y - top + 1, w: x - left, h: top };
      }
      stack.push(x);
    }
  }
  return best;
}

/**
 * Finds where the photo belongs in an uploaded sample: a see-through window
 * first, else the largest plain-coloured rectangle. The user can move it.
 */
export async function readSample(input: Buffer): Promise<SampleReading> {
  const { width, height } = await uprightSize(input);
  const { data, info } = await sharp(input, { limitInputPixels: MAX_PIXELS })
    .rotate()
    .resize(DETECT_SIDE, DETECT_SIDE, { fit: 'inside', kernel: 'nearest' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const cells = w * h;
  const toArea = (r: PhotoArea): PhotoArea => ({
    x: r.x / w,
    y: r.y / h,
    w: r.w / w,
    h: r.h / h,
  });

  const clear = Array.from({ length: cells }, (_, i) => data[i * 4 + 3] < 32);
  const window = largestRectangle(clear, w, h);
  if (window.w * window.h >= cells * 0.08) {
    // Rounded corners: take in every clear cell that touches the rectangle's
    // rows or columns. The photo is behind the design, so extra is hidden.
    let { x: x0, y: y0 } = window;
    let x1 = x0 + window.w - 1;
    let y1 = y0 + window.h - 1;
    const midX = Math.floor((x0 + x1) / 2);
    const midY = Math.floor((y0 + y1) / 2);
    while (x0 > 0 && clear[midY * w + x0 - 1]) x0--;
    while (x1 < w - 1 && clear[midY * w + x1 + 1]) x1++;
    while (y0 > 0 && clear[(y0 - 1) * w + midX]) y0--;
    while (y1 < h - 1 && clear[(y1 + 1) * w + midX]) y1++;
    return {
      width,
      height,
      area: toArea({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }),
      layer: 'under',
      found: true,
    };
  }

  // Plain window: the biggest one-colour rectangle among the commonest colours.
  const colour = (i: number) =>
    ((data[i * 4] >> 4) << 8) |
    ((data[i * 4 + 1] >> 4) << 4) |
    (data[i * 4 + 2] >> 4);
  const seen = new Map<number, number>();
  for (let i = 0; i < cells; i++) {
    const c = colour(i);
    seen.set(c, (seen.get(c) ?? 0) + 1);
  }
  const common = [...seen.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([c]) => c);
  let best = { x: 0, y: 0, w: 0, h: 0 };
  for (const c of common) {
    const r = largestRectangle(
      Array.from({ length: cells }, (_, i) => colour(i) === c),
      w,
      h,
    );
    if (r.w * r.h > best.w * best.h) best = r;
  }
  const found = best.w * best.h >= cells * 0.12;
  return {
    width,
    height,
    area: found ? toArea(best) : CENTRE,
    layer: 'over',
    found,
  };
}

/** One product photo inside a store's design, as a JPEG. */
export async function renderDesign(
  design: Buffer,
  photo: Buffer,
  t: PhotoDesign,
  maxSide = MAX_SIDE,
): Promise<Buffer> {
  const base = await sharp(design, { limitInputPixels: MAX_PIXELS })
    .rotate()
    .resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .png()
    .toBuffer({ resolveWithObject: true });
  const { width: W, height: H } = base.info;
  const left = Math.min(W - 1, Math.max(0, Math.round(t.area.x * W)));
  const top = Math.min(H - 1, Math.max(0, Math.round(t.area.y * H)));
  const width = Math.max(1, Math.min(W - left, Math.round(t.area.w * W)));
  const height = Math.max(1, Math.min(H - top, Math.round(t.area.h * H)));
  const placed = await sharp(photo, { limitInputPixels: MAX_PIXELS })
    .rotate()
    .ensureAlpha()
    .resize(width, height, {
      fit: t.fit,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();
  const photoLayer = { input: placed, left, top };
  const designLayer = { input: base.data, left: 0, top: 0 };
  return sharp({
    create: { width: W, height: H, channels: 3, background: '#ffffff' },
  })
    .composite(
      t.layer === 'under'
        ? [photoLayer, designLayer]
        : [designLayer, photoLayer],
    )
    .jpeg({ quality: 90 })
    .toBuffer();
}
