/**
 * Which shipping, return and payment policy a PIM listing gets in a Seller Hub
 * upload file. Nothing is typed in: each listing uses what Omni already holds
 * for it, in this order:
 *
 *  1. the listing's store override (`listing_store_overrides.policy_overrides`,
 *     policy IDs for this eBay account and marketplace);
 *  2. the catalogue profile names on the same SKU (`catalog_products`
 *     `shipping_profile` / `return_profile` / `payment_profile`), if that
 *     account has a policy with exactly that name on the marketplace (a name
 *     stored with an ID suffix, "… - (ID: 257561429017)", matches by that ID,
 *     then by the name without the suffix);
 *  3. only when the export asks for it, the store's default policy for the
 *     marketplace (`ebay_account_marketplaces`).
 *
 * The file gets the policy NAME exactly as Seller Hub shows it, never an ID
 * (a name with an ID suffix is rejected with "invalid shipping policy",
 * 2026-12-17). A policy is used only when the store really has it, so a stale
 * name or ID is reported as missing instead of written into the file.
 */

export type PolicyType = 'fulfillment' | 'payment' | 'return';
export type PolicySource = 'override' | 'profile' | 'store default';

/** Policies of one eBay account and marketplace, by ID and by name. */
export type PolicyIndex = {
  /** `${type}|${ebayPolicyId}` → policy name. */
  nameById: Map<string, string>;
  /** `${type}|${name}` → policy ID. */
  idByName: Map<string, string>;
};

export type PolicyRow = { policy_type: string; ebay_policy_id: string; name: string };

export function buildPolicyIndex(rows: PolicyRow[]): PolicyIndex {
  const nameById = new Map<string, string>();
  const idByName = new Map<string, string>();
  for (const r of rows) {
    const type = String(r.policy_type);
    const id = String(r.ebay_policy_id ?? '').trim();
    const name = String(r.name ?? '').trim();
    if (!id || !name) continue;
    nameById.set(`${type}|${id}`, name);
    idByName.set(`${type}|${name}`, id);
  }
  return { nameById, idByName };
}

/** `listing_store_overrides.policy_overrides` as stored. */
export type StoredOverride = {
  fulfillmentPolicyId?: string | null;
  paymentPolicyId?: string | null;
  returnPolicyId?: string | null;
  [key: string]: unknown;
};

/** The catalogue profile names on a SKU (`catalog_products`). */
export type StoredProfiles = {
  shipping_profile?: string | null;
  return_profile?: string | null;
  payment_profile?: string | null;
};

/** The store's default policy IDs for the marketplace. */
export type StoreDefaults = {
  fulfillment?: string | null;
  payment?: string | null;
  return?: string | null;
};

export type ResolvedPolicy = { name: string; source: PolicySource };

export type ListingPolicies = {
  shipping: ResolvedPolicy | null;
  returns: ResolvedPolicy | null;
  payment: ResolvedPolicy | null;
};

/**
 * "Name - (ID: 257561429017)", "Name (278451831018)" → { name, id }; null when
 * the text does not end in an eBay policy ID (9+ digits in brackets).
 */
export function splitPolicyIdSuffix(text: string): { name: string; id: string } | null {
  const m = /^(.*?)[\s,-]*\((?:ID:\s*)?(\d{9,})\)\s*$/i.exec(text);
  if (!m) return null;
  return { name: m[1].trim(), id: m[2] };
}

function pick(
  type: PolicyType,
  index: PolicyIndex,
  overrideId: string | null | undefined,
  profileName: string | null | undefined,
  defaultId: string | null | undefined,
  useDefaults: boolean,
): ResolvedPolicy | null {
  const id = String(overrideId ?? '').trim();
  if (id) {
    const name = index.nameById.get(`${type}|${id}`);
    if (name) return { name, source: 'override' };
  }
  const profile = String(profileName ?? '').trim();
  if (profile && index.idByName.has(`${type}|${profile}`)) {
    return { name: profile, source: 'profile' };
  }
  // Older imports store the name with the policy ID on the end, e.g.
  // "BLAP shipping policy 1 KG - (ID: 257561429017)". Use that ID if this store
  // has it, else the name without the suffix if this store has that name.
  const suffixed = profile ? splitPolicyIdSuffix(profile) : null;
  if (suffixed) {
    const byId = index.nameById.get(`${type}|${suffixed.id}`);
    if (byId) return { name: byId, source: 'profile' };
    if (suffixed.name && index.idByName.has(`${type}|${suffixed.name}`)) {
      return { name: suffixed.name, source: 'profile' };
    }
  }
  const fallbackId = String(defaultId ?? '').trim();
  if (useDefaults && fallbackId) {
    const name = index.nameById.get(`${type}|${fallbackId}`);
    if (name) return { name, source: 'store default' };
  }
  return null;
}

export function resolveListingPolicies(input: {
  index: PolicyIndex;
  override?: StoredOverride | null;
  profile?: StoredProfiles | null;
  defaults?: StoreDefaults | null;
  useDefaults: boolean;
}): ListingPolicies {
  const { index, override, profile, defaults, useDefaults } = input;
  return {
    shipping: pick(
      'fulfillment',
      index,
      override?.fulfillmentPolicyId,
      profile?.shipping_profile,
      defaults?.fulfillment,
      useDefaults,
    ),
    returns: pick('return', index, override?.returnPolicyId, profile?.return_profile, defaults?.return, useDefaults),
    payment: pick('payment', index, override?.paymentPolicyId, profile?.payment_profile, defaults?.payment, useDefaults),
  };
}
