import { Repository } from 'typeorm';
import { ListingRecord } from './listing-record.entity.js';
import { skuKey, skuKeySql } from '../common/sku.util.js';

/** Fields an import must never overwrite on a listing that already exists. */
const KEPT = new Set([
  'id',
  'status',
  'origin',
  'organizationId',
  'customLabelSku',
  'version',
]);

const slot = (row: {
  customLabelSku?: string | null;
  marketplace?: string | null;
}) => `${skuKey(row.customLabelSku)}\u0000${row.marketplace ?? ''}`;

/**
 * An imported SKU that already has an active listing updates it (blank values
 * never wipe data) instead of adding a second row. Returns the rows that still
 * need inserting, one per SKU and marketplace.
 */
export async function mergeIntoActiveListings(
  repo: Repository<ListingRecord>,
  rows: Partial<ListingRecord>[],
): Promise<Partial<ListingRecord>[]> {
  const bySlot = new Map<string, Partial<ListingRecord>>();
  const withoutSku: Partial<ListingRecord>[] = [];
  for (const row of rows) {
    if (skuKey(row.customLabelSku)) bySlot.set(slot(row), row);
    else withoutSku.push(row);
  }
  if (bySlot.size === 0) return withoutSku;

  const keys = [
    ...new Set([...bySlot.values()].map((r) => skuKey(r.customLabelSku))),
  ];
  const active = await repo
    .createQueryBuilder('r')
    .select(['r.id', 'r.customLabelSku', 'r.marketplace', 'r.organizationId'])
    .where(`${skuKeySql('r.customLabelSku')} IN (:...keys)`, { keys })
    .getMany();

  for (const found of active) {
    const incoming = bySlot.get(slot(found));
    if (!incoming) continue;
    bySlot.delete(slot(found));
    // Another organization's listing is never written from here.
    if (
      found.organizationId &&
      incoming.organizationId &&
      found.organizationId !== incoming.organizationId
    ) {
      continue;
    }
    const changes = Object.fromEntries(
      Object.entries(incoming).filter(
        ([field, value]) =>
          !KEPT.has(field) &&
          value !== null &&
          value !== undefined &&
          value !== '',
      ),
    );
    await repo.update(found.id, changes as never);
  }

  return [...bySlot.values(), ...withoutSku];
}
