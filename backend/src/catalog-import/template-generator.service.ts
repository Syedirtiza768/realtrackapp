import { Injectable, Logger } from '@nestjs/common';
import * as XLSX from 'xlsx';
import * as archiver from 'archiver';
import { CatalogProduct } from './entities/catalog-product.entity.js';
import { MARKETPLACE_PRICE_MULTIPLIERS } from '../listings/utils/marketplace-price.js';
import {
  FITMENT_GAP_TEXT,
  MAX_COMPATIBILITY_ROWS,
  type ListingFitment,
} from '../fitment/listing-fitment.js';

export type TemplateFormat = 'us' | 'au' | 'de';

/** The fitment a product's listing carries in one marketplace's file. */
export type ExportFitment = (
  product: CatalogProduct,
  format: TemplateFormat,
) => ListingFitment | undefined;

/** Seller Hub counts the listing row too, so one less than eBay's 3,000. */
const MAX_FILE_COMPATIBILITY_ROWS = MAX_COMPATIBILITY_ROWS - 1;

/** Name order in "Relationship details". */
const PROPERTY_ORDER = ['Year', 'Make', 'Model', 'Variant', 'Trim', 'Engine'];

// Default values matching the pipeline script CONFIG
const DEFAULTS = {
  conditionId: '3000',
  quantity: 1,
  format: 'FixedPrice',
  duration: 'GTC',
  location: 'Dubai, AE',
};

// Currency conversion rates (shared with the catalogue price sync).
const FX = {
  auMultiplier: MARKETPLACE_PRICE_MULTIPLIERS.AU,
  deMultiplier: MARKETPLACE_PRICE_MULTIPLIERS.DE,
  deVat: 19,
};

/**
 * The Seller Hub Location column is the city only: the country comes from the
 * Action header, which is Country=AE for every template (all stock is in
 * Dubai). "Dubai, AE" in the column made the item show as "Dubai, US" when the
 * header said US (2026-12-21).
 */
function uaeCityOnly(location: string): string {
  const city = location.replace(/,\s*[A-Za-z]{2}$/, '').trim();
  return city || 'Dubai';
}

@Injectable()
export class TemplateGeneratorService {
  private readonly logger = new Logger(TemplateGeneratorService.name);

  /**
   * Generate all requested template XLSX files and return as a zip buffer.
   */
  async generateTemplatesZip(
    products: CatalogProduct[],
    formats: TemplateFormat[],
    fitment: ExportFitment,
  ): Promise<Buffer> {
    const dateStr = new Date().toISOString().slice(0, 10);
    const buffers: { name: string; data: Buffer }[] = [];

    for (const fmt of formats) {
      const wb = this.generateWorkbook(products, fmt, fitment);
      const xlsxBuf = XLSX.write(wb, {
        type: 'buffer',
        bookType: 'xlsx',
      }) as Buffer;
      const prefix =
        fmt === 'us'
          ? 'US-Motors'
          : fmt === 'au'
            ? 'AU-Category'
            : 'DE-Category';
      buffers.push({
        name: `${prefix}-Listings-${dateStr}.xlsx`,
        data: xlsxBuf,
      });
    }

    const report = this.fitmentReport(products, formats, fitment);
    if (report) {
      buffers.push({ name: 'fitment-report.csv', data: Buffer.from(report) });
    }

    return this.zipBuffers(buffers);
  }

  /**
   * Generate a single template XLSX file and return as buffer.
   */
  generateSingleTemplate(
    products: CatalogProduct[],
    format: TemplateFormat,
    fitment: ExportFitment,
  ): Buffer {
    const wb = this.generateWorkbook(products, format, fitment);
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  private generateWorkbook(
    products: CatalogProduct[],
    format: TemplateFormat,
    fitment: ExportFitment,
  ): XLSX.WorkBook {
    switch (format) {
      case 'us':
        return this.buildUSWorkbook(products, fitment);
      case 'au':
        return this.buildAUWorkbook(products, fitment);
      case 'de':
        return this.buildDEWorkbook(products, fitment);
    }
  }

  // ────────── US Motors Template ──────────

  private buildUSWorkbook(
    products: CatalogProduct[],
    fitment: ExportFitment,
  ): XLSX.WorkBook {
    const headers = [
      '*Action(SiteID=eBayMotors|Country=AE|Currency=USD|Version=1193)',
      'Custom label (SKU)',
      'Category ID',
      'Category Name',
      'Title',
      'Relationship',
      'Relationship details',
      'P:UPC',
      'Start price',
      'Quantity',
      'Condition ID',
      'Description',
      'Format',
      'Duration',
      'Best Offer Enabled',
      'Immediate pay required',
      'Location',
      'Max dispatch time',
      'Returns accepted option',
      'Returns within option',
      'Refund option',
      'Return shipping cost paid by',
      'Shipping profile name',
      'Return profile name',
      'Payment profile name',
      'C:Brand',
      'C:Type',
      'C:Manufacturer Part Number',
      'C:OE/OEM Part Number',
      'C:Placement on Vehicle',
      'C:Fitment Type',
      'C:Warranty',
      'C:Material',
      'C:Color',
      'C:Surface Finish',
      'C:Interchange Part Number',
      'C:Bundle Description',
      'C:Country/Region of Manufacture',
      'Item photo URL',
      'AdditionalPicURL',
      'AdditionalPicURL1',
      'AdditionalPicURL2',
      'AdditionalPicURL3',
      'AdditionalPicURL4',
      'AdditionalPicURL5',
      'AdditionalPicURL6',
      'AdditionalPicURL7',
      'AdditionalPicURL8',
      'AdditionalPicURL9',
      'AdditionalPicURL10',
      'AdditionalPicURL11',
      'AdditionalPicURL12',
      'AdditionalPicURL13',
      'AdditionalPicURL14',
      'AdditionalPicURL15',
      'AdditionalPicURL16',
      'AdditionalPicURL17',
      'AdditionalPicURL18',
      'AdditionalPicURL19',
      'AdditionalPicURL20',
      'AdditionalPicURL21',
      'AdditionalPicURL22',
      'AdditionalPicURL23',
    ];

    const rows: (string | number | null)[][] = [
      [
        '#INFO',
        `Created=${Date.now()}`,
        null,
        null,
        null,
        null,
        ' Indicates missing required fields',
      ],
      [
        '#INFO',
        'Version=1.0',
        null,
        'Template=fx_multi_category_template_EBAY_MOTOR',
      ],
      ['#INFO'],
      headers,
    ];

    for (const p of products) {
      rows.push(this.buildUSRow(headers, p));
      for (const fitRow of this.buildCompatibilityRows(
        headers,
        fitment(p, 'us'),
      )) {
        rows.push(fitRow);
      }
    }

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, 'Listings');
    return wb;
  }

  private buildUSRow(
    headers: string[],
    p: CatalogProduct,
  ): (string | number | null)[] {
    const row = new Array(headers.length).fill(null);
    const set = (col: string, val: string | number | null | undefined) => {
      const idx = headers.indexOf(col);
      if (idx >= 0 && val != null && val !== '') row[idx] = val;
    };

    set(
      '*Action(SiteID=eBayMotors|Country=AE|Currency=USD|Version=1193)',
      'Add',
    );
    set('Custom label (SKU)', p.sku);
    set('Category ID', p.categoryId);
    set('Category Name', p.categoryName);
    set('Title', p.title);
    set('P:UPC', 'Does not apply');
    set('Start price', p.price);
    set('Quantity', p.quantity ?? DEFAULTS.quantity);
    set('Condition ID', p.conditionId ?? DEFAULTS.conditionId);
    set('Description', p.description);
    set('Format', p.format ?? DEFAULTS.format);
    set('Duration', p.duration ?? DEFAULTS.duration);
    set('Best Offer Enabled', 1);
    set('Immediate pay required', 1);
    set('Location', uaeCityOnly(p.location ?? DEFAULTS.location));
    set('Max dispatch time', 3);
    set('Returns accepted option', 'ReturnsAccepted');
    set('Returns within option', 'Days_30');
    set('Refund option', 'MoneyBack');
    set('Return shipping cost paid by', 'Buyer');
    set('Shipping profile name', p.shippingProfile);
    set('Return profile name', p.returnProfile);
    set('Payment profile name', p.paymentProfile);
    set('C:Brand', p.brand);
    set('C:Type', p.partType);
    set('C:Manufacturer Part Number', p.mpn);
    set('C:OE/OEM Part Number', p.oemPartNumber);
    set('C:Placement on Vehicle', p.placement);
    set('C:Fitment Type', 'Direct Replacement');
    set('C:Warranty', 'No Warranty');
    set('C:Material', p.material);
    set('C:Country/Region of Manufacture', p.countryOfOrigin);

    this.setImages(headers, row, p, set);
    return row;
  }

  // ────────── AU Template ──────────

  private buildAUWorkbook(
    products: CatalogProduct[],
    fitment: ExportFitment,
  ): XLSX.WorkBook {
    const headers = [
      '*Action(SiteID=Australia|Country=AE|Currency=AUD|Version=1193)',
      'Custom label (SKU)',
      'Category ID',
      'Category name',
      'Title',
      'Relationship',
      'Relationship details',
      'P:UPC',
      'Start price',
      'Quantity',
      'Condition ID',
      'Description',
      'Format',
      'Duration',
      'Best Offer Enabled',
      'Immediate pay required',
      'Location',
      'Max dispatch time',
      'Returns accepted option',
      'Returns within option',
      'Refund option',
      'Return shipping cost paid by',
      'Shipping profile name',
      'Return profile name',
      'Payment profile name',
      'C:Brand',
      'C:Type',
      'C:Manufacturer Part Number',
      'C:Reference OE/OEM Number',
      'C:Country/Region of Manufacture',
      'C:Placement on Vehicle',
      'C:Fitment Type',
      'C:Warranty',
      'C:Material',
      'C:Color',
      'C:Surface Finish',
      'C:Interchange Part Number',
      'Item photo URL',
      'AdditionalPicURL',
      'AdditionalPicURL1',
      'AdditionalPicURL2',
      'AdditionalPicURL3',
      'AdditionalPicURL4',
      'AdditionalPicURL5',
      'AdditionalPicURL6',
      'AdditionalPicURL7',
      'AdditionalPicURL8',
      'AdditionalPicURL9',
      'AdditionalPicURL10',
      'AdditionalPicURL11',
      'AdditionalPicURL12',
      'AdditionalPicURL13',
      'AdditionalPicURL14',
      'AdditionalPicURL15',
      'AdditionalPicURL16',
      'AdditionalPicURL17',
      'AdditionalPicURL18',
      'AdditionalPicURL19',
      'AdditionalPicURL20',
      'AdditionalPicURL21',
      'AdditionalPicURL22',
      'AdditionalPicURL23',
    ];

    const rows: (string | number | null)[][] = [
      [
        '#INFO',
        `Created=${Date.now()}`,
        null,
        null,
        null,
        null,
        ' Indicates missing required fields',
      ],
      ['#INFO', 'Version=1.0', null, 'Template=fx_category_template_EBAY_AU'],
      ['#INFO'],
      headers,
    ];

    for (const p of products) {
      rows.push(this.buildAURow(headers, p));
      for (const fitRow of this.buildCompatibilityRows(
        headers,
        fitment(p, 'au'),
      )) {
        rows.push(fitRow);
      }
    }

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, 'Listings');
    return wb;
  }

  private buildAURow(
    headers: string[],
    p: CatalogProduct,
  ): (string | number | null)[] {
    const row = new Array(headers.length).fill(null);
    const set = (col: string, val: string | number | null | undefined) => {
      const idx = headers.indexOf(col);
      if (idx >= 0 && val != null && val !== '') row[idx] = val;
    };

    const auPrice =
      p.price != null
        ? Math.round(p.price * FX.auMultiplier * 100) / 100
        : null;

    set(
      '*Action(SiteID=Australia|Country=AE|Currency=AUD|Version=1193)',
      'Add',
    );
    set('Custom label (SKU)', p.sku);
    set('Category ID', p.categoryId);
    set('Category name', p.categoryName);
    set('Title', p.title);
    set('P:UPC', 'Does not apply');
    set('Start price', auPrice);
    set('Quantity', p.quantity ?? DEFAULTS.quantity);
    set('Condition ID', p.conditionId ?? DEFAULTS.conditionId);
    set('Description', p.description);
    set('Format', p.format ?? DEFAULTS.format);
    set('Duration', p.duration ?? DEFAULTS.duration);
    set('Best Offer Enabled', 1);
    set('Immediate pay required', 1);
    set('Location', uaeCityOnly(p.location ?? DEFAULTS.location));
    set('Max dispatch time', 5);
    set('Returns accepted option', 'ReturnsAccepted');
    set('Returns within option', 'Days_30');
    set('Refund option', 'MoneyBack');
    set('Return shipping cost paid by', 'Buyer');
    set('Shipping profile name', p.shippingProfile);
    set('Return profile name', p.returnProfile);
    set('Payment profile name', p.paymentProfile);
    set('C:Brand', p.brand);
    set('C:Type', p.partType);
    set('C:Manufacturer Part Number', p.mpn);
    set('C:Reference OE/OEM Number', p.oemPartNumber);
    set('C:Country/Region of Manufacture', p.countryOfOrigin);
    set('C:Placement on Vehicle', p.placement);
    set('C:Fitment Type', 'Direct Replacement');
    set('C:Warranty', 'No Warranty');
    set('C:Material', p.material);

    this.setImages(headers, row, p, set);
    return row;
  }

  // ────────── DE Template ──────────

  private buildDEWorkbook(
    products: CatalogProduct[],
    fitment: ExportFitment,
  ): XLSX.WorkBook {
    const headers = [
      '*Action(SiteID=Germany|Country=AE|Currency=EUR|Version=1193)',
      'Custom label (SKU)',
      'Category ID',
      'Category name',
      'Title',
      'Relationship',
      'Relationship details',
      'P:EAN',
      'Start price',
      'Quantity',
      'Condition ID',
      'Description',
      'Format',
      'Duration',
      'Best Offer Enabled',
      'VAT%',
      'Immediate pay required',
      'Location',
      'Max dispatch time',
      'Returns accepted option',
      'Returns within option',
      'Refund option',
      'Return shipping cost paid by',
      'Shipping profile name',
      'Return profile name',
      'Payment profile name',
      'C:Hersteller',
      'C:Produktart',
      'C:Herstellernummer',
      'C:OE/OEM Referenznummer(n)',
      'C:Einbauposition',
      'C:Herstellungsland und -region',
      'C:Material',
      'C:Farbe',
      'Item photo URL',
      'AdditionalPicURL',
      'AdditionalPicURL1',
      'AdditionalPicURL2',
      'AdditionalPicURL3',
      'AdditionalPicURL4',
      'AdditionalPicURL5',
      'AdditionalPicURL6',
      'AdditionalPicURL7',
      'AdditionalPicURL8',
      'AdditionalPicURL9',
      'AdditionalPicURL10',
      'AdditionalPicURL11',
      'AdditionalPicURL12',
      'AdditionalPicURL13',
      'AdditionalPicURL14',
      'AdditionalPicURL15',
      'AdditionalPicURL16',
      'AdditionalPicURL17',
      'AdditionalPicURL18',
      'AdditionalPicURL19',
      'AdditionalPicURL20',
      'AdditionalPicURL21',
      'AdditionalPicURL22',
      'AdditionalPicURL23',
    ];

    const rows: (string | number | null)[][] = [
      [
        '#INFO',
        `Created=${Date.now()}`,
        null,
        null,
        null,
        null,
        ' Kennzeichnet fehlende Felder, die erforderlich sind',
      ],
      ['#INFO', 'Version=1.0', null, 'Template=fx_category_template_EBAY_DE'],
      ['#INFO'],
      headers,
    ];

    for (const p of products) {
      rows.push(this.buildDERow(headers, p));
      for (const fitRow of this.buildCompatibilityRows(
        headers,
        fitment(p, 'de'),
      )) {
        rows.push(fitRow);
      }
    }

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, 'Listings');
    return wb;
  }

  private buildDERow(
    headers: string[],
    p: CatalogProduct,
  ): (string | number | null)[] {
    const row = new Array(headers.length).fill(null);
    const set = (col: string, val: string | number | null | undefined) => {
      const idx = headers.indexOf(col);
      if (idx >= 0 && val != null && val !== '') row[idx] = val;
    };

    const eurPrice =
      p.price != null
        ? Math.round(p.price * FX.deMultiplier * 100) / 100
        : null;

    set('*Action(SiteID=Germany|Country=AE|Currency=EUR|Version=1193)', 'Add');
    set('Custom label (SKU)', p.sku);
    set('Category ID', p.categoryId);
    set('Category name', p.categoryName);
    set('Title', p.title);
    set('P:EAN', 'Nicht zutreffend');
    set('Start price', eurPrice);
    set('Quantity', p.quantity ?? DEFAULTS.quantity);
    set('Condition ID', p.conditionId ?? DEFAULTS.conditionId);
    set('Description', p.description);
    set('Format', p.format ?? DEFAULTS.format);
    set('Duration', p.duration ?? DEFAULTS.duration);
    set('Best Offer Enabled', 1);
    set('VAT%', FX.deVat);
    set('Immediate pay required', 1);
    set('Location', uaeCityOnly(p.location ?? DEFAULTS.location));
    set('Max dispatch time', 5);
    set('Returns accepted option', 'ReturnsAccepted');
    set('Returns within option', 'Days_30');
    set('Refund option', 'MoneyBack');
    set('Return shipping cost paid by', 'Buyer');
    set('Shipping profile name', p.shippingProfile);
    set('Return profile name', p.returnProfile);
    set('Payment profile name', p.paymentProfile);
    set('C:Hersteller', p.brand);
    set('C:Produktart', p.partType);
    set('C:Herstellernummer', p.mpn);
    set('C:OE/OEM Referenznummer(n)', p.oemPartNumber);
    set('C:Einbauposition', p.placement);
    set('C:Herstellungsland und -region', p.countryOfOrigin);
    set('C:Material', p.material);

    this.setImages(headers, row, p, set);
    return row;
  }

  // ────────── Shared helpers ──────────

  private setImages(
    headers: string[],
    row: (string | number | null)[],
    p: CatalogProduct,
    set: (col: string, val: string | number | null | undefined) => void,
  ): void {
    if (!p.imageUrls?.length) return;
    const imgs = p.imageUrls.slice(0, 24);
    set('Item photo URL', imgs[0]);
    if (imgs.length > 1) set('AdditionalPicURL', imgs[1]);
    for (let i = 2; i < imgs.length; i++) {
      set(`AdditionalPicURL${i - 1}`, imgs[i]);
    }
  }

  private buildCompatibilityRows(
    headers: string[],
    fitment: ListingFitment | undefined,
  ): (string | number | null)[][] {
    const relIdx = headers.findIndex((h) => /^Relationship$/i.test(h));
    const relDetailIdx = headers.findIndex((h) =>
      /^Relationship\s*details$/i.test(h),
    );
    const rIdx = relIdx >= 0 ? relIdx : 5;
    const rdIdx = relDetailIdx >= 0 ? relDetailIdx : 6;

    return (fitment?.payload?.compatibleProducts ?? [])
      .slice(0, MAX_FILE_COMPATIBILITY_ROWS)
      .map((compatible) => {
        const row = new Array(headers.length).fill(null);
        row[rIdx] = 'Compatibility';
        row[rdIdx] = [...compatible.compatibilityProperties]
          .sort(
            (a, b) =>
              PROPERTY_ORDER.indexOf(a.name) - PROPERTY_ORDER.indexOf(b.name),
          )
          .map((p) => `${p.name}=${p.value.replace(/[|=\r\n]+/g, ' ').trim()}`)
          .join('|');
        return row;
      });
  }

  /** Listings that went into a file without compatibility, and why. */
  private fitmentReport(
    products: CatalogProduct[],
    formats: TemplateFormat[],
    fitment: ExportFitment,
  ): string | null {
    const cell = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const lines: string[] = [];
    for (const format of formats) {
      for (const product of products) {
        const found = fitment(product, format);
        if (found?.payload?.compatibleProducts.length) continue;
        const reason = FITMENT_GAP_TEXT[found?.gap ?? 'no_fitment'];
        lines.push(
          [format.toUpperCase(), product.sku ?? '', product.title ?? '', reason]
            .map(cell)
            .join(','),
        );
      }
    }
    return lines.length
      ? ['Marketplace,SKU,Title,Why it has no compatibility', ...lines].join(
          '\r\n',
        )
      : null;
  }

  private async zipBuffers(
    files: { name: string; data: Buffer }[],
  ): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const archive = archiver.default('zip', { zlib: { level: 9 } });
      const chunks: Buffer[] = [];

      archive.on('data', (chunk: Buffer) => chunks.push(chunk));
      archive.on('end', () => resolve(Buffer.concat(chunks)));
      archive.on('error', reject);

      for (const file of files) {
        archive.append(file.data, { name: file.name });
      }

      archive.finalize();
    });
  }
}
