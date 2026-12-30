import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as XLSX from 'xlsx';
import { PipelineOutputImageService, readOutput } from './pipeline-output-image.service.js';

describe('PipelineOutputImageService CSV image handling', () => {
  let outputDir: string;
  let storage: { mirrorRemoteImages: jest.Mock };
  let service: PipelineOutputImageService;

  beforeEach(() => {
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-output-image-'));
    storage = {
      mirrorRemoteImages: jest.fn().mockResolvedValue([
        {
          url: 'https://images.example/mirrored.webp',
          s3Key: 'pipeline-images/job/SKU-1/image.webp',
        },
      ]),
    };
    service = new PipelineOutputImageService(
      storage as any,
      { get: (_key: string, fallback: string) => fallback } as any,
    );
  });

  afterEach(() => {
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  it('mirrors source image URLs in fast-pipeline CSV exports', async () => {
    const csvPath = path.join(outputDir, 'US-Motors-Listings.csv');
    fs.writeFileSync(
      csvPath,
      'Action,CustomLabel,Title,PicURL,AdditionalPicURL\r\n' +
        'Add,SKU-1,Part one,https://origin.example/part.jpg,\r\n',
    );

    await service.mirrorImagesInOutputDir('job-1', outputDir);

    expect(storage.mirrorRemoteImages).toHaveBeenCalledWith(
      ['https://origin.example/part.jpg'],
      'pipeline-images/job-1/SKU-1',
      6,
    );
    const rows = XLSX.utils.sheet_to_json(
      XLSX.readFile(csvPath).Sheets.Sheet1,
      { header: 1, defval: '' },
    ) as string[][];
    const headers = rows[0];
    expect(rows[1][headers.indexOf('PicURL')]).toBe(
      'https://images.example/mirrored.webp',
    );
    expect(rows[1][headers.indexOf('S3 Image Path')]).toBe(
      'pipeline-images/job/SKU-1/image.webp',
    );
  });

  it('keeps part numbers and accents as they were written', async () => {
    const csvPath = path.join(outputDir, 'US-Motors-Listings.csv');
    fs.writeFileSync(
      csvPath,
      'Action,CustomLabel,Title,PicURL,MPN,OE\r\n' +
        'Add,SKU-1,Eberspächer pump,https://origin.example/part.jpg,0014051121,1359 2719\r\n' +
        'Add,SKU-2,Röchling cover,https://origin.example/part.jpg,08092-001,5E10\r\n',
    );

    await service.mirrorImagesInOutputDir('job-1', outputDir);
    await service.mirrorImagesInOutputDir('job-1', outputDir);

    const rows = XLSX.utils.sheet_to_json(readOutput(csvPath).Sheets.Sheet1, {
      header: 1,
      defval: '',
    }) as string[][];
    expect(rows.slice(1).map((row) => [row[2], row[4], row[5]])).toEqual([
      ['Eberspächer pump', '0014051121', '1359 2719'],
      ['Röchling cover', '08092-001', '5E10'],
    ]);
  });

  it('writes catalog and Image Drive images into CSV exports by SKU', async () => {
    const csvPath = path.join(outputDir, 'US-Motors-Listings.csv');
    fs.writeFileSync(
      csvPath,
      'Action,CustomLabel,Title,PicURL,AdditionalPicURL\r\n' +
        'Add,SKU-1,Part one,,\r\n' +
        'Add,SKU-2,Part two,,\r\n',
    );

    const result = await service.applyResolvedImagesToOutputDir(
      'job-1',
      outputDir,
      new Map([
        [
          'sku-1',
          [
            'https://images.example/drive-primary.webp',
            'https://images.example/drive-side.webp',
          ],
        ],
      ]),
    );

    expect(result).toEqual({ filesUpdated: 1, rowsUpdated: 1 });
    const rows = XLSX.utils.sheet_to_json(
      XLSX.readFile(csvPath).Sheets.Sheet1,
      { header: 1, defval: '' },
    ) as string[][];
    const headers = rows[0];
    expect(rows[1][headers.indexOf('PicURL')]).toBe(
      'https://images.example/drive-primary.webp',
    );
    expect(rows[1][headers.indexOf('AdditionalPicURL')]).toBe(
      'https://images.example/drive-side.webp',
    );
    expect(rows[2][headers.indexOf('PicURL')]).toBe('');
  });

  it('writes finished listings over their rows and vehicles', () => {
    const csvPath = path.join(outputDir, 'US-Motors-Listings-2026-12-30.csv');
    fs.writeFileSync(
      csvPath,
      '#INFO,Version=1.0,,,,\r\n' +
        'Action,CustomLabel,Title,Description,Relationship,Relationship details\r\n' +
        'Add,SKU-1,Old,Old,,\r\n,,,,Compatibility,Make=Audi|Model=A4|Year=2001\r\n' +
        'Add,SKU-2,Kept,Kept,,\r\n,,,,Compatibility,Make=BMW|Model=X5|Year=2010\r\n',
    );
    service.applyFinishedListings('job-1', outputDir, [
      {
        sku: 'SKU-1', title: 'New', description: '<p>New, "page"</p>', price: 50,
        fitmentRows: [{ Make: 'Audi', Model: 'A6', Year: '2012' }],
        verticalAttributes: { _itemSpecifics: { Finish: ['Matte'] } },
      } as any,
    ]);
    const wb = XLSX.readFile(csvPath);
    const rows: string[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
    const finish = rows[1].indexOf('C:Finish');
    expect(rows[2].slice(0, 4)).toEqual(['Add', 'SKU-1', 'New', '<p>New, "page"</p>']);
    expect(rows[2][finish]).toBe('Matte');
    expect(rows[3][5]).toContain('Make=Audi|Model=A6|Year=2012');
    expect(rows[4][2]).toBe('Kept');
    expect(rows[5][5]).toBe('Make=BMW|Model=X5|Year=2010');
    expect(rows).toHaveLength(6);
  });
});