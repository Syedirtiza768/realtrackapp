/**
 * The shipping policy of one sheet row, from its "Weight Major" (kg).
 * The backend sends the store's policy for every whole kg
 * (PIPELINE_SHIPPING_BY_KG, see policyNamesByKg); entry 0 is 1 kg.
 */

/** Column of the weight, by its heading only: a guess could pick a length. */
export const weightColumn = (headers) =>
  headers.findIndex((h) =>
    /^weight(major)?(kgs?)?$/.test(String(h ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')),
  );

/** "5.7", "5,7" or "5.7 kg" as a number; 0 when blank or not a weight. */
export function parseWeightKg(value) {
  const match = /^(\d+(?:[.,]\d+)?)\s*(?:kgs?)?$/i.exec(String(value ?? '').trim());
  return match ? Number(match[1].replace(',', '.')) : 0;
}

/** Rounded up to a whole kg. A row without a weight keeps the upload's own policy. */
export function rowShippingPolicy(weight, byKg, uploadPolicy) {
  const kg = parseWeightKg(weight);
  if (!kg || !byKg.length) return uploadPolicy;
  // Excel stores 3 as 3.0000000000000004 at times.
  const whole = Math.max(1, Math.ceil(kg - 1e-6));
  return byKg[Math.min(whole, byKg.length) - 1];
}
