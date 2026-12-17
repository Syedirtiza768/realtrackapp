import { buildPolicyIndex, resolveListingPolicies } from './pim-export-policies.js';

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
