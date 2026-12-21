/**
 * The marketplace's own state of an order, normalised across channels.
 *
 * Kept apart from the internal lifecycle `orders.status` (pending → confirmed →
 * … driven by the app's own actions): this records what eBay says happened.
 */
export const CHANNEL_ORDER_STATUSES = [
  'awaiting_payment',
  'payment_failed',
  'awaiting_shipment',
  'partly_shipped',
  'shipped',
  'cancel_requested',
  'cancelled',
  'partly_refunded',
  'refunded',
] as const;

export type ChannelOrderStatus = (typeof CHANNEL_ORDER_STATUSES)[number];

/** Label for orders imported before channel status was recorded. */
export const UNTRACKED_CHANNEL_STATUS = 'not_tracked';

export const CHANNEL_ORDER_STATUS_LABELS: Record<
  ChannelOrderStatus | typeof UNTRACKED_CHANNEL_STATUS,
  string
> = {
  awaiting_payment: 'Awaiting payment',
  payment_failed: 'Payment failed',
  awaiting_shipment: 'Awaiting shipment',
  partly_shipped: 'Partly shipped',
  shipped: 'Shipped',
  cancel_requested: 'Cancel requested',
  cancelled: 'Cancelled',
  partly_refunded: 'Partly refunded',
  refunded: 'Refunded',
  not_tracked: 'Not tracked yet',
};

/** Statuses that still need the seller to act (ship it). */
export const OPEN_CHANNEL_STATUSES: readonly ChannelOrderStatus[] = [
  'awaiting_shipment',
  'partly_shipped',
];

export type EbayOrderStateFields = {
  orderFulfillmentStatus?: string | null;
  orderPaymentStatus?: string | null;
  cancelStatus?: { cancelState?: string | null } | null;
};

/**
 * eBay Fulfillment API order → normalised channel status.
 *
 * Precedence: a cancellation or full refund ends the story whatever the
 * fulfillment state says; an unpaid or failed payment comes before shipping;
 * then the fulfillment state; a partial refund is reported only while nothing
 * has shipped (a shipped order with a partial refund is still "shipped").
 */
export function ebayChannelStatus(
  order: EbayOrderStateFields,
): ChannelOrderStatus | null {
  const fulfillment = (order.orderFulfillmentStatus ?? '').toUpperCase();
  const payment = (order.orderPaymentStatus ?? '').toUpperCase();
  const cancel = (order.cancelStatus?.cancelState ?? '').toUpperCase();

  if (cancel === 'CANCELED' || cancel === 'CANCELLED') return 'cancelled';
  if (payment === 'FULLY_REFUNDED') return 'refunded';
  if (cancel === 'IN_PROGRESS' || cancel === 'CANCEL_REQUESTED')
    return 'cancel_requested';
  if (payment === 'FAILED') return 'payment_failed';
  if (payment === 'PENDING') return 'awaiting_payment';
  if (fulfillment === 'FULFILLED') return 'shipped';
  if (payment === 'PARTIALLY_REFUNDED') return 'partly_refunded';
  if (fulfillment === 'IN_PROGRESS') return 'partly_shipped';
  if (fulfillment === 'NOT_STARTED') return 'awaiting_shipment';
  return null;
}

/** The earliest date eBay wants any line of the order sent, if it says. */
export function ebayShipBy(order: {
  lineItems?: Array<{
    lineItemFulfillmentInstructions?: { shipByDate?: string } | null;
  }>;
}): Date | null {
  const times = (order.lineItems ?? [])
    .map((l) => Date.parse(l.lineItemFulfillmentInstructions?.shipByDate ?? ''))
    .filter((t) => !Number.isNaN(t));
  return times.length ? new Date(Math.min(...times)) : null;
}

/** The raw eBay states stored next to the normalised status. */
export function ebayChannelStatusDetail(
  order: EbayOrderStateFields,
): Record<string, string | null> {
  return {
    fulfillment: order.orderFulfillmentStatus ?? null,
    payment: order.orderPaymentStatus ?? null,
    cancel: order.cancelStatus?.cancelState ?? null,
  };
}
