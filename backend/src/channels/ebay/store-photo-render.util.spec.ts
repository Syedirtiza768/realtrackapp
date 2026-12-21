import sharp from 'sharp';
import {
  largestRectangle,
  readSample,
  renderDesign,
} from './store-photo-render.util.js';

const RED = { r: 200, g: 20, b: 20 };
const BLUE = { r: 20, g: 40, b: 200 };

const solid = (width: number, height: number, background: object) =>
  sharp({
    create: { width, height, channels: 4, background: background as never },
  })
    .png()
    .toBuffer();

/** A blue 1000×1000 design with a window at 100,200 of 800×600. */
async function design(window: { r: number; g: number; b: number } | 'clear') {
  const base = await solid(1000, 1000, { ...BLUE, alpha: 1 });
  if (window === 'clear')
    return sharp(base)
      .composite([
        {
          input: await solid(800, 600, { r: 0, g: 0, b: 0, alpha: 1 }),
          left: 100,
          top: 200,
          blend: 'dest-out',
        },
      ])
      .png()
      .toBuffer();
  return sharp(base)
    .composite([
      {
        input: await solid(800, 600, { ...window, alpha: 1 }),
        left: 100,
        top: 200,
      },
    ])
    .png()
    .toBuffer();
}

async function pixel(image: Buffer, x: number, y: number) {
  const { data, info } = await sharp(image)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
}
const near = (got: number[], want: { r: number; g: number; b: number }) =>
  [want.r, want.g, want.b].every((v, i) => Math.abs(got[i] - v) < 12);

describe('store photo templates', () => {
  it('finds the largest rectangle', () => {
    // prettier-ignore
    const cells = [0,1,1,0,
                   0,1,1,1,
                   0,1,1,1].map(Boolean);
    expect(largestRectangle(cells, 4, 3)).toEqual({ x: 1, y: 0, w: 2, h: 3 });
  });

  it.each([
    ['a see-through window', 'clear' as const, 'under'],
    ['a plain white window', { r: 255, g: 255, b: 255 }, 'over'],
  ])('reads %s from a sample', async (_name, window, layer) => {
    const got = await readSample(await design(window));
    expect(got).toMatchObject({
      width: 1000,
      height: 1000,
      layer,
      found: true,
    });
    expect(got.area.x).toBeCloseTo(0.1, 1);
    expect(got.area.y).toBeCloseTo(0.2, 1);
    expect(got.area.w).toBeCloseTo(0.8, 1);
    expect(got.area.h).toBeCloseTo(0.6, 1);
  });

  it('falls back to the centre when there is no window', async () => {
    const noise = Buffer.from(
      Array.from({ length: 900 * 900 * 3 }, (_, i) => (i * 7919) % 256),
    );
    const got = await readSample(
      await sharp(noise, { raw: { width: 900, height: 900, channels: 3 } })
        .png()
        .toBuffer(),
    );
    expect(got.found).toBe(false);
    expect(got.area).toEqual({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
  });

  it('refuses a file that is not an image', async () => {
    await expect(readSample(Buffer.from('not an image'))).rejects.toThrow();
  });

  it('shows the photo behind a see-through window and keeps the frame', async () => {
    const out = await renderDesign(
      await design('clear'),
      await solid(500, 500, { ...RED, alpha: 1 }),
      {
        area: { x: 0.1, y: 0.2, w: 0.8, h: 0.6 },
        layer: 'under',
        fit: 'cover',
      },
    );
    const meta = await sharp(out).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual([
      'jpeg',
      1000,
      1000,
    ]);
    expect(near(await pixel(out, 500, 500), RED)).toBe(true);
    expect(near(await pixel(out, 30, 30), BLUE)).toBe(true);
  });

  it('keeps the whole photo with "contain" and leaves the design around it', async () => {
    const white = { r: 255, g: 255, b: 255 };
    const out = await renderDesign(
      await design(white),
      await solid(300, 600, { ...RED, alpha: 1 }), // tall photo in a wide window
      {
        area: { x: 0.1, y: 0.2, w: 0.8, h: 0.6 },
        layer: 'over',
        fit: 'contain',
      },
    );
    expect(near(await pixel(out, 500, 500), RED)).toBe(true);
    expect(near(await pixel(out, 130, 500), white)).toBe(true);
    expect(near(await pixel(out, 500, 60), BLUE)).toBe(true);
  });

  it('scales a large design down to eBay zoom size', async () => {
    const out = await renderDesign(
      await solid(3000, 2000, { ...BLUE, alpha: 1 }),
      await solid(100, 100, { ...RED, alpha: 1 }),
      { area: { x: 0.8, y: 0.8, w: 0.2, h: 0.2 }, layer: 'over', fit: 'cover' },
    );
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([1600, 1067]);
  });
});
