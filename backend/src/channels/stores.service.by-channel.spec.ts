/* ─── StoresService.getStoresByChannel ─────────────────────
 *  The catalogue publish dialog asks for ?includeUnavailable=1 so
 *  active eBay stores that cannot be published to right now are
 *  listed (greyed out, with a reason) instead of silently hidden.
 * ────────────────────────────────────────────────────────── */

import { StoresService } from './stores.service';

type Row = Record<string, any>;

const store = (id: string, extra: Row = {}): Row => ({
  id,
  connectionId: `conn-${id}`,
  channel: 'ebay',
  storeName: `Store ${id}`,
  status: 'active',
  organizationId: 'org-store',
  ebayMarketplaceId: 'EBAY_MOTORS_US',
  ...extra,
});

const account = (storeId: string, extra: Row = {}, mkt: Row = {}): Row => ({
  id: `acct-${storeId}`,
  organizationId: 'org-admin',
  channelConnectionId: `conn-${storeId}`,
  connectionStatus: 'active',
  connectionSource: 'native_oauth',
  marketplaces: [
    {
      marketplaceId: 'EBAY_MOTORS_US',
      defaultFulfillmentPolicyId: 'f',
      defaultPaymentPolicyId: 'p',
      defaultReturnPolicyId: 'r',
      ...mkt,
    },
  ],
  ...extra,
});

function build(
  stores: Row[],
  accounts: Row[],
  policies: Row[] = [],
): StoresService {
  const repo = (rows: Row[]) => ({ find: jest.fn().mockResolvedValue(rows) });
  const storeAccess = {
    resolveStoreFilter: jest.fn().mockResolvedValue(undefined),
  };
  return new StoresService(
    repo(stores) as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    repo(accounts) as any,
    repo(policies) as any,
    {} as any,
    {} as any,
    { get: () => 'false' } as any,
    {} as any,
    storeAccess as any,
  );
}

describe('StoresService.getStoresByChannel', () => {
  const stores = [
    store('ok'),
    store('reconnect'),
    store('nopolicy'),
    store('wrongmkt', { ebayMarketplaceId: 'EBAY_AU' }),
    store('noacct'),
    store('archived', { status: 'archived' }),
  ];
  const accounts = [
    account('ok'),
    account('reconnect', { connectionStatus: 'reconnect_required' }),
    account('nopolicy', {}, { defaultReturnPolicyId: null }),
    account('wrongmkt'),
    account('archived', { connectionStatus: 'disabled' }),
  ];
  const user = { id: 'u1', storeAccessAll: true } as any;

  it('returns only publishable stores by default (unchanged behaviour)', async () => {
    const result = await build(stores, accounts).getStoresByChannel(
      'ebay',
      user,
    );
    expect(result.map((s) => s.id)).toEqual(['ok']);
    expect(result[0].publishable).toBeUndefined();
  });

  it('with includeUnavailable lists every active store with a reason', async () => {
    const result = await build(stores, accounts).getStoresByChannel(
      'ebay',
      user,
      { includeUnavailable: true },
    );
    const byId = new Map(result.map((s) => [s.id, s]));

    expect([...byId.keys()].sort()).toEqual(
      ['noacct', 'nopolicy', 'ok', 'reconnect', 'wrongmkt'].sort(),
    );
    expect(byId.get('ok')).toMatchObject({
      publishable: true,
      unavailableReason: null,
      ownerOrganizationId: 'org-admin',
    });
    expect(byId.get('reconnect')).toMatchObject({
      publishable: false,
      ownerOrganizationId: 'org-admin',
    });
    expect(byId.get('reconnect')!.unavailableReason).toMatch(/Reconnect/);
    expect(byId.get('nopolicy')!.unavailableReason).toMatch(
      /No default return policy for EBAY_MOTORS_US/,
    );
    expect(byId.get('wrongmkt')!.unavailableReason).toMatch(/EBAY_AU/);
    expect(byId.get('noacct')).toMatchObject({
      publishable: false,
      ownerOrganizationId: 'org-store',
    });
    // Archived stores stay hidden.
    expect(byId.has('archived')).toBe(false);
  });
});

describe('StoresService.getStoresByChannel default policy names (2026-12-20)', () => {
  it("names the marketplace row's default policies, not whichever policy came last", async () => {
    const policies = [
      {
        policyType: 'fulfillment',
        ebayPolicyId: 'f',
        name: 'BLAP shipping policy 3 KG',
      },
      {
        policyType: 'fulfillment',
        ebayPolicyId: 'f2',
        name: 'GearBox BLAP 800$',
      },
      { policyType: 'payment', ebayPolicyId: 'p', name: 'Salvage payment' },
      {
        policyType: 'payment',
        ebayPolicyId: 'p2',
        name: 'Auction Style Listing',
      },
      {
        policyType: 'return',
        ebayPolicyId: 'r2',
        name: 'BL Auto Return policy 1 Copy',
      },
      {
        policyType: 'return',
        ebayPolicyId: 'r',
        name: 'Salvage return 30 days',
      },
    ];
    const result = await build(
      [store('ok')],
      [account('ok')],
      policies,
    ).getStoresByChannel('ebay', { id: 'u1', storeAccessAll: true } as any);
    expect(result[0]).toMatchObject({
      fulfillmentPolicyName: 'BLAP shipping policy 3 KG',
      paymentPolicyName: 'Salvage payment',
      returnPolicyName: 'Salvage return 30 days',
    });
  });

  it('gives null when the default id is not among the synced policies', async () => {
    const result = await build(
      [store('ok')],
      [account('ok')],
      [{ policyType: 'fulfillment', ebayPolicyId: 'other', name: 'Other' }],
    ).getStoresByChannel('ebay', { id: 'u1', storeAccessAll: true } as any);
    expect(result[0].fulfillmentPolicyName).toBeNull();
  });
});
