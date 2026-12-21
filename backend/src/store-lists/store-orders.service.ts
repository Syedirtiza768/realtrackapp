import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import type {
  EbayFulfillment,
  EbayOrder,
  EbayOrderRefund,
} from '../channels/ebay/ebay-api.types.js';
import { EbayFulfillmentApiService } from '../channels/ebay/ebay-fulfillment-api.service.js';
import { EbayPostOrderApiService } from '../channels/ebay/ebay-post-order-api.service.js';
import { Order } from '../orders/entities/order.entity.js';
import { ebayChannelStatus } from '../orders/order-channel-status.util.js';
import { EbayOrderImportService } from '../orders/order-import-ebay.service.js';
import { OrdersService } from '../orders/orders.service.js';
import type { StoreRow } from './store-lists.service.js';
import {
  reading,
  StoreOrderActionsService,
} from './store-order-actions.service.js';
import type {
  CancelOrderDto,
  RefundOrderDto,
  ShipOrderDto,
  StoreOrdersQueryDto,
  StoreOrderView,
} from './store-orders.dto.js';

export const ORDERS_PAGE_SIZE = 50;
/** eBay is asked for a store's open orders at most this often. */
const OPEN_CHECK_MS = 60_000;

/**
 * partly_refunded is reported only while nothing has shipped
 * (order-channel-status.util), so those orders still have to be sent.
 */
const VIEW_STATUSES: Record<Exclude<StoreOrderView, 'all'>, string[]> = {
  to_ship: ['awaiting_shipment', 'partly_shipped', 'partly_refunded'],
  cancel_requested: ['cancel_requested'],
  unpaid: ['awaiting_payment', 'payment_failed'],
  shipped: ['shipped'],
  closed: ['cancelled', 'refunded'],
};
const sqlList = (values: string[]) => values.map((v) => `'${v}'`).join(',');

const COLUMNS = `o.id, o.external_order_id AS "orderId", o.channel_status AS status, o.buyer_username AS buyer,
  o.total_amount AS total, o.currency, o.ordered_at AS "orderedAt", o.ship_by AS "shipBy",
  o.tracking_number AS "trackingNumber", o.tracking_carrier AS carrier,
  json_build_object('name', o.shipping_name, 'address1', o.shipping_address_1, 'address2', o.shipping_address_2,
    'city', o.shipping_city, 'state', o.shipping_state, 'zip', o.shipping_zip, 'country', o.shipping_country) AS address,
  COALESCE((SELECT json_agg(json_build_object('lineItemId', i.external_item_id, 'itemId', i.external_listing_id, 'sku', i.sku,
      'title', i.title, 'quantity', i.quantity, 'price', i.unit_price,
      'imageUrl', COALESCE(
        (SELECT l.image_urls->>0 FROM ebay_published_listings l
          WHERE l.store_id = o.store_id AND l.ebay_item_id = i.external_listing_id
            AND jsonb_typeof(l.image_urls) = 'array' LIMIT 1),
        (SELECT (c.image_urls)[1] FROM catalog_products c WHERE c.sku = i.sku LIMIT 1))
    ) ORDER BY i.created_at, i.id) FROM order_items i WHERE i.order_id = o.id), '[]'::json) AS lines`;

export const cents = (n: number) => Math.round(n * 100) / 100;

/** Refunds that were made or are on their way; failed ones don't count. */
export function refundedSoFar(order: EbayOrder): number {
  const all: EbayOrderRefund[] = [
    ...(order.paymentSummary?.refunds ?? []),
    // Refunds of a single line are listed on that line instead.
    ...order.lineItems.flatMap((l) => l.refunds ?? []),
  ];
  return cents(
    all
      .filter((r) => r.refundStatus !== 'FAILED')
      .reduce((n, r) => n + Number(r.amount?.value ?? 0), 0),
  );
}

/** eBay takes tracking numbers of letters and digits only. */
export const cleanTracking = (s: string | undefined) =>
  (s ?? '').replace(/[^0-9a-z]/gi, '');

/** When the parcel left: now unless a date is given, never in the future. */
export function sentAt(date?: string): Date {
  const at = date ? new Date(date) : new Date();
  if (at.getTime() > Date.now() + 60_000)
    throw new BadRequestException("The sending date can't be in the future.");
  return at;
}

function whyNotSend(o: EbayOrder): string | null {
  switch (ebayChannelStatus(o)) {
    case 'cancelled':
      return 'This order was cancelled. Do not send it.';
    case 'refunded':
      return 'This order was fully refunded. Do not send it.';
    case 'cancel_requested':
      return 'The buyer asked to cancel this order. Answer that request first.';
    case 'awaiting_payment':
    case 'payment_failed':
      return 'This order is not paid yet.';
    case 'shipped':
      return 'This order was already marked as sent on eBay.';
    default:
      return null;
  }
}

function whyNotCancel(check?: { failureReason?: string[] }): string {
  const why = (check?.failureReason ?? [])
    .map((r) =>
      r === 'CANCELLATION_EXIST'
        ? 'a cancellation already exists for it'
        : r.toLowerCase().replace(/_/g, ' '),
    )
    .join(', ');
  return `eBay does not allow this order to be cancelled${why ? `: ${why}` : ''}.`;
}

/**
 * Orders of one eBay store: what must be sent, sending it, cancelling and
 * refunding. Rules: docs/product/store-workspace.md. The list comes from the
 * orders table, which the one-minute order poll fills; every change goes to
 * eBay first and only then into Omni.
 */
@Injectable()
export class StoreOrdersService {
  private readonly logger = new Logger(StoreOrdersService.name);
  private readonly openChecks = new Map<
    string,
    { at: number; done: Promise<string | null> }
  >();

  constructor(
    private readonly db: DataSource,
    private readonly actions: StoreOrderActionsService,
    private readonly fulfillment: EbayFulfillmentApiService,
    private readonly postOrder: EbayPostOrderApiService,
    private readonly importer: EbayOrderImportService,
    private readonly orders: OrdersService,
  ) {}

  // ─── Reading ───

  async list(user: User, storeId: string, query: StoreOrdersQueryDto) {
    const store = await this.actions.store(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    const view = query.view ?? 'to_ship';
    const checkError =
      view === 'to_ship' ? await this.checkOpenOrders(store) : null;

    const params: unknown[] = [storeId];
    const p = (v: unknown) => `$${params.push(v)}`;
    const where = [`o.store_id = $1`, `o.channel = 'ebay'`];
    if (query.q?.trim()) {
      const q = p(`%${query.q.trim().replace(/[\\%_]/g, '\\$&')}%`);
      where.push(
        `(o.external_order_id ILIKE ${q} OR o.buyer_username ILIKE ${q} OR o.shipping_name ILIKE ${q} OR o.tracking_number ILIKE ${q}
          OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND (i.sku ILIKE ${q} OR i.title ILIKE ${q} OR i.external_listing_id ILIKE ${q})))`,
      );
    }
    if (query.from) where.push(`o.ordered_at >= ${p(query.from)}::date`);
    if (query.to)
      where.push(`o.ordered_at < ${p(query.to)}::date + interval '1 day'`);
    const countParams = [...params];
    const countWhere = where.join(' AND ');
    if (view !== 'all')
      where.push(`o.channel_status = ANY(${p(VIEW_STATUSES[view])}::text[])`);
    const order =
      view === 'to_ship'
        ? 'o.ship_by NULLS LAST, o.ordered_at, o.id'
        : 'o.ordered_at DESC, o.id';
    const [items, [counts]] = await Promise.all([
      this.db.query<Array<Record<string, unknown>>>(
        `SELECT ${COLUMNS} FROM orders o WHERE ${where.join(' AND ')}
          ORDER BY ${order} LIMIT ${p(ORDERS_PAGE_SIZE)} OFFSET ${p(query.offset ?? 0)}`,
        params,
      ),
      this.db.query<Array<Record<StoreOrderView | 'late', number>>>(
        `SELECT ${Object.entries(VIEW_STATUSES)
          .map(
            ([name, statuses]) =>
              `count(*) FILTER (WHERE o.channel_status IN (${sqlList(statuses)}))::int AS "${name}"`,
          )
          .join(', ')}, count(*)::int AS "all",
          count(*) FILTER (WHERE o.channel_status IN (${sqlList(VIEW_STATUSES.to_ship)}) AND o.ship_by < now())::int AS late
         FROM orders o WHERE ${countWhere}`,
        countParams,
      ),
    ]);
    return {
      items,
      counts,
      total: counts[view],
      pageSize: ORDERS_PAGE_SIZE,
      /** Set when eBay couldn't be asked, so the list may be a little old. */
      checkError,
    };
  }

  /**
   * Brings the open orders up to date with eBay: new states and send-by dates,
   * and orders that are open here but finished there. Orders Omni doesn't have
   * yet are left to the order poll, which also handles their stock.
   */
  private checkOpenOrders(store: StoreRow): Promise<string | null> {
    const last = this.openChecks.get(store.storeId);
    if (last && Date.now() - last.at < OPEN_CHECK_MS) return last.done;
    const done = this.readOpenOrders(store.storeId).then(
      () => null,
      (err: Error) => {
        this.openChecks.delete(store.storeId);
        this.logger.warn(
          `Open orders of ${store.storeName} not checked: ${err.message}`,
        );
        return 'eBay could not be reached, so this list may be a few minutes old.';
      },
    );
    this.openChecks.set(store.storeId, { at: Date.now(), done });
    return done;
  }

  private async readOpenOrders(storeId: string) {
    const { orders = [] } = await this.fulfillment.getOrders(storeId, {
      filter: 'orderfulfillmentstatus:{NOT_STARTED|IN_PROGRESS}',
      limit: 200,
    });
    const listed = orders.map((o) => o.orderId);
    const rows = await this.db
      .getRepository(Order)
      .createQueryBuilder('o')
      .where(`o.store_id = :storeId AND o.channel = 'ebay'`, { storeId })
      .andWhere(
        '(o.channel_status = ANY(:open) OR o.external_order_id = ANY(:listed))',
        { open: [...VIEW_STATUSES.to_ship, 'cancel_requested'], listed },
      )
      .getMany();
    const known = new Map(rows.map((o) => [o.externalOrderId, o]));
    // Open here, not open there. eBay takes up to 50 order numbers per call.
    const orderIds = [...known.keys()]
      .filter((n): n is string => !!n && !listed.includes(n))
      .slice(0, 50);
    if (orderIds.length) {
      const more = await this.fulfillment.getOrders(storeId, {
        orderIds,
        limit: 50,
      });
      orders.push(...(more.orders ?? []));
    }
    for (const o of orders) {
      const row = known.get(o.orderId);
      if (row) await this.importer.applyChannelStatus(row, o);
    }
  }

  private async own(storeId: string, id: string) {
    const order = await this.db
      .getRepository(Order)
      .findOneBy({ id, storeId, channel: 'ebay' });
    if (!order?.externalOrderId)
      throw new NotFoundException('This order is not in this store');
    return { order, number: order.externalOrderId };
  }

  /** One order with what eBay knows about it now. */
  async details(user: User, org: string, storeId: string, id: string) {
    await this.actions.store(user, org, storeId, 'view');
    const { order, number } = await this.own(storeId, id);
    const live = await Promise.all([
      this.fulfillment.getOrder(storeId, number),
      this.fulfillment.getShippingFulfillments(storeId, number),
    ]).catch((err: Error) => {
      this.logger.warn(`Order ${number} not read from eBay: ${err.message}`);
      return null;
    });
    if (live) await this.importer.applyChannelStatus(order, live[0]);
    const [[row], log] = await Promise.all([
      this.db.query<Array<Record<string, unknown>>>(
        `SELECT ${COLUMNS} FROM orders o WHERE o.id = $1`,
        [id],
      ),
      this.actions.log(storeId, `order:${number}`, number),
    ]);
    return { ...row, log, live: live && this.liveView(...live) };
  }

  private liveView(ebay: EbayOrder, parcels: EbayFulfillment[]) {
    const total = Number(ebay.pricingSummary.total.value);
    const refunded = refundedSoFar(ebay);
    const request =
      ebayChannelStatus(ebay) === 'cancel_requested'
        ? ebay.cancelStatus?.cancelRequests?.find((r) => r.cancelRequestId)
        : undefined;
    const money = (a?: { value: string }) => (a ? Number(a.value) : null);
    return {
      note: ebay.buyerCheckoutNotes ?? null,
      paidAt: ebay.paymentSummary?.payments?.[0]?.paymentDate ?? null,
      currency: ebay.pricingSummary.total.currency,
      total,
      delivery: money(ebay.pricingSummary.deliveryCost) ?? 0,
      fee: money(ebay.totalMarketplaceFee),
      earnings: money(ebay.paymentSummary?.totalDueSeller),
      refunded,
      refundable: Math.max(0, cents(total - refunded)),
      unsentLines: ebay.lineItems
        .filter((l) => l.lineItemFulfillmentStatus !== 'FULFILLED')
        .map((l) => l.lineItemId),
      parcels: parcels.map((f) => ({
        id: f.fulfillmentId,
        carrier: f.shippingCarrierCode ?? null,
        trackingNumber: f.shipmentTrackingNumber ?? null,
        shippedAt: f.shippedDate ?? null,
        lineItemIds: (f.lineItems ?? []).map((l) => l.lineItemId),
      })),
      cancelRequest: request
        ? {
            id: request.cancelRequestId!,
            reason: request.cancelReason ?? null,
            requestedAt: request.cancelRequestedDate ?? null,
          }
        : null,
    };
  }

  // ─── Changing ───

  /** Marks an order, or some of its lines, as sent and gives eBay the tracking. */
  async ship(user: User, storeId: string, id: string, dto: ShipOrderDto) {
    await this.actions.store(user, dto.organizationId, storeId, 'operate');
    const { number } = await this.own(storeId, id);
    const tracking = cleanTracking(dto.trackingNumber);
    const carrier = dto.carrier?.trim() ?? '';
    if (tracking ? !carrier : !dto.withoutTracking)
      throw new BadRequestException(
        'Enter the carrier and the tracking number.',
      );
    const shippedAt = sentAt(dto.shippedDate);

    return this.actions.run(
      user,
      dto.organizationId,
      storeId,
      {
        subject: `order:${number}`,
        externalOrderId: number,
        action: 'ship',
        payload: { carrier, tracking, lineItemIds: dto.lineItemIds },
      },
      async () => {
        const ebay = await reading(this.fulfillment.getOrder(storeId, number));
        const refusal = whyNotSend(ebay);
        if (refusal) throw new BadRequestException(refusal);
        const open = ebay.lineItems.filter(
          (l) => l.lineItemFulfillmentStatus !== 'FULFILLED',
        );
        const lines = dto.lineItemIds
          ? open.filter((l) => dto.lineItemIds!.includes(l.lineItemId))
          : open;
        if (!lines.length)
          throw new BadRequestException('These lines were already sent.');
        await this.fulfillment.createShippingFulfillment(storeId, number, {
          lineItems: lines.map((l) => ({
            lineItemId: l.lineItemId,
            quantity: l.quantity,
          })),
          ...(tracking
            ? { shippingCarrierCode: carrier, trackingNumber: tracking }
            : {}),
          shippedDate: shippedAt.toISOString(),
        });
        const all = lines.length === open.length;
        await this.afterwards(`Order ${number} was sent`, async () => {
          if (all)
            await this.orders.recordShipment(id, {
              trackingNumber: tracking || undefined,
              carrier: tracking ? carrier : undefined,
              shippedAt,
            });
          await this.readBack(storeId, id);
        });
        const what = all
          ? 'Marked as sent'
          : `${lines.length} of ${open.length} open lines marked as sent`;
        return `${what} ${tracking ? `with ${carrier} ${tracking}` : 'without tracking'}`;
      },
    );
  }

  /** eBay has already done it: failing to update Omni must not look like a failure. */
  private async afterwards(what: string, work: () => Promise<void>) {
    try {
      await work();
    } catch (err) {
      this.logger.warn(
        `${what}, but Omni was not updated yet: ${(err as Error).message}`,
      );
    }
  }

  private async readBack(storeId: string, id: string) {
    const { order, number } = await this.own(storeId, id);
    await this.importer.applyChannelStatus(
      order,
      await this.fulfillment.getOrder(storeId, number),
    );
  }

  /** Cancels a sale from the seller's side; eBay refunds the buyer in full. */
  async cancel(user: User, storeId: string, id: string, dto: CancelOrderDto) {
    const store = await this.actions.store(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    await this.actions.assertMayRefund(user);
    const { number } = await this.own(storeId, id);
    const subject = `order:${number}`;
    await this.actions.assertNoRecentRefund(storeId, subject, number);
    return this.actions.run(
      user,
      dto.organizationId,
      storeId,
      {
        subject,
        externalOrderId: number,
        action: 'cancel',
        payload: { reason: dto.reason },
      },
      async () => {
        const site = store.marketplaceId;
        const check = await reading(
          this.postOrder.canCancel(storeId, site, number),
        );
        if (!check.eligible) throw new BadRequestException(whyNotCancel(check));
        const out = await this.postOrder.cancelOrder(
          storeId,
          site,
          number,
          dto.reason,
        );
        if (!out.cancelId)
          throw new BadRequestException(
            whyNotCancel(out.orderEligibilityResult),
          );
        await this.recordCancelled(storeId, number, dto.reason);
        return 'Cancelled. eBay refunds the buyer.';
      },
    );
  }

  /** Frees the stock of an order cancelled on eBay. Never throws. */
  recordCancelled(storeId: string, number: string, reason: string) {
    return this.afterwards(`Order ${number} was cancelled`, async () => {
      const order = await this.db
        .getRepository(Order)
        .findOneBy({ storeId, channel: 'ebay', externalOrderId: number });
      if (!order) return;
      if (['pending', 'confirmed', 'processing'].includes(order.status))
        await this.orders.transitionStatus(order.id, 'cancelled', reason);
      await this.readBack(storeId, order.id);
    });
  }

  /** Gives part or all of the money back without a return or cancellation. */
  async refund(user: User, storeId: string, id: string, dto: RefundOrderDto) {
    await this.actions.store(user, dto.organizationId, storeId, 'operate');
    await this.actions.assertMayRefund(user);
    const { number } = await this.own(storeId, id);
    const subject = `order:${number}`;
    const amount = cents(dto.amount);
    const comment = dto.comment?.trim();
    await this.actions.assertNoRecentRefund(storeId, subject, number);
    return this.actions.run(
      user,
      dto.organizationId,
      storeId,
      {
        subject,
        externalOrderId: number,
        action: 'refund',
        payload: { amount, reason: dto.reason, comment },
      },
      async () => {
        const ebay = await reading(this.fulfillment.getOrder(storeId, number));
        const { value, currency } = ebay.pricingSummary.total;
        const refunded = refundedSoFar(ebay);
        if (Math.abs(refunded - dto.refundedSoFar) > 0.004)
          throw new BadRequestException(
            `The refunds changed since you opened this order: ${refunded.toFixed(2)} ${currency} so far. Check it and try again.`,
          );
        const left = cents(Number(value) - refunded);
        if (ebayChannelStatus(ebay) === 'refunded' || left <= 0)
          throw new BadRequestException('This order was already refunded.');
        if (amount > left)
          throw new BadRequestException(
            `At most ${left.toFixed(2)} ${currency} can still be refunded.`,
          );
        const out = await this.fulfillment.issueRefund(storeId, number, {
          reasonForRefund: dto.reason,
          ...(comment ? { comment } : {}),
          orderLevelRefundAmount: { value: amount.toFixed(2), currency },
        });
        if (out.refundStatus === 'FAILED')
          throw new BadRequestException('eBay could not carry out the refund.');
        await this.afterwards(`Order ${number} was refunded`, async () => {
          await this.db.getRepository(Order).update(id, {
            refundAmount: cents(refunded + amount).toFixed(2),
            refundReason: comment || dto.reason,
            refundedAt: new Date(),
          });
          await this.readBack(storeId, id);
        });
        return `Refunded ${amount.toFixed(2)} ${currency}`;
      },
    );
  }
}
