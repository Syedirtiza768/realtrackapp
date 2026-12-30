import { Writable } from 'stream';
import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import sharp from 'sharp';
import { ImageProcessorService } from './image-processor.service';
import { StorageController } from './storage.controller';

class FakeRes extends Writable {
  headers: Record<string, string> = {};
  chunks: Buffer[] = [];
  set(h: Record<string, string>) {
    Object.assign(this.headers, h);
    return this;
  }
  _write(chunk: Buffer, _enc: string, cb: () => void) {
    this.chunks.push(chunk);
    cb();
  }
}

const BASE = 'mhn/catalog-images/inventory/p1/photo';
const req = (key: string) =>
  ({ url: `/api/storage/serve/${key}`, params: {} }) as never;
const missing = Object.assign(new Error('NoSuchKey'), {
  name: 'NoSuchKey',
  $metadata: { httpStatusCode: 404 },
});
const tick = () => new Promise((r) => setImmediate(r));

function setup(
  over: Record<string, jest.Mock> = {},
  renderVariant: jest.Mock = jest.fn().mockResolvedValue(Buffer.from('small')),
) {
  const storage = {
    objectExists: jest.fn((k: string) => Promise.resolve(k === `${BASE}.png`)),
    getObjectStream: jest.fn().mockRejectedValue(missing),
    getObjectBuffer: jest.fn().mockResolvedValue(Buffer.from('original')),
    putObject: jest.fn().mockResolvedValue(undefined),
    queueVariantGeneration: jest.fn().mockResolvedValue(undefined),
    ...over,
  };
  const none = undefined as never;
  const controller = new StorageController(
    storage as never,
    { renderVariant } as never,
    none,
    none,
    none,
    none,
  );
  Object.assign(controller, {
    logger: { warn: jest.fn(), log: jest.fn(), debug: jest.fn() },
  });
  const serve = async (key: string) => {
    const res = new FakeRes();
    await controller.serve(req(key), res as never);
    return res;
  };
  return { storage, renderVariant, serve };
}

describe('StorageController.serve, missing picture size', () => {
  it('answers with the size asked for, before anything is stored', async () => {
    const { storage, renderVariant, serve } = setup({
      putObject: jest.fn(() => new Promise(() => undefined)),
      queueVariantGeneration: jest.fn(() => new Promise(() => undefined)),
    });
    const res = await serve(`${BASE}_thumb.webp`);

    expect(Buffer.concat(res.chunks).toString()).toBe('small');
    expect(res.headers['Content-Type']).toBe('image/webp');
    expect(res.headers['Cache-Control']).toContain('immutable');
    expect(renderVariant).toHaveBeenCalledTimes(1);
    expect(renderVariant).toHaveBeenCalledWith(
      Buffer.from('original'),
      '_thumb',
    );
    expect(storage.putObject).toHaveBeenCalledWith(
      `${BASE}_thumb.webp`,
      Buffer.from('small'),
      'image/webp',
    );
    expect(storage.queueVariantGeneration).toHaveBeenCalledWith(
      `${BASE}.png`,
      expect.any(Number),
    );
  });

  it('still answers when storing the size fails', async () => {
    const { serve } = setup({
      putObject: jest.fn().mockRejectedValue(new Error('S3 down')),
    });
    const res = await serve(`${BASE}_medium.webp`);
    expect(Buffer.concat(res.chunks).toString()).toBe('small');
    await tick();
  });

  it('makes one size once for simultaneous requests', async () => {
    const { renderVariant, serve } = setup();
    await Promise.all([1, 2, 3].map(() => serve(`${BASE}_thumb.webp`)));
    expect(renderVariant).toHaveBeenCalledTimes(1);
  });

  it('makes at most 4 at once and lets the others wait instead of answering 404', async () => {
    let active = 0;
    let most = 0;
    const { serve } = setup(
      {
        objectExists: jest.fn((k: string) => Promise.resolve(/\.png$/.test(k))),
      },
      jest.fn(async () => {
        most = Math.max(most, ++active);
        await tick();
        active--;
        return Buffer.from('small');
      }),
    );
    const all = await Promise.all(
      Array.from({ length: 15 }, (_, i) => serve(`${BASE}${i}_thumb.webp`)),
    );
    expect(
      all.every((r) => Buffer.concat(r.chunks).toString() === 'small'),
    ).toBe(true);
    expect(most).toBe(4);
  });

  it('frees its place after a failure, and answers 503 for a storage problem', async () => {
    const getObjectBuffer = jest.fn().mockRejectedValue(new Error('timeout'));
    const { serve } = setup({ getObjectBuffer });
    for (let i = 0; i < 6; i++) {
      await expect(serve(`${BASE}_thumb.webp`)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    }
    getObjectBuffer.mockResolvedValue(Buffer.from('original'));
    const res = await serve(`${BASE}_thumb.webp`);
    expect(Buffer.concat(res.chunks).toString()).toBe('small');
  });

  it('answers 404 when there is no original or it is damaged', async () => {
    const gone = setup({ objectExists: jest.fn().mockResolvedValue(false) });
    await expect(gone.serve(`${BASE}_thumb.webp`)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const damaged = setup({}, jest.fn().mockRejectedValue(new Error('bad')));
    await expect(damaged.serve(`${BASE}_thumb.webp`)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(damaged.storage.putObject).not.toHaveBeenCalled();
  });
});

describe('ImageProcessorService.renderVariant', () => {
  it('gives the same bytes as the full processing, for every size', async () => {
    const png = await sharp({
      create: { width: 1600, height: 1000, channels: 3, background: '#3a6' },
    })
      .png()
      .toBuffer();
    const stored = new Map<string, Buffer>();
    const processor = new ImageProcessorService({
      getObjectBuffer: () => Promise.resolve(png),
      putObject: (k: string, b: Buffer) => {
        stored.set(k, b);
        return Promise.resolve();
      },
    } as never);
    await processor.processImage('a.png');

    for (const suffix of ['_thumb', '_sm', '_medium', '_lg']) {
      const one = await processor.renderVariant(png, suffix);
      expect(one?.equals(stored.get(`a${suffix}.webp`)!)).toBe(true);
    }
  });

  it('refuses unknown sizes and files that are not pictures', async () => {
    const processor = new ImageProcessorService({} as never);
    expect(
      await processor.renderVariant(Buffer.from('not a picture'), '_thumb'),
    ).toBeNull();
    expect(await processor.renderVariant(Buffer.alloc(0), '_huge')).toBeNull();
  });
});
