import { buildPolicyIndex, resolveListingPolicies, splitPolicyIdSuffix } from './pim-export-policies.js';

const index = buildPolicyIndex([
  { policy_type: 'fulfillment', ebay_policy_id: '264471251019', name: 'BL Auto Speedpak shipping policy - Free Shipping' },
  { policy_type: 'fulfillment', ebay_policy_id: '111', name: 'BLAP shipping policy 3 KG' },
  { policy_type: 'return', ebay_policy_id: '264471195019', name: 'BL Auto Return policy 1' },
  { policy_type: 'payment', ebay_policy_id: '264471151019', name: 'BL Auto Payment Policy 1' },
  { policy_type: 'payment', ebay_policy_id: '222', name: 'BLAP shipping policy 3 KG' },
]);

const defaults = { fulfillment: '264471251019', return: '264471195019', payment: '264471151019' };

describe('resolveListingPolicies', () => {
  it('uses the listing store override first, by policy ID', () => {
    const out = resolveListingPolicies({
      index,
      override: { fulfillmentPolicyId: '111', returnPolicyId: '264471195019', paymentPolicyId: null },
      profile: { shipping_profile: 'BL Auto Speedpak shipping policy - Free Shipping' },
      useDefaults: false,
    });
    expect(out.shipping).toEqual({ name: 'BLAP shipping policy 3 KG', source: 'override' });
    expect(out.returns).toEqual({ name: 'BL Auto Return policy 1', source: 'override' });
    expect(out.payment).toBeNull();
  });

  it('falls back to the catalogue profile name when the store has that exact policy', () => {
    const out = resolveListingPolicies({
      index,
      profile: { shipping_profile: 'BLAP shipping policy 3 KG', return_profile: 'BL Auto Return policy 1', payment_profile: ' BL Auto Payment Policy 1 ' },
      useDefaults: false,
    });
    expect(out.shipping).toEqual({ name: 'BLAP shipping policy 3 KG', source: 'profile' });
    expect(out.returns?.source).toBe('profile');
    expect(out.payment).toEqual({ name: 'BL Auto Payment Policy 1', source: 'profile' });
  });

  it('does not use a profile name the store does not have', () => {
    const out = resolveListingPolicies({
      index,
      profile: { shipping_profile: 'SUPERIOR AUTO Weight 1-1.99kg on APRIL 2026' },
      useDefaults: false,
    });
    expect(out.shipping).toBeNull();
  });

  it('matches a profile name only within its own policy type', () => {
    // "BLAP shipping policy 3 KG" is a shipping policy here, not a payment one.
    const out = resolveListingPolicies({
      index,
      profile: { payment_profile: 'BLAP shipping policy 3 KG' },
      useDefaults: false,
    });
    expect(out.payment).toEqual({ name: 'BLAP shipping policy 3 KG', source: 'profile' });
    const shipOnly = resolveListingPolicies({
      index,
      profile: { shipping_profile: 'BL Auto Payment Policy 1' },
      useDefaults: false,
    });
    expect(shipOnly.shipping).toBeNull();
  });

  it('uses the store default only when asked, and only if the store has it', () => {
    const none = resolveListingPolicies({ index, defaults, useDefaults: false });
    expect(none).toEqual({ shipping: null, returns: null, payment: null });
    const withDefaults = resolveListingPolicies({ index, defaults, useDefaults: true });
    expect(withDefaults.shipping).toEqual({ name: 'BL Auto Speedpak shipping policy - Free Shipping', source: 'store default' });
    expect(withDefaults.returns?.name).toBe('BL Auto Return policy 1');
    const staleDefault = resolveListingPolicies({ index, defaults: { fulfillment: '999' }, useDefaults: true });
    expect(staleDefault.shipping).toBeNull();
  });

  it('prefers the stored listing data over the store default', () => {
    const out = resolveListingPolicies({
      index,
      profile: { shipping_profile: 'BLAP shipping policy 3 KG' },
      defaults,
      useDefaults: true,
    });
    expect(out.shipping?.source).toBe('profile');
  });

  it('reads a catalogue name stored with a policy ID suffix', () => {
    // Suffix ID is a policy of this store: its real name is used.
    const byId = resolveListingPolicies({
      index,
      profile: { shipping_profile: 'Old copy name - (ID: 264471251019)', return_profile: 'BL Auto Return policy 1 (264471195019)' },
      useDefaults: false,
    });
    expect(byId.shipping).toEqual({ name: 'BL Auto Speedpak shipping policy - Free Shipping', source: 'profile' });
    expect(byId.returns).toEqual({ name: 'BL Auto Return policy 1', source: 'profile' });
    // Suffix ID is from another account: the name without the suffix is used.
    const byName = resolveListingPolicies({
      index,
      profile: { shipping_profile: 'BLAP shipping policy 3 KG - (ID: 257561429017)' },
      useDefaults: false,
    });
    expect(byName.shipping).toEqual({ name: 'BLAP shipping policy 3 KG', source: 'profile' });
    // Neither the ID nor the bare name exists here.
    const none = resolveListingPolicies({
      index,
      profile: { shipping_profile: 'Flat: Expedited $29.00, Copy - (ID: 318507418021)' },
      useDefaults: false,
    });
    expect(none.shipping).toBeNull();
  });

  it('splits only a bracketed 9+ digit ID off the end', () => {
    expect(splitPolicyIdSuffix('BLAP shipping policy 1 KG - (ID: 257561429017)')).toEqual({ name: 'BLAP shipping policy 1 KG', id: '257561429017' });
    expect(splitPolicyIdSuffix('Flat: US_ExpeditedSppedPAK $145.00, 3 business (278451831018)')).toEqual({ name: 'Flat: US_ExpeditedSppedPAK $145.00, 3 business', id: '278451831018' });
    expect(splitPolicyIdSuffix('BLAP shipping policy 3 KG')).toBeNull();
    expect(splitPolicyIdSuffix('Weight (12)')).toBeNull();
  });

  it('writes names, never IDs, and ignores blank values', () => {
    const out = resolveListingPolicies({
      index,
      override: { fulfillmentPolicyId: '  ' },
      profile: { shipping_profile: '   ' },
      useDefaults: false,
    });
    expect(out.shipping).toBeNull();
  });
});
