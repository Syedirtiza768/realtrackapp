import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { readCsvRows } from './csv-stream.util.js';
import {
  detectExportKind,
  mapExportListing,
  mapExportOrderLine,
  rowObject,
  type ExportKind,
  type InsightsOrderLine,
} from './fashion-insights.mapper.js';
import {
  FashionInsightsStore,
  type StoredListing,
} from './fashion-insights.store.js';
import { FashionMarketImport } from './entities/fashion-market-import.entity.js';

export type ImportResult = {
  id: string;
  fileName: string;
  kind: ExportKind;
  status: 'completed';
  rows: number;
  skipped: number;
  ended: number;
  sellers: string[];
  marketplaces: string[];
  listingStatus: string | null;
};

/**
 * Loads one 3Dsellers export file (active listings, ended listings or orders)
 * as the baseline for the Fashion sales insights. Each file is read as a
 * stream from disk, so large exports never sit in memory as a whole.
 */
@Injectable()
export class FashionInsightsImportService {
  private readonly logger = new Logger(FashionInsightsImportService.name);

  constructor(
    private readonly store: FashionInsightsStore,
    @InjectRepository(FashionMarketImport)
    private readonly importRepo: Repository<FashionMarketImport>,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  async importFile(input: {
    filePath: string;
    fileName: string;
    userId: string | null;
    exportedAt: Date | null;
  }): Promise<ImportResult> {
    const record = await this.importRepo.save(
      this.importRepo.create({
        fileName: input.fileName.slice(0, 300),
        status: 'running',
        userId: input.userId,
        exportedAt: input.exportedAt ?? new Date(),
      }),
    );
    const started = Date.now();
    try {
      const result = await this.load(input.filePath, record);
      await this.importRepo.update(record.id, {
        kind: result.kind,
        sellerIds: result.sellers.join(','),
        marketplaces: result.marketplaces.join(','),
        rowCount: result.rows,
        skippedCount: result.skipped,
        endedCount: result.ended,
        status: 'completed',
        finishedAt: new Date(),
      });
      this.logger.log(
        `3Dsellers ${result.kind} import ${input.fileName}: ${result.rows} rows, ${result.skipped} skipped, ${result.ended} ended, ${Date.now() - started} ms`,
      );
      return {
        ...result,
        id: record.id,
        fileName: input.fileName,
        status: 'completed',
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.importRepo.update(record.id, {
        status: 'failed',
        error: message.slice(0, 2000),
        finishedAt: new Date(),
      });
      throw err instanceof BadRequestException
        ? err
        : new BadRequestException(message);
    }
  }

  private async load(
    filePath: string,
    record: FashionMarketImport,
  ): Promise<Omit<ImportResult, 'id' | 'fileName' | 'status'>> {
    let header: string[] | null = null;
    let kind: ExportKind | null = null;
    let rows = 0;
    let skipped = 0;
    const sellers = new Set<string>();
    const markets = new Set<string>();
    const statuses = new Set<string>();
    /** seller|marketplace pairs seen in an active-listings file. */
    const activeScopes = new Set<string>();
    let listingBatch: StoredListing[] = [];
    let orderBatch: InsightsOrderLine[] = [];

    const flush = async () => {
      if (listingBatch.length) {
        await this.store.upsertListings(listingBatch, { baseline: true });
        listingBatch = [];
      }
      if (orderBatch.length) {
        await this.store.upsertBaselineOrderLines(orderBatch);
        orderBatch = [];
      }
    };

    for await (const row of readCsvRows(filePath)) {
      if (!header) {
        header = row.map((c) => c.trim());
        kind = detectExportKind(header);
        if (!kind) {
          throw new BadRequestException(
            'This is not a 3Dsellers listings or orders export (expected columns item_id + listing_status, or order_external_id)',
          );
        }
        continue;
      }
      const obj = rowObject(header, row);
      if (kind === 'listings') {
        const listing = mapExportListing(obj);
        if (!listing) {
          skipped++;
          continue;
        }
        rows++;
        sellers.add(listing.sellerId);
        markets.add(listing.marketplace);
        statuses.add(listing.status);
        if (listing.status === 'active')
          activeScopes.add(`${listing.sellerId}|${listing.marketplace}`);
        listingBatch.push({ ...listing, source: '3dsellers' });
      } else {
        const line = mapExportOrderLine(obj);
        if (!line) {
          skipped++;
          continue;
        }
        rows++;
        sellers.add(line.sellerId);
        markets.add(line.marketplace);
        orderBatch.push(line);
      }
      if (listingBatch.length + orderBatch.length >= FashionInsightsStore.BATCH)
        await flush();
    }
    await flush();
    if (!header || !kind) throw new BadRequestException('The file is empty');

    // An active-listings export is the seller's whole live set on that site:
    // baseline listings that were active before and are missing now have ended.
    let ended = 0;
    for (const scope of activeScopes) {
      const [sellerId, marketplace] = scope.split('|');
      const result: [unknown[], number] = await this.db.query(
        `UPDATE "fashion_market_listings"
            SET "status" = 'ended', "end_time" = COALESCE("end_time", $4), "updated_at" = now()
          WHERE "seller_id" = $1 AND "marketplace" = $2 AND "status" = 'active'
            AND "source" = '3dsellers' AND "updated_at" < $3`,
        [
          sellerId,
          marketplace,
          record.startedAt,
          record.exportedAt ?? new Date(),
        ],
      );
      ended += Array.isArray(result) ? Number(result[1] ?? 0) : 0;
    }

    // The live sync applies eBay changes made after the export.
    for (const sellerId of sellers) {
      await this.db.query(
        `INSERT INTO "fashion_market_sellers" ("seller_id", "baseline_at")
         VALUES ($1, $2)
         ON CONFLICT ("seller_id") DO UPDATE
           SET "baseline_at" = GREATEST(COALESCE("fashion_market_sellers"."baseline_at", EXCLUDED."baseline_at"), EXCLUDED."baseline_at"),
               "updated_at" = now()`,
        [sellerId, record.exportedAt ?? new Date()],
      );
    }

    return {
      kind,
      rows,
      skipped,
      ended,
      sellers: [...sellers].sort(),
      marketplaces: [...markets].sort(),
      listingStatus:
        kind === 'listings' ? [...statuses].sort().join(',') : null,
    };
  }

  async recentImports(limit = 30): Promise<FashionMarketImport[]> {
    return this.importRepo.find({ order: { startedAt: 'DESC' }, take: limit });
  }
}
