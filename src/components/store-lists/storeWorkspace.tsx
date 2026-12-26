import { createContext, useContext, type ReactNode } from 'react';
import { usePermissions } from '../../hooks/usePermissions';

/** The three workspaces, by the word in their page address. */
export type Workspace = 'auto-parts' | 'fashion' | 'business-industrial';

/** What the signed-in person may do in this workspace's stores (from the API). */
export type StoreMay = {
  view: boolean;
  listings: boolean;
  buyers: boolean;
  ship: boolean;
  answer: boolean;
  refund: boolean;
  promotions: boolean;
  money: boolean;
  automate: boolean;
};

export const WORKSPACE_LABEL: Record<Workspace, string> = {
  'auto-parts': 'Auto Parts',
  fashion: 'Fashion',
  'business-industrial': 'Business & Industrial',
};

/**
 * The workspace whose stores are open. A page sets it before its children
 * load anything; only one workspace is on screen at a time.
 */
let current: Workspace = 'auto-parts';
export const setWorkspace = (w: Workspace) => { current = w; };
export const currentWorkspace = () => current;

/**
 * Listings, orders and returns: Auto Parts keeps the address its page has
 * always called, the other workspaces use the shared one.
 */
export const sharedApi = () => (current === 'auto-parts' ? '/api/store-lists' : `/api/store-workspace/${current}`);
/** Messages, offers, feedback, sales and money: the same address for everyone. */
export const deskApi = () => `/api/store-workspace/${current}`;

/** Where the eBay stores of this workspace are connected. */
export const storeSettingsPath = (w: Workspace = current) =>
  w === 'auto-parts' ? '/auto-parts/settings/integrations/ebay' : `/${w}/stores`;

const MayContext = createContext<StoreMay | null>(null);

export function StoreMayProvider({ may, children }: { may: StoreMay | null; children: ReactNode }) {
  return <MayContext.Provider value={may}>{children}</MayContext.Provider>;
}

/**
 * What the person may do here. Until the API has answered (and on the Auto
 * Parts page, which predates it) the Auto Parts keys decide, as before.
 */
export function useStoreMay(): StoreMay {
  const fromApi = useContext(MayContext);
  const { has } = usePermissions();
  if (fromApi) return fromApi;
  const auto = current === 'auto-parts';
  return {
    view: auto && has('pim.claim'),
    listings: auto && has('ebay.publish'),
    buyers: auto && has('orders.view'),
    ship: auto && has('orders.ship'),
    answer: auto && has('orders.update'),
    refund: auto && has('orders.refund'),
    promotions: auto && has('store_workspace.promotions.manage'),
    money: auto && has('store_workspace.money.view'),
    automate: false, // Fashion only
  };
}
