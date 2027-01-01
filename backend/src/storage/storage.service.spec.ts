import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { StorageService } from './storage.service';

describe('StorageService.mirroredObjectKey', () => {
  const makeService = (prefix = '', bucket = 'test-bucket') =>
    new StorageService(
      {
        get: (key: string, fallback?: string) => {
          if (key === 'AWS_S3_BUCKET' || key === 'S3_BUCKET') return bucket;
          if (key === 'AWS_S3_PREFIX' || key === 'S3_PREFIX') return prefix;
          if (key === 'AWS_S3_REGION' || key === 'S3_REGION')
            return 'us-east-1';
          return fallback;
        },
      } as unknown as ConfigService,
      { add: () => Promise.resolve() } as unknown as import('bullmq').Queue,
    );

  it('uses a source-hash key so two different sources at the same index diverge', () => {
    const svc = makeService();
    const ns = 'inventory/listing-1';
    const first = svc.mirroredObjectKey(ns, 'temp/aaa-111.jpg', '.jpg');
    const corrected = svc.mirroredObjectKey(ns, 'temp/bbb-222.jpg', '.jpg');

    expect(first).not.toEqual(corrected);
    expect(first).toMatch(
      /^catalog-images\/inventory\/listing-1\/[a-f0-9]{20}\.jpg$/,
    );
    expect(corrected).toMatch(
      /^catalog-images\/inventory\/listing-1\/[a-f0-9]{20}\.jpg$/,
    );
  });

  it('is stable for the same source (pipeline re-run skipExisting)', () => {
    const svc = makeService();
    const source = 'https://cdn.example.com/parts/abc.jpg';
    const a = svc.mirroredObjectKey('pipeline/job-9', source, '.jpg');
    const b = svc.mirroredObjectKey('pipeline/job-9', source, '.jpg');
    const digest = createHash('sha256')
      .update(source)
      .digest('hex')
      .slice(0, 20);
    expect(a).toBe(b);
    expect(a).toBe(`catalog-images/pipeline/job-9/${digest}.jpg`);
  });

  it('keeps the address of a photo in a folder with a space usable', async () => {
    const svc = makeService();
    jest.spyOn(svc, 'objectExists').mockResolvedValue(true);
    const [photo] = await svc.mirrorRemoteImages(
      ['https://app.omnicoreholding.com/api/storage/serve/image-drive/1359%202719/1.jpg'],
      'pipeline/job-9',
    );
    expect(photo).toEqual({
      url: 'https://test-bucket.s3.amazonaws.com/image-drive/1359%202719/1.jpg',
      s3Key: 'image-drive/1359 2719/1.jpg',
    });
  });

  it('respects AWS_S3_PREFIX', () => {
    const svc = makeService('mhn/');
    const key = svc.mirroredObjectKey(
      'catalog-product/p1',
      'temp/x.webp',
      '.webp',
    );
    expect(key.startsWith('mhn/catalog-images/')).toBe(true);
  });

  it('recognizes the private catalog image URL used by production publishing', () => {
    const bucket = 'solarrisebackupbucket-530142863136';
    const key = 'mhn/catalog-images/catalog-product/product-1/image.webp';
    const svc = makeService('mhn/', bucket);

    expect(svc.keyFromUrl(`https://${bucket}.s3.amazonaws.com/${key}`)).toBe(
      key,
    );
  });
});

describe('StorageService S3 pools', () => {
  const makeService = () =>
    new StorageService(
      {
        get: (key: string, fallback?: string) =>
          key.includes('REGION') ? 'us-east-1' : fallback,
      } as unknown as ConfigService,
      { add: () => Promise.resolve() } as unknown as import('bullmq').Queue,
    );

  it('streams public images through their own client, one attempt, and kills a body idle for 30 s', async () => {
    const svc = makeService();
    const internals = svc as unknown as {
      s3: { send: jest.Mock };
      streamS3: { send: jest.Mock; config: { maxAttempts: () => Promise<number> } };
    };
    const body = { setTimeout: jest.fn(), destroy: jest.fn() };
    const jobSend = jest.spyOn(internals.s3, 'send');
    const streamSend = jest
      .spyOn(internals.streamS3, 'send')
      .mockResolvedValue({ Body: body, ContentType: 'image/webp' } as never);

    const out = await svc.getObjectStream('mhn/a.webp');

    expect(streamSend).toHaveBeenCalledTimes(1);
    expect(jobSend).not.toHaveBeenCalled();
    expect(await internals.streamS3.config.maxAttempts()).toBe(1);
    expect(out.contentType).toBe('image/webp');
    expect(body.setTimeout).toHaveBeenCalledWith(30_000, expect.any(Function));
    body.setTimeout.mock.calls[0][1]();
    expect(body.destroy).toHaveBeenCalledWith(expect.any(Error));
    svc.onModuleDestroy();
  });

  it('reports both pools, each capped at 200 sockets', () => {
    const svc = makeService();
    const stats = svc.s3PoolStats();
    expect(stats.jobs.maxSockets).toBe(200);
    expect(stats.streams.maxSockets).toBe(200);
    expect(stats.streams.queued).toBe(0);
    svc.onModuleDestroy();
  });
});

describe('StorageService.getShownImage', () => {
  const service = (stored: Record<string, string>, failure?: Error) => {
    const s = new StorageService({ get: () => undefined } as never, null as never);
    jest.spyOn(s, 'getObjectBuffer').mockImplementation((key) => {
      if (failure) return Promise.reject(failure);
      return key in stored
        ? Promise.resolve(Buffer.from(stored[key]))
        : Promise.reject(Object.assign(new Error('missing'), { name: 'NoSuchKey' }));
    });
    return s;
  };

  it('takes the WebP copy, because the file may have been replaced by another photo', async () => {
    const s = service({ 'a/1.jpg': 'later unit', 'a/1.webp': 'this unit' });
    expect((await s.getShownImage('a/1.jpg')).toString()).toBe('this unit');
  });

  it('takes the file when there is no copy', async () => {
    expect((await service({ 'a/1.jpg': 'x' }).getShownImage('a/1.jpg')).toString()).toBe('x');
  });

  it('does not fall back to a file that may be wrong when storage has a problem', async () => {
    await expect(
      service({}, new Error('timeout')).getShownImage('a/1.jpg'),
    ).rejects.toThrow('timeout');
  });
});
