import { PassThrough, Writable } from 'stream';
import {
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { StorageController } from './storage.controller';

/** Minimal Express-like response: a writable with set/redirect. */
class FakeRes extends Writable {
  headers: Record<string, string> = {};
  chunks: Buffer[] = [];
  redirect = jest.fn();
  set(h: Record<string, string>) {
    Object.assign(this.headers, h);
    return this;
  }
  _write(chunk: Buffer, _enc: string, cb: () => void) {
    this.chunks.push(chunk);
    cb();
  }
}

const KEY = 'mhn/catalog-images/x/BLA-01811/005.webp';
const req = { url: `/api/storage/serve/${KEY}`, params: {} } as never;

function makeController(storage: Record<string, jest.Mock>) {
  const controller = new StorageController(
    storage as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
  );
  (controller as unknown as { logger: { warn: jest.Mock; log: jest.Mock; debug: jest.Mock } }).logger = {
    warn: jest.fn(),
    log: jest.fn(),
    debug: jest.fn(),
  };
  return controller;
}

const inFlight = (c: StorageController) =>
  (c as unknown as { serveInFlight: number }).serveInFlight;

describe('StorageController.serve (public image proxy)', () => {
  it('answers 503 with Retry-After and no-store when S3 times out (not a cacheable 404)', async () => {
    const timeout = Object.assign(new Error('socket did not connect in 5000 ms'), {
      name: 'TimeoutError',
    });
    const storage = {
      objectExists: jest.fn().mockResolvedValue(false),
      getObjectStream: jest.fn().mockRejectedValue(timeout),
    };
    const controller = makeController(storage);
    const res = new FakeRes();

    await expect(controller.serve(req, res as never)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(res.headers).toEqual({
      'Retry-After': '10',
      'Cache-Control': 'no-store',
    });
    // No fallback HEADs or variant generation for a transient error.
    expect(storage.objectExists).not.toHaveBeenCalled();
  });

  it('finds a photo whose folder name has a space', async () => {
    const storage = {
      objectExists: jest.fn().mockResolvedValue(false),
      getObjectStream: jest.fn().mockRejectedValue(
        Object.assign(new Error('stop here'), { name: 'TimeoutError' }),
      ),
    };
    const encoded = {
      url: '/api/storage/serve/mhn/image-drive/P_N%20188237/1_thumb.webp?v=2',
      params: {},
    } as never;

    await makeController(storage)
      .serve(encoded, new FakeRes() as never)
      .catch(() => undefined);
    expect((storage.getObjectStream.mock.calls as string[][])[0][0]).toBe(
      'mhn/image-drive/P_N 188237/1_thumb.webp',
    );
  });

  it('still answers 404 when the object is really missing', async () => {
    const missing = Object.assign(new Error('NoSuchKey'), {
      name: 'NoSuchKey',
      $metadata: { httpStatusCode: 404 },
    });
    const storage = {
      objectExists: jest.fn().mockResolvedValue(false),
      getObjectStream: jest.fn().mockRejectedValue(missing),
    };
    const controller = makeController(storage);

    await expect(
      controller.serve(req, new FakeRes() as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers 503 at once, without touching S3, when too many image requests are open', async () => {
    const storage = {
      objectExists: jest.fn(),
      getObjectStream: jest.fn(),
    };
    const controller = makeController(storage);
    (controller as unknown as { serveInFlight: number }).serveInFlight = 300;
    const res = new FakeRes();

    await expect(controller.serve(req, res as never)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(storage.getObjectStream).not.toHaveBeenCalled();
    expect(res.headers['Retry-After']).toBe('10');
    expect(inFlight(controller)).toBe(300);
  });

  it('streams the object and releases its in-flight slot when the response closes', async () => {
    const body = new PassThrough();
    const storage = {
      objectExists: jest.fn(),
      getObjectStream: jest.fn().mockResolvedValue({
        stream: body,
        contentType: 'image/webp',
        contentLength: 4,
        etag: '"e"',
      }),
    };
    const controller = makeController(storage);
    const res = new FakeRes();

    await controller.serve(req, res as never);
    expect(inFlight(controller)).toBe(1);
    body.end(Buffer.from('webp'));
    await new Promise((r) => res.once('close', r));

    expect(Buffer.concat(res.chunks).toString()).toBe('webp');
    expect(res.headers['Content-Type']).toBe('image/webp');
    expect(inFlight(controller)).toBe(0);
  });

  it('logs a burst of failures as one counted line per 10 s', async () => {
    const storage = {
      objectExists: jest.fn().mockResolvedValue(false),
      getObjectStream: jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('t'), { name: 'TimeoutError' })),
    };
    const controller = makeController(storage);
    for (let i = 0; i < 50; i++) {
      const res = new FakeRes();
      await controller.serve(req, res as never).catch(() => undefined);
      res.emit('close');
    }
    const warn = (controller as unknown as { logger: { warn: jest.Mock } }).logger.warn;
    expect(warn).toHaveBeenCalledTimes(1);
    expect(inFlight(controller)).toBe(0);
  });
});
