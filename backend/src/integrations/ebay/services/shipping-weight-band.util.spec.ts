import {
  pickNearestWeightBandPolicy,
  policyNameFamily,
  policyNamesByKg,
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

  it('uses the nearest band up, the same family winning a tie', () => {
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

  // The account's real AU list after it deleted most BLAP bands (eBay, 2026-12-20 15:38 UTC).
  const southernCrossAfter = [
    { ebayPolicyId: '262105791017', name: 'Shipping Policy 0.1 - 2KG' },
    {
      ebayPolicyId: '262106324017',
      name: 'Salvage Speedpak shipping policy - 0.1 to 2 KG Copy',
    },
    {
      ebayPolicyId: '262105806017',
      name: 'Salvage Speedpak shipping policy - 2.1 to 4KG',
    },
    { ebayPolicyId: '265482794017', name: 'BLAP shipping policy 9 KG' },
    {
      ebayPolicyId: '262105823017',
      name: 'Salvage Speedpak shipping policy - 9.5 to 10.5 KG',
    },
    {
      ebayPolicyId: '262106200017',
      name: 'Salvage Speedpak shipping policy - 11 to 12 KG',
    },
    {
      ebayPolicyId: '262106228017',
      name: 'Salvage Speedpak shipping policy - 14 to 15 KG',
    },
    {
      ebayPolicyId: '262106436017',
      name: 'Salvage Speedpak shipping policy - 29 to 30 KG',
    },
    { ebayPolicyId: '262105900017', name: '$1000 Shipping Policy' },
  ];

  it('looks past a family that has no band heavy enough', () => {
    expect(
      pickNearestWeightBandPolicy(
        'BLAP shipping policy 10 KG',
        southernCrossAfter,
      ),
    ).toMatchObject({
      kind: 'band',
      bandKg: 10.5,
      policy: { ebayPolicyId: '262105823017' },
    });
    expect(
      pickNearestWeightBandPolicy(
        'BLAP shipping policy 15KG',
        southernCrossAfter,
      ),
    ).toMatchObject({
      kind: 'band',
      bandKg: 15,
      policy: { ebayPolicyId: '262106228017' },
    });
  });

  it('does not send a light part on a heavier same-family band', () => {
    expect(
      pickNearestWeightBandPolicy(
        'BLAP shipping policy 2 KG',
        southernCrossAfter,
      ),
    ).toMatchObject({ kind: 'band', bandKg: 2 });
    expect(
      pickNearestWeightBandPolicy(
        'BLAP shipping policy 3 KG',
        southernCrossAfter,
      ),
    ).toMatchObject({ kind: 'band', policy: { ebayPolicyId: '262105806017' } });
    expect(
      pickNearestWeightBandPolicy(
        'BLAP shipping policy 9 KG',
        southernCrossAfter,
      ),
    ).toMatchObject({ kind: 'band', policy: { ebayPolicyId: '265482794017' } });
  });

  it('is too heavy only above every band on the account', () => {
    expect(
      pickNearestWeightBandPolicy(
        'BLAP shipping policy 40 KG',
        southernCrossAfter,
      ),
    ).toMatchObject({ kind: 'too_heavy', heaviestKg: 30 });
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

describe('policyNamesByKg', () => {
  // Real names from BLACKLINEAUTOPARTS (2026-12-30).
  const blackline = [
    '2 to 3 KG BLAP Shipping Policy',
    '100$ Shipping Policy',
    'BL Auto Speedpak shipping policy - 5 to 6 KG',
    'BL Auto Speedpak shipping policy - 6.5 to 7.5 KG',
    'BLAP shipping policy 3 KG Copy',
    'BLAP shipping policy 3 KG',
    'BLAP shipping policy 5 KG',
    'BLAP shipping policy 6 KG',
    'BLAP shipping policy 8 KG',
    'BLAP shipping policy 15KG',
    'BLAP shipping policy 50 KG',
  ].map((name) => ({ name, ebayPolicyId: name }));
  const at = (names: string[], kg: number) => names[kg - 1];

  it('gives each weight its own policy, not the one of the upload', () => {
    const names = policyNamesByKg('BLAP shipping policy 3 KG', blackline);
    expect(at(names, 3)).toBe('BLAP shipping policy 3 KG');
    expect(at(names, 5)).toBe('BLAP shipping policy 5 KG');
    expect(at(names, 6)).toBe('BLAP shipping policy 6 KG');
    expect(at(names, 9)).toBe('BLAP shipping policy 15KG');
    expect(at(names, 50)).toBe('BLAP shipping policy 50 KG');
  });

  it('names a weight above every band as it is, so publishing stops', () => {
    const names = policyNamesByKg('BLAP shipping policy 3 KG', blackline);
    expect(at(names, 51)).toBe('BLAP shipping policy 51 KG');
    expect(
      pickNearestWeightBandPolicy(at(names, 51), blackline),
    ).toMatchObject({ kind: 'too_heavy' });
  });

  it('works when the upload chose a policy without a weight', () => {
    const names = policyNamesByKg('100$ Shipping Policy', blackline);
    expect(at(names, 6)).toBe('BLAP shipping policy 6 KG');
  });

  it('is empty when the store has no policies by weight', () => {
    expect(
      policyNamesByKg('BLAP shipping policy 3 KG', [
        { name: 'Free shipping', ebayPolicyId: '1' },
      ]),
    ).toEqual([]);
  });
});
