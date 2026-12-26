import { ForbiddenException } from '@nestjs/common';
import { PERMISSION_REGISTRY } from '../rbac/permission-registry.js';
import { PRODUCT_VERTICALS } from '../verticals/vertical.types.js';
import { AUTO_STORE_SQL } from './store-list.sql.js';
import {
  ANY_STORE_WORKSPACE_PERMISSION,
  inStoreVertical,
  STORE_CAPABILITIES,
  STORE_WORKSPACE_PERMISSIONS,
  storeScopeSql,
  storeVertical,
  StoreWorkspaceAccess,
} from './store-vertical.scope.js';

const flat = (sql: string) => sql.replace(/\s+/g, ' ').trim();

describe('Store workspace scope', () => {
  it('means auto parts stores when no other workspace opened it', () => {
    expect(storeVertical()).toBe('automotive');
    // Byte for byte what the Auto Parts page has always used.
    expect(flat(storeScopeSql())).toBe(flat(AUTO_STORE_SQL));
  });

  it("opens only the stores of the route's vertical, also across awaits", async () => {
    const seen = await inStoreVertical('fashion', async () => {
      await new Promise((r) => setTimeout(r, 5));
      return [storeVertical(), storeScopeSql()];
    });
    expect(seen[0]).toBe('fashion');
    expect(seen[1]).toContain("= 'fashion'");
    expect(seen[1]).not.toContain("= 'automotive'");
    expect(storeVertical()).toBe('automotive');
  });

  it('keeps two requests at the same moment apart', async () => {
    const run = (vertical: 'fashion' | 'business_industrial', wait: number) =>
      inStoreVertical(vertical, async () => {
        await new Promise((r) => setTimeout(r, wait));
        return storeVertical();
      });
    await expect(
      Promise.all([run('fashion', 15), run('business_industrial', 1)]),
    ).resolves.toEqual(['fashion', 'business_industrial']);
  });

  it('lets only the three known words into the SQL', () => {
    expect(() => storeScopeSql("x' OR '1'='1" as never)).toThrow(
      ForbiddenException,
    );
  });
});

describe('Store workspace permissions', () => {
  const known = new Set(PERMISSION_REGISTRY.map((p) => p.key));

  it('names only permissions that exist, for every capability of every vertical', () => {
    for (const vertical of PRODUCT_VERTICALS)
      for (const capability of STORE_CAPABILITIES) {
        const needs = STORE_WORKSPACE_PERMISSIONS[vertical][capability];
        expect(needs.length).toBeGreaterThan(0);
        for (const key of needs) expect(known.has(key)).toBe(true);
      }
    for (const key of ANY_STORE_WORKSPACE_PERMISSION)
      expect(known.has(key)).toBe(true);
  });

  it('leaves Auto Parts on the keys its page has always asked for', () => {
    expect(STORE_WORKSPACE_PERMISSIONS.automotive).toMatchObject({
      view: ['pim.claim'],
      listings: ['pim.claim', 'ebay.publish'],
      buyers: ['pim.claim', 'orders.view'],
      ship: ['pim.claim', 'orders.ship'],
      answer: ['pim.claim', 'orders.update'],
      refund: ['pim.claim', 'orders.refund'],
    });
  });

  it("never gives another vertical's rights: every capability needs the vertical's own access key", () => {
    for (const capability of STORE_CAPABILITIES) {
      expect(STORE_WORKSPACE_PERMISSIONS.fashion[capability]).toContain(
        'fashion.access',
      );
      expect(
        STORE_WORKSPACE_PERMISSIONS.business_industrial[capability],
      ).toContain('business_industrial.access');
      expect(STORE_WORKSPACE_PERMISSIONS.automotive[capability]).toContain(
        'pim.claim',
      );
    }
    // The unscoped /api/orders list stays closed to Fashion and B&I roles.
    const others = [
      ...Object.values(STORE_WORKSPACE_PERMISSIONS.fashion),
      ...Object.values(STORE_WORKSPACE_PERMISSIONS.business_industrial),
    ].flat();
    expect(others.some((k) => k.startsWith('orders.'))).toBe(false);
  });

  it('gives the default roles what the plan says', () => {
    const roles = (key: string) =>
      PERMISSION_REGISTRY.find((p) => p.key === key)?.defaultRoles ?? [];
    expect(roles('store_workspace.orders.view')).toEqual(
      expect.arrayContaining([
        'fashion_operator',
        'business_industrial_operator',
      ]),
    );
    expect(roles('store_workspace.orders.view')).not.toContain('staff');
    expect(roles('store_workspace.orders.refund')).toEqual(
      expect.arrayContaining(['fashion_manager', 'business_industrial_admin']),
    );
    expect(roles('store_workspace.orders.refund')).not.toContain(
      'fashion_operator',
    );
    expect(roles('store_workspace.promotions.manage')).toEqual(
      expect.arrayContaining(['manager', 'fashion_manager']),
    );
    expect(roles('store_workspace.promotions.manage')).not.toContain('staff');
    expect(roles('store_workspace.money.view')).not.toContain(
      'fashion_operator',
    );
    expect(roles('store_workspace.messages.automate')).toContain(
      'fashion_manager',
    );
    expect(roles('store_workspace.messages.automate')).not.toContain(
      'fashion_operator',
    );
  });

  const access = (keys: string[]) =>
    new StoreWorkspaceAccess({
      getPermissionKeysForUser: () => Promise.resolve(new Set(keys)),
    } as never);
  const user = { id: 'u1' } as never;

  it('says what a user may do in each vertical', async () => {
    const operator = access([
      'fashion.access',
      'fashion.stores.view',
      'store_workspace.orders.view',
      'store_workspace.orders.manage',
    ]);
    await expect(operator.capabilities(user, 'fashion')).resolves.toEqual({
      view: true,
      listings: false,
      buyers: true,
      ship: true,
      answer: true,
      refund: false,
      promotions: false,
      money: false,
      automate: false,
    });
    // The same keys open nothing in the other workspaces.
    const elsewhere = await operator.capabilities(user, 'automotive');
    expect(Object.values(elsewhere).some(Boolean)).toBe(false);
    const bi = await operator.capabilities(user, 'business_industrial');
    expect(Object.values(bi).some(Boolean)).toBe(false);
  });

  it('refuses in plain words', async () => {
    await expect(
      access(['fashion.access', 'fashion.stores.view']).assert(
        user,
        'refund',
        'fashion',
      ),
    ).rejects.toThrow('not allowed to give money back to a buyer');
    await expect(
      access(['pim.claim', 'orders.refund']).assert(
        user,
        'refund',
        'automotive',
      ),
    ).resolves.toBeUndefined();
  });

  it('uses the vertical in scope when none is named', async () => {
    const fashionOnly = access(['fashion.access', 'fashion.stores.view']);
    await expect(fashionOnly.may(user, 'view')).resolves.toBe(false);
    await expect(
      inStoreVertical('fashion', () => fashionOnly.may(user, 'view')),
    ).resolves.toBe(true);
  });
});
