/**
 * Shipping policies are named by weight band ("BLAP shipping policy 3 KG",
 * "Salvage Speedpak shipping policy - 2.1 to 4 KG"). Stores do not all hold
 * the same bands, and eBay renames copied policies ("BLAP shipping policy
 * 3 KG / 7DC5 / AE / Free/0d / A / 0F3FC0"), so a part's shipping profile
 * name often has no exact match on the store it is published to.
 *
 * Owner decision (2026-12-20, Southern Cross AU): when the exact name is not
 * on the account, use the account's nearest weight band at or above the
 * part's weight; when the part is heavier than every band, do not guess.
 */

export interface WeightBandPolicy {
  ebayPolicyId: string;
  name: string;
}

export type WeightBandPick<T extends WeightBandPolicy> =
  | { kind: 'band'; policy: T; weightKg: number; bandKg: number }
  | { kind: 'too_heavy'; weightKg: number; heaviest: T; heaviestKg: number };

const NUM = String.raw`(\d+(?:[.,]\d+)?)`;
const RANGE_KG = new RegExp(`${NUM}\\s*(?:-|to)\\s*${NUM}\\s*kgs?\\b`, 'i');
const SINGLE_KG = new RegExp(`${NUM}\\s*kgs?\\b`, 'i');

const toNumber = (text: string) => Number(text.replace(',', '.'));

/** The weight (kg) a policy name covers: the upper end of a range, else the stated weight; null when the name has none. */
export function weightKgFromPolicyName(
  name: string | null | undefined,
): number | null {
  if (!name) return null;
  const range = RANGE_KG.exec(name);
  if (range) return toNumber(range[2]);
  const single = SINGLE_KG.exec(name);
  return single ? toNumber(single[1]) : null;
}

/** The text before the weight, normalised: "BLAP shipping policy 3 KG / 7DC5" → "blap shipping policy". */
export function policyNameFamily(name: string): string {
  const match = RANGE_KG.exec(name) ?? SINGLE_KG.exec(name);
  const head = match ? name.slice(0, match.index) : name;
  return head
    .toLowerCase()
    .replace(/[\s\-–:]+$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The policy for a requested shipping profile by weight band. Prefers the
 * requested profile's own family (e.g. other "BLAP shipping policy" bands);
 * uses every weight-banded policy when the account has none of that family.
 * Returns null when the requested name or the account's policies carry no weight.
 */
export function pickNearestWeightBandPolicy<T extends WeightBandPolicy>(
  requestedName: string,
  policies: T[],
): WeightBandPick<T> | null {
  const weightKg = weightKgFromPolicyName(requestedName);
  if (weightKg == null) return null;
  const banded = policies
    .map((policy) => ({
      policy,
      bandKg: weightKgFromPolicyName(policy.name),
      family: policyNameFamily(policy.name),
    }))
    .filter(
      (row): row is { policy: T; bandKg: number; family: string } =>
        row.bandKg != null,
    );
  if (!banded.length) return null;

  const family = policyNameFamily(requestedName);
  const sameFamily = banded.filter((row) => row.family === family);
  const pool = sameFamily.length ? sameFamily : banded;
  const byBand = [...pool].sort(
    (a, b) => a.bandKg - b.bandKg || a.policy.name.localeCompare(b.policy.name),
  );
  const fit = byBand.find((row) => row.bandKg + 1e-9 >= weightKg);
  if (fit)
    return { kind: 'band', policy: fit.policy, weightKg, bandKg: fit.bandKg };
  const heaviest = byBand[byBand.length - 1];
  return {
    kind: 'too_heavy',
    weightKg,
    heaviest: heaviest.policy,
    heaviestKg: heaviest.bandKg,
  };
}
