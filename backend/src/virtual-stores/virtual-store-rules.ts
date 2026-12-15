/**
 * Pure rules for personal virtual stores. No I/O, so they are unit-tested
 * directly (virtual-store-rules.spec.ts). Business rules: docs/product/virtual-stores.md.
 */
import { EBAY_MAX_PUBLISH_QUANTITY } from '../channels/ebay/ebay-publish-quantity.util.js';

/** A claim with no live listing returns to the pool after this many days. */
export const CLAIM_TTL_DAYS = 14;
/** The holder is reminded this many days before an unlisted claim expires. */
export const CLAIM_REMIND_DAYS = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

export function claimExpiry(from: Date = new Date()): Date {
  return new Date(from.getTime() + CLAIM_TTL_DAYS * DAY_MS);
}

/** Units of a product nobody holds: catalog quantity minus active claims. */
export function availableUnits(quantity: unknown, held: number): number {
  const q = Math.floor(Number(quantity));
  return Math.max(0, (Number.isFinite(q) ? q : 0) - Math.max(0, held));
}

export type StoreQty = { storeId: string; qty: number };

/**
 * Checks a publish request against the claim. `open` is what is already
 * pending or live per store; `requested` replaces the quantity for its stores.
 * The total over all stores may not exceed the claimed units.
 * Returns an error message, or the resulting per-store split.
 */
export function planSplit(
  qtyClaimed: number,
  open: StoreQty[],
  requested: StoreQty[],
): { error: string } | { split: StoreQty[]; total: number } {
  if (!requested.length) return { error: 'Choose at least one store' };
  const seen = new Set<string>();
  for (const r of requested) {
    if (seen.has(r.storeId))
      return { error: 'Each store can appear only once' };
    seen.add(r.storeId);
    if (
      !Number.isInteger(r.qty) ||
      r.qty < 1 ||
      r.qty > EBAY_MAX_PUBLISH_QUANTITY
    )
      return {
        error: `Quantity per store must be a whole number from 1 to ${EBAY_MAX_PUBLISH_QUANTITY}`,
      };
  }
  const split = [
    ...open.filter((o) => !seen.has(o.storeId)),
    ...requested,
  ];
  const total = split.reduce((n, s) => n + s.qty, 0);
  if (total > qtyClaimed)
    return {
      error: `Stores would list ${total} units but you hold ${qtyClaimed}. Lower a store's quantity or add units to your store first.`,
    };
  return { split, total };
}

export type ShrinkClaim = {
  id: string;
  qtyClaimed: number;
  listings: Array<{ id: string; qtyListed: number }>;
};
export type ShrinkStep = {
  claimId: string;
  from: number;
  to: number;
  listings: Array<{ id: string; from: number; to: number }>;
};

/**
 * When catalog quantity falls below the units held, take `excess` units back,
 * newest claim first. Inside a claim, unlisted units go first, then listings,
 * largest first.
 */
export function planShrink(
  excess: number,
  newestFirst: ShrinkClaim[],
): ShrinkStep[] {
  let left = Math.max(0, Math.floor(excess));
  const steps: ShrinkStep[] = [];
  for (const claim of newestFirst) {
    if (left <= 0) break;
    const take = Math.min(left, claim.qtyClaimed);
    if (take <= 0) continue;
    left -= take;
    const to = claim.qtyClaimed - take;
    const listed = claim.listings.reduce((n, l) => n + l.qtyListed, 0);
    let over = Math.max(0, listed - to);
    const listings: ShrinkStep['listings'] = [];
    for (const l of [...claim.listings].sort(
      (a, b) => b.qtyListed - a.qtyListed,
    )) {
      if (over <= 0) break;
      const cut = Math.min(over, l.qtyListed);
      if (cut <= 0) continue;
      over -= cut;
      listings.push({ id: l.id, from: l.qtyListed, to: l.qtyListed - cut });
    }
    steps.push({ claimId: claim.id, from: claim.qtyClaimed, to, listings });
  }
  return steps;
}

/** A sale of `qty` units against a claim and the listing it sold from. */
export function applySale(
  claim: { qtyClaimed: number; qtySold: number },
  listingQty: number,
  qty: number,
) {
  const sold = Math.max(0, Math.floor(qty));
  const qtyClaimed = Math.max(0, claim.qtyClaimed - sold);
  return {
    qtyClaimed,
    qtySold: claim.qtySold + sold,
    listingQty: Math.max(0, listingQty - sold),
    soldOut: qtyClaimed === 0,
  };
}
