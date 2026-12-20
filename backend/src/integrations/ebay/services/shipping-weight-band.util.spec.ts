import {
  pickNearestWeightBandPolicy,
  policyNameFamily,
  weightKgFromPolicyName,
} from './shipping-weight-band.util.js';

// Real names from the K. Southern Cross Auto Parts - AU account (2026-12-20).
const southernCross = [
  {
    ebayPolicyId: 'p2',
    name: 'BLAP shipping policy 2 KG / 4660 / AE / Free/0d / A / 9219A0',
  },
  {
    ebayPolicyId: 'p3',
    name: 'BLAP shipping policy 3 KG / 7DC5 / AE / Free/0d / A / 0F3FC0',
  },
  {
    ebayPolicyId: 'p9',
    name: 'BLAP shipping policy 9 KG / D207 / AE / Free/0d / A / B28FCC',
  },
  {
    ebayPolicyId: 'p15',
    name: 'BLAP shipping policy 15KG / 0823 / AE / Free/0d / A / 6CDA38',
  },
  {
    ebayPolicyId: 'p25',
    name: 'BLAP shipping policy 25 KG / F09D / AE / Free/0d / A / D2180',
  },
  {
    ebayPolicyId: 'p30',
    name: 'BLAP shipping policy 30 KG / D536 / US / Free/0d / U / 203DB',
  },
  {
    ebayPolicyId: 's2',
    name: 'Salvage Speedpak shipping policy - 0.1 to 2 KG Copy',
  },
  {
    ebayPolicyId: 's4',
    name: 'Salvage Speedpak shipping policy - 2.1 to 4 KG',
  },
  {
    ebayPolicyId: 'gb',
    name: 'GearBox BLAP 800$ / 6C65 / US / Free/0d / U / BB463AA',
  },
  {
    ebayPolicyId: 'free',
    name: 'Free Shipping - Small Parts / CB15 / US / Free/0d / U / DE75',
  },
];

describe('shipping weight bands', () => {
  it('reads the weight a policy name covers', () => {
    expect(weightKgFromPolicyName('BLAP shipping policy 3 KG')).toBe(3);
    expect(
      weightKgFromPolicyName('BLAP shipping policy 15KG / 0823 / AE'),
    ).toBe(15);
    expect(weightKgFromPolicyName('BLAP shipping policy 70kg')).toBe(70);
    expect(
      weightKgFromPolicyName('Salvage Speedpak shipping policy - 2.1 to 4 KG'),
    ).toBe(4);
    expect(
      weightKgFromPolicyName('SUPERIOR AUTO Weight 1-1.99kg on APRIL 2026'),
    ).toBe(1.99);
    expect(weightKgFromPolicyName('Shipping Policy 0.1 - 2KG')).toBe(2);
    expect(
      weightKgFromPolicyName('BLAP shipping policy 5 KG - (ID: 279810689014)'),
    ).toBe(5);
    expect(
      weightKgFromPolicyName('Flat: ExpeditedShippingFromOutsideUS $29.00'),
    ).toBeNull();
    expect(
      weightKgFromPolicyName('Salvage Speedpak shipping policy- 12.5 to 13.5'),
    ).toBeNull();
  });

  it('groups names by the text before the weight', () => {
    expect(policyNameFamily('BLAP shipping policy 3 KG / 7DC5 / AE')).toBe(
      'blap shipping policy',
    );
    expect(policyNameFamily('BLAP shipping policy 10 KG')).toBe(
      'blap shipping policy',
    );
    expect(
      policyNameFamily('Salvage Speedpak shipping policy - 2.1 to 4 KG'),
    ).toBe('salvage speedpak shipping policy');
  });

  it("matches eBay's renamed copy of the same band", () => {
    const pick = pickNearestWeightBandPolicy(
      'BLAP shipping policy 3 KG',
      southernCross,
    );
    expect(pick).toMatchObject({
      kind: 'band',
      policy: { ebayPolicyId: 'p3' },
      bandKg: 3,
    });
  });

  it('uses the nearest band up within the same family', () => {
    expect(
      pickNearestWeightBandPolicy('BLAP shipping policy 10 KG', southernCross),
    ).toMatchObject({ kind: 'band', policy: { ebayPolicyId: 'p15' } });
    expect(
      pickNearestWeightBandPolicy(
        'BLAP shipping policy 5 KG - (ID: 279810689014)',
        southernCross,
      ),
    ).toMatchObject({ kind: 'band', policy: { ebayPolicyId: 'p9' } });
    expect(
      pickNearestWeightBandPolicy('BLAP shipping policy 20 KG', southernCross),
    ).toMatchObject({ kind: 'band', policy: { ebayPolicyId: 'p25' } });
  });

  it('falls back to every banded policy when the family is not on the account', () => {
    expect(
      pickNearestWeightBandPolicy(
        'SUPERIOR AUTO Weight 1-1.99kg on APRIL 2026',
        southernCross,
      ),
    ).toMatchObject({ kind: 'band', bandKg: 2 });
  });

  it('refuses a part heavier than every band', () => {
    expect(
      pickNearestWeightBandPolicy('BLAP shipping policy 50 KG', southernCross),
    ).toMatchObject({
      kind: 'too_heavy',
      weightKg: 50,
      heaviest: { ebayPolicyId: 'p30' },
      heaviestKg: 30,
    });
  });

  it('gives up when the requested name has no weight', () => {
    expect(
      pickNearestWeightBandPolicy(
        'Flat: ExpeditedShippingFromOutsideUS $29.00',
        southernCross,
      ),
    ).toBeNull();
  });
});
