import { AsyncLocalStorage } from 'node:async_hooks';
import { ForbiddenException, Injectable } from '@nestjs/common';
import type { User } from '../auth/entities/user.entity.js';
import { RbacService } from '../rbac/rbac.service.js';
import {
  PRODUCT_VERTICALS,
  type ProductVertical,
} from '../verticals/vertical.types.js';

/**
 * Which vertical's stores a request may open. The store workspace began as an
 * Auto Parts page, so every service resolves its store through
 * StoreListsService.resolveStore; outside a scope that still means auto parts
 * stores only. The routes of the other verticals run the same services inside
 * `inStoreVertical`, so a fashion route can never open an auto parts store and
 * the other way round. Rules: docs/product/store-workspace.md.
 */
const scope = new AsyncLocalStorage<ProductVertical>();

export const storeVertical = (): ProductVertical =>
  scope.getStore() ?? 'automotive';

export const inStoreVertical = <T>(
  vertical: ProductVertical,
  work: () => T,
): T => scope.run(vertical, work);

/**
 * An active eBay store of the vertical in scope. Alias `s` = stores. A store
 * without an owner vertical is an auto parts store (the oldest ones have none).
 */
export function storeScopeSql(
  vertical: ProductVertical = storeVertical(),
): string {
  // Only the three known words can reach the SQL text.
  if (!PRODUCT_VERTICALS.includes(vertical))
    throw new ForbiddenException('Unknown workspace');
  return `s.channel = 'ebay' AND s.status = 'active'
  AND COALESCE(s.vertical_config->>'ownerVertical', s.vertical_config->>'defaultVertical', 'automotive') = '${vertical}'`;
}

/** What someone does in a store's workspace. */
export const STORE_CAPABILITIES = [
  'view',
  'listings',
  'buyers',
  'ship',
  'answer',
  'refund',
  'promotions',
  'money',
  'automate',
] as const;
export type StoreCapability = (typeof STORE_CAPABILITIES)[number];

/**
 * The permissions each capability needs, per vertical (all of them). Auto
 * Parts keeps the keys its page has always used, so no existing role changes.
 * Fashion and B&I roles never held `orders.*` (those also open the
 * unscoped /api/orders list), so their order work has its own keys.
 */
export const STORE_WORKSPACE_PERMISSIONS: Record<
  ProductVertical,
  Record<StoreCapability, string[]>
> = {
  automotive: {
    view: ['pim.claim'],
    listings: ['pim.claim', 'ebay.publish'],
    buyers: ['pim.claim', 'orders.view'],
    ship: ['pim.claim', 'orders.ship'],
    answer: ['pim.claim', 'orders.update'],
    refund: ['pim.claim', 'orders.refund'],
    promotions: ['pim.claim', 'store_workspace.promotions.manage'],
    money: ['pim.claim', 'store_workspace.money.view'],
    automate: ['pim.claim', 'store_workspace.messages.automate'],
  },
  fashion: {
    view: ['fashion.access', 'fashion.stores.view'],
    listings: ['fashion.access', 'fashion.publish'],
    buyers: ['fashion.access', 'store_workspace.orders.view'],
    ship: ['fashion.access', 'store_workspace.orders.manage'],
    answer: ['fashion.access', 'store_workspace.orders.manage'],
    refund: ['fashion.access', 'store_workspace.orders.refund'],
    promotions: ['fashion.access', 'store_workspace.promotions.manage'],
    money: ['fashion.access', 'store_workspace.money.view'],
    automate: ['fashion.access', 'store_workspace.messages.automate'],
  },
  business_industrial: {
    view: ['business_industrial.access', 'business_industrial.stores.view'],
    listings: ['business_industrial.access', 'business_industrial.publish'],
    buyers: ['business_industrial.access', 'store_workspace.orders.view'],
    ship: ['business_industrial.access', 'store_workspace.orders.manage'],
    answer: ['business_industrial.access', 'store_workspace.orders.manage'],
    refund: ['business_industrial.access', 'store_workspace.orders.refund'],
    promotions: [
      'business_industrial.access',
      'store_workspace.promotions.manage',
    ],
    money: ['business_industrial.access', 'store_workspace.money.view'],
    automate: [
      'business_industrial.access',
      'store_workspace.messages.automate',
    ],
  },
};

/** Every key a store workspace route may ask for, for the route decorator. */
export const ANY_STORE_WORKSPACE_PERMISSION = [
  ...new Set(
    Object.values(STORE_WORKSPACE_PERMISSIONS).flatMap((caps) =>
      Object.values(caps).flat(),
    ),
  ),
];

const REFUSAL: Record<StoreCapability, string> = {
  view: 'open this store',
  listings: 'change live listings',
  buyers: 'see orders and buyer messages',
  ship: 'send orders',
  answer: 'answer buyers',
  refund: 'give money back to a buyer',
  promotions: 'run sales and offers',
  money: 'see payouts',
  automate: 'change automatic messages',
};

@Injectable()
export class StoreWorkspaceAccess {
  constructor(private readonly rbac: RbacService) {}

  /** What the user may do in stores of this vertical. */
  async capabilities(
    user: User,
    vertical: ProductVertical,
  ): Promise<Record<StoreCapability, boolean>> {
    const keys = await this.rbac.getPermissionKeysForUser(user.id);
    const needs = STORE_WORKSPACE_PERMISSIONS[vertical];
    return Object.fromEntries(
      STORE_CAPABILITIES.map((c) => [c, needs[c].every((k) => keys.has(k))]),
    ) as Record<StoreCapability, boolean>;
  }

  async may(
    user: User,
    capability: StoreCapability,
    vertical: ProductVertical = storeVertical(),
  ): Promise<boolean> {
    return (await this.capabilities(user, vertical))[capability];
  }

  async assert(
    user: User,
    capability: StoreCapability,
    vertical: ProductVertical = storeVertical(),
  ): Promise<void> {
    if (!(await this.may(user, capability, vertical)))
      throw new ForbiddenException(
        `Your account is not allowed to ${REFUSAL[capability]}. Ask a manager or admin.`,
      );
  }
}
