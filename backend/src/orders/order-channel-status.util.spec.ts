import {
  ebayChannelStatus,
  ebayChannelStatusDetail,
} from './order-channel-status.util.js';

describe('ebayChannelStatus', () => {
  const s = (
    orderFulfillmentStatus: string,
    orderPaymentStatus: string,
    cancelState?: string,
  ) =>
    ebayChannelStatus({
      orderFulfillmentStatus,
      orderPaymentStatus,
      cancelStatus: cancelState ? { cancelState } : undefined,
    });

  it('follows the fulfillment state of a paid order', () => {
    expect(s('NOT_STARTED', 'PAID')).toBe('awaiting_shipment');
    expect(s('IN_PROGRESS', 'PAID')).toBe('partly_shipped');
    expect(s('FULFILLED', 'PAID')).toBe('shipped');
  });

  it('puts cancellations and full refunds first', () => {
    expect(s('FULFILLED', 'PAID', 'CANCELED')).toBe('cancelled');
    expect(s('NOT_STARTED', 'FULLY_REFUNDED', 'NONE_REQUESTED')).toBe(
      'refunded',
    );
    expect(s('NOT_STARTED', 'PAID', 'IN_PROGRESS')).toBe('cancel_requested');
  });

  it('reports payment problems before shipping', () => {
    expect(s('NOT_STARTED', 'PENDING')).toBe('awaiting_payment');
    expect(s('NOT_STARTED', 'FAILED')).toBe('payment_failed');
  });

  it('keeps a shipped order shipped after a partial refund', () => {
    expect(s('FULFILLED', 'PARTIALLY_REFUNDED')).toBe('shipped');
    expect(s('NOT_STARTED', 'PARTIALLY_REFUNDED')).toBe('partly_refunded');
  });

  it('returns null when eBay gives no usable state', () => {
    expect(ebayChannelStatus({})).toBeNull();
  });

  it('keeps the raw eBay states', () => {
    expect(
      ebayChannelStatusDetail({
        orderFulfillmentStatus: 'FULFILLED',
        orderPaymentStatus: 'PAID',
        cancelStatus: { cancelState: 'NONE_REQUESTED' },
      }),
    ).toEqual({
      fulfillment: 'FULFILLED',
      payment: 'PAID',
      cancel: 'NONE_REQUESTED',
    });
  });
});
